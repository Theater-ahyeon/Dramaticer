import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
	type JsonObject,
	type JsonValue,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type {
	McpApproveToolsResponse,
	McpCallToolRequest,
	McpCallToolResponse,
	McpDiscoverToolsResponse,
	McpPermissionManifestDto,
	McpRegisterServerRequest,
	McpServerRecordDto,
	McpServerTransportDto,
	McpToolCallTraceDto,
	McpToolContentItemDto,
	McpToolDefinitionDto,
} from "@dramaticer/protocol";
import {
	type McpPolicy,
	type McpServerTransportConfig,
	assertMcpServerConfigAllowed,
	createSafeMcpHttpFetch,
} from "./mcp-policy.js";
import type { SafeOutboundFetchOptions } from "./safe-outbound-fetch.js";

export const MCP_SERVERS_KV_KEY = "mcp_servers";
export const DEFAULT_MCP_TOOL_TIMEOUT_MS = 5_000;
const INIT_PARAMS: JsonObject = {
	protocolVersion: "2025-03-26",
	capabilities: {},
	clientInfo: { name: "dramaticer", version: "0.1.0" },
};

export type McpHttpFetchExtraOptions = Omit<
	SafeOutboundFetchOptions,
	"allowPrivateNetworks" | "allowedHosts"
>;

export class McpToolApprovalError extends Error {
	readonly code = "mcp_tool_not_approved";
	readonly statusCode = 403;
	constructor(readonly manifest: McpPermissionManifestDto) {
		super(`MCP 工具「${manifest.toolName}」未获显式授权，拒绝调用`);
		this.name = "McpToolApprovalError";
	}
}

export class McpToolTimeoutError extends Error {
	readonly code = "mcp_tool_timeout";
	readonly statusCode = 504;
	constructor(readonly trace: McpToolCallTraceDto) {
		super(`MCP 工具「${trace.toolName}」超时（${trace.timeoutMs}ms）`);
		this.name = "McpToolTimeoutError";
	}
}

export class McpClientError extends Error {
	readonly code = "mcp_client_error";
	constructor(
		message: string,
		readonly statusCode = 502,
	) {
		super(message);
		this.name = "McpClientError";
	}
}

interface RpcEnvelope {
	readonly id?: string | number | null;
	readonly result?: unknown;
	readonly error?: { readonly code?: number; readonly message?: string };
}

function clampTimeout(raw: number | undefined): number {
	if (raw === undefined) return DEFAULT_MCP_TOOL_TIMEOUT_MS;
	if (!Number.isFinite(raw) || raw < 50)
		throw new McpClientError("MCP 超时预算须在 50..60000ms", 400);
	return Math.min(60_000, Math.floor(raw));
}

function parseTools(raw: unknown): McpToolDefinitionDto[] {
	if (!Array.isArray(raw)) return [];
	const out: McpToolDefinitionDto[] = [];
	for (const it of raw) {
		if (!isJsonObject(it) || typeof it.name !== "string") continue;
		out.push({
			name: it.name,
			description: typeof it.description === "string" ? it.description : "",
			inputSchema: isJsonObject(it.inputSchema) ? it.inputSchema : {},
		});
	}
	return out;
}

function parseTransport(raw: unknown): McpServerTransportDto | null {
	if (!isJsonObject(raw)) return null;
	if (raw.transport === "stdio" && typeof raw.command === "string") {
		const command = raw.command.trim();
		if (!command) return null;
		const args = Array.isArray(raw.args)
			? raw.args.filter((x): x is string => typeof x === "string")
			: undefined;
		return args
			? { transport: "stdio", command, args }
			: { transport: "stdio", command };
	}
	if (raw.transport === "streamable-http" && typeof raw.url === "string") {
		const url = raw.url.trim();
		if (!url) return null;
		const headers: Record<string, string> = {};
		if (isJsonObject(raw.headers)) {
			for (const [k, v] of Object.entries(raw.headers)) {
				if (typeof v === "string") headers[k] = v;
			}
		}
		return Object.keys(headers).length > 0
			? { transport: "streamable-http", url, headers }
			: { transport: "streamable-http", url };
	}
	return null;
}

function toPolicyCfg(t: McpServerTransportDto): McpServerTransportConfig {
	if (t.transport === "streamable-http")
		return { transport: "streamable-http", url: t.url };
	return t.args
		? { transport: "stdio", command: t.command, args: t.args }
		: { transport: "stdio", command: t.command };
}

function parseServer(v: unknown): McpServerRecordDto | null {
	if (
		!isJsonObject(v) ||
		typeof v.id !== "string" ||
		typeof v.name !== "string"
	)
		return null;
	const transport = parseTransport(v.transport);
	if (!transport) return null;
	const now = new Date().toISOString();
	return {
		id: v.id,
		name: v.name,
		transport,
		enabled: v.enabled !== false,
		timeoutMs:
			typeof v.timeoutMs === "number" && Number.isFinite(v.timeoutMs)
				? v.timeoutMs
				: DEFAULT_MCP_TOOL_TIMEOUT_MS,
		approvedTools: Array.isArray(v.approvedTools)
			? v.approvedTools.filter((t): t is string => typeof t === "string")
			: [],
		discoveredTools: parseTools(v.discoveredTools),
		lastDiscoveredAt:
			typeof v.lastDiscoveredAt === "string" ? v.lastDiscoveredAt : null,
		createdAt: typeof v.createdAt === "string" ? v.createdAt : now,
		updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : now,
	};
}

export function listRegisteredMcpServers(
	store: StoryStore,
): McpServerRecordDto[] {
	const raw = store.getAppValue(MCP_SERVERS_KV_KEY);
	return Array.isArray(raw)
		? raw.map(parseServer).filter((s): s is McpServerRecordDto => s !== null)
		: [];
}

function saveServers(
	store: StoryStore,
	servers: readonly McpServerRecordDto[],
): void {
	store.setAppValue(
		MCP_SERVERS_KV_KEY,
		JSON.parse(JSON.stringify(servers)) as JsonValue,
	);
}

export function getRegisteredMcpServer(
	store: StoryStore,
	id: string,
): McpServerRecordDto | null {
	return listRegisteredMcpServers(store).find((s) => s.id === id) ?? null;
}

export function deleteRegisteredMcpServer(
	store: StoryStore,
	id: string,
): boolean {
	const servers = listRegisteredMcpServers(store);
	const next = servers.filter((s) => s.id !== id);
	if (next.length === servers.length) return false;
	saveServers(store, next);
	return true;
}

export async function registerMcpServer(
	store: StoryStore,
	input: McpRegisterServerRequest,
	policy: McpPolicy,
	fetchOptions: McpHttpFetchExtraOptions = {},
): Promise<McpServerRecordDto> {
	const name = input.name.trim();
	if (!name) throw new McpClientError("MCP 服务器名称不能为空", 400);
	const transport = parseTransport(input.transport);
	if (!transport) throw new McpClientError("MCP transport 配置不合法", 400);
	const timeoutMs = clampTimeout(input.timeoutMs);
	await assertMcpServerConfigAllowed(
		toPolicyCfg(transport),
		policy,
		fetchOptions,
	);
	const now = new Date().toISOString();
	const servers = listRegisteredMcpServers(store);
	const id = input.id?.trim() || `mcp_${randomUUID()}`;
	const idx = servers.findIndex((s) => s.id === id);
	const prev = idx >= 0 ? servers[idx] : undefined;
	const keep =
		prev !== undefined &&
		JSON.stringify(prev.transport) === JSON.stringify(transport);
	const rec: McpServerRecordDto = {
		id,
		name,
		transport,
		enabled: input.enabled ?? prev?.enabled ?? true,
		timeoutMs,
		approvedTools: keep ? prev.approvedTools : [],
		discoveredTools: keep ? prev.discoveredTools : [],
		lastDiscoveredAt: keep ? prev.lastDiscoveredAt : null,
		createdAt: prev?.createdAt ?? now,
		updatedAt: now,
	};
	saveServers(
		store,
		idx >= 0 ? servers.map((s, i) => (i === idx ? rec : s)) : [...servers, rec],
	);
	return rec;
}

function requireServerEntry(store: StoryStore, id: string) {
	const servers = listRegisteredMcpServers(store);
	const idx = servers.findIndex((s) => s.id === id);
	const server = idx >= 0 ? servers[idx] : undefined;
	if (!server) throw new McpClientError(`MCP 服务器不存在：${id}`, 404);
	return { servers, idx, server };
}

export function approveMcpServerTools(
	store: StoryStore,
	id: string,
	tools: readonly string[],
	mode: "merge" | "replace" = "merge",
): McpApproveToolsResponse {
	const { servers, idx, server: prev } = requireServerEntry(store, id);
	const clean = tools.map((t) => t.trim()).filter(Boolean);
	const approvedTools = [
		...new Set(mode === "replace" ? clean : [...prev.approvedTools, ...clean]),
	].sort();
	const updated: McpServerRecordDto = {
		...prev,
		approvedTools,
		updatedAt: new Date().toISOString(),
	};
	saveServers(
		store,
		servers.map((s, i) => (i === idx ? updated : s)),
	);
	return { server: updated, approvedTools };
}

function parseSseRpc(body: string, expectedId: number): RpcEnvelope | null {
	let fallback: RpcEnvelope | null = null;
	for (const line of body.split(/\r?\n/)) {
		if (!line.startsWith("data:")) continue;
		const payload = line.slice(5).trim();
		if (payload.length === 0 || payload === "[DONE]") continue;
		try {
			const parsed: unknown = JSON.parse(payload);
			if (!isJsonObject(parsed)) continue;
			const env = parsed as RpcEnvelope;
			if (env.id === expectedId) return env;
			if (env.result !== undefined || env.error !== undefined) fallback = env;
		} catch {}
	}
	return fallback;
}

async function runHttpExchange(
	url: string,
	headers: Readonly<Record<string, string>> | undefined,
	method: string,
	params: Readonly<Record<string, unknown>>,
	timeoutMs: number,
	policy: McpPolicy,
	fetchOptions: McpHttpFetchExtraOptions,
): Promise<{ readonly initResult: unknown; readonly methodResult: unknown }> {
	const t0 = Date.now();
	let sessionId: string | null = null;
	const post = async (
		id: number,
		m: string,
		p: Readonly<Record<string, unknown>>,
	): Promise<unknown> => {
		const rem = Math.max(10, timeoutMs - (Date.now() - t0));
		const ctrl = new AbortController();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			ctrl.abort(new Error("MCP_TIMEOUT"));
		}, rem);
		timer.unref?.();
		try {
			const resp = await createSafeMcpHttpFetch(policy, {
				...fetchOptions,
				timeoutMs: rem,
			})(url, {
				method: "POST",
				headers: {
					...(headers ?? {}),
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					...(sessionId ? { "mcp-session-id": sessionId } : {}),
				},
				body: JSON.stringify({ jsonrpc: "2.0", id, method: m, params: p }),
				signal: ctrl.signal,
			});
			sessionId = resp.headers.get("mcp-session-id") ?? sessionId;
			const text = await resp.text();
			if (!resp.ok) throw new McpClientError(`MCP HTTP ${resp.status}`);
			const isSse = (resp.headers.get("content-type") ?? "").includes(
				"text/event-stream",
			);
			const parsed: unknown = isSse ? null : JSON.parse(text);
			const env = isSse
				? parseSseRpc(text, id)
				: isJsonObject(parsed)
					? (parsed as RpcEnvelope)
					: null;
			if (!env) throw new McpClientError("MCP HTTP 响应格式错误");
			if (env.error)
				throw new McpClientError(
					`MCP RPC 错误：${env.error.message ?? "未知"}`,
				);
			return env.result;
		} catch (error) {
			if (timedOut || ctrl.signal.aborted) throw new Error("MCP_TIMEOUT");
			throw error;
		} finally {
			clearTimeout(timer);
		}
	};
	const initResult = await post(1, "initialize", INIT_PARAMS);
	const methodResult = await post(2, method, params);
	return { initResult, methodResult };
}

async function runStdioRpc(
	command: string,
	args: readonly string[] | undefined,
	method: string,
	params: Readonly<Record<string, unknown>>,
	timeoutMs: number,
): Promise<{ readonly initResult: unknown; readonly methodResult: unknown }> {
	const requests = [
		{ id: 1, method: "initialize", params: INIT_PARAMS },
		{ id: 2, method, params },
	];
	return await new Promise((resolve, reject) => {
		const env: Record<string, string> = { PATH: process.env.PATH ?? "" };
		if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
		const child = spawn(command, [...(args ?? [])], {
			stdio: ["pipe", "pipe", "pipe"],
			env,
			windowsHide: true,
		});
		const results = new Map<number, unknown>();
		let settled = false;
		const finish = (err: Error | null): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			rl.close();
			try {
				child.kill("SIGKILL");
			} catch {}
			if (err) reject(err);
			else
				resolve({ initResult: results.get(1), methodResult: results.get(2) });
		};
		const timer = setTimeout(() => finish(new Error("MCP_TIMEOUT")), timeoutMs);
		timer.unref?.();
		const rl = createInterface({ input: child.stdout });
		rl.on("line", (line) => {
			try {
				const parsed: unknown = JSON.parse(line.trim());
				if (!isJsonObject(parsed)) return;
				const envMsg = parsed as RpcEnvelope;
				if (envMsg.id !== 1 && envMsg.id !== 2) return;
				if (envMsg.error)
					return finish(
						new McpClientError(
							`MCP stdio 错误：${envMsg.error.message ?? "未知"}`,
						),
					);
				results.set(envMsg.id, envMsg.result);
				if (results.size === 2) finish(null);
			} catch {}
		});
		child.on("error", (err) =>
			finish(new McpClientError(`stdio 失败：${err.message}`)),
		);
		child.on("exit", (code) => {
			if (!settled && results.size < 2)
				finish(new McpClientError(`stdio 提前退出(${code ?? -1})`));
		});
		for (const req of requests)
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...req })}\n`);
		child.stdin.end();
	});
}

async function execMcp(
	server: McpServerRecordDto,
	method: string,
	params: Readonly<Record<string, unknown>>,
	timeoutMs: number,
	policy: McpPolicy,
	fetchOptions: McpHttpFetchExtraOptions,
) {
	await assertMcpServerConfigAllowed(
		toPolicyCfg(server.transport),
		policy,
		fetchOptions,
	);
	return server.transport.transport === "streamable-http"
		? runHttpExchange(
				server.transport.url,
				server.transport.headers,
				method,
				params,
				timeoutMs,
				policy,
				fetchOptions,
			)
		: runStdioRpc(
				server.transport.command,
				server.transport.args,
				method,
				params,
				timeoutMs,
			);
}

export async function discoverMcpServerTools(
	store: StoryStore,
	id: string,
	policy: McpPolicy,
	fetchOptions: McpHttpFetchExtraOptions = {},
): Promise<McpDiscoverToolsResponse> {
	const { servers, idx, server } = requireServerEntry(store, id);
	const { initResult, methodResult } = await execMcp(
		server,
		"tools/list",
		{},
		server.timeoutMs,
		policy,
		fetchOptions,
	);
	const tools = isJsonObject(methodResult)
		? parseTools(methodResult.tools)
		: [];
	const now = new Date().toISOString();
	const updated: McpServerRecordDto = {
		...server,
		discoveredTools: tools,
		lastDiscoveredAt: now,
		updatedAt: now,
	};
	saveServers(
		store,
		servers.map((s, i) => (i === idx ? updated : s)),
	);
	const sInfo =
		isJsonObject(initResult) && isJsonObject(initResult.serverInfo)
			? initResult.serverInfo
			: null;
	const serverInfo = sInfo
		? {
				...(typeof sInfo.name === "string" ? { name: sInfo.name } : {}),
				...(typeof sInfo.version === "string"
					? { version: sInfo.version }
					: {}),
			}
		: undefined;
	return { server: updated, tools, ...(serverInfo ? { serverInfo } : {}) };
}

export async function callMcpServerTool(
	store: StoryStore,
	id: string,
	request: McpCallToolRequest,
	policy: McpPolicy,
	options: {
		readonly fetchOptions?: McpHttpFetchExtraOptions;
		readonly onTrace?: (trace: McpToolCallTraceDto) => void;
	} = {},
): Promise<McpCallToolResponse> {
	const { server } = requireServerEntry(store, id);
	if (!server.enabled)
		throw new McpClientError(`MCP 服务器已停用：${server.name}`, 400);
	const toolName = request.toolName.trim();
	if (!toolName) throw new McpClientError("缺少 MCP 工具名 toolName", 400);
	if (!server.approvedTools.includes(toolName)) {
		const found = server.discoveredTools.find((t) => t.name === toolName);
		throw new McpToolApprovalError({
			serverId: server.id,
			serverName: server.name,
			toolName,
			description: found?.description ?? "",
			approvedTools: server.approvedTools,
			requiredPermission: `mcp.tool.call:${server.id}:${toolName}`,
		});
	}
	const timeoutMs = clampTimeout(request.timeoutMs ?? server.timeoutMs);
	const t0 = Date.now();
	const mkTrace = (
		ok: boolean,
		timedOut: boolean,
		error?: string,
	): McpToolCallTraceDto => ({
		serverId: server.id,
		toolName,
		transport: server.transport.transport,
		durationMs: Math.max(0, Date.now() - t0),
		timeoutMs,
		timedOut,
		ok,
		...(error ? { error } : {}),
	});
	try {
		const { methodResult: r } = await execMcp(
			server,
			"tools/call",
			{ name: toolName, arguments: request.arguments ?? {} },
			timeoutMs,
			policy,
			options.fetchOptions ?? {},
		);
		const isObj = isJsonObject(r);
		const isError = isObj && r.isError === true;
		const content: McpToolContentItemDto[] = !isObj
			? [{ type: "text", text: String(r ?? "") }]
			: Array.isArray(r.content)
				? r.content.flatMap((it) =>
						isJsonObject(it) && typeof it.type === "string"
							? [
									{
										type: it.type,
										...(typeof it.text === "string" ? { text: it.text } : {}),
										...(typeof it.data === "string" ? { data: it.data } : {}),
										...(typeof it.mimeType === "string"
											? { mimeType: it.mimeType }
											: {}),
									},
								]
							: [],
					)
				: [];
		const trace = mkTrace(!isError, false);
		options.onTrace?.(trace);
		return {
			serverId: server.id,
			toolName,
			isError,
			content,
			...(isObj && r.structuredContent !== undefined
				? { structuredContent: r.structuredContent }
				: {}),
			trace,
		};
	} catch (error) {
		const timedOut = error instanceof Error && error.message === "MCP_TIMEOUT";
		const msg = timedOut
			? `工具调用超过 I17 超时预算（${timeoutMs}ms）`
			: error instanceof Error
				? error.message
				: String(error);
		const trace = mkTrace(false, timedOut, msg);
		options.onTrace?.(trace);
		if (timedOut) throw new McpToolTimeoutError(trace);
		throw error;
	}
}
