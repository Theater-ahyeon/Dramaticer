export const REPLAY_MODES = ["deterministic", "llm"] as const;
export type ReplayMode = (typeof REPLAY_MODES)[number];

export function isReplayMode(value: unknown): value is ReplayMode {
	return value === "deterministic" || value === "llm";
}

export const REPLAY_RUN_STATUSES = ["staging", "committed", "failed"] as const;
export type ReplayRunStatus = (typeof REPLAY_RUN_STATUSES)[number];

export function isReplayRunStatus(value: unknown): value is ReplayRunStatus {
	return value === "staging" || value === "committed" || value === "failed";
}

export interface ReplayRunSummary {
	readonly id: string;
	readonly storyId: string;
	readonly mode: ReplayMode;
	readonly status: ReplayRunStatus;
	readonly branchPathHash: string;
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly replayGeneration: number;
	readonly failedNodeId: string | null;
	readonly error: string | null;
	readonly createdAt: string;
	readonly committedAt: string | null;
}

export interface ReplayStaleBranch {
	readonly storyId: string;
	readonly branchHeadId: string;
	readonly startNodeId: string;
	readonly startFloorNo?: number | null;
	readonly branchStartNodeId?: string | null;
	readonly onCurrentBranch?: boolean;
	readonly replayRunId: string;
	readonly reason: string;
	readonly markedAt: string;
}

export interface ReplayRunNodeRecord {
	readonly replayRunId: string;
	readonly nodeId: string;
	readonly diffsReplayed: boolean;
	readonly eventsReplayed: boolean;
}

export interface BackgroundReplayRequest {
	readonly startNodeId: string;
	readonly mode: ReplayMode;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

export interface BackgroundReplayResult {
	readonly runId: string;
	readonly status: ReplayRunStatus;
	readonly mode: ReplayMode;
	readonly replayGeneration: number;
	readonly recomputedNodes: number;
	readonly staleBranchHeadIds: readonly string[];
	readonly failedNodeId?: string | null;
	readonly error?: string | null;
}

export interface CreateReplayRunInput {
	readonly id?: string;
	readonly storyId: string;
	readonly mode: ReplayMode;
	readonly status?: ReplayRunStatus;
	readonly branchPathHash: string;
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly replayGeneration: number;
	readonly failedNodeId?: string | null;
	readonly error?: string | null;
	readonly createdAt?: string;
	readonly committedAt?: string | null;
}

export interface UpsertReplayStaleBranchInput {
	readonly branchHeadId: string;
	readonly startNodeId: string;
	readonly reason: string;
}

export interface CommitReplayRunInput {
	readonly runId: string;
	readonly committedAt?: string;
	readonly nodes: readonly {
		readonly nodeId: string;
		readonly diffsReplayed: boolean;
		readonly eventsReplayed: boolean;
	}[];
	readonly staleBranches?: readonly UpsertReplayStaleBranchInput[];
	readonly clearStaleBranchHeadIds?: readonly string[];
}

export interface FailReplayRunInput {
	readonly runId: string;
	readonly failedNodeId: string | null;
	readonly error: string;
}

export interface ReplayUowPort {
	allocateNextGeneration(storyId: string): number;
	createReplayRun(input: CreateReplayRunInput): ReplayRunSummary;
	getReplayRun(id: string): ReplayRunSummary | null;
	getActiveStagingReplay(storyId: string): ReplayRunSummary | null;
	commitReplayRun(input: CommitReplayRunInput): ReplayRunSummary;
	failReplayRun(input: FailReplayRunInput): ReplayRunSummary;
	findSiblingLeafBranches(
		startNodeId: string,
		currentPathIds: ReadonlySet<string>,
	): string[];
	listReplayStaleBranches(storyId: string): ReplayStaleBranch[];
	clearReplayStaleBranches(
		storyId: string,
		branchHeadIds: readonly string[],
	): number;
}

export class ReplayConflictError extends Error {
	readonly statusCode = 409 as const;
	readonly code = "REPLAY_CONFLICT" as const;

	constructor(message = "后台重放正在进行中，请稍后再试") {
		super(message);
		this.name = "ReplayConflictError";
	}
}

export function isReplayConflictError(
	error: unknown,
): error is ReplayConflictError {
	return (
		error instanceof ReplayConflictError ||
		(typeof error === "object" &&
			error !== null &&
			(error as { readonly code?: unknown }).code === "REPLAY_CONFLICT")
	);
}
