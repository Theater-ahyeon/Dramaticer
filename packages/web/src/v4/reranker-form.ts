import type {
	ChannelsUpdateRequest,
	ChannelsView,
	RerankerUpdateInput,
	RerankerView,
} from "@dramaticer/protocol";
import type { FormFieldError } from "./settings-form";

export interface RerankerFormDraft {
	readonly enabled: boolean;
	readonly baseUrl: string;
	readonly apiKeyEnv: string;
	readonly model: string;
	readonly batchSize: string;
	readonly requestsPerMinute: string;
	readonly maxRetries: string;
	readonly retryBaseDelayMs: string;
	readonly timeoutMs: string;
	readonly maxDocumentChars: string;
}

export function buildRerankerDraft(
	view: RerankerView | null,
): RerankerFormDraft {
	return {
		enabled: view?.enabled ?? false,
		baseUrl: view?.baseUrl ?? "http://127.0.0.1:8000/v1",
		apiKeyEnv: view?.apiKeyEnv ?? "",
		model: view?.model ?? "BAAI/bge-reranker-v2-m3",
		batchSize: String(view?.batchSize ?? 32),
		requestsPerMinute: String(view?.requestsPerMinute ?? 30),
		maxRetries: String(view?.maxRetries ?? 2),
		retryBaseDelayMs: String(view?.retryBaseDelayMs ?? 1_000),
		timeoutMs: String(view?.timeoutMs ?? 30_000),
		maxDocumentChars: String(view?.maxDocumentChars ?? 4_000),
	};
}

export function parseRerankerDraft(draft: RerankerFormDraft): {
	readonly update: RerankerUpdateInput;
	readonly errors: readonly FormFieldError[];
} {
	const errors: FormFieldError[] = [];
	const baseUrl = draft.baseUrl.trim();
	const model = draft.model.trim();
	const apiKeyEnv = draft.apiKeyEnv.trim();
	if (baseUrl.length === 0) {
		errors.push({ path: "reranker.baseUrl", message: "服务地址不能为空" });
	}
	if (model.length === 0) {
		errors.push({ path: "reranker.model", message: "模型 id 不能为空" });
	}
	if (apiKeyEnv.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) {
		errors.push({
			path: "reranker.apiKeyEnv",
			message: "这里只写环境变量名，不写密钥值",
		});
	}
	type NumericKey =
		| "batchSize"
		| "requestsPerMinute"
		| "maxRetries"
		| "retryBaseDelayMs"
		| "timeoutMs"
		| "maxDocumentChars";
	const number = (key: NumericKey, minimum: number): number => {
		const text = draft[key];
		const value = Number(text);
		if (
			!/^\d+$/.test(text.trim()) ||
			!Number.isSafeInteger(value) ||
			value < minimum
		) {
			errors.push({
				path: `reranker.${key}`,
				message: `必须是不小于 ${minimum} 的整数`,
			});
			return minimum;
		}
		return value;
	};
	return {
		update: {
			api: "openai-rerank",
			enabled: draft.enabled,
			baseUrl,
			apiKeyEnv,
			model,
			batchSize: number("batchSize", 1),
			requestsPerMinute: number("requestsPerMinute", 0),
			maxRetries: number("maxRetries", 0),
			retryBaseDelayMs: number("retryBaseDelayMs", 0),
			timeoutMs: number("timeoutMs", 1),
			maxDocumentChars: number("maxDocumentChars", 1),
		},
		errors,
	};
}

/** 重排序保存复用整份渠道更新，模型与嵌入配置保持原值。 */
export function buildRerankerUpdate(
	view: ChannelsView,
	reranker: RerankerUpdateInput,
): ChannelsUpdateRequest {
	return {
		channels: Object.fromEntries(
			view.channels.map((channel) => [
				channel.id,
				{
					api: channel.api,
					baseUrl: channel.baseUrl,
					apiKeyEnv: channel.apiKeyEnv ?? "",
					requestsPerMinute: channel.requestsPerMinute,
					maxRetries: channel.maxRetries,
					retryBaseDelayMs: channel.retryBaseDelayMs,
					timeoutMs: channel.timeoutMs,
					...(channel.idleTimeoutMs === undefined
						? {}
						: { idleTimeoutMs: channel.idleTimeoutMs }),
					cacheRetention: channel.cacheRetention,
					autoContinueOnTruncation: channel.autoContinueOnTruncation === true,
					...(channel.vertexProject == null
						? {}
						: { vertexProject: channel.vertexProject }),
					...(channel.vertexLocation == null
						? {}
						: { vertexLocation: channel.vertexLocation }),
					...(channel.vertexCredentialsPath == null
						? {}
						: { vertexCredentialsPath: channel.vertexCredentialsPath }),
				},
			]),
		),
		models: Object.fromEntries(
			view.models.map((model) => [
				model.alias,
				{
					id: model.id,
					contextWindow: model.contextWindow,
					maxTokens: model.maxTokens,
					reasoning: model.reasoning,
					enabled: model.enabled,
					channels: model.channels,
				},
			]),
		),
		embeddings: Object.fromEntries(
			view.embeddings.map((embedding) => [
				embedding.id,
				{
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
				},
			]),
		),
		reranker,
		roles: view.configuredRoles,
	};
}
