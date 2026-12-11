import type { ChannelsUpdateRequest, ChannelsView } from "@dramaticer/protocol";

/** 基于现有渠道视图生成仅替换正文写作模型（writer 岗位）的保存请求，完整保留 Vertex 凭证与其他渠道配置。 */
export function buildWriterRoleUpdate(
	view: ChannelsView,
	nextWriterAlias: string,
): ChannelsUpdateRequest | null {
	const target = view.models.find(
		(model) => model.alias === nextWriterAlias && model.enabled,
	);
	if (target === undefined) return null;
	const channels: Record<string, ChannelsUpdateRequest["channels"][string]> =
		{};
	for (const channel of view.channels) {
		channels[channel.id] = {
			api: channel.api,
			baseUrl: channel.baseUrl,
			apiKeyEnv: channel.apiKeyEnv ?? "",
			requestsPerMinute: channel.requestsPerMinute,
			maxRetries: channel.maxRetries,
			retryBaseDelayMs: channel.retryBaseDelayMs,
			timeoutMs: channel.timeoutMs,
			cacheRetention: channel.cacheRetention ?? "short",
			...(channel.autoContinueOnTruncation
				? { autoContinueOnTruncation: true }
				: {}),
			...(channel.vertexProject
				? { vertexProject: channel.vertexProject }
				: {}),
			...(channel.vertexLocation
				? { vertexLocation: channel.vertexLocation }
				: {}),
			...(channel.vertexCredentialsPath
				? { vertexCredentialsPath: channel.vertexCredentialsPath }
				: {}),
		};
	}
	const models: Record<string, ChannelsUpdateRequest["models"][string]> = {};
	for (const model of view.models) {
		models[model.alias] = {
			id: model.id,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
			reasoning: model.reasoning,
			enabled: model.enabled,
			channels: [...model.channels],
		};
	}
	const embeddings: Record<
		string,
		ChannelsUpdateRequest["embeddings"][string]
	> = {};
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
		roles: {
			...view.configuredRoles,
			writer: nextWriterAlias,
		},
	};
}
