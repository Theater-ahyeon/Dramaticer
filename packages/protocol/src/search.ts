import type { TimelineRole } from "@dramaticer/core";
import type { StoryView } from "./story.js";

/** 全局跨故事检索的单条命中类型。 */
export type GlobalSearchHitKind = "prose" | "entity" | "world_axiom" | "lore";

/** 全局跨故事检索的分组键：故事正文 / 记忆百科 / 世界设定。 */
export type GlobalSearchGroupKey = "prose" | "memory" | "world";

/** `GET /api/search` 单条跨故事命中项。 */
export interface GlobalSearchHitView {
	readonly id: string;
	readonly kind: GlobalSearchHitKind;
	readonly storyId: string;
	readonly storyTitle: string;
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly entityId: string | null;
	readonly entryId: string | null;
	readonly title: string;
	readonly snippet: string;
	readonly role?: TimelineRole;
}

/** `GET /api/search` 按内容类别聚合的分组。 */
export interface GlobalSearchGroupView {
	readonly key: GlobalSearchGroupKey;
	readonly label: string;
	readonly hits: readonly GlobalSearchHitView[];
}

/** `GET /api/search?q=<kw>&limit=30` 响应体。 */
export interface GlobalSearchResponse {
	readonly query: string;
	readonly total: number;
	readonly groups: readonly GlobalSearchGroupView[];
}

/** 同世界开新局写入 `story_kv["story.world_origin"]` 的来源世界回链视图。 */
export interface StoryWorldOriginView {
	readonly storyId: string;
	readonly storyTitle: string;
	readonly clonedAt: string;
	readonly includeLore: boolean;
}

/** `POST /api/stories/:id/clone-world` 请求体。 */
export interface CloneStoryWorldRequest {
	readonly title?: string;
	readonly includeLore?: boolean;
}

/** 同世界开新局复制的资源统计摘要。 */
export interface CloneStoryWorldSummaryView {
	readonly axioms: number;
	readonly entities: number;
	readonly profiles: number;
	readonly relations: number;
	readonly loreEntries: number;
	readonly mediaFiles: number;
	readonly openingCandidates: number;
	readonly rules: number;
}

/** `POST /api/stories/:id/clone-world` 响应体。 */
export interface CloneStoryWorldResponse {
	readonly story: StoryView;
	readonly origin: StoryWorldOriginView;
	readonly summary: CloneStoryWorldSummaryView;
}
