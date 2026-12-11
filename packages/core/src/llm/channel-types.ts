import {
	CACHE_RETENTION_VALUES,
	type CacheRetention,
	DEFAULT_CACHE_RETENTION,
	LLM_MODEL_ROLE_NAMES,
	LLM_TOOL_TRANSPORTS,
	type LlmModelRole,
	type LlmToolTransport,
	assertCacheRetention,
	assertToolTransport,
	isCacheRetention,
	isToolTransport,
} from "../domain/llm.js";
import type { JsonObject } from "../json.js";
import {
	LLM_CHANNEL_APIS,
	type LlmChannelApi,
	isLlmChannelApi,
} from "./breakpoints.js";

export { LLM_CHANNEL_APIS, type LlmChannelApi, isLlmChannelApi };

export type LlmProbeSupport = "supported" | "unsupported" | "unknown";

export type LlmProbeStreaming = "streaming" | "buffered" | "unknown";

/** 渠道体检的结果，写在模型配置的 probe 字段里。 */
export interface LlmModelProbe {
	readonly probedAt: string;
	readonly channel: string;
	readonly modelId: string;
	readonly streaming: LlmProbeStreaming;
	readonly functionCalling: LlmProbeSupport;
	readonly thinking: LlmProbeSupport;
	readonly prefill: LlmProbeSupport;
	readonly usage: LlmProbeSupport;
	readonly cacheStats: LlmProbeSupport;
	/** 结构化输出优先使用的传输方式。 */
	readonly structuredOutput: "function-call" | "text-tags";
	readonly notes: readonly string[];
}

export interface LlmChannelConfig {
	readonly id: string;
	readonly api: LlmChannelApi;
	readonly baseUrl: string;
	readonly apiKey: string;
	/** 额外请求头；Authorization 仍由密钥解析逻辑管理。 */
	readonly headers?: Readonly<Record<string, string>>;
	/** 合并进上游请求体的 JSON 扩展字段。 */
	readonly extraBody?: JsonObject;
	readonly proxyUrl?: string;
	/** 多密钥按顺序轮询；兼容单 apiKeyEnv。 */
	readonly apiKeyEnvs?: readonly string[];
	readonly authMode?: "bearer" | "none";
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	readonly idleTimeoutMs?: number;
	readonly cacheRetention: CacheRetention;
	/** 检测回复异常截断或未闭合标签时自动续拼；默认关闭。 */
	readonly autoContinueOnTruncation?: boolean;
	/** Google Vertex AI 项目 ID（仅 `google-vertex` 渠道使用）。 */
	readonly vertexProject?: string;
	/** Google Vertex AI 区域，例如 `global`、`us-central1`（仅 `google-vertex` 渠道使用）。 */
	readonly vertexLocation?: string;
	/** Google Vertex AI 服务账号凭证 JSON 文件路径（仅 `google-vertex` 渠道使用）。 */
	readonly vertexCredentialsPath?: string;
}
/** 工具调用的传输方式：原生函数调用，或正文里的 `<tool>` 文本协议。 */
export {
	CACHE_RETENTION_VALUES,
	type CacheRetention,
	DEFAULT_CACHE_RETENTION,
	LLM_MODEL_ROLE_NAMES,
	LLM_TOOL_TRANSPORTS,
	type LlmModelRole,
	type LlmToolTransport,
	assertCacheRetention,
	assertToolTransport,
	isCacheRetention,
	isToolTransport,
};

/** 模型对工具调用传输的显式配置；没有配置时按体检结果选择默认值。 */
export interface LlmModelToolsConfig {
	readonly transport: LlmToolTransport;
}

export interface LlmModelConfig {
	readonly alias: string;
	readonly id: string;
	readonly contextWindow: number;
	readonly maxTokens: number;
	readonly reasoning: boolean;
	/** 停用的模型不能被选为故事模型或角色目标。 */
	readonly enabled: boolean;
	/** 渠道 id，按优先级从高到低。 */
	readonly channels: readonly string[];
	/** 显式配置的工具传输；没有配置时为 null，由体检结果决定。 */
	readonly tools: LlmModelToolsConfig | null;
	/** 上次渠道体检的结果；没有跑过时为 null。 */
	readonly probe: LlmModelProbe | null;
	/**
	 * 保底模型别名：后台岗位用这个模型时，所有渠道都失败后改用它（refactor/03）。
	 * 没有配置时为 null 或缺省。
	 */
	readonly fallback?: string | null;
}

/** 按岗位区分的模型角色。 */
export interface LlmChannelsConfig {
	readonly channels: ReadonlyMap<string, LlmChannelConfig>;
	readonly models: ReadonlyMap<string, LlmModelConfig>;
	/** 角色名到模型别名的映射；没有配置的角色走缺省回落。 */
	readonly roles: ReadonlyMap<LlmModelRole, string>;
	readonly embeddings: ReadonlyMap<string, EmbeddingProviderConfig>;
	/** 重排序渠道；没有配置时为 null。 */
	readonly reranker: RerankerProviderConfig | null;
}

export type EmbeddingApi = "openai-embeddings";

export interface EmbeddingProviderConfig {
	readonly id: string;
	readonly api: EmbeddingApi;
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly model: string;
	readonly dimensions: number;
	readonly batchSize: number;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
}

export type RerankerApi = "openai-rerank";

/** 重排序渠道；`enabled` 默认关闭，评测确认有提升后再打开。 */
export interface RerankerProviderConfig {
	readonly id: string;
	readonly api: RerankerApi;
	readonly enabled: boolean;
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly model: string;
	readonly batchSize: number;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	/** 单条文档最多发送的码点数；超过的部分丢掉。 */
	readonly maxDocumentChars: number;
}

/** 关闭思考时的默认输出上限（8,192）；高/低思考分别自适应 32K/16K。 */
export const DEFAULT_OUTPUT_MAX_TOKENS = 8_192;

/** 渠道配置里 apiKey 引用的环境变量名。 */
export interface ChannelsKeyRefs {
	readonly channels: ReadonlyMap<string, string | null>;
	readonly embeddings: ReadonlyMap<string, string | null>;
	readonly reranker: string | null;
}

/** PUT /api/channels 写入的一个渠道。 */
export interface ChannelYamlInput {
	readonly api: LlmChannelApi;
	readonly baseUrl: string;
	/** 环境变量名；空字符串表示不需要密钥。保存时写成 `${变量名}`。 */
	readonly apiKeyEnv: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly extraBody?: JsonObject;
	readonly proxyUrl?: string;
	readonly apiKeyEnvs?: readonly string[];
	readonly authMode?: "bearer" | "none";
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	readonly idleTimeoutMs?: number;
	readonly cacheRetention?: CacheRetention;
	readonly autoContinueOnTruncation?: boolean;
	readonly vertexProject?: string;
	readonly vertexLocation?: string;
	readonly vertexCredentialsPath?: string;
}

/** PUT /api/channels 写入的一个模型；`tools` 与 `probe` 保留原值。 */
export interface ModelYamlInput {
	readonly id: string;
	readonly contextWindow: number;
	readonly maxTokens: number;
	readonly reasoning: boolean;
	readonly enabled: boolean;
	/** 渠道 id，按优先级从高到低。 */
	readonly channels: readonly string[];
}

/** PUT /api/channels 写入的一个 embedding 提供方。 */
export interface EmbeddingYamlInput {
	readonly api: "openai-embeddings";
	readonly baseUrl: string;
	readonly apiKeyEnv: string;
	readonly model: string;
	readonly dimensions: number;
	readonly batchSize: number;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
}

/** PUT /api/channels 写入的一个重排序服务。 */
export interface RerankerYamlInput {
	readonly api: "openai-rerank";
	readonly enabled: boolean;
	readonly baseUrl: string;
	readonly apiKeyEnv: string;
	readonly model: string;
	readonly batchSize: number;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	readonly maxDocumentChars: number;
}

/** 渠道配置的整份替换；键是渠道 id、模型别名与 embedding id。 */
export interface ChannelsYamlUpdate {
	readonly channels: Readonly<Record<string, ChannelYamlInput>>;
	readonly models: Readonly<Record<string, ModelYamlInput>>;
	readonly embeddings: Readonly<Record<string, EmbeddingYamlInput>>;
	readonly reranker?: RerankerYamlInput | null;
	readonly roles: Readonly<Partial<Record<LlmModelRole, string>>>;
}
