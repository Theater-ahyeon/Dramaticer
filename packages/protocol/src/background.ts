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
