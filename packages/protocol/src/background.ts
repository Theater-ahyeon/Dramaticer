import type {
	BackgroundHealth,
	BackgroundHealthLight,
	BackgroundReplayRequest,
	BackgroundReplayResult,
	LlmModelRole,
	ReplayMode,
	ReplayRunStatus,
	ReplayRunSummary,
	ReplayStaleBranch,
} from "@dramaticer/core";

export type {
	BackgroundHealthLight,
	BackgroundReplayRequest,
	BackgroundReplayResult,
	ReplayMode,
	ReplayRunStatus,
	ReplayRunSummary,
};

export type ReplayStaleBranchSummary = ReplayStaleBranch;

export interface BackgroundHealthView extends BackgroundHealth {
	readonly roles: readonly LlmModelRole[];
}

export interface StoryReplayRunsView {
	readonly storyId: string;
	readonly runs: readonly ReplayRunSummary[];
}
