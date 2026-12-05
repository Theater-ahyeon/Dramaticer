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
}

/** `POST /api/stories/:id/living-world/beats/:beatId` 的请求体。 */
export interface UpdateWorldBeatRequest {
	readonly action: "dismiss" | "surface";
}
