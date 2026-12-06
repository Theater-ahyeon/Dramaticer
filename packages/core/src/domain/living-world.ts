import type { JsonValue } from "../json.js";
import type { NpcAgenda } from "./director.js";

/** 玩家手动暂停幕后随机事件推进在 `story_kv` 中的键名（零 DDL 迁移）。 */
export const LIVING_WORLD_PAUSED_KV_KEY = "living_world.paused";

export interface LivingWorldPauseKvStore {
	getStoryValue(storyId: string, key: string): JsonValue | null;
	setStoryValue(storyId: string, key: string, value: JsonValue | null): void;
}

/** 读取玩家是否已手动暂停本故事的幕后随机事件推进。 */
export function isLivingWorldPaused(
	store: Pick<LivingWorldPauseKvStore, "getStoryValue">,
	storyId: string,
): boolean {
	return store.getStoryValue(storyId, LIVING_WORLD_PAUSED_KV_KEY) === true;
}

/** 设置玩家手动暂停/恢复本故事的幕后随机事件推进。 */
export function setLivingWorldPaused(
	store: Pick<LivingWorldPauseKvStore, "setStoryValue">,
	storyId: string,
	paused: boolean,
): boolean {
	store.setStoryValue(
		storyId,
		LIVING_WORLD_PAUSED_KV_KEY,
		paused ? true : null,
	);
	return paused;
}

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
	/** 是否由玩家手动暂停幕后事件推进。 */
	readonly paused?: boolean;
}

export interface OffscreenTickResult {
	readonly tickedCount: number;
	readonly hitCount: number;
	readonly llmCalls: number;
	readonly advancedEntityIds: readonly string[];
	readonly createdBeatIds: readonly string[];
}
