import {
	type AssistantChannelsSnapshot,
	type AssistantConversation,
	type AssistantDocsIndex,
	type AssistantSearchClient,
	type JsonObject,
	type StoryStore,
	assertAssistantCompactionThreshold,
	assertAssistantContextBudget,
	assertAssistantPermission,
	assertAssistantThinking,
	getAssistantSkill,
} from "@dramaticer/core";
import {
	type AssistantConversationView,
	type AssistantPermission,
	type AssistantSseEventMap,
	type AssistantThinking,
	isAssistantSkillId,
} from "@dramaticer/protocol";
import type { AssistantRuntimeManager } from "./assistant-runtime.js";
import {
	DetachedStreamHub,
	type DetachedStreamSession,
} from "./detached-stream-hub.js";
import type { ServerEventHub } from "./event-hub.js";
import { HttpError } from "./http.js";
import { fieldError, requireText } from "./routes-common.js";

export interface AssistantRouteOptions {
	readonly store: StoryStore;
	readonly maxJsonBodyBytes: number;
	/** 没有配置渠道时为 null，助手消息接口返回 500。 */
	readonly runtime: AssistantRuntimeManager | null;
	readonly runs: AssistantRunCoordinator;
	readonly compactions: AssistantCompactionCoordinator;
	readonly eventHub?: ServerEventHub | null;
	readonly loadDocsIndex: () => Promise<AssistantDocsIndex>;
	/** 显式开启联网搜索时才提供；没有时资料员工具里不注册 web_search。 */
	readonly searchClient?: AssistantSearchClient | null;
	/** 没有渠道文件时不提供，设置向导的渠道读取会失败。 */
	readonly readChannelsView?: () => Promise<AssistantChannelsSnapshot>;
	readonly heartbeatMs: number;
	/** 批准渠道动作时调用；没有渠道文件时为 null。 */
	readonly applyChannelsAction?: (payload: JsonObject) => Promise<void>;
	/** 批准生图配置动作时调用的可选校验器。 */
	readonly validateImageConfig?: (value: unknown, label?: string) => JsonObject;
	readonly now?: () => number;
	readonly log: (line: string) => void;
}

/** 同一助手会话同时只允许一次运行；取消用它找到正在执行的那一次。 */
export interface AssistantRunTicket {
	readonly signal: AbortSignal;
	abort(reason?: unknown): void;
	release(): void;
	/** 运行结束（无论成功、失败或取消）时完成。 */
	readonly done: Promise<void>;
}

export interface AssistantSessionMeta {
	readonly conversationId: string;
	readonly storyId: string | null;
}

export type AssistantStreamSession = DetachedStreamSession<
	AssistantSseEventMap,
	AssistantSessionMeta
>;

export class AssistantRunCoordinator {
	readonly #hub = new DetachedStreamHub<
		AssistantSseEventMap,
		AssistantSessionMeta
	>({
		idPrefix: "assistant",
		isThinkingEvent: (event) => event === "assistant.thinking.delta",
		isFirstTokenEvent: (event, data) =>
			event === "assistant.text.delta" &&
			(data as AssistantSseEventMap["assistant.text.delta"]).delta.length > 0,
	});

	hasAnyActive(): boolean {
		return this.#hub.hasAnyActive();
	}

	activeCount(): number {
		return this.#hub.activeCount();
	}

	beginSession(
		conversationId: string,
		options: {
			readonly storyId?: string | null;
			readonly heartbeatMs?: number;
			readonly now?: () => number;
		} = {},
	): AssistantStreamSession | null {
		return this.#hub.begin(conversationId, {
			meta: { conversationId, storyId: options.storyId ?? null },
			heartbeatMs: options.heartbeatMs,
			now: options.now,
		});
	}

	getSession(conversationId: string): AssistantStreamSession | null {
		return this.#hub.getSession(conversationId);
	}

	getActiveSession(conversationId: string): AssistantStreamSession | null {
		return this.#hub.getActiveSession(conversationId);
	}

	attachStream(
		conversationId: string,
		res: import("node:http").ServerResponse,
		options: { readonly fromSeq?: number; readonly runId?: string } = {},
	): Promise<void> | null {
		return this.#hub.attachStream(conversationId, res, options);
	}

	async abortSession(
		conversationId: string,
		runId = "active",
		reason: unknown = new Error("玩家取消"),
	) {
		return this.#hub.abortSession(conversationId, runId, reason);
	}

	begin(conversationId: string): AssistantRunTicket | null {
		const session = this.beginSession(conversationId);
		if (session === null) return null;
		return {
			signal: session.signal,
			abort: (reason?: unknown) => session.abort(reason),
			release: () => session.discard(),
			done: session.done,
		};
	}

	get(conversationId: string): AssistantRunTicket | null {
		const session = this.#hub.getActiveSession(conversationId);
		if (session === null) return null;
		return {
			signal: session.signal,
			abort: (reason?: unknown) => session.abort(reason),
			release: () => {},
			done: session.done,
		};
	}

	/** 服务端关闭时中止全部助手运行，并等它们写完状态。 */
	async abortAll(reason: unknown = new Error("服务端关闭")): Promise<void> {
		await this.#hub.abortAll(reason);
	}
}

/**
 * 同一会话同时只允许一次压缩：自动压缩在运行开始前执行，手动压缩在空闲时
 * 执行，两者共用这把锁。拿不到锁时自动压缩跳过，手动压缩返回 409。
 */
export class AssistantCompactionCoordinator {
	readonly #active = new Set<string>();

	begin(conversationId: string): (() => void) | null {
		if (this.#active.has(conversationId)) return null;
		this.#active.add(conversationId);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.#active.delete(conversationId);
		};
	}
}

export function requireConversation(
	store: StoryStore,
	id: string,
): AssistantConversation {
	const conversation = store.getAssistantConversation(id);
	if (conversation === null) {
		throw new HttpError(404, "not_found", `助手会话不存在：${id}`);
	}
	return conversation;
}

export function requireConversationSkill(conversation: AssistantConversation) {
	const skill = getAssistantSkill(conversation.skill);
	if (skill === null) {
		throw new HttpError(
			500,
			"internal",
			`助手会话 ${conversation.id} 的技能未注册：${conversation.skill}`,
		);
	}
	return skill;
}

export function toConversationView(
	conversation: AssistantConversation,
): AssistantConversationView {
	if (
		!isAssistantSkillId(conversation.skill) ||
		getAssistantSkill(conversation.skill) === null
	) {
		throw new HttpError(
			500,
			"internal",
			`助手会话 ${conversation.id} 的技能未注册：${conversation.skill}`,
		);
	}
	return {
		id: conversation.id,
		storyId: conversation.storyId,
		skill: conversation.skill,
		title: conversation.title,
		permission: conversation.permission,
		status: conversation.status,
		modelAlias: conversation.modelAlias,
		thinking: conversation.thinking,
		contextBudget: conversation.contextBudget,
		compactionThreshold: conversation.compactionThreshold,
		createdAt: conversation.createdAt,
		updatedAt: conversation.updatedAt,
		lastMessageAt: conversation.lastMessageAt,
	};
}

export function readNullableText(value: unknown, path: string): string | null {
	if (value === null) return null;
	return requireText(value, path);
}

export function readStoryIdQuery(url: URL): string | null {
	const value = url.searchParams.get("storyId");
	if (value === null) return null;
	return requireText(value, "storyId");
}

export function readLimit(url: URL, defaultValue: number): number {
	const raw = url.searchParams.get("limit");
	if (raw === null || raw.length === 0) return defaultValue;
	if (!/^\d+$/.test(raw)) {
		throw fieldError("limit", "limit 必须是正整数");
	}
	const value = Number(raw);
	if (value < 1 || value > 100) {
		throw fieldError("limit", "limit 必须在 1 到 100 之间");
	}
	return value;
}

export function readPermission(
	value: unknown,
	path: string,
): AssistantPermission {
	try {
		assertAssistantPermission(value, path);
		return value;
	} catch (error) {
		throw fieldError(path, errorMessage(error));
	}
}

export function readThinking(value: unknown, path: string): AssistantThinking {
	try {
		assertAssistantThinking(value, path);
		return value;
	} catch (error) {
		throw fieldError(path, errorMessage(error));
	}
}

export function readContextBudget(value: unknown, path: string): number {
	try {
		assertAssistantContextBudget(value, path);
		return value;
	} catch (error) {
		throw fieldError(path, errorMessage(error));
	}
}

export function readCompactionThreshold(value: unknown, path: string): number {
	try {
		assertAssistantCompactionThreshold(value, path);
		return value;
	} catch (error) {
		throw fieldError(path, errorMessage(error));
	}
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
