import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type AssistantEvent,
	type JsonObject,
	type JsonValue,
	type StoryStore,
	assertAssistantConversationStatus,
	assertJsonValue,
	isDeepTurnStopReason,
	isJsonObject,
} from "@dramaticer/core";
import {
	ASSISTANT_SSE_EVENT_NAMES,
	type AssistantCompactionPayload,
	type AssistantCompletedPayload,
	type AssistantConversationEventsView,
	type AssistantConversationStatusView,
	type AssistantErrorPayload,
	type AssistantPermissionDeniedPayload,
	type AssistantSseEventMap,
	type AssistantStartedPayload,
	type AssistantTextDeltaPayload,
	type AssistantThinkingDeltaPayload,
	type AssistantToolCallPayload,
	type AssistantToolResultPayload,
	type AssistantUsagePayload,
} from "@dramaticer/protocol";
import {
	type AssistantRouteOptions,
	type AssistantStreamSession,
	requireConversation,
} from "./assistant-common.js";
import { resolveResumeFromSeq, wantsSseStream } from "./detached-stream-hub.js";
import { HttpError, sendJson } from "./http.js";
import { fieldError } from "./routes-common.js";
import type { SseStream } from "./sse.js";

export type AssistantSseEvent =
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.started;
			readonly data: AssistantStartedPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.textDelta;
			readonly data: AssistantTextDeltaPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.thinkingDelta;
			readonly data: AssistantThinkingDeltaPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.toolCall;
			readonly data: AssistantToolCallPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.toolResult;
			readonly data: AssistantToolResultPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.permissionDenied;
			readonly data: AssistantPermissionDeniedPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.usage;
			readonly data: AssistantUsagePayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.compaction;
			readonly data: AssistantCompactionPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.completed;
			readonly data: AssistantCompletedPayload;
	  }
	| {
			readonly event: typeof ASSISTANT_SSE_EVENT_NAMES.error;
			readonly data: AssistantErrorPayload;
	  };

export function handleConversationStatus(
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): void {
	const conversation = requireConversation(options.store, id);
	const session = options.runs.getSession(id);
	const dbLastSeq = options.store.countAssistantEvents(id);
	const body: AssistantConversationStatusView = {
		conversationId: conversation.id,
		status: conversation.status,
		lastEventSeq: Math.max(dbLastSeq, session?.lastSeq ?? 0),
		updatedAt: conversation.updatedAt,
		lastMessageAt: conversation.lastMessageAt,
		...(session === null
			? { active: false, streamId: null, firstSeq: 0, lastSeq: 0 }
			: {
					active: !session.isFinished,
					streamId: session.publicRunId,
					firstSeq: session.firstSeq,
					lastSeq: session.lastSeq,
				}),
	};
	sendJson(res, 200, body);
}

export async function handleConversationEvents(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	requireConversation(options.store, id);
	if (wantsSseStream(req, url)) {
		await handleConversationStream(req, res, url, options, id);
		return;
	}
	const rawAfter = url.searchParams.get("after");
	let after = 0;
	if (rawAfter !== null && rawAfter.length > 0) {
		if (!/^\d+$/.test(rawAfter)) {
			throw fieldError("after", "after 必须是非负整数");
		}
		after = Number(rawAfter);
	}
	const events = options.store.listAssistantEvents(id, { afterSeq: after });
	const body: AssistantConversationEventsView = {
		conversationId: id,
		after,
		lastSeq: options.store.countAssistantEvents(id),
		events,
	};
	sendJson(res, 200, body);
}

export async function handleConversationStream(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	requireConversation(options.store, id);
	const fromSeq = resolveResumeFromSeq(req, url);
	const runIdParam = url.searchParams.get("runId");
	const runId =
		runIdParam !== null && runIdParam.trim().length > 0
			? runIdParam.trim()
			: undefined;
	const attached = options.runs.attachStream(id, res, {
		fromSeq,
		...(runId === undefined ? {} : { runId }),
	});
	if (attached === null) {
		throw new HttpError(404, "not_found", "当前助手会话没有可续接的生成流");
	}
	await attached;
}

export function emitAssistantSseToSession(
	session: AssistantStreamSession,
	event: AssistantSseEvent,
): void {
	switch (event.event) {
		case ASSISTANT_SSE_EVENT_NAMES.started:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.textDelta:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.thinkingDelta:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.toolCall:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.toolResult:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.permissionDenied:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.usage:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.compaction:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.completed:
			session.emit(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.error:
			session.emit(event.event, event.data);
			return;
	}
}

export function appendCompactionEvent(
	store: StoryStore,
	conversationId: string,
	payload: AssistantCompactionPayload,
): void {
	store.appendAssistantEvent({
		conversationId,
		kind: "compaction",
		payload: {
			status: payload.status,
			compactionId: payload.compactionId,
			omittedCount: payload.omittedCount,
			beforeTokens: payload.beforeTokens,
			afterTokens: payload.afterTokens,
			error: payload.error,
		},
	});
}

/** 把库里的事件转成 SSE 帧；载荷形状不对时直接失败，不发送半截数据。 */
export function toAssistantSseEvent(event: AssistantEvent): AssistantSseEvent {
	const payload = event.payload;
	switch (event.kind) {
		case "started":
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.started,
				data: {
					conversationId: readPayloadString(payload, "conversationId"),
					skill: readPayloadString(payload, "skill"),
				},
			};
		case "text.delta":
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.textDelta,
				data: { delta: readPayloadString(payload, "delta") },
			};
		case "thinking.delta":
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.thinkingDelta,
				data: { delta: readPayloadString(payload, "delta") },
			};
		case "tool.call": {
			const args = payload.arguments;
			if (!isJsonObject(args)) {
				throw new Error("助手 tool.call 事件的 arguments 必须是 JSON 对象");
			}
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.toolCall,
				data: {
					name: readPayloadString(payload, "name"),
					arguments: args,
				},
			};
		}
		case "tool.result": {
			const ok = payload.ok;
			if (typeof ok !== "boolean") {
				throw new Error("助手 tool.result 事件的 ok 必须是布尔值");
			}
			const result = payload.result;
			if (result === undefined) {
				throw new Error("助手 tool.result 事件缺少 result");
			}
			assertJsonValue(result, "助手 tool.result 事件的 result");
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.toolResult,
				data: {
					name: readPayloadString(payload, "name"),
					ok,
					result,
				},
			};
		}
		case "permission.denied":
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.permissionDenied,
				data: {
					name: readPayloadString(payload, "name"),
					permission: readPayloadString(payload, "permission"),
					reason: readPayloadString(payload, "reason"),
				},
			};
		case "usage": {
			const usage = payload.usage;
			if (usage === undefined) {
				throw new Error("助手 usage 事件缺少 usage");
			}
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.usage,
				data: { usage: toLlmUsage(usage) },
			};
		}
		case "compaction": {
			const status = payload.status;
			if (status !== "completed" && status !== "failed") {
				throw new Error(`助手 compaction 事件的状态不合法：${String(status)}`);
			}
			const compactionId = payload.compactionId;
			if (compactionId !== null && typeof compactionId !== "string") {
				throw new Error(
					"助手 compaction 事件的 compactionId 必须是字符串或 null",
				);
			}
			const omittedCount = payload.omittedCount;
			if (typeof omittedCount !== "number") {
				throw new Error("助手 compaction 事件的 omittedCount 必须是数字");
			}
			const error = payload.error;
			if (error !== null && typeof error !== "string") {
				throw new Error("助手 compaction 事件的 error 必须是字符串或 null");
			}
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.compaction,
				data: {
					status,
					compactionId,
					omittedCount,
					beforeTokens: readNullableNumber(payload, "beforeTokens"),
					afterTokens: readNullableNumber(payload, "afterTokens"),
					error,
				},
			};
		}
		case "completed": {
			const status = payload.status;
			assertAssistantConversationStatus(status, "助手 completed 事件的状态");
			const stopReason = payload.stopReason;
			if (!isDeepTurnStopReason(stopReason)) {
				throw new Error(
					`助手 completed 事件的 stopReason 不合法：${String(stopReason)}`,
				);
			}
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.completed,
				data: { status, stopReason },
			};
		}
		case "error":
			return {
				event: ASSISTANT_SSE_EVENT_NAMES.error,
				data: { message: readPayloadString(payload, "message") },
			};
	}
}

export function sendAssistantEvent(
	sse: SseStream<AssistantSseEventMap>,
	event: AssistantSseEvent,
): void {
	switch (event.event) {
		case ASSISTANT_SSE_EVENT_NAMES.started:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.textDelta:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.thinkingDelta:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.toolCall:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.toolResult:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.permissionDenied:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.usage:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.compaction:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.completed:
			sse.send(event.event, event.data);
			return;
		case ASSISTANT_SSE_EVENT_NAMES.error:
			sse.send(event.event, event.data);
			return;
	}
}

function readPayloadString(payload: JsonObject, key: string): string {
	const value = payload[key];
	if (typeof value !== "string") {
		throw new Error(`助手事件载荷的 ${key} 必须是字符串`);
	}
	return value;
}

function toLlmUsage(value: JsonValue): {
	readonly promptTokens: number | null;
	readonly completionTokens: number | null;
	readonly totalTokens: number | null;
	readonly reasoningTokens: number | null;
	readonly cachedTokens: number | null;
} {
	if (!isJsonObject(value)) {
		throw new Error("助手 usage 事件的 usage 必须是 JSON 对象");
	}
	return {
		promptTokens: readNullableNumber(value, "promptTokens"),
		completionTokens: readNullableNumber(value, "completionTokens"),
		totalTokens: readNullableNumber(value, "totalTokens"),
		reasoningTokens: readNullableNumber(value, "reasoningTokens"),
		cachedTokens: readNullableNumber(value, "cachedTokens"),
	};
}

function readNullableNumber(payload: JsonObject, key: string): number | null {
	const value = payload[key];
	if (value === null || value === undefined) return null;
	if (typeof value !== "number") {
		throw new Error(`助手事件载荷的 ${key} 必须是数字或 null`);
	}
	return value;
}
