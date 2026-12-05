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
