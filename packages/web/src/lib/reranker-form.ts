import type {
	ChannelsView,
	RerankerUpdateInput,
	RerankerView,
} from "@dramaticer/protocol";

export interface RerankerDraft {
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

export interface RerankerFieldError {
	readonly path: string;
	readonly message: string;
}

/** 没有配置时给出一份能直接保存的默认值（ADR-0084：默认关闭）。 */
export function buildRerankerDraft(view: RerankerView | null): RerankerDraft {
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

export function parseRerankerDraft(draft: RerankerDraft): {
	readonly update: RerankerUpdateInput;
	readonly errors: readonly RerankerFieldError[];
} {
	const errors: RerankerFieldError[] = [];
	const baseUrl = draft.baseUrl.trim();
	const model = draft.model.trim();
	const apiKeyEnv = draft.apiKeyEnv.trim();
	if (baseUrl.length === 0) {
		errors.push({ path: "baseUrl", message: "服务地址不能为空" });
	}
	if (model.length === 0) {
		errors.push({ path: "model", message: "模型 id 不能为空" });
	}
	if (apiKeyEnv.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) {
		errors.push({
			path: "apiKeyEnv",
			message: "这里只写环境变量名，不写密钥值",
		});
	}
	const number = (key: keyof RerankerDraft, minimum: number): number => {
		const text = String(draft[key]);
		const value = Number(text);
		if (
			!/^\d+$/.test(text.trim()) ||
			!Number.isSafeInteger(value) ||
			value < minimum
		) {
			errors.push({
				path: key,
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

/** 视图里没有重排序配置时，用它判断表单是否处于新建状态。 */
export function rerankerViewOf(view: ChannelsView): RerankerView | null {
	return view.reranker;
}
