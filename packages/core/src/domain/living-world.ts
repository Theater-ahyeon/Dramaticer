import type { NpcAgenda } from "./director.js";

/** 第一层 0-LLM 确定性时钟命中的原因。 */
export type AgendaTriggerReason =
	| "dueAtStoryTime"
	| "triggerLocation"
	| "triggerEventTag";

export interface AgendaTriggerHit {
	readonly agenda: NpcAgenda;
	readonly reasons: readonly AgendaTriggerReason[];
}

export const PENDING_WORLD_BEAT_VISIBILITIES = [
	"offscreen",
	"rumor",
	"approach",
] as const;
export type PendingWorldBeatVisibility =
	(typeof PENDING_WORLD_BEAT_VISIBILITIES)[number];

export const PENDING_WORLD_BEAT_STATUSES = [
	"pending",
	"queued",
	"surfaced",
	"dismissed",
	"expired",
] as const;
export type PendingWorldBeatStatus =
	(typeof PENDING_WORLD_BEAT_STATUSES)[number];

/** 第三层受节奏锁调控的待触发幕后提案。 */
export interface PendingWorldBeat {
	readonly id: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly entityId: string | null;
	readonly title: string;
	readonly summary: string;
	readonly suggestedHook: string;
	readonly visibility: PendingWorldBeatVisibility;
	readonly status: PendingWorldBeatStatus;
	readonly storyTime: string | null;
	readonly surfacedNodeId: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface NewPendingWorldBeatInput {
	readonly id?: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly entityId?: string | null;
	readonly title: string;
	readonly summary: string;
	readonly suggestedHook?: string;
	readonly visibility: PendingWorldBeatVisibility;
	readonly storyTime?: string | null;
	readonly createdAt?: string;
}

export type StoryRhythmPhase =
	| "setup"
	| "escalate"
	| "climax"
	| "breathe"
	| "intimacy";

/** 确定性节奏锁状态：高潮或亲密场次缓行，不强行破门抢戏。 */
export interface RhythmLockStatus {
	readonly phase: StoryRhythmPhase;
	readonly throttled: boolean;
	readonly reason: string;
	readonly sceneEnds: boolean;
}

export interface OffscreenTickResult {
	readonly tickedCount: number;
	readonly hitCount: number;
	readonly llmCalls: number;
	readonly advancedEntityIds: readonly string[];
	readonly createdBeatIds: readonly string[];
}
