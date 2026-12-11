import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
	CACHE_RETENTION_VALUES,
	type CacheRetention,
	DEFAULT_CACHE_RETENTION,
	LLM_MODEL_ROLE_NAMES,
	LLM_TOOL_TRANSPORTS,
	type LlmModelRole,
	isCacheRetention,
} from "../domain/llm.js";
import {
	interpolateEnvRefs as interpolate,
	parseApiKeyRef as parseApiKey,
} from "../env-ref.js";
import { isJsonObject } from "../json.js";
import {
	LLM_CHANNEL_APIS,
	type LlmChannelApi,
	isLlmChannelApi,
} from "./breakpoints.js";
import type {
	EmbeddingProviderConfig,
	LlmChannelConfig,
	LlmChannelsConfig,
	LlmModelConfig,
	LlmModelProbe,
	LlmModelToolsConfig,
	RerankerProviderConfig,
} from "./channel-types.js";

const DEFAULT_REQUESTS_PER_MINUTE = 30;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_RERANK_TIMEOUT_MS = 30_000;
const DEFAULT_RERANK_MAX_DOCUMENT_CHARS = 4_000;
const DEFAULT_CONTEXT_WINDOW = 131_072;
const DEFAULT_MAX_TOKENS = 8_192;

const PROBE_SUPPORT_VALUES = ["supported", "unsupported", "unknown"] as const;
const PROBE_STREAMING_VALUES = ["streaming", "buffered", "unknown"] as const;
const PROBE_STRUCTURED_OUTPUT_VALUES = ["function-call", "text-tags"] as const;

export function parseChannelsConfig(
	text: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
	label = "channels.yaml",
): LlmChannelsConfig {
	const root = parseYaml(text);
	if (!isJsonObject(root)) {
		throw new Error(`${label} 的顶层必须是对象`);
	}
	const rawChannels = requireObject(root.channels, `${label}.channels`);
	const rawModels = requireObject(root.models, `${label}.models`);
	const channels = new Map<string, LlmChannelConfig>();
	for (const [id, value] of Object.entries(rawChannels)) {
		channels.set(id, parseChannel(id, value, env, `${label}.channels.${id}`));
	}
	if (channels.size === 0) {
		throw new Error(`${label}.channels 不能为空`);
	}
	const models = new Map<string, LlmModelConfig>();
	for (const [alias, value] of Object.entries(rawModels)) {
		models.set(
			alias,
			parseModel(alias, value, channels, env, `${label}.models.${alias}`),
		);
	}
	if (models.size === 0) {
		throw new Error(`${label}.models 不能为空`);
	}
	for (const model of models.values()) {
		const fallback = model.fallback ?? null;
		if (fallback === null) continue;
		if (fallback === model.alias) {
			throw new Error(`${label}.models.${model.alias}.fallback 不能指向自己`);
		}
		if (!models.has(fallback)) {
			throw new Error(
				`${label}.models.${model.alias}.fallback 引用了不存在的模型 ${fallback}`,
			);
		}
	}
	const roles = parseRoles(root.roles, models, label);
	const rawEmbeddings =
		root.embeddings === undefined
			? {}
			: requireObject(root.embeddings, `${label}.embeddings`);
	const embeddings = new Map<string, EmbeddingProviderConfig>();
	for (const [alias, value] of Object.entries(rawEmbeddings)) {
		embeddings.set(
			alias,
			parseEmbedding(alias, value, env, `${label}.embeddings.${alias}`),
		);
	}
	const reranker =
		root.reranker === undefined
			? null
			: parseReranker(root.reranker, env, `${label}.reranker`);
	return { channels, models, roles, embeddings, reranker };
}

function parseRoles(
	value: unknown,
	models: ReadonlyMap<string, LlmModelConfig>,
	label: string,
): ReadonlyMap<LlmModelRole, string> {
	if (value === undefined) return new Map();
	const raw = requireObject(value, `${label}.roles`);
	const roles = new Map<LlmModelRole, string>();
	for (const [name, alias] of Object.entries(raw)) {
		if (!LLM_MODEL_ROLE_NAMES.includes(name as LlmModelRole)) {
			throw new Error(
				`${label}.roles.${name} 不是已知角色，只能是 ${LLM_MODEL_ROLE_NAMES.join("、")}`,
			);
		}
		const modelAlias = requireString(alias, `${label}.roles.${name}`);
		if (!models.has(modelAlias)) {
			throw new Error(
				`${label}.roles.${name} 引用了不存在的模型 ${modelAlias}`,
			);
		}
		roles.set(name as LlmModelRole, modelAlias);
	}
	return roles;
}

const DEFAULT_VERTEX_BASE_URL = "https://{location}-aiplatform.googleapis.com";

function optionalEnvString(
	value: unknown,
	env: Readonly<Record<string, string | undefined>>,
	label: string,
): string | undefined {
	if (value === undefined || value === null) return undefined;
	const raw = requireString(value, label).trim();
	if (raw.length === 0) return undefined;
	const resolved = interpolate(raw, env, label).trim();
	return resolved.length === 0 ? undefined : resolved;
}

function parseChannel(
	id: string,
	value: unknown,
	env: Readonly<Record<string, string | undefined>>,
	label: string,
): LlmChannelConfig {
	if (!isJsonObject(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	const api = parseApi(value.api, `${label}.api`);
	const rawBaseUrl =
		api === "google-vertex" &&
		(value.baseUrl === undefined ||
			(typeof value.baseUrl === "string" && value.baseUrl.trim().length === 0))
			? DEFAULT_VERTEX_BASE_URL
			: requireString(value.baseUrl, `${label}.baseUrl`);
	const baseUrl = interpolate(rawBaseUrl, env, `${label}.baseUrl`);
	if (baseUrl.trim().length === 0) {
		throw new Error(`${label}.baseUrl 不能为空`);
	}
	const rawApiKey =
		api === "google-vertex" && value.apiKey === undefined
			? ""
			: requireString(value.apiKey, `${label}.apiKey`);
	const apiKey = parseApiKey(rawApiKey, env, `${label}.apiKey`);
	const vertexProject = optionalEnvString(
		value.vertexProject,
		env,
		`${label}.vertexProject`,
	);
	const vertexLocation = optionalEnvString(
		value.vertexLocation,
		env,
		`${label}.vertexLocation`,
	);
	const rawVertexCredentialsPath = optionalEnvString(
		value.vertexCredentialsPath,
		env,
		`${label}.vertexCredentialsPath`,
	);
	const baseFileLabel = label.replace(/\.channels\.[^.]+$/, "");
	const vertexCredentialsPath =
		rawVertexCredentialsPath === undefined
			? undefined
			: !path.isAbsolute(rawVertexCredentialsPath) &&
					(/[\\/]/.test(baseFileLabel) || baseFileLabel.endsWith(".yaml"))
				? path.resolve(path.dirname(baseFileLabel), rawVertexCredentialsPath)
				: rawVertexCredentialsPath;
	return {
		id,
		api,
		baseUrl,
		apiKey,
		requestsPerMinute: optionalInt(
			value.requestsPerMinute,
			`${label}.requestsPerMinute`,
			DEFAULT_REQUESTS_PER_MINUTE,
			0,
		),
		maxRetries: optionalInt(
			value.maxRetries,
			`${label}.maxRetries`,
			DEFAULT_MAX_RETRIES,
			0,
		),
		retryBaseDelayMs: optionalInt(
			value.retryBaseDelayMs,
			`${label}.retryBaseDelayMs`,
			DEFAULT_RETRY_BASE_DELAY_MS,
			0,
		),
		timeoutMs: optionalInt(
			value.timeoutMs,
			`${label}.timeoutMs`,
			DEFAULT_TIMEOUT_MS,
			1,
		),
		...(value.idleTimeoutMs === undefined
			? {}
			: {
					idleTimeoutMs: requirePositiveInt(
						value.idleTimeoutMs,
						`${label}.idleTimeoutMs`,
					),
				}),
		cacheRetention: parseCacheRetention(
			value.cacheRetention,
			`${label}.cacheRetention`,
		),
		autoContinueOnTruncation:
			value.autoContinueOnTruncation === undefined
				? false
				: requireBoolean(
						value.autoContinueOnTruncation,
						`${label}.autoContinueOnTruncation`,
					),
		...(vertexProject === undefined ? {} : { vertexProject }),
		...(vertexLocation === undefined ? {} : { vertexLocation }),
		...(vertexCredentialsPath === undefined ? {} : { vertexCredentialsPath }),
	};
}

function parseCacheRetention(value: unknown, label: string): CacheRetention {
	if (value === undefined) return DEFAULT_CACHE_RETENTION;
	if (isCacheRetention(value)) return value;
	throw new Error(`${label} 只能是 ${CACHE_RETENTION_VALUES.join("、")}`);
}

function parseEmbedding(
	id: string,
	value: unknown,
	env: Readonly<Record<string, string | undefined>>,
	label: string,
): EmbeddingProviderConfig {
	if (!isJsonObject(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	const api = value.api === undefined ? "openai-embeddings" : value.api;
	if (api !== "openai-embeddings") {
		throw new Error(`${label}.api 只能是 openai-embeddings`);
	}
	const baseUrl = interpolate(
		requireString(value.baseUrl, `${label}.baseUrl`),
		env,
		`${label}.baseUrl`,
	);
	if (baseUrl.trim().length === 0) {
		throw new Error(`${label}.baseUrl 不能为空`);
	}
	const model = interpolate(
		requireString(value.model, `${label}.model`),
		env,
		`${label}.model`,
	);
	if (model.trim().length === 0) {
		throw new Error(`${label}.model 不能为空`);
	}
	return {
		id,
		api,
		baseUrl,
		apiKey: parseApiKey(
			requireString(value.apiKey, `${label}.apiKey`),
			env,
			`${label}.apiKey`,
		),
		model,
		dimensions: requirePositiveInt(value.dimensions, `${label}.dimensions`),
		batchSize: optionalInt(value.batchSize, `${label}.batchSize`, 32, 1),
		requestsPerMinute: optionalInt(
			value.requestsPerMinute,
			`${label}.requestsPerMinute`,
			DEFAULT_REQUESTS_PER_MINUTE,
			0,
		),
		maxRetries: optionalInt(
			value.maxRetries,
			`${label}.maxRetries`,
			DEFAULT_MAX_RETRIES,
			0,
		),
		retryBaseDelayMs: optionalInt(
			value.retryBaseDelayMs,
			`${label}.retryBaseDelayMs`,
			DEFAULT_RETRY_BASE_DELAY_MS,
			0,
		),
		timeoutMs: optionalInt(
			value.timeoutMs,
			`${label}.timeoutMs`,
			DEFAULT_TIMEOUT_MS,
			1,
		),
	};
}

function parseReranker(
	value: unknown,
	env: Readonly<Record<string, string | undefined>>,
	label: string,
): RerankerProviderConfig {
	if (!isJsonObject(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	const api = value.api === undefined ? "openai-rerank" : value.api;
	if (api !== "openai-rerank") {
		throw new Error(`${label}.api 只能是 openai-rerank`);
	}
	const baseUrl = interpolate(
		requireString(value.baseUrl, `${label}.baseUrl`),
		env,
		`${label}.baseUrl`,
	);
	if (baseUrl.trim().length === 0) {
		throw new Error(`${label}.baseUrl 不能为空`);
	}
	const model = interpolate(
		requireString(value.model, `${label}.model`),
		env,
		`${label}.model`,
	);
	if (model.trim().length === 0) {
		throw new Error(`${label}.model 不能为空`);
	}
	return {
		id: "reranker",
		api,
		enabled:
			value.enabled === undefined
				? false
				: requireBoolean(value.enabled, `${label}.enabled`),
		baseUrl,
		apiKey: parseApiKey(
			requireString(value.apiKey, `${label}.apiKey`),
			env,
			`${label}.apiKey`,
		),
		model,
		batchSize: optionalInt(value.batchSize, `${label}.batchSize`, 32, 1),
		requestsPerMinute: optionalInt(
			value.requestsPerMinute,
			`${label}.requestsPerMinute`,
			DEFAULT_REQUESTS_PER_MINUTE,
			0,
		),
		maxRetries: optionalInt(
			value.maxRetries,
			`${label}.maxRetries`,
			DEFAULT_MAX_RETRIES,
			0,
		),
		retryBaseDelayMs: optionalInt(
			value.retryBaseDelayMs,
			`${label}.retryBaseDelayMs`,
			DEFAULT_RETRY_BASE_DELAY_MS,
			0,
		),
		timeoutMs: optionalInt(
			value.timeoutMs,
			`${label}.timeoutMs`,
			DEFAULT_RERANK_TIMEOUT_MS,
			1,
		),
		maxDocumentChars: optionalInt(
			value.maxDocumentChars,
			`${label}.maxDocumentChars`,
			DEFAULT_RERANK_MAX_DOCUMENT_CHARS,
			1,
		),
	};
}

function parseModel(
	alias: string,
	value: unknown,
	channels: ReadonlyMap<string, LlmChannelConfig>,
	env: Readonly<Record<string, string | undefined>>,
	label: string,
): LlmModelConfig {
	if (!isJsonObject(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	const id = interpolate(
		requireString(value.id, `${label}.id`),
		env,
		`${label}.id`,
	);
	if (id.trim().length === 0) {
		throw new Error(`${label}.id 不能为空`);
	}
	const rawChannels = value.channels;
	if (!Array.isArray(rawChannels) || rawChannels.length === 0) {
		throw new Error(`${label}.channels 必须是非空数组`);
	}
	const selected: string[] = [];
	for (const item of rawChannels) {
		if (typeof item !== "string" || item.length === 0) {
			throw new Error(`${label}.channels 里只能写渠道 id`);
		}
		if (!channels.has(item)) {
			throw new Error(`${label}.channels 引用了不存在的渠道 ${item}`);
		}
		if (selected.includes(item)) {
			throw new Error(`${label}.channels 重复引用了渠道 ${item}`);
		}
		selected.push(item);
	}
	return {
		alias,
		id,
		contextWindow: optionalInt(
			value.contextWindow,
			`${label}.contextWindow`,
			DEFAULT_CONTEXT_WINDOW,
			1,
		),
		maxTokens: optionalInt(
			value.maxTokens,
			`${label}.maxTokens`,
			DEFAULT_MAX_TOKENS,
			1,
		),
		reasoning:
			value.reasoning === undefined
				? true
				: requireBoolean(value.reasoning, `${label}.reasoning`),
		enabled:
			value.enabled === undefined
				? true
				: requireBoolean(value.enabled, `${label}.enabled`),
		channels: selected,
		tools: parseModelTools(value.tools, `${label}.tools`),
		probe: parseProbe(value.probe, `${label}.probe`),
		fallback:
			value.fallback === undefined || value.fallback === null
				? null
				: requireString(value.fallback, `${label}.fallback`),
	};
}

function parseModelTools(
	value: unknown,
	label: string,
): LlmModelToolsConfig | null {
	if (value === undefined) return null;
	const raw = requireObject(value, label);
	if (raw.transport === undefined) {
		throw new Error(`${label}.transport 只能是 native、text`);
	}
	return {
		transport: requireEnum(
			raw.transport,
			`${label}.transport`,
			LLM_TOOL_TRANSPORTS,
		),
	};
}

function parseApi(value: unknown, label: string): LlmChannelApi {
	if (value === undefined) return "openai-completions";
	if (isLlmChannelApi(value)) return value;
	throw new Error(`${label} 只能是 ${LLM_CHANNEL_APIS.join("、")}`);
}

export function requireObject(
	value: unknown,
	label: string,
): Record<string, unknown> {
	if (!isJsonObject(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	return value;
}

function requireString(value: unknown, label: string): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	return value;
}

function requireBoolean(value: unknown, label: string): boolean {
	if (typeof value !== "boolean") {
		throw new Error(`${label} 必须是布尔值`);
	}
	return value;
}

function optionalInt(
	value: unknown,
	label: string,
	fallback: number,
	minimum: number,
): number {
	if (value === undefined) return fallback;
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < minimum
	) {
		throw new Error(`${label} 必须是不小于 ${minimum} 的整数`);
	}
	return value;
}

function requirePositiveInt(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw new Error(`${label} 必须是正整数`);
	}
	return value;
}

function requireEnum<T extends string>(
	value: unknown,
	label: string,
	allowed: readonly T[],
): T {
	if (typeof value !== "string" || !allowed.includes(value as T)) {
		throw new Error(`${label} 只能是 ${allowed.join("、")}`);
	}
	return value as T;
}

function parseProbe(value: unknown, label: string): LlmModelProbe | null {
	if (value === undefined) return null;
	if (!isJsonObject(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	const rawNotes = value.notes;
	if (!Array.isArray(rawNotes)) {
		throw new Error(`${label}.notes 必须是字符串数组`);
	}
	const notes: string[] = [];
	for (const note of rawNotes) {
		if (typeof note !== "string") {
			throw new Error(`${label}.notes 必须是字符串数组`);
		}
		notes.push(note);
	}
	return {
		probedAt: requireString(value.probedAt, `${label}.probedAt`),
		channel: requireString(value.channel, `${label}.channel`),
		modelId: requireString(value.modelId, `${label}.modelId`),
		streaming: requireEnum(
			value.streaming,
			`${label}.streaming`,
			PROBE_STREAMING_VALUES,
		),
		functionCalling: requireEnum(
			value.functionCalling,
			`${label}.functionCalling`,
			PROBE_SUPPORT_VALUES,
		),
		thinking: requireEnum(
			value.thinking,
			`${label}.thinking`,
			PROBE_SUPPORT_VALUES,
		),
		prefill: requireEnum(
			value.prefill,
			`${label}.prefill`,
			PROBE_SUPPORT_VALUES,
		),
		usage: requireEnum(value.usage, `${label}.usage`, PROBE_SUPPORT_VALUES),
		cacheStats: requireEnum(
			value.cacheStats,
			`${label}.cacheStats`,
			PROBE_SUPPORT_VALUES,
		),
		structuredOutput: requireEnum(
			value.structuredOutput,
			`${label}.structuredOutput`,
			PROBE_STRUCTURED_OUTPUT_VALUES,
		),
		notes,
	};
}
