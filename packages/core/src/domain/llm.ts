import type { JsonObject } from "../json.js";

export const PROMPT_POST_PROCESSING_MODES = [
	"auto",
	"none",
	"merge_consecutive",
	"semi_strict",
	"strict",
	"single_user",
] as const;

export type PromptPostProcessingMode =
	(typeof PROMPT_POST_PROCESSING_MODES)[number];

export interface GenerationParams {
	readonly temperature?: number;
	readonly topP?: number;
	readonly topK?: number;
	readonly minP?: number;
	readonly topA?: number;
	readonly typicalP?: number;
	readonly frequencyPenalty?: number;
	readonly presencePenalty?: number;
	readonly repetitionPenalty?: number;
	readonly stopStrings?: readonly string[];
	readonly seed?: number;
	readonly logitBias?: Readonly<Record<string, number>>;
	readonly thinkingBudgetTokens?: number;
	readonly promptPostProcessing?: PromptPostProcessingMode;
	readonly assistantPrefill?: string;
}

export type LlmRole = "system" | "user" | "assistant";

/**
 * 渠道返回的完整内容片段，包含文本签名、思考签名与工具调用签名。
 * 多轮工具调用必须原样回放，否则部分渠道会拒绝请求。
 */
export interface LlmAssistantNative {
	readonly content: readonly JsonObject[];
}

export interface LlmToolCall {
	readonly id: string;
	readonly name: string;
	readonly arguments: JsonObject;
	/** 渠道原生字段（thoughtSignature、namespace、argumentsError 等）；没有时省略。 */
	readonly native?: JsonObject;
}

/** 一条发给模型的消息。 */
export type LlmMessage =
	| {
			readonly role: LlmRole;
			readonly content: string;
			readonly toolCalls?: readonly LlmToolCall[];
			readonly native?: LlmAssistantNative;
	  }
	| {
			readonly role: "tool";
			readonly content: string;
			readonly toolCallId: string;
			readonly toolName: string;
			readonly isError?: boolean;
	  };

export const LLM_REASONING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;

export type LlmReasoningLevel = (typeof LLM_REASONING_LEVELS)[number];

const REASONING_LEVELS: ReadonlySet<string> = new Set(LLM_REASONING_LEVELS);

export function isLlmReasoningLevel(
	value: unknown,
): value is LlmReasoningLevel {
	return typeof value === "string" && REASONING_LEVELS.has(value);
}

export type LlmStopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export type LlmTruncationReason = "length" | "unclosed_tag" | "abrupt_end";

/** 已经生成、等待接着写的内容。 */
export interface LlmContinuation {
	readonly text: string;
	readonly reasoning: string;
	/** 渠道返回的思考/推理签名（thoughtSignature / thinkingSignature），续写时原样回传。 */
	readonly reasoningSignature?: string;
	/** 完整的原生内容片段，存在时优先用于精确回放。 */
	readonly native?: LlmAssistantNative;
}

/** 从渠道原生内容块中提取首条推理签名（thinkingSignature / thoughtSignature）。 */
export function extractReasoningSignature(
	native: LlmAssistantNative | null | undefined,
): string | null {
	if (native === undefined || native === null) return null;
	for (const part of native.content) {
		if (
			typeof part.thinkingSignature === "string" &&
			part.thinkingSignature.length > 0
		) {
			return part.thinkingSignature;
		}
		if (
			typeof part.thoughtSignature === "string" &&
			part.thoughtSignature.length > 0
		) {
			return part.thoughtSignature;
		}
	}
	return null;
}

export const DEFAULT_OUTPUT_MAX_TOKENS_BY_REASONING: Readonly<
	Record<LlmReasoningLevel, number>
> = Object.freeze({
	off: 8_192,
	minimal: 16_384,
	low: 16_384,
	medium: 32_768,
	high: 32_768,
	xhigh: 32_768,
	max: 32_768,
});

/**
 * 按思考档位计算默认输出上限（关闭 8192 / 低思考 16384 / 高思考 32768），
 * 始终受模型声明上限裁剪。
 */
export function resolveAdaptiveMaxTokens(
	modelMaxTokens: number,
	reasoning?: LlmReasoningLevel | null,
): number {
	const target = DEFAULT_OUTPUT_MAX_TOKENS_BY_REASONING[reasoning ?? "off"];
	return Math.min(target, modelMaxTokens);
}

export interface LlmUsage {
	readonly promptTokens: number | null;
	readonly completionTokens: number | null;
	readonly totalTokens: number | null;
	readonly reasoningTokens: number | null;
	readonly cachedTokens: number | null;
}

/**
 * 显式三级前缀缓存断点索引（0-based 消息下标，指向 `CompiledTurnIR` 序列化的前部）：
 * - BP1：`coldPrefix` 末条消息
 * - BP2：`chapterArchives` 末条消息
 * - BP3：`historyBlocks` 末条消息（降级布局时置 null）
 */
export interface LlmCacheBreakpoints {
	readonly bp1MessageIndex: number | null;
	readonly bp2MessageIndex: number | null;
	readonly bp3MessageIndex: number | null;
}

/** 工具调用的传输方式：原生函数调用，或正文里的 `<tool>` 文本协议。 */
export const LLM_TOOL_TRANSPORTS = ["native", "text"] as const;

export type LlmToolTransport = (typeof LLM_TOOL_TRANSPORTS)[number];

/** 渠道缓存保鲜档位：关闭 / 标准（5 分钟）/ 长间隔（1 小时）。 */
export const CACHE_RETENTION_VALUES = ["none", "short", "long"] as const;

export type CacheRetention = (typeof CACHE_RETENTION_VALUES)[number];

export const DEFAULT_CACHE_RETENTION: CacheRetention = "short";

const CACHE_RETENTION_SET: ReadonlySet<string> = new Set(
	CACHE_RETENTION_VALUES,
);

export function isCacheRetention(value: unknown): value is CacheRetention {
	return typeof value === "string" && CACHE_RETENTION_SET.has(value);
}

export function assertCacheRetention(
	value: unknown,
	label = "缓存保鲜档位",
): CacheRetention {
	if (!isCacheRetention(value)) {
		throw new Error(
			`${label}只能是 ${CACHE_RETENTION_VALUES.join("、")}：${String(value)}`,
		);
	}
	return value;
}

export function isToolTransport(value: unknown): value is LlmToolTransport {
	return (
		typeof value === "string" &&
		(LLM_TOOL_TRANSPORTS as readonly string[]).includes(value)
	);
}

export function assertToolTransport(
	value: unknown,
	label = "工具传输方式",
): LlmToolTransport {
	if (!isToolTransport(value)) {
		throw new Error(`${label}只能是 native、text：${String(value)}`);
	}
	return value;
}

/** 按岗位区分的模型角色。 */
export const LLM_MODEL_ROLE_NAMES = [
	"writer",
	"settler",
	"planner",
	"judge",
] as const;

export interface LlmToolDefinition {
	readonly name: string;
	readonly description: string;
	/** JSON Schema 对象，描述工具参数的形状。 */
	readonly parameters: Record<string, unknown>;
}

export type LlmModelRole = (typeof LLM_MODEL_ROLE_NAMES)[number];

export interface LlmRequest extends GenerationParams {
	/** 传输层剥离且需要记录到 Trace 的参数名。 */
	readonly droppedParams?: readonly string[];
	readonly messages: readonly LlmMessage[];
	/** 提供给模型的工具；不设置时不发送工具定义。 */
	readonly tools?: readonly LlmToolDefinition[];
	/** 模型别名，由渠道配置解析；不设置时使用客户端的默认模型。 */
	readonly model?: string;
	readonly temperature?: number;
	readonly maxTokens?: number;
	/**
	 * 采样种子；只有 openai 兼容适配器会写进请求体，其他适配器忽略。
	 * 评测用它区分两次同配置生成，种子也进入响应缓存键。
	 */
	readonly seed?: number;
	/** 思考档位；不设置时使用渠道默认行为。 */
	readonly reasoning?: LlmReasoningLevel;
	/** 把已有内容交给模型接着写；聊天历史仍放在 messages 里。 */
	readonly continuation?: LlmContinuation;
	/** 前缀缓存三级断点索引；仅支持显式断点的适配器读取，不进入响应缓存键。 */
	readonly cacheBreakpoints?: LlmCacheBreakpoints | null;
	/** 可选提示词缓存路由键（如按 storyId + 角色构造）；仅支持该字段的渠道透传，不进入响应缓存键。 */
	readonly promptCacheKey?: string | null;
	/** 可选响应格式约束（如场记结构化抽取请求 `"json_object"`）；不支持的渠道自动降级跳过。 */
	readonly responseFormat?: "json_object";
	readonly signal?: AbortSignal;
}

/** 构造确定性提示词缓存路由键（供 OpenAI 兼容渠道按故事/角色保持缓存亲和）。 */
export function buildPromptCacheKey(
	scopeId: string,
	role: string,
): string | undefined {
	const trimmedScope = scopeId.trim();
	const trimmedRole = role.trim();
	if (trimmedScope.length === 0 || trimmedRole.length === 0) return undefined;
	return `dramaticer:${trimmedRole}:${trimmedScope}`;
}

export interface LlmResult {
	readonly text: string;
	readonly reasoning: string;
	readonly toolCalls: readonly LlmToolCall[];
	readonly finishReason: string | null;
	readonly stopReason: LlmStopReason;
	readonly model: string;
	/** 实际使用的渠道 id；缓存命中或没有发出请求时为 null。 */
	readonly channel: string | null;
	readonly usage: LlmUsage;
	readonly raw: unknown;
	/** 渠道返回的完整内容片段；没有签名类字段时省略。 */
	readonly native?: LlmAssistantNative;
	/** 命中本地缓存时为 true，此时没有发出网络请求。 */
	readonly cached: boolean;
	/** 实际发出的请求次数，包含重试与续写；缓存命中为 0。 */
	readonly attempts: number;
	/** 成功完成的模型回复数量，包含续写轮次。 */
	readonly rounds: number;
	readonly truncation: LlmTruncationReason | null;
	/** 还有内容可接着写时不为 null。 */
	readonly continuation: LlmContinuation | null;
}

export type LlmStreamEvent =
	| { readonly type: "text_delta"; readonly delta: string }
	| { readonly type: "thinking_delta"; readonly delta: string };

export interface LlmStream extends AsyncIterable<LlmStreamEvent> {
	result(): Promise<LlmResult>;
}

export interface LlmContinuationOptions {
	/** 首轮之后最多续写几次，默认 1；0 表示不续写。 */
	readonly maxRounds?: number;
	/** 哪些截断原因触发自动续写，默认只续写 stopReason 为 length 的情况。 */
	readonly continueOn?: readonly LlmTruncationReason[];
	/** 期望成对出现的标签名，用来检测未闭合的块。 */
	readonly expectedTags?: readonly string[];
	/** 句子结束字符集合，用于 abrupt_end 判定。 */
	readonly terminators?: string;
	/** 是否把没有以结束字符收尾的内容判为突然中断，默认 false。 */
	readonly detectAbruptEnd?: boolean;
	/** 命中长度/未闭合标签截断需要续写时，每轮额外授予的输出 token 上限；默认 0 表示严格共享首轮 maxTokens。 */
	readonly extraOutputTokensPerRound?: number;
}

export interface LlmCallOptions {
	readonly continuation?: LlmContinuationOptions;
	/** 单次调用（含通道重试与续写）允许发出的最大底层请求次数。 */
	readonly maxAttempts?: number;
}

/**
 * 结构化 JSON 输出不续写：模型接到半截 JSON 后通常从头重发整份内容，
 * 与已生成部分拼接后无法解析；被打断的结果也不进缓存，交给调用方重新请求。
 */
export const NO_CONTINUATION: LlmCallOptions = Object.freeze({
	continuation: { maxRounds: 0 },
});

/** 后台任务只依赖这个接口，测试可以注入假实现。 */
export interface LlmClient {
	complete(request: LlmRequest, options?: LlmCallOptions): Promise<LlmResult>;
}

export interface LlmStreamingClient extends LlmClient {
	stream(request: LlmRequest, options?: LlmCallOptions): LlmStream;
}
