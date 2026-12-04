import type { JsonObject } from "../json.js";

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
