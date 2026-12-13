import type {
	BackgroundHealth,
	BackgroundHealthLight,
	BackgroundReplayRequest,
	BackgroundReplayResult,
	DirectorInterferenceStats,
	LlmModelRole,
	ReplayMode,
	ReplayRunStatus,
	ReplayRunSummary,
	ReplayStaleBranch,
	RerollRateReport,
} from "@dramaticer/core";
import type { ApiErrorBody } from "./errors.js";
import type { JobHealthCounts } from "./story.js";
import type { ActiveTurnStatus } from "./turn.js";

export type {
	BackgroundHealthLight,
	BackgroundReplayRequest,
	BackgroundReplayResult,
	DirectorInterferenceStats,
	ReplayMode,
	ReplayRunStatus,
	ReplayRunSummary,
	RerollRateReport,
};

export type RerollRatesView = RerollRateReport;
export type DirectorInterferenceStatsView = DirectorInterferenceStats;

export type ReplayStaleBranchSummary = ReplayStaleBranch;

export interface BackgroundHealthView extends BackgroundHealth {
	readonly roles: readonly LlmModelRole[];
}

export type StoryHealthAlertKind =
	| "background_failed"
	| "replay_failed"
	| "lock_rejected"
	| "sandbox_rejected"
	| "stale_vectors"
	| "budget_deferred";

export type StoryHealthAlertSeverity = "warning" | "error";

/** 持久派生告警条目（R1/D15/U6：断线重连后从持久化状态重算，不依赖瞬时事件）。 */
export interface StoryHealthAlertDto {
	readonly id: string;
	readonly kind: StoryHealthAlertKind;
	readonly severity: StoryHealthAlertSeverity;
	readonly summary: string;
	readonly nodeId: string | null;
	readonly createdAt: string;
}

/** 故事持久健康快照 DTO（D15：含 healthCounts 与持久告警条列表）。 */
export interface StoryHealthSnapshotDto {
	readonly storyId: string;
	readonly light: BackgroundHealthLight;
	readonly paused: boolean;
	readonly healthCounts: JobHealthCounts;
	readonly alerts: readonly StoryHealthAlertDto[];
	readonly background: BackgroundHealthView;
	readonly updatedAt: string;
}

export interface StoryReplayRunsView {
	readonly storyId: string;
	readonly runs: readonly ReplayRunSummary[];
}

/** N-LLM 后台重放 SSE 事件名。 */
export const BACKGROUND_REPLAY_SSE_EVENT_NAMES = {
	started: "replay.started",
	progress: "replay.progress",
	completed: "replay.completed",
	error: "replay.error",
} as const;

export type BackgroundReplaySseEventName =
	(typeof BACKGROUND_REPLAY_SSE_EVENT_NAMES)[keyof typeof BACKGROUND_REPLAY_SSE_EVENT_NAMES];

export interface BackgroundReplayStartedPayload {
	readonly storyId: string;
	readonly startNodeId: string;
	readonly runId: string;
	readonly streamId: string;
}

export interface BackgroundReplayProgressPayload {
	readonly phase: string;
	readonly detail: string;
}

export interface BackgroundReplaySseEventMap {
	readonly "replay.started": BackgroundReplayStartedPayload;
	readonly "replay.progress": BackgroundReplayProgressPayload;
	readonly "replay.completed": BackgroundReplayResult;
	readonly "replay.error": ApiErrorBody;
}

export type BackgroundReplaySseEvent = {
	readonly [K in BackgroundReplaySseEventName]: {
		readonly event: K;
		readonly data: BackgroundReplaySseEventMap[K];
	};
}[BackgroundReplaySseEventName];

/** `GET /api/stories/:id/background/replay/active` 的状态快照。 */
export interface BackgroundReplayStatusView {
	readonly storyId: string;
	readonly startNodeId: string | null;
	readonly active: boolean;
	readonly status: ActiveTurnStatus;
	readonly runId: string | null;
	readonly lastSeq: number;
	readonly firstSeq: number;
	readonly startedAt: number | null;
	readonly finishedAt: number | null;
}

/** `POST /api/stories/:id/background/replay/:runId/abort` 的响应体。 */
export interface BackgroundReplayAbortResultView {
	readonly storyId: string;
	readonly runId: string;
	readonly aborted: boolean;
	readonly status: ActiveTurnStatus;
}

export type RuntimeComputeProfileDto = "lean" | "rich" | "abundant";

/** `GET/PUT /api/stories/:id/background/compute-profile` 响应（I11 / D18）。 */
export interface StoryComputeProfileResponse {
	readonly storyId: string;
	readonly profile: RuntimeComputeProfileDto;
	readonly manualByPlayer: boolean;
	readonly callsPerFloor: number | null;
	readonly uncapped: boolean;
	readonly allowTurnAuditDefault: boolean;
}

export interface StoryComputeProfileUpdateRequest {
	readonly profile: RuntimeComputeProfileDto;
	readonly manualByPlayer: boolean;
}

export interface StoryDisplayViewFloorItem {
	readonly nodeId: string;
	readonly role: "user" | "assistant";
	readonly displayText: string;
}

/** `POST /api/stories/:id/display-view` 派生显示视图响应（I4/I8：原文不变）。 */
export interface StoryDisplayViewResponse {
	readonly storyId: string;
	readonly floors: readonly StoryDisplayViewFloorItem[];
}
