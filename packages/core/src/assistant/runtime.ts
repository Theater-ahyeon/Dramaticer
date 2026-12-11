import { runDeepTurn } from "../chat/deep-turn.js";
import {
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	resolveLlmUsageTokens,
} from "../domain/usage-stats.js";
import type { JsonObject, JsonValue } from "../json.js";
import type { LlmToolTransport } from "../llm/channels.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { RerankClient } from "../llm/rerank.js";
import {
	type LlmCacheBreakpoints,
	type LlmReasoningLevel,
	type LlmStreamingClient,
	type LlmUsage,
	buildPromptCacheKey,
} from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";
import type { DeepToolDefinition } from "../tools/registry.js";
import type { DeepTurnStopReason } from "../trace.js";
import { buildAssistantRequestMessages } from "./context.js";
import { ASSISTANT_TOOL_NAMES, createAssistantTools } from "./tools.js";
import type {
	AssistantConversationStatus,
	AssistantEvent,
	AssistantEventKind,
	AssistantMessage,
} from "./types.js";
import { AssistantRunConflictError } from "./types.js";

/** 每次助手运行的工具调用总次数上限；只用来防止跑飞。 */
export const ASSISTANT_MAX_TOOL_CALLS = 20;
/** 每次助手运行的时长上限（毫秒）。 */
export const ASSISTANT_MAX_DURATION_MS = 300_000;
/** 工具往返累计估算 token 的默认上限；会话的 context_budget 可以覆盖。 */
export const ASSISTANT_TOOL_CONTEXT_TOKEN_LIMIT = 32_000;
/** 工具往返上下文卫生保留的最近工具步数。 */
export const ASSISTANT_RECENT_TOOL_STEPS = 4;

export interface AssistantTurnOptions {
	readonly store: StoryStore;
	readonly client: LlmStreamingClient;
	readonly conversationId: string;
	readonly userText: string;
	readonly systemPrompt: string;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly temperature?: number;
	readonly reasoning?: LlmReasoningLevel;
	readonly toolTransport?: LlmToolTransport;
	readonly embedder?: EmbeddingClient | null;
	readonly reranker?: RerankClient | null;
	readonly contextBudget?: number | null;
	readonly toolNames?: readonly string[];
	readonly extraTools?: readonly DeepToolDefinition[];
	readonly maxToolCalls?: number;
	readonly maxDurationMs?: number;
	readonly signal?: AbortSignal;
	readonly onTextDelta?: (delta: string) => void;
	readonly onThinkingDelta?: (delta: string) => void;
	readonly onEvent?: (event: AssistantEvent) => void;
	readonly now?: () => number;
}

export interface AssistantTurnResult {
	readonly conversationId: string;
	readonly status: AssistantTurnStatus;
	readonly text: string;
	readonly userMessage: AssistantMessage;
	readonly assistantMessage: AssistantMessage | null;
	readonly error: string | null;
	readonly stopReason: DeepTurnStopReason;
	readonly toolCallCount: number;
	readonly durationMs: number;
	readonly usage: LlmUsage;
	readonly contextOmittedPairs: number;
}

export type AssistantTurnStatus = Extract<
	AssistantConversationStatus,
	"completed" | "cancelled" | "failed"
>;

/** 运行一次助手回合：复用深回合工具循环与流式回调，流式增量仅走内存、收尾单事务落盘。 */
export async function runAssistantTurn(
	options: AssistantTurnOptions,
): Promise<AssistantTurnResult> {
	const conversation = options.store.getAssistantConversation(
		options.conversationId,
	);
	if (conversation === null) {
		throw new Error(`助手会话不存在：${options.conversationId}`);
	}
	if (options.systemPrompt.trim().length === 0) {
		throw new Error("助手系统提示不能为空");
	}
	if (options.userText.trim().length === 0) {
		throw new Error("助手消息正文不能为空");
	}
	const toolNames =
		options.toolNames === undefined
			? null
			: resolveToolNames(
					options.toolNames,
					new Set([
						...ASSISTANT_TOOL_NAMES,
						...(options.extraTools ?? []).map((tool) => tool.name),
					]),
				);
	const now = options.now ?? Date.now;
	const startedAt = now();
	const startedEvent = options.store.startAssistantConversationRun(
		options.conversationId,
		{ conversationId: options.conversationId, skill: conversation.skill },
	);
	options.onEvent?.(startedEvent);
	const userMessage = options.store.appendAssistantMessage({
		conversationId: options.conversationId,
		role: "user",
		text: options.userText,
	});
	let nextSeq = startedEvent.seq + 1;
	const pendingEvents: Parameters<StoryStore["appendAssistantEvent"]>[0][] = [];
	const pendingTools: { toolName: string; toolResult: JsonObject }[] = [];
	const emit = (
		kind: AssistantEventKind,
		payload: JsonObject,
		persist: boolean,
	): AssistantEvent => {
		const createdAt = new Date(now()).toISOString();
		const event: AssistantEvent = {
			conversationId: options.conversationId,
			seq: nextSeq++,
			kind,
			payload,
			createdAt,
		};
		if (persist) {
			pendingEvents.push({
				conversationId: options.conversationId,
				kind,
				payload,
				createdAt,
			});
		}
		options.onEvent?.(event);
		return event;
	};
	const tools = createAssistantTools({
		store: options.store,
		storyId: conversation.storyId,
		permission: conversation.permission,
		conversationId: conversation.id,
		extraTools: options.extraTools,
		embedder: options.embedder ?? null,
		reranker: options.reranker ?? null,
		onToolCall: (name, args) =>
			emit("tool.call", { name, arguments: args }, true),
		onToolResult: (name, ok, content) => {
			const toolResult: JsonObject = { ok, content };
			emit("tool.result", { name, ok, result: toolResult }, true);
			pendingTools.push({ toolName: name, toolResult });
		},
		onPermissionDenied: (name, permission, reason) =>
			emit("permission.denied", { name, permission, reason }, true),
	}).filter((tool) => toolNames === null || toolNames.includes(tool.name));
	const compaction = options.store.getAssistantCompaction(
		options.conversationId,
	);
	const messages = buildAssistantRequestMessages({
		systemPrompt: options.systemPrompt,
		messages: options.store.getAssistantMessages(options.conversationId),
		compaction,
	});
	// 助手链路显式缓存断点：BP1 落静态系统提示，BP2 落压缩摘要（存在时），BP3 落本轮新消息前的历史末尾。
	const bp2MessageIndex =
		compaction !== null && messages.length >= 2 ? 1 : null;
	const historyStartIndex = bp2MessageIndex !== null ? 2 : 1;
	const historyEndIndex = messages.length - 2;
	const cacheBreakpoints: LlmCacheBreakpoints = {
		bp1MessageIndex: 0,
		bp2MessageIndex,
		bp3MessageIndex:
			historyEndIndex >= historyStartIndex ? historyEndIndex : null,
	};
	const promptCacheKey = buildPromptCacheKey(
		conversation.storyId ?? conversation.id,
		"assistant",
	);
	const outcome = await (async () => {
		try {
			const deep = await runDeepTurn({
				client: options.client,
				messages,
				cacheBreakpoints,
				promptCacheKey,
				tools,
				toolContext: {
					store: options.store,
					storyId: conversation.storyId ?? "",
					beforeNodeId: "",
				},
				maxToolCalls: options.maxToolCalls ?? ASSISTANT_MAX_TOOL_CALLS,
				maxDurationMs: options.maxDurationMs ?? ASSISTANT_MAX_DURATION_MS,
				contextTokenLimit:
					options.contextBudget ?? ASSISTANT_TOOL_CONTEXT_TOKEN_LIMIT,
				recentToolSteps: ASSISTANT_RECENT_TOOL_STEPS,
				toolTransport: options.toolTransport ?? "native",
				model: options.model,
				maxTokens: options.maxTokens,
				temperature: options.temperature,
				reasoning: options.reasoning,
				signal: options.signal,
				onTextDelta: (delta) => {
					emit("text.delta", { delta }, false);
					options.onTextDelta?.(delta);
				},
				onThinkingDelta: (delta) => {
					emit("thinking.delta", { delta }, false);
					options.onThinkingDelta?.(delta);
				},
				now,
			});
			const text = deep.turn.result.text;
			const resolved = resolveLlmUsageTokens(deep.turn.usage, {
				promptTokens: estimateLlmMessagesTokens(messages),
				completionTokens: estimateLlmOutputTokens(
					text,
					deep.turn.result.reasoning,
				),
			});
			return {
				text,
				status: "completed" as AssistantTurnStatus,
				eventKind: "completed" as const,
				eventPayload: {
					status: "completed",
					stopReason: deep.stopReason,
				} as JsonObject,
				usage: usagePayload(deep.turn.usage),
				rawUsage: deep.turn.usage,
				usageRecord: {
					source: "assistant" as const,
					model: deep.turn.result.model || options.model || "unknown",
					channel: deep.turn.result.channel,
					calls: deep.turn.cached
						? 0
						: Math.max(1, deep.turn.modelRounds, deep.turn.attempts),
					...resolved,
				},
				error: null as string | null,
				stopReason: deep.stopReason,
				toolCallCount: deep.toolCallCount,
				contextOmittedPairs: deep.contextOmitted?.pairs ?? 0,
			};
		} catch (error) {
			const cancelled =
				options.signal?.aborted === true || isAbort(error) === true;
			const message = cancelled
				? "运行已取消"
				: error instanceof Error
					? error.message
					: String(error);
			const partial = partialText(error);
			const estPrompt = estimateLlmMessagesTokens(messages);
			const estComp = estimateLlmOutputTokens(partial);
			return {
				text: partial,
				status: (cancelled ? "cancelled" : "failed") as AssistantTurnStatus,
				eventKind: "error" as const,
				eventPayload: { message } as JsonObject,
				usage: undefined as JsonObject | undefined,
				rawUsage: EMPTY_USAGE,
				usageRecord: {
					source: "assistant_aborted" as const,
					model: options.model || "unknown",
					channel: null as string | null,
					calls: 1,
					promptTokens: estPrompt,
					completionTokens: estComp,
					totalTokens: estPrompt + estComp,
					cachedTokens: null as number | null,
					firstTokenMs: null as number | null,
					estimated: true,
				},
				error: message as string | null,
				stopReason: (cancelled ? "aborted" : "error") as DeepTurnStopReason,
				toolCallCount: 0,
				contextOmittedPairs: 0,
			};
		}
	})();
	const { assistantMessage, finalEvent } = options.store.uow.run(() => {
		for (const item of pendingEvents) {
			options.store.appendAssistantEvent(item);
		}
		for (const msg of pendingTools) {
			options.store.appendAssistantMessage({
				conversationId: options.conversationId,
				role: "tool",
				text: "",
				...msg,
			});
		}
		const savedMessage =
			outcome.text.trim().length === 0
				? null
				: options.store.appendAssistantMessage({
						conversationId: options.conversationId,
						role: "assistant",
						text: outcome.text,
						...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
					});
		if (outcome.status === "completed" || savedMessage !== null) {
			options.store.recordLlmUsage({
				createdAt: now(),
				role: "assistant",
				mode: null,
				durationMs: Math.max(0, now() - startedAt),
				...outcome.usageRecord,
				...(savedMessage !== null
					? {
							sourceRef: `assistant_msg:${options.conversationId}:${savedMessage.ordinal}`,
						}
					: {}),
			});
		}
		if (outcome.usage !== undefined) {
			options.store.appendAssistantEvent({
				conversationId: options.conversationId,
				kind: "usage",
				payload: { usage: outcome.usage },
			});
		}
		const doneEvent = options.store.finishAssistantConversationRun(
			options.conversationId,
			outcome.status,
			outcome.eventKind,
			outcome.eventPayload,
		);
		return { assistantMessage: savedMessage, finalEvent: doneEvent };
	});
	if (outcome.usage !== undefined) {
		emit("usage", { usage: outcome.usage }, false);
	}
	options.onEvent?.(finalEvent);
	return {
		conversationId: options.conversationId,
		status: outcome.status,
		text: outcome.text,
		userMessage,
		assistantMessage,
		error: outcome.error,
		stopReason: outcome.stopReason,
		toolCallCount: outcome.toolCallCount,
		durationMs: now() - startedAt,
		usage: outcome.rawUsage,
		contextOmittedPairs: outcome.contextOmittedPairs,
	};
}

const EMPTY_USAGE: LlmUsage = {
	promptTokens: null,
	completionTokens: null,
	totalTokens: null,
	reasoningTokens: null,
	cachedTokens: null,
};

function resolveToolNames(
	names: readonly string[],
	available: ReadonlySet<string>,
): readonly string[] {
	for (const name of names) {
		if (!available.has(name)) throw new Error(`助手工具未注册：${name}`);
	}
	return [...new Set(names)];
}

function usagePayload(usage: LlmUsage): JsonObject {
	return {
		promptTokens: usage.promptTokens,
		completionTokens: usage.completionTokens,
		totalTokens: usage.totalTokens,
		reasoningTokens: usage.reasoningTokens,
		cachedTokens: usage.cachedTokens,
	};
}

function isAbort(error: unknown): boolean {
	return (
		error !== null &&
		typeof error === "object" &&
		"name" in error &&
		(error.name === "TurnAbortedError" || error.name === "AbortError")
	);
}

function partialText(error: unknown): string {
	return error !== null &&
		typeof error === "object" &&
		"partialText" in error &&
		typeof error.partialText === "string"
		? error.partialText
		: "";
}
