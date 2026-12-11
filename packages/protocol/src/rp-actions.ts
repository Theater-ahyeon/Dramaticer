import type {
	LlmStopReason,
	LlmUsage,
	NodeAttachmentRecord,
	NodeFlagsRecord,
	PlayerEdit,
	TimelineNode,
} from "@dramaticer/core";

export type NodeAttachmentKind = "image" | "audio" | "file";
import type { ApiErrorBody } from "./errors.js";
import type {
	ActiveTurnStatus,
	ActiveTurnStatusView,
	TextDeltaPayload,
	ThinkingDeltaPayload,
} from "./turn.js";

/** `POST /api/stories/:id/impersonate` 请求体。 */
export interface ImpersonateRequest {
	readonly anchorNodeId?: string | null;
	readonly draftHint?: string | null;
	readonly maxHistoryFloors?: number;
	readonly maxTokens?: number;
	readonly temperature?: number;
}

/** 玩家代笔流式 SSE 事件名。 */
export const IMPERSONATE_SSE_EVENT_NAMES = {
	started: "impersonate.started",
	textDelta: "text.delta",
	thinkingDelta: "thinking.delta",
	completed: "impersonate.completed",
	error: "impersonate.error",
} as const;

export type ImpersonateSseEventName =
	(typeof IMPERSONATE_SSE_EVENT_NAMES)[keyof typeof IMPERSONATE_SSE_EVENT_NAMES];

export interface ImpersonateStartedPayload {
	readonly storyId: string;
	readonly anchorNodeId: string | null;
}

export interface ImpersonateCompletedPayload {
	readonly storyId: string;
	readonly text: string;
	readonly reasoning: string;
	readonly model: string;
	readonly channel: string | null;
	readonly usage: LlmUsage;
	readonly stopReason: LlmStopReason;
	readonly droppedParams?: readonly string[];
}

export interface ImpersonateSseEventMap {
	readonly "impersonate.started": ImpersonateStartedPayload;
	readonly "text.delta": TextDeltaPayload;
	readonly "thinking.delta": ThinkingDeltaPayload;
	readonly "impersonate.completed": ImpersonateCompletedPayload;
	readonly "impersonate.error": ApiErrorBody;
}

export type ImpersonateSseEvent = {
	readonly [K in ImpersonateSseEventName]: {
		readonly event: K;
		readonly data: ImpersonateSseEventMap[K];
	};
}[ImpersonateSseEventName];

/** `PATCH /api/nodes/:id/flags` 请求体。 */
export interface UpdateNodeFlagsRequest {
	readonly hiddenFromPrompt?: boolean;
	readonly branchArchived?: boolean;
}

/** `PATCH /api/nodes/:id/flags` 响应体。 */
export interface NodeFlagsUpdateResponse {
	readonly storyId: string;
	readonly nodeId: string;
	readonly flags: NodeFlagsRecord;
	readonly editRevision: number;
	readonly headRevision: number;
}

/** `POST /api/nodes/:id/edit-keep-downstream` 请求体。 */
export interface EditKeepDownstreamRequest {
	readonly raw: string;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

/** `POST /api/nodes/:id/edit-keep-downstream` 响应体。 */
export interface EditKeepDownstreamResponse {
	readonly storyId: string;
	readonly rootNode: TimelineNode;
	readonly headNode: TimelineNode;
	readonly clonedNodeCount: number;
	readonly remappedNodeIds: Readonly<Record<string, string>>;
	readonly headRevision: number;
	readonly editRevision: number;
}

/** `POST /api/stories/:id/undo-edit` 请求体（D17 乐观锁事件溯源撤销）。 */
export interface UndoPlayerEditRequest {
	readonly expectedEditRevision: number;
	readonly editId?: number;
	readonly nodeId?: string | null;
	readonly note?: string | null;
}

/** `POST /api/stories/:id/undo-edit` 响应体。 */
export interface UndoPlayerEditResponse {
	readonly storyId: string;
	readonly undoneEditId: number;
	readonly reverseEdit: PlayerEdit;
	readonly editRevision: number;
	readonly headRevision: number;
}

/** `POST /api/nodes/:id/attachments` 请求体。 */
export interface CreateNodeAttachmentRequest {
	readonly mediaId: string;
	readonly kind?: NodeAttachmentKind;
	readonly mimeType?: string;
	readonly filename?: string;
	readonly caption?: string;
}

/** `POST /api/nodes/:id/attachments` 响应体。 */
export interface NodeAttachmentCreateResponse {
	readonly storyId: string;
	readonly nodeId: string;
	readonly attachment: NodeAttachmentRecord;
}

/** `GET /api/nodes/:id/attachments` 响应体。 */
export interface NodeAttachmentsListResponse {
	readonly storyId: string;
	readonly nodeId: string;
	readonly attachments: readonly NodeAttachmentRecord[];
}

/** `GET /api/stories/:id/turns/attach`（非 SSE JSON 模式）的只读旁观视图。 */
export interface ActiveTurnAttachView extends ActiveTurnStatusView {
	readonly readOnly: true;
	readonly ownerClientId: string | null;
	readonly takeoverCount: number;
}

/** `POST /api/stories/:id/turns/takeover` 请求体。 */
export interface ActiveTurnTakeoverRequest {
	readonly clientId: string;
}

/** `POST /api/stories/:id/turns/takeover` 响应体。 */
export interface ActiveTurnTakeoverResponse {
	readonly storyId: string;
	readonly runId: string;
	readonly previousOwnerClientId: string | null;
	readonly ownerClientId: string;
	readonly takeoverCount: number;
	readonly status: ActiveTurnStatus;
	readonly lastSeq: number;
}
