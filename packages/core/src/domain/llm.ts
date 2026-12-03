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
}

export interface LlmUsage {
	readonly promptTokens: number | null;
	readonly completionTokens: number | null;
	readonly totalTokens: number | null;
	readonly reasoningTokens: number | null;
	readonly cachedTokens: number | null;
}
