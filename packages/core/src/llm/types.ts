import type {
	LlmJsonSchemaResponseFormat,
	LlmResponseFormat,
	LlmToolChoice,
} from "../domain/llm-structured.js";
import type {
	GenerationParams,
	LlmAssistantNative,
	LlmCacheBreakpoints,
	LlmCallOptions,
	LlmClient,
	LlmContinuation,
	LlmContinuationOptions,
	LlmMessage,
	LlmReasoningLevel,
	LlmRequest,
	LlmResult,
	LlmStopReason,
	LlmStream,
	LlmStreamEvent,
	LlmStreamingClient,
	LlmToolCall,
	LlmToolDefinition,
	LlmTruncationReason,
	LlmUsage,
} from "../domain/llm.js";

export type { LlmJsonSchemaResponseFormat, LlmResponseFormat, LlmToolChoice };

export {
	LLM_REASONING_LEVELS,
	NO_CONTINUATION,
	PROMPT_POST_PROCESSING_MODES,
	type GenerationParams,
	type PromptPostProcessingMode,
	type LlmAssistantNative,
	type LlmCacheBreakpoints,
	type LlmCallOptions,
	type LlmClient,
	type LlmContinuation,
	type LlmContinuationOptions,
	type LlmMessage,
	type LlmReasoningLevel,
	type LlmRequest,
	type LlmResult,
	type LlmRole,
	type LlmStopReason,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	type LlmToolCall,
	type LlmToolDefinition,
	type LlmTruncationReason,
	type LlmUsage,
	buildPromptCacheKey,
	isLlmReasoningLevel,
} from "../domain/llm.js";

/** 模型层的连接参数；具体模型的能力由 LlmModelInfo 描述。 */
export interface LlmChannelLimits {
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
}

export interface LlmModelInfo {
	readonly id: string;
	readonly contextWindow: number;
	readonly maxTokens: number;
	readonly reasoning: boolean;
}

export interface LlmProviderRequest
	extends Omit<GenerationParams, "temperature" | "seed"> {
	readonly droppedParams?: readonly string[];
	readonly model: LlmModelInfo;
	readonly messages: readonly LlmMessage[];
	readonly tools?: readonly LlmToolDefinition[];
	readonly temperature?: number;
	readonly maxTokens?: number;
	readonly seed?: number;
	readonly reasoning?: LlmReasoningLevel;
	readonly continuation?: LlmContinuation;
	readonly cacheBreakpoints?: LlmCacheBreakpoints | null;
	readonly promptCacheKey?: string | null;
	readonly responseFormat?: LlmResponseFormat;
	readonly toolChoice?: LlmToolChoice;
	readonly signal?: AbortSignal;
}

export interface LlmProviderResult {
	readonly text: string;
	readonly reasoning: string;
	readonly toolCalls: readonly LlmToolCall[];
	readonly finishReason: string | null;
	readonly stopReason: LlmStopReason;
	readonly model: string;
	readonly usage: LlmUsage;
	readonly raw: unknown;
	/** 渠道返回的完整内容片段；没有签名类字段时省略。 */
	readonly native?: LlmAssistantNative;
	readonly retryable: boolean;
	readonly status: number | null;
	readonly errorMessage: string | null;
	readonly retryAfterMs?: number | null;
	readonly continuation: LlmContinuation | null;
}

export interface LlmProviderStreamEvent {
	readonly type: "text_delta" | "thinking_delta";
	readonly delta: string;
}

/** 一个渠道适配器；路由只依赖这个接口，测试可以模拟失败的提供方。 */
export interface LlmChannel extends LlmChannelLimits {
	readonly id: string;
	readonly baseUrl: string;
	readonly apiKey: string;
	/** 开启后，在允许续写的正文请求中检测到句尾异常中断或未闭合标签时自动续拼。 */
	readonly autoContinueOnTruncation?: boolean;
	stream(request: LlmProviderRequest): LlmProviderStream;
}

export interface LlmProviderStream
	extends AsyncIterable<LlmProviderStreamEvent> {
	result(): Promise<LlmProviderResult>;
}

export class LlmProviderError extends Error {
	readonly status: number | null;
	readonly retryable: boolean;
	readonly retryAfterMs: number | null;

	constructor(
		message: string,
		options: {
			readonly status?: number | null;
			readonly retryable?: boolean;
			readonly retryAfterMs?: number | null;
			readonly cause?: unknown;
		} = {},
	) {
		super(message, { cause: options.cause });
		this.name = "LlmProviderError";
		this.status = options.status ?? null;
		this.retryable = options.retryable ?? false;
		this.retryAfterMs = options.retryAfterMs ?? null;
	}
}

export interface LlmChannelFailure {
	readonly channel: string;
	readonly error: unknown;
}

export class LlmAllChannelsFailedError extends Error {
	readonly model: string;
	readonly failures: readonly LlmChannelFailure[];
	readonly totalAttempts: number;

	constructor(
		model: string,
		failures: readonly LlmChannelFailure[],
		totalAttempts?: number,
	) {
		const detail = failures
			.map(
				(failure) =>
					`${failure.channel}：${
						failure.error instanceof Error
							? failure.error.message
							: String(failure.error)
					}`,
			)
			.join("；");
		super(`模型 ${model} 的所有渠道都失败了：${detail}`);
		this.name = "LlmAllChannelsFailedError";
		this.model = model;
		this.failures = failures;
		this.totalAttempts =
			totalAttempts !== undefined &&
			Number.isInteger(totalAttempts) &&
			totalAttempts >= 0
				? Math.max(failures.length, totalAttempts)
				: failures.length;
	}
}
