import type {
	AssistantThinking,
	WorldsmithAxiomDraft,
	WorldsmithDraft,
	WorldsmithEntityDraft,
	WorldsmithMessage,
	WorldsmithMessageToolCall,
	WorldsmithOpenThreadDraft,
	WorldsmithRelationDraft,
	WorldsmithSession,
	WorldsmithSessionStatus,
	WorldsmithSessionSummary,
	WorldsmithSkillDraft,
} from "@dramaticer/core";
import type { SkillAudienceDto } from "./skills.js";
import type { StoryView } from "./story.js";
import type { ActiveTurnStatus } from "./turn.js";

export type {
	SkillAudienceDto,
	WorldsmithAxiomDraft,
	WorldsmithEntityDraft,
	WorldsmithOpenThreadDraft,
	WorldsmithRelationDraft,
	WorldsmithSessionStatus,
	WorldsmithSkillDraft,
};

export type WorldsmithDraftView = WorldsmithDraft;
export type WorldsmithMessageToolCallView = WorldsmithMessageToolCall;
export type WorldsmithMessageView = WorldsmithMessage;
export type WorldsmithSessionSummaryView = WorldsmithSessionSummary;
export type WorldsmithSessionView = WorldsmithSession;

export interface WorldsmithSessionListResponse {
	readonly sessions: readonly WorldsmithSessionSummaryView[];
}

export interface CreateWorldsmithSessionRequest {
	readonly title?: string;
	readonly modelAlias?: string | null;
	readonly thinking?: AssistantThinking;
	readonly seedPrompt?: string;
}

export interface UpdateWorldsmithSessionRequest {
	readonly title?: string;
	readonly modelAlias?: string | null;
	readonly thinking?: AssistantThinking;
	readonly draft?: Partial<WorldsmithDraftView>;
}

export interface WorldsmithTurnRequest {
	readonly text: string;
	readonly modelAlias?: string | null;
	readonly thinking?: AssistantThinking;
}

export interface WorldsmithCancelResponse {
	readonly session: WorldsmithSessionView;
	readonly cancelled: boolean;
}

/** `GET /api/worldsmith/sessions/:id/turns/active` 的状态快照。 */
export interface WorldsmithActiveTurnStatusView {
	readonly sessionId: string;
	readonly active: boolean;
	readonly status: ActiveTurnStatus;
	readonly runId: string | null;
	readonly lastSeq: number;
	readonly firstSeq: number;
	readonly startedAt: number | null;
	readonly finishedAt: number | null;
}

/** `POST /api/worldsmith/sessions/:id/turns/abort` 的响应体。 */
export interface WorldsmithAbortResultView {
	readonly sessionId: string;
	readonly runId: string;
	readonly aborted: boolean;
	readonly status: ActiveTurnStatus;
}

export interface WorldsmithFinalizeRequest {
	readonly title?: string;
	readonly personaId?: string | null;
	readonly personaText?: string;
	readonly forceNew?: boolean;
}

export interface WorldsmithFinalizeResult {
	readonly session: WorldsmithSessionView;
	readonly story: StoryView;
}

export interface WorldsmithDeleteResponse {
	readonly id: string;
	readonly deleted: boolean;
}

export interface ParseWorldsmithSkillRequest {
	readonly markdown: string;
	readonly fallbackName?: string;
}

export interface ParseWorldsmithSkillResponse {
	readonly skill: WorldsmithSkillDraft;
}

export const WORLDSMITH_SSE_EVENT_NAMES = {
	status: "status",
	token: "token",
	thinking: "thinking",
	toolStart: "tool_start",
	toolDone: "tool_done",
	draftUpdated: "draft_updated",
	done: "done",
	error: "error",
} as const;

export type WorldsmithSseEventName =
	(typeof WORLDSMITH_SSE_EVENT_NAMES)[keyof typeof WORLDSMITH_SSE_EVENT_NAMES];

export interface WorldsmithSseEventMap {
	readonly status: { readonly status: WorldsmithSessionStatus };
	readonly token: { readonly delta: string };
	readonly thinking: { readonly delta: string };
	readonly tool_start: { readonly name: string; readonly detail: string };
	readonly tool_done: {
		readonly name: string;
		readonly ok: boolean;
		readonly error: string | null;
	};
	readonly draft_updated: { readonly draft: WorldsmithDraftView };
	readonly done: {
		readonly session: WorldsmithSessionView;
		readonly message: WorldsmithMessageView | null;
	};
	readonly error: { readonly message: string };
}

export type WorldsmithSseEvent = {
	readonly [K in WorldsmithSseEventName]: {
		readonly event: K;
		readonly data: WorldsmithSseEventMap[K];
	};
}[WorldsmithSseEventName];
