import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { BlockTypeDefinition } from "../blocks/types.js";
import type { ContextSlotContent } from "../domain/context-trace.js";
import type { ContextMessage } from "../domain/context.js";
import {
	parseBlockContext,
	parseBlockDisplay,
} from "../domain/declarative-renderers.js";
import { LLM_MODEL_ROLE_NAMES, type LlmModelRole } from "../domain/llm.js";
import {
	type DeepToolDefinition,
	type ToolPhase,
	createDeepToolRegistry,
} from "../domain/tools.js";
import {
	type JsonObject,
	type JsonValue,
	assertJsonValue,
	assertPlainObject,
	isJsonObject,
	rejectUnknownKeys,
} from "../json.js";
import { type LedgerDiffInput, validateLedgerDiff } from "../ledger/schema.js";
import {
	CapabilityError,
	type CodePluginLedgerSink,
	type CodePluginModelHandler,
	errorText,
	isInside,
	readText,
} from "./code-plugin-worker-types.js";
import {
	type CodePluginPermission,
	type CodePluginPermissionKind,
	assertCodePluginRelativePath,
} from "./code-plugins.js";

const TOOL_KEYS = [
	"name",
	"description",
	"parameters",
	"permission",
	"progressLabel",
];

const BLOCK_TYPE_KEYS = ["name", "display", "context", "semantics"];

export interface CapabilityBrokerContext {
	readonly pluginName: string;
	readonly pluginRoot: string | null;
	readonly granted: readonly CodePluginPermission[];
	readonly fetchImpl: typeof fetch;
	readonly maxMessageBytes: number;
	readonly model?: CodePluginModelHandler;
	readonly ledger?: CodePluginLedgerSink;
}

function permissionOf(
	ctx: CapabilityBrokerContext,
	kind: CodePluginPermissionKind,
): CodePluginPermission | undefined {
	return ctx.granted.find((permission) => permission.kind === kind);
}

function resolvePluginPath(
	ctx: CapabilityBrokerContext,
	relative: string,
): string {
	const root = ctx.pluginRoot as string;
	const target = resolve(root, relative);
	if (!isInside(root, target)) {
		throw new CapabilityError(`文件路径不在插件目录内：${relative}`, "denied");
	}
	return target;
}

export async function brokerNetwork(
	ctx: CapabilityBrokerContext,
	request: Record<string, unknown>,
): Promise<JsonObject> {
	const url = readText(request.url, "network.url");
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new CapabilityError(`网络地址不合法：${url}`, "rejected");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new CapabilityError(
			`只允许 http 或 https：${parsed.protocol}`,
			"rejected",
		);
	}
	const permission = permissionOf(ctx, "network");
	if (
		permission === undefined ||
		permission.kind !== "network" ||
		!permission.hosts.some((host) => hostMatches(host, parsed))
	) {
		throw new CapabilityError(
			`插件 ${ctx.pluginName} 没有声明访问 ${parsed.host} 的网络权限`,
			"denied",
		);
	}
	const options = readNetworkOptions(request.options);
	const response = await ctx.fetchImpl(parsed, options);
	const body = await response.text();
	if (Buffer.byteLength(body, "utf8") > ctx.maxMessageBytes) {
		throw new CapabilityError(
			`网络响应超过 ${ctx.maxMessageBytes} 字节上限`,
			"rejected",
		);
	}
	const headers: JsonObject = {};
	for (const [key, value] of response.headers) headers[key] = value;
	return {
		status: response.status,
		ok: response.ok,
		headers,
		body,
	};
}

export async function brokerFiles(
	ctx: CapabilityBrokerContext,
	request: Record<string, unknown>,
): Promise<JsonObject> {
	const access = request.access;
	if (access !== "read" && access !== "write") {
		throw new CapabilityError("files.access 只能是 read 或 write", "rejected");
	}
	const relative = readPluginRelativePath(request.path);
	const permission = permissionOf(ctx, "files");
	if (permission === undefined || permission.kind !== "files") {
		throw new CapabilityError(
			`插件 ${ctx.pluginName} 没有声明文件权限`,
			"denied",
		);
	}
	if (!permission.paths.some((path) => pathAllows(path, relative))) {
		throw new CapabilityError(
			`插件 ${ctx.pluginName} 没有声明访问 ${relative} 的文件权限`,
			"denied",
		);
	}
	if (access === "write" && permission.access !== "read-write") {
		throw new CapabilityError(
			`插件 ${ctx.pluginName} 的文件权限只允许读取`,
			"denied",
		);
	}
	const target = resolvePluginPath(ctx, relative);
	if (access === "read") {
		const real = await realpath(target);
		if (!isInside(ctx.pluginRoot as string, real)) {
			throw new CapabilityError(`文件不在插件目录内：${relative}`, "denied");
		}
		const content = await readFile(real, "utf8");
		if (Buffer.byteLength(content, "utf8") > ctx.maxMessageBytes) {
			throw new CapabilityError(
				`文件内容超过 ${ctx.maxMessageBytes} 字节上限`,
				"rejected",
			);
		}
		return { content };
	}
	const content = request.content;
	if (typeof content !== "string") {
		throw new CapabilityError("files.content 必须是字符串", "rejected");
	}
	if (Buffer.byteLength(content, "utf8") > ctx.maxMessageBytes) {
		throw new CapabilityError(
			`写入内容超过 ${ctx.maxMessageBytes} 字节上限`,
			"rejected",
		);
	}
	await assertExistingPathInside(ctx.pluginRoot as string, target);
	const parent = await realpath(dirname(target));
	if (!isInside(ctx.pluginRoot as string, parent)) {
		throw new CapabilityError(`目录不在插件目录内：${relative}`, "denied");
	}
	await writeFile(target, content, "utf8");
	return { written: content.length };
}

export async function brokerModel(
	ctx: CapabilityBrokerContext,
	request: Record<string, unknown>,
): Promise<JsonValue> {
	const role = readText(request.role, "model.role");
	if (!(LLM_MODEL_ROLE_NAMES as readonly string[]).includes(role)) {
		throw new CapabilityError(
			`模型角色必须是 ${LLM_MODEL_ROLE_NAMES.join("、")} 之一：${role}`,
			"rejected",
		);
	}
	const permission = permissionOf(ctx, "model");
	if (
		permission === undefined ||
		permission.kind !== "model" ||
		!permission.roles.includes(role as LlmModelRole)
	) {
		throw new CapabilityError(
			`插件 ${ctx.pluginName} 没有声明调用 ${role} 模型的权限`,
			"denied",
		);
	}
	const messages = request.messages;
	assertJsonValue(messages, "model.messages");
	const options: JsonValue =
		request.options === undefined ? null : (request.options as JsonValue);
	assertJsonValue(options, "model.options");
	if (ctx.model === undefined) {
		throw new CapabilityError(
			`插件 ${ctx.pluginName} 声明了模型权限，但宿主没有配置模型调用处理器`,
			"failed",
		);
	}
	const value = await ctx.model({
		plugin: ctx.pluginName,
		role: role as LlmModelRole,
		messages: messages as readonly JsonValue[],
		options,
	});
	assertJsonValue(value, "model.result");
	return value as JsonValue;
}

export async function brokerLedgerWrite(
	ctx: CapabilityBrokerContext,
	request: Record<string, unknown>,
): Promise<JsonObject> {
	const raw = request.diffs;
	if (!Array.isArray(raw) || raw.length === 0) {
		throw new CapabilityError("ledger-write.diffs 必须是非空数组", "rejected");
	}
	const permission = permissionOf(ctx, "ledger-write");
	const diffs: LedgerDiffInput[] = [];
	for (let index = 0; index < raw.length; index += 1) {
		const value = raw[index];
		if (!isJsonObject(value)) {
			throw new CapabilityError(
				`ledger-write.diffs[${index}] 必须是对象`,
				"rejected",
			);
		}
		const path = value.path;
		if (!Array.isArray(path) || path.length === 0) {
			throw new CapabilityError(
				`ledger-write.diffs[${index}].path 必须是非空数组`,
				"rejected",
			);
		}
		const namespace = path[0];
		if (
			typeof namespace !== "string" ||
			permission === undefined ||
			permission.kind !== "ledger-write" ||
			!permission.namespaces.some((allowed) => allowed === namespace)
		) {
			throw new CapabilityError(
				`插件 ${ctx.pluginName} 没有声明写入 ${String(namespace)} 台账的权限`,
				"denied",
			);
		}
		const diff: LedgerDiffInput = {
			path: path as string[],
			op: value.op as LedgerDiffInput["op"],
			...(value.value === undefined ? {} : { value: value.value }),
			...(value.storyTime === undefined
				? {}
				: { storyTime: value.storyTime as LedgerDiffInput["storyTime"] }),
			...(value.confidence === undefined
				? {}
				: { confidence: value.confidence as number | null }),
			source: "settler",
		};
		try {
			validateLedgerDiff(diff);
		} catch (error) {
			throw new CapabilityError(
				`台账 diff 校验失败：${errorText(error)}`,
				"rejected",
			);
		}
		diffs.push(diff);
	}
	if (ctx.ledger === undefined) {
		throw new CapabilityError(
			`插件 ${ctx.pluginName} 声明了台账写入权限，但宿主没有配置待校验 diff 接收器`,
			"failed",
		);
	}
	await ctx.ledger(diffs, ctx.pluginName);
	return { accepted: diffs.length };
}

export function capabilityAction(
	capability: CodePluginPermissionKind,
	request: Record<string, unknown>,
): string {
	if (capability === "files") {
		return request.access === "write" ? "files.write" : "files.read";
	}
	return capability;
}

export function capabilityTarget(
	capability: CodePluginPermissionKind,
	request: Record<string, unknown>,
): string | null {
	switch (capability) {
		case "network":
			return typeof request.url === "string" ? request.url : null;
		case "files":
			return typeof request.path === "string"
				? `${String(request.access ?? "read")}:${request.path}`
				: null;
		case "model":
			return typeof request.role === "string" ? request.role : null;
		case "ledger-write": {
			if (!Array.isArray(request.diffs)) return null;
			const namespaces = new Set<string>();
			for (const diff of request.diffs) {
				if (!isJsonObject(diff) || !Array.isArray(diff.path)) continue;
				if (typeof diff.path[0] === "string") {
					namespaces.add(diff.path[0]);
				}
			}
			return [...namespaces].join(",");
		}
	}
}

function readNetworkOptions(value: unknown): RequestInit {
	if (value === undefined || value === null) return {};
	if (!isJsonObject(value)) {
		throw new CapabilityError("network.options 必须是对象", "rejected");
	}
	const init: RequestInit = {};
	if (value.method !== undefined) {
		init.method = readText(value.method, "network.options.method");
	}
	if (value.body !== undefined) {
		if (typeof value.body !== "string") {
			throw new CapabilityError(
				"network.options.body 必须是字符串",
				"rejected",
			);
		}
		init.body = value.body;
	}
	if (value.headers !== undefined) {
		if (!isJsonObject(value.headers)) {
			throw new CapabilityError(
				"network.options.headers 必须是对象",
				"rejected",
			);
		}
		const headers: Record<string, string> = {};
		for (const [key, header] of Object.entries(value.headers)) {
			if (typeof header !== "string") {
				throw new CapabilityError(
					`network.options.headers.${key} 必须是字符串`,
					"rejected",
				);
			}
			headers[key] = header;
		}
		init.headers = headers;
	}
	return init;
}

/** 主机权限的匹配：无端口时匹配任意端口，`*.example.com` 匹配子域。 */
function hostMatches(permissionHost: string, url: URL): boolean {
	const { host, port } = splitHostPort(permissionHost);
	if (port !== null && port !== effectivePort(url)) return false;
	const actual = url.hostname.toLowerCase();
	if (host.startsWith("*.")) {
		const suffix = host.slice(2);
		return actual.endsWith(`.${suffix}`);
	}
	return actual === host;
}

function splitHostPort(value: string): {
	readonly host: string;
	readonly port: string | null;
} {
	const index = value.lastIndexOf(":");
	if (index < 0) return { host: value, port: null };
	return { host: value.slice(0, index), port: value.slice(index + 1) };
}

function effectivePort(url: URL): string {
	if (url.port !== "") return url.port;
	return url.protocol === "https:" ? "443" : "80";
}

/** 文件权限的路径匹配：目录前缀匹配，`"."` 表示整个插件目录。 */
function pathAllows(permissionPath: string, requested: string): boolean {
	if (permissionPath === ".") return true;
	return (
		requested === permissionPath || requested.startsWith(`${permissionPath}/`)
	);
}

export function parseSlotContent(
	value: unknown,
	plugin: string,
): ContextSlotContent {
	if (!isJsonObject(value)) {
		throw new Error(`插件 ${plugin} 的槽位返回值必须是对象`);
	}
	const messages = value.messages;
	if (!Array.isArray(messages)) {
		throw new Error(`插件 ${plugin} 的槽位返回值缺少 messages 数组`);
	}
	const parsedMessages: ContextMessage[] = messages.map((message, index) => {
		if (!isJsonObject(message)) {
			throw new Error(
				`插件 ${plugin} 的槽位返回值 messages[${index}] 必须是对象`,
			);
		}
		const role = message.role;
		if (role !== "system" && role !== "user" && role !== "assistant") {
			throw new Error(
				`插件 ${plugin} 的槽位返回值 messages[${index}].role 不合法`,
			);
		}
		if (typeof message.content !== "string" || message.content.length === 0) {
			throw new Error(
				`插件 ${plugin} 的槽位返回值 messages[${index}].content 必须是非空字符串`,
			);
		}
		return { role, content: message.content };
	});
	const source = value.source;
	if (typeof source !== "string" || source.trim().length === 0) {
		throw new Error(`插件 ${plugin} 的槽位返回值必须带 source`);
	}
	const suffix = value.suffix;
	if (suffix !== undefined && typeof suffix !== "string") {
		throw new Error(`插件 ${plugin} 的槽位返回值 suffix 必须是字符串`);
	}
	return {
		messages: parsedMessages,
		source,
		...(suffix === undefined ? {} : { suffix }),
	};
}

export function parseToolDefinition(
	value: unknown,
	phases: unknown,
): DeepToolDefinition & { readonly phases: readonly ToolPhase[] } {
	assertJsonValue(value, "tool.definition");
	const object = assertPlainObject(value, "tool.definition");
	rejectUnknownKeys(object, TOOL_KEYS, "tool.definition");
	const name = readText(object.name, "tool.definition.name");
	const description = readText(
		object.description,
		"tool.definition.description",
	);
	const parameters = assertPlainObject(
		object.parameters,
		"tool.definition.parameters",
	);
	const permission = object.permission;
	if (
		permission !== "read" &&
		permission !== "propose" &&
		permission !== "control" &&
		permission !== "side_effect"
	) {
		throw new Error(
			"tool.definition.permission 必须是 read、propose、control 或 side_effect",
		);
	}
	if (permission !== "read") {
		throw new Error(
			`工具 ${name} 由代码插件提供时必须是 read 权限；其余权限的执行路径需要内核另行接入`,
		);
	}
	const progressLabel = readText(
		object.progressLabel,
		"tool.definition.progressLabel",
	);
	if (!Array.isArray(phases) || phases.length === 0) {
		throw new Error("tool.phases 必须是非空数组");
	}
	const parsedPhases: ToolPhase[] = phases.map((phase, index) => {
		if (phase !== "fast" && phase !== "deep") {
			throw new Error(`tool.phases[${index}] 必须是 fast 或 deep`);
		}
		return phase;
	});
	const definition: DeepToolDefinition = {
		name,
		description,
		parameters,
		permission,
		progressLabel,
	};
	createDeepToolRegistry([definition]);
	return { ...definition, phases: parsedPhases };
}

export function parseBlockTypeDefinition(value: unknown): BlockTypeDefinition {
	assertJsonValue(value, "blockType.definition");
	const object = assertPlainObject(value, "blockType.definition");
	rejectUnknownKeys(object, BLOCK_TYPE_KEYS, "blockType.definition");
	const name = readText(object.name, "blockType.definition.name");
	const semantics = assertPlainObject(
		object.semantics,
		"blockType.definition.semantics",
	);
	if (semantics.kind !== "none") {
		throw new Error(
			"代码插件的块类型只能声明 semantics.kind 为 none；语义处理器必须同步执行",
		);
	}
	const display = object.display;
	const context = object.context;
	if (!isJsonObject(display) || !isJsonObject(context)) {
		throw new Error("blockType.definition 的 display 与 context 必须是对象");
	}
	return {
		name,
		display: parseBlockDisplay(display, "blockType.definition.display"),
		context: parseBlockContext(context, "blockType.definition.context"),
		semantics: { kind: "none" },
	};
}

async function assertExistingPathInside(
	root: string,
	target: string,
): Promise<void> {
	try {
		const real = await realpath(target);
		if (!isInside(root, real)) {
			throw new CapabilityError("目标是插件目录外的符号链接", "denied");
		}
	} catch (error) {
		if (error instanceof CapabilityError) throw error;
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

function readPluginRelativePath(value: unknown): string {
	try {
		return assertCodePluginRelativePath(value, "files.path");
	} catch (error) {
		throw new CapabilityError(errorText(error), "rejected");
	}
}
