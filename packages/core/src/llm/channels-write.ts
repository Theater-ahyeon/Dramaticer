import { readFile, writeFile } from "node:fs/promises";
import { parseDocument, parse as parseYaml } from "yaml";
import { DEFAULT_CACHE_RETENTION } from "../domain/llm.js";
import { isJsonObject } from "../json.js";
import type {
	ChannelsKeyRefs,
	ChannelsYamlUpdate,
	LlmModelProbe,
} from "./channel-types.js";
import { requireObject } from "./channels-parse.js";

/**
 * 把体检结果写回模型的 probe 字段。
 *
 * 用 YAML Document 修改，保留文件里的注释与 `${VAR}` 引用原文。
 */
export async function writeModelProbe(
	filePath: string,
	alias: string,
	probe: LlmModelProbe,
): Promise<void> {
	const text = await readFile(filePath, "utf8");
	await writeFile(
		filePath,
		setModelProbeInText(text, alias, probe, filePath),
		"utf8",
	);
}

/** 在 YAML 文本里写入体检结果；文件读写留给调用方。 */
export function setModelProbeInText(
	text: string,
	alias: string,
	probe: LlmModelProbe,
	label = "channels.yaml",
): string {
	const document = parseDocument(text);
	if (document.errors.length > 0) {
		throw new Error(`${label} 不是合法的 YAML：${document.errors[0].message}`);
	}
	if (!document.hasIn(["models", alias])) {
		throw new Error(`渠道配置里没有模型 ${alias}`);
	}
	document.setIn(["models", alias, "probe"], {
		probedAt: probe.probedAt,
		channel: probe.channel,
		modelId: probe.modelId,
		streaming: probe.streaming,
		functionCalling: probe.functionCalling,
		thinking: probe.thinking,
		prefill: probe.prefill,
		usage: probe.usage,
		cacheStats: probe.cacheStats,
		structuredOutput: probe.structuredOutput,
		notes: [...probe.notes],
	});
	return document.toString();
}

/**
 * 读出 `apiKey` 里 `${VAR}` 引用的变量名。
 *
 * 只有解析成功的配置才会走到这里；返回 null 表示没有写引用（空密钥）。
 */
export function readChannelsKeyRefs(
	text: string,
	label = "channels.yaml",
): ChannelsKeyRefs {
	const root = parseYaml(text);
	if (!isJsonObject(root)) {
		throw new Error(`${label} 的顶层必须是对象`);
	}
	const channels = new Map<string, string | null>();
	if (root.channels !== undefined) {
		const raw = requireObject(root.channels, `${label}.channels`);
		for (const [id, value] of Object.entries(raw)) {
			channels.set(id, keyRefOf(value, `${label}.channels.${id}`));
		}
	}
	const embeddings = new Map<string, string | null>();
	if (root.embeddings !== undefined) {
		const raw = requireObject(root.embeddings, `${label}.embeddings`);
		for (const [id, value] of Object.entries(raw)) {
			embeddings.set(id, keyRefOf(value, `${label}.embeddings.${id}`));
		}
	}
	const reranker =
		root.reranker === undefined
			? null
			: keyRefOf(root.reranker, `${label}.reranker`);
	return { channels, embeddings, reranker };
}

/** 读取 channels.yaml 里各渠道原始 `vertexCredentialsPath`（保留相对路径以便界面回显）。 */
export function readRawVertexCredentialPaths(
	text: string,
	label = "channels.yaml",
): ReadonlyMap<string, string> {
	const out = new Map<string, string>();
	const root = parseYaml(text);
	if (!isJsonObject(root) || root.channels === undefined) return out;
	const raw = requireObject(root.channels, `${label}.channels`);
	for (const [id, value] of Object.entries(raw)) {
		if (!isJsonObject(value)) continue;
		const p = value.vertexCredentialsPath;
		if (typeof p === "string" && p.trim().length > 0) {
			out.set(id, p.trim());
		}
	}
	return out;
}

function keyRefOf(value: unknown, label: string): string | null {
	if (!isJsonObject(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	const key = value.apiKey;
	if (key === undefined) return null;
	if (typeof key !== "string") {
		throw new Error(`${label}.apiKey 必须是字符串`);
	}
	const trimmed = key.trim();
	if (trimmed.length === 0) return null;
	const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed);
	return match === null ? null : (match[1] as string);
}

/**
 * 按更新内容改写渠道配置文本。
 *
 * 只改请求里出现的字段：模型的 `tools` 与 `probe`、其它未知字段、
 * 以及未触及行的注释都保留。校验与写文件由调用方负责。
 */
export function applyChannelsUpdate(
	text: string,
	update: ChannelsYamlUpdate,
	label = "channels.yaml",
): string {
	const document = parseDocument(text);
	if (document.errors.length > 0) {
		throw new Error(`${label} 不是合法的 YAML：${document.errors[0].message}`);
	}
	const root = document.toJS();
	for (const id of yamlSectionKeys(root, "channels", label)) {
		if (!(id in update.channels)) document.deleteIn(["channels", id]);
	}
	for (const [id, input] of Object.entries(update.channels)) {
		document.setIn(["channels", id, "api"], input.api);
		document.setIn(["channels", id, "baseUrl"], input.baseUrl);
		document.setIn(["channels", id, "apiKey"], apiKeyRef(input.apiKeyEnv));
		document.setIn(
			["channels", id, "requestsPerMinute"],
			input.requestsPerMinute,
		);
		document.setIn(["channels", id, "maxRetries"], input.maxRetries);
		document.setIn(
			["channels", id, "retryBaseDelayMs"],
			input.retryBaseDelayMs,
		);
		document.setIn(["channels", id, "timeoutMs"], input.timeoutMs);
		if (input.idleTimeoutMs === undefined) {
			document.deleteIn(["channels", id, "idleTimeoutMs"]);
		} else {
			document.setIn(["channels", id, "idleTimeoutMs"], input.idleTimeoutMs);
		}
		if (
			input.cacheRetention === undefined ||
			input.cacheRetention === DEFAULT_CACHE_RETENTION
		) {
			document.deleteIn(["channels", id, "cacheRetention"]);
		} else {
			document.setIn(["channels", id, "cacheRetention"], input.cacheRetention);
		}
		if (input.autoContinueOnTruncation === true) {
			document.setIn(["channels", id, "autoContinueOnTruncation"], true);
		} else {
			document.deleteIn(["channels", id, "autoContinueOnTruncation"]);
		}
		setOrDeleteOptionalText(
			document,
			["channels", id, "vertexProject"],
			input.api === "google-vertex" ? input.vertexProject : undefined,
		);
		setOrDeleteOptionalText(
			document,
			["channels", id, "vertexLocation"],
			input.api === "google-vertex" ? input.vertexLocation : undefined,
		);
		setOrDeleteOptionalText(
			document,
			["channels", id, "vertexCredentialsPath"],
			input.api === "google-vertex" ? input.vertexCredentialsPath : undefined,
		);
	}
	for (const alias of yamlSectionKeys(root, "models", label)) {
		if (!(alias in update.models)) document.deleteIn(["models", alias]);
	}
	for (const [alias, input] of Object.entries(update.models)) {
		document.setIn(["models", alias, "id"], input.id);
		document.setIn(["models", alias, "contextWindow"], input.contextWindow);
		document.setIn(["models", alias, "maxTokens"], input.maxTokens);
		document.setIn(["models", alias, "reasoning"], input.reasoning);
		document.setIn(["models", alias, "channels"], [...input.channels]);
		if (input.enabled) {
			document.deleteIn(["models", alias, "enabled"]);
		} else {
			document.setIn(["models", alias, "enabled"], false);
		}
	}
	for (const id of yamlSectionKeys(root, "embeddings", label)) {
		if (!(id in update.embeddings)) document.deleteIn(["embeddings", id]);
	}
	for (const [id, input] of Object.entries(update.embeddings)) {
		document.setIn(["embeddings", id, "api"], input.api);
		document.setIn(["embeddings", id, "baseUrl"], input.baseUrl);
		document.setIn(["embeddings", id, "apiKey"], apiKeyRef(input.apiKeyEnv));
		document.setIn(["embeddings", id, "model"], input.model);
		document.setIn(["embeddings", id, "dimensions"], input.dimensions);
		document.setIn(["embeddings", id, "batchSize"], input.batchSize);
		document.setIn(
			["embeddings", id, "requestsPerMinute"],
			input.requestsPerMinute,
		);
		document.setIn(["embeddings", id, "maxRetries"], input.maxRetries);
		document.setIn(
			["embeddings", id, "retryBaseDelayMs"],
			input.retryBaseDelayMs,
		);
		document.setIn(["embeddings", id, "timeoutMs"], input.timeoutMs);
	}
	if (update.reranker === null) {
		document.deleteIn(["reranker"]);
	} else if (update.reranker !== undefined) {
		const input = update.reranker;
		document.setIn(["reranker"], {
			api: input.api,
			enabled: input.enabled,
			baseUrl: input.baseUrl,
			apiKey: apiKeyRef(input.apiKeyEnv),
			model: input.model,
			batchSize: input.batchSize,
			requestsPerMinute: input.requestsPerMinute,
			maxRetries: input.maxRetries,
			retryBaseDelayMs: input.retryBaseDelayMs,
			timeoutMs: input.timeoutMs,
			maxDocumentChars: input.maxDocumentChars,
		});
	}
	for (const name of yamlSectionKeys(root, "roles", label)) {
		if (!(name in update.roles)) document.deleteIn(["roles", name]);
	}
	for (const [name, alias] of Object.entries(update.roles)) {
		document.setIn(["roles", name], alias);
	}
	return document.toString();
}

function yamlSectionKeys(
	root: unknown,
	section: string,
	label: string,
): string[] {
	if (!isJsonObject(root)) {
		throw new Error(`${label} 的顶层必须是对象`);
	}
	const value = root[section];
	if (value === undefined) return [];
	return Object.keys(requireObject(value, `${label}.${section}`));
}

function setOrDeleteOptionalText(
	document: ReturnType<typeof parseDocument>,
	path: readonly string[],
	value: string | undefined,
): void {
	const trimmed = value?.trim() ?? "";
	if (trimmed.length > 0) {
		document.setIn(path, trimmed);
	} else {
		document.deleteIn(path);
	}
}

function apiKeyRef(envName: string): string {
	return envName.length === 0 ? "" : `\${${envName}}`;
}
