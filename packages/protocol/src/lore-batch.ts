/** 世界书条目原子批量操作类型。 */
export const LORE_BATCH_ACTIONS = [
	"enable",
	"disable",
	"set_constant",
	"unset_constant",
	"delete",
] as const;

export type LoreBatchAction = (typeof LORE_BATCH_ACTIONS)[number];

/** `POST /api/stories/:id/lore/batch` 请求体。 */
export interface LoreBatchRequest {
	readonly action: LoreBatchAction;
	readonly entryIds: readonly string[];
}

/** `POST /api/stories/:id/lore/batch` 响应体。 */
export interface LoreBatchResponse {
	readonly storyId: string;
	readonly action: LoreBatchAction;
	readonly updatedCount: number;
	readonly loreRevision: number;
}
