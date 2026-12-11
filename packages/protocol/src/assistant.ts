import type {
	AssistantAction,
	AssistantCompaction,
	AssistantContextUsage,
	AssistantConversation,
	AssistantConversationStatus,
	AssistantEvent,
	AssistantMessage,
	AssistantPermission,
	AssistantThinking,
	DeepTurnStopReason,
	JsonObject,
	JsonValue,
	LlmUsage,
} from "@dramaticer/core";

/** 应用内助手的技能 id；未注册的技能在创建会话时被拒绝。 */
export const ASSISTANT_SKILL_IDS = [
	"troubleshoot",
	"ledger_revision",
	"strategy",
	"research",
	"card_workshop",
	"setup_wizard",
	"guide",
] as const;

export type AssistantSkillId = (typeof ASSISTANT_SKILL_IDS)[number];

export function isAssistantSkillId(value: unknown): value is AssistantSkillId {
	return (
		typeof value === "string" &&
		(ASSISTANT_SKILL_IDS as readonly string[]).includes(value)
	);
}

/** `GET /api/assistant/skills` 的响应。 */
export interface AssistantSkillView {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly defaultPermission: AssistantPermission;
	/** 技能白名单里的工具名；本次运行不会发送白名单以外的工具。 */
	readonly tools: readonly string[];
}

export interface AssistantSkillListView {
	readonly skills: readonly AssistantSkillView[];
}

/** 会话与消息的响应形状与 core 的领域类型一致，界面直接使用。 */
export type AssistantConversationView = AssistantConversation;
export type AssistantMessageView = AssistantMessage;
export type AssistantEventView = AssistantEvent;
export type {
	AssistantConversationStatus,
	AssistantPermission,
	AssistantThinking,
} from "@dramaticer/core";

/** `POST /api/assistant/conversations` 的请求体。 */
export interface CreateAssistantConversationRequest {
	/** 省略表示不关联故事。 */
	readonly storyId?: string | null;
	readonly skill: AssistantSkillId;
	/** 省略时使用默认标题。 */
	readonly title?: string;
	readonly permission?: AssistantPermission;
	readonly modelAlias?: string | null;
	readonly thinking?: AssistantThinking;
	readonly contextBudget?: number;
	readonly compactionThreshold?: number;
}

/** `PATCH /api/assistant/conversations/:id` 的请求体；只修改提供的字段。 */
export interface UpdateAssistantConversationRequest {
	readonly title?: string;
	readonly skill?: AssistantSkillId;
	readonly permission?: AssistantPermission;
	readonly modelAlias?: string | null;
	readonly thinking?: AssistantThinking;
	readonly contextBudget?: number;
	readonly compactionThreshold?: number;
}

/** 一次搜索命中；检索词出现在标题或消息正文里，片段已经带标记。 */
export interface AssistantConversationMatch {
	readonly matchedIn: "title" | "message";
	readonly snippet: string;
	/** 命中消息的序号；标题命中为 null。 */
	readonly messageOrdinal: number | null;
	/** FTS5 的 bm25 原始分数，越小越相关；标题命中为 0。 */
	readonly score: number;
}

/**
 * `GET /api/assistant/conversations` 的响应。带 `query` 时 `matches` 与
 * `conversations` 一一对应；不带查询词时省略。
 */
export interface AssistantConversationListView {
	readonly conversations: readonly AssistantConversationView[];
	readonly matches?: readonly AssistantConversationMatch[];
}

/** 压缩记录与上下文用量的响应形状与 core 的领域类型一致。 */
export type AssistantCompactionView = AssistantCompaction;
export type AssistantContextUsageView = AssistantContextUsage;
export type {
	AssistantCompaction,
	AssistantContextPart,
	AssistantContextPartId,
	AssistantContextUsage,
} from "@dramaticer/core";

/** `GET /api/assistant/conversations/:id` 的响应：会话、全部消息与上下文占用。 */
export interface AssistantConversationDetailView {
	readonly conversation: AssistantConversationView;
	readonly messages: readonly AssistantMessageView[];
	/** 最新一次压缩；没有压缩过时为 null。 */
	readonly compaction: AssistantCompactionView | null;
	/** 下一次请求的上下文占用；`percent` 与压缩阈值同一个口径。 */
	readonly context: AssistantContextUsageView;
}

/** `POST /api/assistant/conversations/:id/compact` 的请求体。 */
export interface CompactAssistantConversationRequest {
	/** 可选的手动压缩要求；自动压缩不带。 */
	readonly instructions?: string;
}

/** 手动压缩的响应：新记录与压缩后的上下文占用。 */
export interface AssistantCompactView {
	readonly compaction: AssistantCompactionView;
	readonly context: AssistantContextUsageView;
}

/** `GET /api/assistant/conversations/:id/status` 的响应。 */
export interface AssistantConversationStatusView {
	readonly conversationId: string;
	readonly status: AssistantConversationStatus;
	/** 已写入的最后一个事件序号；没有事件时为 0。 */
	readonly lastEventSeq: number;
	readonly updatedAt: string;
	readonly lastMessageAt: string | null;
	/** DetachedStreamHub 实时会话状态（活跃或终端保留窗口内）。 */
	readonly active?: boolean;
	readonly streamId?: string | null;
	readonly firstSeq?: number;
	readonly lastSeq?: number;
}

/** `GET /api/assistant/conversations/:id/events?after=<seq>` 的响应。 */
export interface AssistantConversationEventsView {
	readonly conversationId: string;
	readonly after: number;
	/** 读取后已经写入的最后一个事件序号，用作下一次续读的起点。 */
	readonly lastSeq: number;
	readonly events: readonly AssistantEventView[];
}

/** 待确认动作的响应形状与 core 的领域类型一致。 */
export type AssistantActionView = AssistantAction;
export type {
	AssistantActionKind,
	AssistantActionStatus,
} from "@dramaticer/core";

/** `GET /api/assistant/actions` 的响应。 */
export interface AssistantActionListView {
	readonly actions: readonly AssistantActionView[];
}

/** 批准后返回动作的最新状态。 */
export interface AssistantActionDecisionView {
	readonly action: AssistantActionView;
}

/** `POST /api/assistant/actions/:id/reject` 的请求体。 */
export interface RejectAssistantActionRequest {
	readonly reason: string;
}

/** 助手事件种类的载荷；运行时写库与 SSE 推送共用这套形状。 */
export interface AssistantStartedPayload {
	readonly conversationId: string;
	readonly skill: string;
}

export interface AssistantTextDeltaPayload {
	readonly delta: string;
}

export interface AssistantThinkingDeltaPayload {
	readonly delta: string;
}

export interface AssistantToolCallPayload {
	readonly name: string;
	readonly arguments: JsonObject;
}

export interface AssistantToolResultPayload {
	readonly name: string;
	readonly ok: boolean;
	readonly result: JsonValue;
}

export interface AssistantPermissionDeniedPayload {
	readonly name: string;
	/** 被拒绝的工具权限级别。 */
	readonly permission: string;
	readonly reason: string;
}

export interface AssistantUsagePayload {
	readonly usage: LlmUsage;
}

/** 自动或手动压缩的结果；失败时原消息保持不变。 */
export interface AssistantCompactionPayload {
	readonly status: "completed" | "failed";
	readonly compactionId: string | null;
	readonly omittedCount: number;
	readonly beforeTokens: number | null;
	readonly afterTokens: number | null;
	readonly error: string | null;
}

export interface AssistantCompletedPayload {
	readonly status: AssistantConversationStatus;
	/** 运行怎么结束的：正常完成、工具次数、时长或中止。 */
	readonly stopReason: DeepTurnStopReason;
}

export interface AssistantErrorPayload {
	readonly message: string;
}

export interface AssistantEventPayloadMap {
	readonly started: AssistantStartedPayload;
	readonly "text.delta": AssistantTextDeltaPayload;
	readonly "thinking.delta": AssistantThinkingDeltaPayload;
	readonly "tool.call": AssistantToolCallPayload;
	readonly "tool.result": AssistantToolResultPayload;
	readonly "permission.denied": AssistantPermissionDeniedPayload;
	readonly usage: AssistantUsagePayload;
	readonly compaction: AssistantCompactionPayload;
	readonly completed: AssistantCompletedPayload;
	readonly error: AssistantErrorPayload;
}

/** `POST /api/assistant/conversations/:id/messages` 的请求体。 */
export interface SendAssistantMessageRequest {
	readonly text: string;
}

/** `POST /api/assistant/conversations/:id/cancel` 的响应。 */
export interface AssistantCancelView {
	readonly conversationId: string;
	readonly status: AssistantConversationStatus;
}

/** `POST /api/assistant/conversations/:id/abort` 的响应。 */
export interface AssistantAbortResultView {
	readonly conversationId: string;
	readonly runId: string;
	readonly aborted: boolean;
	readonly status: AssistantConversationStatus;
}

/**
 * 助手 SSE 的事件名。与剧情回合的 `text.delta`、`tool.call` 分开命名，
 * 两套事件的载荷形状不同，客户端不需要区分来源。
 */
export const ASSISTANT_SSE_EVENT_NAMES = {
	started: "assistant.started",
	textDelta: "assistant.text.delta",
	thinkingDelta: "assistant.thinking.delta",
	toolCall: "assistant.tool.call",
	toolResult: "assistant.tool.result",
	permissionDenied: "assistant.permission.denied",
	usage: "assistant.usage",
	compaction: "assistant.compaction",
	completed: "assistant.completed",
	error: "assistant.error",
} as const;

export type AssistantSseEventName =
	(typeof ASSISTANT_SSE_EVENT_NAMES)[keyof typeof ASSISTANT_SSE_EVENT_NAMES];

export interface AssistantSseEventMap {
	"assistant.started": AssistantStartedPayload;
	"assistant.text.delta": AssistantTextDeltaPayload;
	"assistant.thinking.delta": AssistantThinkingDeltaPayload;
	"assistant.tool.call": AssistantToolCallPayload;
	"assistant.tool.result": AssistantToolResultPayload;
	"assistant.permission.denied": AssistantPermissionDeniedPayload;
	"assistant.usage": AssistantUsagePayload;
	"assistant.compaction": AssistantCompactionPayload;
	"assistant.completed": AssistantCompletedPayload;
	"assistant.error": AssistantErrorPayload;
}
