import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type AssistantConversation,
	buildAssistantSystemPrompt,
	compactAssistantConversation,
	createAssistantProposalTools,
	createAssistantSetupTools,
	createDocsSearchTool,
	estimateAssistantContext,
	getAssistantSkill,
	runAssistantTurn,
} from "@dramaticer/core";
import {
	ASSISTANT_SSE_EVENT_NAMES,
	type AssistantAbortResultView,
	type AssistantCancelView,
	type AssistantCompactView,
	type AssistantCompactionPayload,
	type AssistantContextUsageView,
	type CompactAssistantConversationRequest,
} from "@dramaticer/protocol";
import {
	type AssistantRouteOptions,
	type AssistantStreamSession,
	errorMessage,
	requireConversation,
	requireConversationSkill,
} from "./assistant-common.js";
import {
	appendCompactionEvent,
	emitAssistantSseToSession,
	toAssistantSseEvent,
} from "./assistant-events.js";
import type { AssistantRuntime } from "./assistant-runtime.js";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireText,
} from "./routes-common.js";

/**
 * `POST /api/assistant/conversations/:id/messages` 的 SSE 实现：
 * 委托 `DetachedStreamHub` 管理运行与事件缓冲，客户端断开仅移除订阅者，
 * 不中止上游且流式增量 0 写库，支持 `?from=<seq>` / `Last-Event-ID` 无损续流。
 */
export async function handleConversationMessage(
	req: IncomingMessage,
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	const conversation = requireConversation(options.store, id);
	const skill = getAssistantSkill(conversation.skill);
	if (skill === null) {
		throw new HttpError(
			500,
			"internal",
			`助手会话 ${id} 的技能未注册：${conversation.skill}`,
		);
	}
	if (conversation.status === "running") {
		throw new HttpError(409, "conflict", `助手会话正在运行：${id}`);
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["text"]);
	const text = requireText(body.text, "text");
	if (options.runtime === null) {
		throw new HttpError(500, "internal", "服务端没有配置渠道");
	}
	let runtime: AssistantRuntime;
	try {
		runtime = await options.runtime.get(conversation);
	} catch (error) {
		throw fieldError("modelAlias", errorMessage(error));
	}
	const systemPrompt = buildAssistantSystemPrompt({
		skill: skill.id,
		instructions: skill.instructions,
	});
	const session = options.runs.beginSession(id, {
		storyId: conversation.storyId,
		heartbeatMs: options.heartbeatMs,
		now: options.now,
	});
	if (session === null) {
		throw new HttpError(409, "conflict", `助手会话正在运行：${id}`);
	}
	const subscriberDone =
		res.writableEnded || res.destroyed
			? Promise.resolve()
			: session.attach(res, 0);
	void runDetachedAssistantTurn({
		options,
		conversation,
		skillTools: skill.toolNames,
		runtime,
		systemPrompt,
		text,
		session,
	});
	await subscriberDone;
}

async function runDetachedAssistantTurn(input: {
	readonly options: AssistantRouteOptions;
	readonly conversation: AssistantConversation;
	readonly skillTools: readonly string[];
	readonly runtime: AssistantRuntime;
	readonly systemPrompt: string;
	readonly text: string;
	readonly session: AssistantStreamSession;
}): Promise<void> {
	const {
		options,
		conversation,
		skillTools,
		runtime,
		systemPrompt,
		text,
		session,
	} = input;
	const id = conversation.id;
	const eventStoryOpt =
		conversation.storyId === null ? {} : { storyId: conversation.storyId };
	options.eventHub?.publish("assistant.updated", {
		...eventStoryOpt,
		detail: { conversationId: id, state: "started" },
	});
	let finalStatus: "completed" | "aborted" | "error" = "error";
	try {
		await compactBeforeAssistantRun({
			options,
			conversation,
			runtime,
			systemPrompt,
			userText: text,
			signal: session.signal,
			onEvent: (payload) => {
				session.emit(ASSISTANT_SSE_EVENT_NAMES.compaction, payload);
			},
		});
		const docsIndex = await options.loadDocsIndex();
		const result = await runAssistantTurn({
			store: options.store,
			client: runtime.client,
			conversationId: id,
			userText: text,
			systemPrompt,
			toolNames: skillTools,
			extraTools: [
				createDocsSearchTool(docsIndex),
				...createAssistantProposalTools({
					store: options.store,
					storyId: conversation.storyId,
					conversationId: conversation.id,
					permission: conversation.permission,
				}),
				...createAssistantSetupTools({
					store: options.store,
					storyId: conversation.storyId,
					conversationId: conversation.id,
					permission: conversation.permission,
					searchClient: options.searchClient,
					readChannels: options.readChannelsView,
				}),
			],
			model: runtime.modelAlias,
			maxTokens: runtime.maxTokens,
			toolTransport: runtime.toolTransport,
			reasoning: conversation.thinking,
			contextBudget: conversation.contextBudget,
			embedder: runtime.embedder,
			reranker: runtime.reranker,
			signal: session.signal,
			onEvent: (event) => {
				emitAssistantSseToSession(session, toAssistantSseEvent(event));
			},
			now: options.now,
		});
		finalStatus =
			result.status === "completed"
				? "completed"
				: result.status === "cancelled"
					? "aborted"
					: "error";
	} catch (error) {
		session.emit(ASSISTANT_SSE_EVENT_NAMES.error, {
			message: errorMessage(error),
		});
		options.log(
			`助手运行失败：${error instanceof Error ? error.name : "未知错误"}`,
		);
		finalStatus = session.signal.aborted ? "aborted" : "error";
	} finally {
		session.finish(finalStatus);
		options.eventHub?.publish("assistant.updated", {
			...eventStoryOpt,
			detail: { conversationId: id, state: finalStatus },
		});
	}
}

/**
 * 每次模型请求前的自动压缩：占用达到会话阈值时先压缩再运行。
 * 压缩失败保留原消息，只写失败事件；并发压缩拿不到锁时跳过。
 */
async function compactBeforeAssistantRun(input: {
	readonly options: AssistantRouteOptions;
	readonly conversation: AssistantConversation;
	readonly runtime: AssistantRuntime;
	readonly systemPrompt: string;
	readonly userText: string;
	readonly signal: AbortSignal;
	readonly onEvent: (payload: AssistantCompactionPayload) => void;
}): Promise<void> {
	const { options, conversation, runtime } = input;
	const usage = estimateAssistantContext({
		systemPrompt: input.systemPrompt,
		messages: options.store.getAssistantMessages(conversation.id),
		compaction: options.store.getAssistantCompaction(conversation.id),
		contextBudget: conversation.contextBudget,
		pendingUserText: input.userText,
	});
	if (usage.percent < conversation.compactionThreshold) return;
	const release = options.compactions.begin(conversation.id);
	if (release === null) return;
	try {
		const outcome = await compactAssistantConversation({
			store: options.store,
			client: runtime.client,
			conversationId: conversation.id,
			systemPrompt: input.systemPrompt,
			model: runtime.modelAlias,
			maxTokens: runtime.maxTokens,
			signal: input.signal,
		});
		if (outcome === null) return;
		const payload: AssistantCompactionPayload = {
			status: "completed",
			compactionId: outcome.compaction.id,
			omittedCount: outcome.compaction.omittedMessageIds.length,
			beforeTokens: outcome.compaction.beforeTokens,
			afterTokens: outcome.compaction.afterTokens,
			error: null,
		};
		appendCompactionEvent(options.store, conversation.id, payload);
		input.onEvent(payload);
	} catch (error) {
		const payload: AssistantCompactionPayload = {
			status: "failed",
			compactionId: null,
			omittedCount: 0,
			beforeTokens: null,
			afterTokens: null,
			error: errorMessage(error),
		};
		appendCompactionEvent(options.store, conversation.id, payload);
		input.onEvent(payload);
		if (input.signal.aborted) throw error;
		options.log(`助手上下文压缩失败：${errorMessage(error)}`);
	} finally {
		release();
	}
}

/** 手动压缩：空闲时按给定要求生成摘要；运行中或已有压缩时返回 409。 */
export async function handleConversationCompact(
	req: IncomingMessage,
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	const conversation = requireConversation(options.store, id);
	if (conversation.status === "running" || options.runs.get(id) !== null) {
		throw new HttpError(409, "conflict", `助手会话正在运行：${id}`);
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["instructions"]);
	const request: CompactAssistantConversationRequest = {
		...(body.instructions === undefined
			? {}
			: { instructions: requireText(body.instructions, "instructions") }),
	};
	if (options.runtime === null) {
		throw new HttpError(500, "internal", "服务端没有配置渠道");
	}
	let runtime: AssistantRuntime;
	try {
		runtime = await options.runtime.get(conversation);
	} catch (error) {
		throw fieldError("modelAlias", errorMessage(error));
	}
	const skill = requireConversationSkill(conversation);
	const systemPrompt = buildAssistantSystemPrompt({
		skill: skill.id,
		instructions: skill.instructions,
	});
	const release = options.compactions.begin(id);
	if (release === null) {
		throw new HttpError(409, "conflict", `助手会话正在压缩：${id}`);
	}
	try {
		const outcome = await compactAssistantConversation({
			store: options.store,
			client: runtime.client,
			conversationId: id,
			systemPrompt,
			model: runtime.modelAlias,
			maxTokens: runtime.maxTokens,
			instructions: request.instructions ?? null,
		});
		if (outcome === null) {
			throw new HttpError(409, "conflict", "没有可以压缩的消息");
		}
		const payload: AssistantCompactionPayload = {
			status: "completed",
			compactionId: outcome.compaction.id,
			omittedCount: outcome.compaction.omittedMessageIds.length,
			beforeTokens: outcome.compaction.beforeTokens,
			afterTokens: outcome.compaction.afterTokens,
			error: null,
		};
		appendCompactionEvent(options.store, id, payload);
		const context: AssistantContextUsageView = estimateAssistantContext({
			systemPrompt,
			messages: options.store.getAssistantMessages(id),
			compaction: outcome.compaction,
			contextBudget: conversation.contextBudget,
		});
		const view: AssistantCompactView = {
			compaction: outcome.compaction,
			context,
		};
		options.eventHub?.publish("assistant.updated", {
			...(conversation.storyId === null
				? {}
				: { storyId: conversation.storyId }),
			detail: { conversationId: id, state: "compacted" },
		});
		sendJson(res, 200, view);
	} catch (error) {
		if (error instanceof HttpError) throw error;
		appendCompactionEvent(options.store, id, {
			status: "failed",
			compactionId: null,
			omittedCount: 0,
			beforeTokens: null,
			afterTokens: null,
			error: errorMessage(error),
		});
		throw new HttpError(
			500,
			"internal",
			`上下文压缩失败：${errorMessage(error)}`,
		);
	} finally {
		release();
	}
}

/**
 * `POST /api/assistant/conversations/:id/cancel`：中止正在运行的助手回合，
 * 等它把状态写成 cancelled 之后再返回实际状态。
 */
export async function handleConversationCancel(
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	requireConversation(options.store, id);
	const ticket = options.runs.get(id);
	if (ticket === null) {
		throw new HttpError(409, "conflict", `助手会话没有正在运行的任务：${id}`);
	}
	ticket.abort(new Error("玩家取消"));
	await ticket.done;
	const updated = requireConversation(options.store, id);
	const body: AssistantCancelView = {
		conversationId: id,
		status: updated.status,
	};
	sendJson(res, 200, body);
}

/**
 * `POST /api/assistant/conversations/:id/abort`：通过 DetachedStreamHub 显式中止。
 */
export async function handleConversationAbort(
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	requireConversation(options.store, id);
	const result = await options.runs.abortSession(
		id,
		"active",
		new Error("玩家取消"),
	);
	const updated = requireConversation(options.store, id);
	const body: AssistantAbortResultView = {
		conversationId: id,
		runId: result?.runId ?? "active",
		aborted: result?.aborted ?? false,
		status: updated.status,
	};
	sendJson(res, 200, body);
}
