import type {
	CanonBaseEntry,
	CanonChapterExtractionStatus,
	CanonChapterKind,
	CanonChapterRecord,
	CanonChapterSplitResult,
	CanonChapterUpdate,
	CanonChunkPlan,
	CanonChunkProgress,
	CanonEntityKind,
	CanonEventEditRecord,
	CanonExtractedEvent,
	CanonExtractedFact,
	CanonExtractedVoice,
	CanonIdentityKind,
	CanonPlayerPage,
	CanonWindowMode,
	NewCanonChapter,
} from "./types.js";

export interface CreateCanonBookInput {
	readonly id?: string;
	readonly title: string;
	readonly filename?: string | null;
	readonly encoding: string;
	readonly chapters: readonly NewCanonChapter[];
	readonly createdAt?: string;
}

export type { CanonChapterSplitResult, CanonChapterUpdate };

/** 名册重建与块结果写入的输入；章节锚点在这里一并带上（I12）。 */
export interface CanonEntityInput {
	readonly name: string;
	readonly aliases: readonly string[];
	readonly kind: CanonEntityKind;
	readonly chapterOrdinal: number;
}

export interface CanonChunkResultsInput {
	readonly bookId: string;
	readonly chapterId: string;
	readonly chapterOrdinal: number;
	readonly events: readonly CanonExtractedEvent[];
	readonly voices: readonly CanonExtractedVoice[];
	readonly facts: readonly CanonExtractedFact[];
}

export interface CanonChapterExtractionPatch {
	readonly status: CanonChapterExtractionStatus;
	readonly chunks: readonly CanonChunkProgress[];
	readonly lastError: string | null;
	readonly tokens: number;
}

export interface CanonChapterExtractionDefaults {
	readonly chapterOrdinal: number;
	readonly chunks: readonly CanonChunkPlan[];
}

/** 汇编写回的实体页；书 id 由 store 补齐。 */
export interface CanonCompiledEntityInput {
	readonly name: string;
	readonly aliases: readonly string[];
	readonly kind: CanonEntityKind;
	readonly lead: string;
	readonly base: string;
	readonly baseEntries: readonly CanonBaseEntry[];
	readonly firstChapterOrdinal: number;
	readonly lastChapterOrdinal: number;
}

/** 主时间线顺序与关键转折一起写回，避免两次全表扫描。 */
export interface CanonEventTimelinePatch {
	readonly eventId: number;
	readonly timelineOrder: number | null;
	readonly isTurningPoint: boolean;
}

export interface SaveStoryCanonBindingInput {
	readonly storyId: string;
	readonly bookId: string;
	readonly startEventId: number;
	readonly startChapterOrdinal: number;
	readonly identityKind: CanonIdentityKind;
	readonly playerEntityName: string;
	readonly playerPage: CanonPlayerPage | null;
	readonly allowFullBookSpoilers?: boolean;
	readonly windowMode?: CanonWindowMode;
	readonly createdAt?: string;
}

export interface CanonStorySettingsUpdate {
	readonly allowFullBookSpoilers?: boolean;
	readonly windowMode?: CanonWindowMode;
	readonly pendingAdvance?: number;
}

export interface SaveCanonCursorInput {
	readonly storyId: string;
	readonly nodeId: string;
	readonly eventId: number;
	readonly eventOrdinal: number;
	readonly chapterOrdinal: number;
	readonly fromHere?: boolean;
	readonly createdAt?: string;
}

export interface AppendCanonEventEditInput {
	readonly storyId: string;
	readonly eventId: number;
	/** 产生这一版的楼层；null 表示对所有分支可见。 */
	readonly nodeId: string | null;
	readonly field: CanonEventEditRecord["field"];
	readonly value: unknown;
	readonly source: CanonEventEditRecord["source"];
	readonly note?: string | null;
	readonly createdAt?: string;
}

export interface CanonBookRow {
	readonly id: string;
	readonly title: string;
	readonly filename: string | null;
	readonly encoding: string;
	readonly char_count: number;
	readonly chapter_count: number;
	readonly status: string;
	readonly has_text: number;
	readonly created_at: string;
}

export interface CanonChapterRow {
	readonly id: string;
	readonly book_id: string;
	readonly ordinal: number;
	readonly volume_title: string | null;
	readonly title: string;
	readonly kind: string;
	readonly paragraphs: string;
	readonly paragraph_count: number;
	readonly char_count: number;
	readonly created_at: string;
}

export interface CanonExtractionRow {
	readonly book_id: string;
	readonly status: string;
	readonly model: string | null;
	readonly total_chapters: number;
	readonly done_chapters: number;
	readonly failed_chapters: number;
	readonly llm_calls: number;
	readonly llm_tokens: number;
	readonly last_error: string | null;
	readonly started_at: string | null;
	readonly updated_at: string;
}

export interface CanonChapterExtractionRow {
	readonly chapter_id: string;
	readonly book_id: string;
	readonly chapter_ordinal: number;
	readonly status: string;
	readonly chunks: string;
	readonly last_error: string | null;
	readonly tokens: number;
	readonly updated_at: string;
}

export interface CanonEntityRow {
	readonly book_id: string;
	readonly name: string;
	readonly aliases: string;
	readonly kind: string;
	readonly first_chapter_ordinal: number;
	readonly last_chapter_ordinal: number;
}

export interface CanonEventRow {
	readonly id: number;
	readonly book_id: string;
	readonly chapter_id: string;
	readonly chapter_ordinal: number;
	readonly seq: number;
	readonly title: string;
	readonly summary: string;
	readonly digest: string;
	readonly participants: string;
	readonly location: string | null;
	readonly time_text: string | null;
	readonly paragraph_start: number;
	readonly paragraph_end: number;
	readonly is_interlude: number;
	readonly timeline_order: number | null;
	readonly is_turning_point: number;
	readonly created_at: string;
}

export interface CanonVoiceRow {
	readonly id: number;
	readonly book_id: string;
	readonly chapter_id: string;
	readonly chapter_ordinal: number;
	readonly ordinal: number;
	readonly character: string;
	readonly kind: string;
	readonly text: string;
	readonly created_at: string;
}

export interface CanonFactRow {
	readonly id: number;
	readonly book_id: string;
	readonly chapter_id: string;
	readonly chapter_ordinal: number;
	readonly entity_name: string;
	readonly aliases: string;
	readonly entity_kind: string;
	readonly fact: string;
	readonly created_at: string;
}

export interface CanonCompilationRow {
	readonly book_id: string;
	readonly status: string;
	readonly model: string | null;
	readonly llm_calls: number;
	readonly llm_tokens: number;
	readonly last_error: string | null;
	readonly started_at: string | null;
	readonly updated_at: string;
}

export interface CanonCompiledEntityRow {
	readonly book_id: string;
	readonly name: string;
	readonly aliases: string;
	readonly kind: string;
	readonly lead: string;
	readonly base: string;
	readonly base_entries: string;
	readonly first_chapter_ordinal: number;
	readonly last_chapter_ordinal: number;
}

export interface StoryCanonRow {
	readonly story_id: string;
	readonly book_id: string;
	readonly start_event_id: number;
	readonly start_chapter_ordinal: number;
	readonly identity_kind: string;
	readonly player_entity_name: string;
	readonly player_page: string | null;
	readonly allow_full_book_spoilers: number;
	readonly window_mode: string;
	readonly pending_advance: number;
	readonly created_at: string;
}

export interface CanonCursorRow {
	readonly story_id: string;
	readonly node_id: string;
	readonly event_id: number;
	readonly event_ordinal: number;
	readonly chapter_ordinal: number;
	readonly from_here: number;
	readonly created_at: string;
}

export interface CanonEventEditRow {
	readonly id: number;
	readonly story_id: string;
	readonly event_id: number;
	readonly node_id: string | null;
	readonly field: string;
	readonly value: string;
	readonly source: string;
	readonly note: string | null;
	readonly created_at: string;
}
