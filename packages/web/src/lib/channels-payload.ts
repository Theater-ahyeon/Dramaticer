import type {
	ChannelUpdateInput,
	ChannelsUpdateRequest,
	ChannelsView,
	EmbeddingUpdateInput,
	ModelUpdateInput,
	RerankerUpdateInput,
} from "@dramaticer/protocol";

/** 单个渠道要改的字段；没写的字段保持视图里的原值。 */
export interface ChannelPatch {
	readonly requestsPerMinute?: number;
	readonly autoContinueOnTruncation?: boolean;
}

export interface ChannelsPayloadOptions {
	readonly channelPatches?: Readonly<Record<string, ChannelPatch>>;
	/** 省略时服务端保留原有重排序配置；null 删除。 */
	readonly reranker?: RerankerUpdateInput | null;
}

/**
 * 由当前视图拼出整份渠道更新：渠道、模型、嵌入与岗位都按原值回写，
 * 只覆盖 `channelPatches` 里点名的字段，因此局部保存不会打乱模型路由。
 */
export function channelsUpdateFromView(
	view: ChannelsView,
	options: ChannelsPayloadOptions = {},
): ChannelsUpdateRequest {
	const patches = options.channelPatches ?? {};
	const channels: Record<string, ChannelUpdateInput> = {};
	for (const channel of view.channels) {
		const patch = patches[channel.id];
		channels[channel.id] = {
			api: channel.api,
			baseUrl: channel.baseUrl,
			apiKeyEnv: channel.apiKeyEnv ?? "",
			requestsPerMinute: patch?.requestsPerMinute ?? channel.requestsPerMinute,
			maxRetries: channel.maxRetries,
			retryBaseDelayMs: channel.retryBaseDelayMs,
			timeoutMs: channel.timeoutMs,
			...(channel.idleTimeoutMs === undefined
				? {}
				: { idleTimeoutMs: channel.idleTimeoutMs }),
			cacheRetention: channel.cacheRetention,
			autoContinueOnTruncation:
				patch?.autoContinueOnTruncation ??
				channel.autoContinueOnTruncation === true,
			...(channel.vertexProject == null
				? {}
				: { vertexProject: channel.vertexProject }),
			...(channel.vertexLocation == null
				? {}
				: { vertexLocation: channel.vertexLocation }),
			...(channel.vertexCredentialsPath == null
				? {}
				: { vertexCredentialsPath: channel.vertexCredentialsPath }),
		};
	}
	const models: Record<string, ModelUpdateInput> = {};
	for (const model of view.models) {
		models[model.alias] = {
			id: model.id,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
			reasoning: model.reasoning,
			enabled: model.enabled,
			channels: model.channels,
		};
	}
	const embeddings: Record<string, EmbeddingUpdateInput> = {};
	for (const embedding of view.embeddings) {
		embeddings[embedding.id] = {
			api: embedding.api,
			baseUrl: embedding.baseUrl,
			apiKeyEnv: embedding.apiKeyEnv ?? "",
			model: embedding.model,
			dimensions: embedding.dimensions,
			batchSize: embedding.batchSize,
			requestsPerMinute: embedding.requestsPerMinute,
			maxRetries: embedding.maxRetries,
			retryBaseDelayMs: embedding.retryBaseDelayMs,
			timeoutMs: embedding.timeoutMs,
		};
	}
	return {
		channels,
		models,
		embeddings,
		...(options.reranker === undefined ? {} : { reranker: options.reranker }),
		roles: view.configuredRoles,
	};
}
