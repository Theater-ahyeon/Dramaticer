import type {
	NpcAgenda,
	PendingWorldBeat,
	PendingWorldBeatStatus,
	RhythmLockStatus,
} from "@dramaticer/core";

export type { PendingWorldBeatStatus };
export type WorldBeatStatus = PendingWorldBeatStatus;

export interface NpcAgendaView extends NpcAgenda {
	readonly entityName: string;
}
export type PendingWorldBeatView = PendingWorldBeat;
export type StoryRhythmStatusView = RhythmLockStatus;

/** `GET /api/stories/:id/living-world` 的响应。 */
export interface LivingWorldStateView {
	readonly storyId: string;
	readonly agendas: readonly NpcAgendaView[];
	readonly beats: readonly PendingWorldBeatView[];
	readonly rhythm: StoryRhythmStatusView;
	/** 玩家是否已手动暂停本故事的幕后随机事件推进。 */
	readonly paused?: boolean;
}

/** `POST /api/stories/:id/living-world/beats/:beatId` 的请求体。 */
export interface UpdateWorldBeatRequest {
	readonly action: "dismiss" | "surface";
}

/** `POST /api/stories/:id/living-world/pause` 的请求体。 */
export interface UpdateLivingWorldPauseRequest {
	readonly paused: boolean;
}
