import type {
	CacheRetention,
	JsonObject,
	LlmChannelApi,
	LlmModelProbe,
	LlmModelRole,
} from "@dramaticer/core";

/** 渠道的脱敏视图；密钥值永远不出现在这里。 */
export interface ChannelView {
	readonly id: string;
	readonly api: LlmChannelApi;
	readonly baseUrl: string;
	/** 密钥引用的环境变量名，例如 `DRAMATICER_MAIN_API_KEY`；没有引用时为 null。 */
	readonly apiKeyEnv: string | null;
	/** 该环境变量当前是否已设置。 */
	readonly apiKeySet: boolean;
	/** 多个密钥引用的环境变量名及其设置状态；只读视图不包含密钥值。 */
	readonly apiKeyEnvs?: Readonly<Record<string, boolean>>;
	readonly headers?: Readonly<Record<string, string>>;
	readonly extraBody?: JsonObject;
	readonly proxyUrl?: string | null;
	readonly authMode?: "bearer" | "none";
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	/** 流式响应空闲超时；未设置时沿用 timeoutMs。 */
	readonly idleTimeoutMs?: number;
	readonly cacheRetention: CacheRetention;
	/** 检测回复异常截断或未闭合标签时自动续拼；缺省为 false。 */
	readonly autoContinueOnTruncation?: boolean;
	/** Google Vertex AI 项目 ID（仅 `google-vertex` 渠道）。 */
	readonly vertexProject?: string | null;
	/** Google Vertex AI 区域（仅 `google-vertex` 渠道，例如 `global` / `us-central1`）。 */
	readonly vertexLocation?: string | null;
	/** Google Vertex AI 服务账号 JSON 路径（相对路径或本地绝对路径）。 */
	readonly vertexCredentialsPath?: string | null;
	/** 当前配置的 Vertex 凭证文件是否实际存在可读。 */
	readonly vertexCredentialsSet?: boolean;
	/** 从服务账号 JSON 提取的脱敏邮箱，仅用于界面展示，不含私钥。 */
	readonly vertexCredentialsEmail?: string | null;
}

export interface ModelView {
	readonly alias: string;
	readonly id: string;
	readonly contextWindow: number;
	readonly maxTokens: number;
	readonly reasoning: boolean;
	/** 停用的模型不能被选为故事模型或角色目标。 */
	readonly enabled: boolean;
	/** 渠道 id，按优先级从高到低。 */
	readonly channels: readonly string[];
	readonly probe: LlmModelProbe | null;
	/** 保底模型别名：后台岗位主模型所有渠道失败后改用它；没有配置时为 null。 */
	readonly fallback: string | null;
}

export interface EmbeddingView {
	readonly id: string;
	readonly api: "openai-embeddings";
	readonly baseUrl: string;
	readonly apiKeyEnv: string | null;
	readonly apiKeySet: boolean;
	readonly model: string;
	readonly dimensions: number;
	readonly batchSize: number;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
}

export interface RerankerView {
	readonly id: "reranker";
	readonly api: "openai-rerank";
	readonly enabled: boolean;
	readonly baseUrl: string;
	readonly apiKeyEnv: string | null;
	readonly apiKeySet: boolean;
	readonly model: string;
	readonly batchSize: number;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	readonly maxDocumentChars: number;
}

export interface RerankerUpdateInput {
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

export interface ChannelsView {
	readonly channels: readonly ChannelView[];
	readonly models: readonly ModelView[];
	readonly embeddings: readonly EmbeddingView[];
	/** 重排序服务；没有配置时为 null，密钥值不会出现在视图里。 */
	readonly reranker: RerankerView | null;
	/** 四个岗位实际生效的模型别名；没有可用模型时为 null。 */
	readonly roles: Readonly<Record<LlmModelRole, string | null>>;
	/** 显式配置的岗位指向；没有列出的岗位按缺省回落。 */
	readonly configuredRoles: Readonly<Partial<Record<LlmModelRole, string>>>;
	/** 配置里值得提醒的地方（例如保底与主模型共用渠道）；不影响保存。 */
	readonly warnings: readonly string[];
}

export interface ChannelUpdateInput {
	readonly api: LlmChannelApi;
	readonly baseUrl: string;
	/** 必须写成环境变量名，服务端保存为 `${变量名}` 引用。 */
	readonly apiKeyEnv: string;
	readonly apiKeyEnvs?: readonly string[];
	readonly headers?: Readonly<Record<string, string>>;
	readonly extraBody?: JsonObject;
	readonly proxyUrl?: string;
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

export interface ModelUpdateInput {
	readonly id: string;
	readonly contextWindow: number;
	readonly maxTokens: number;
	readonly reasoning: boolean;
	readonly enabled: boolean;
	readonly channels: readonly string[];
}

export interface EmbeddingUpdateInput {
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

/** 整份渠道配置的替换请求；键是渠道 id、模型别名与 embedding id。 */
export interface ChannelsUpdateRequest {
	readonly channels: Readonly<Record<string, ChannelUpdateInput>>;
	readonly models: Readonly<Record<string, ModelUpdateInput>>;
	readonly embeddings: Readonly<Record<string, EmbeddingUpdateInput>>;
	/** null 删除重排序配置；省略时保留原配置。 */
	readonly reranker?: RerankerUpdateInput | null;
	/** 岗位到模型别名的映射；没写的岗位按缺省回落。 */
	readonly roles: Readonly<Partial<Record<LlmModelRole, string>>>;
}

/** 渠道体检请求；`channel` 缺省时用模型优先级最高的渠道。 */
export interface ChannelProbeRequest {
	/** 要体检的模型别名；和 `role` 二选一。 */
	readonly alias?: string;
	/** 按岗位体检：体检这个岗位当前生效的模型。 */
	readonly role?: LlmModelRole;
	readonly channel?: string;
}

export interface ChannelProbeResult {
	readonly alias: string;
	readonly channel: string;
	readonly probe: LlmModelProbe;
}

/** 测通已保存的重排序服务；不接收也不返回密钥值。 */
export interface RerankerProbeRequest {
	readonly target: "reranker";
}

export interface RerankerProbeResult {
	readonly target: "reranker";
	readonly model: string;
	readonly scores: readonly {
		readonly index: number;
		readonly score: number;
	}[];
}

export interface ChannelKeySavedView {
	readonly name: string;
	readonly set: boolean;
}

export interface ChannelModelsView {
	readonly models: readonly string[];
}

export interface VertexCredentialsUploadRequest {
	readonly channelId: string;
	readonly json: string;
}

export interface VertexCredentialsSavedView {
	readonly channelId: string;
	readonly credentialsPath: string;
	readonly projectId: string | null;
	readonly clientEmail: string | null;
	readonly set: true;
}
