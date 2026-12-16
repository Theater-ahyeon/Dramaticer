import type { SqliteExtensionPort } from "@dramaticer/core";

/** 无原文导入包不能重新抽取：没有可切块的原文，任何清理都只会抹掉已有结果。 */
export class CanonNoTextExtractionError extends Error {
	readonly code = "canon_no_text_extraction";
	readonly status = 409;
	readonly bookId: string;
	readonly bookTitle: string;

	constructor(bookId: string, bookTitle: string) {
		super(`原著《${bookTitle}》是不含原文的导入包，不能抽取或重新抽取`);
		this.name = "CanonNoTextExtractionError";
		this.bookId = bookId;
		this.bookTitle = bookTitle;
	}
}

export interface CanonBlockedChapterReference {
	readonly chapterId: string;
	readonly chapterTitle: string;
	readonly storyIds: readonly string[];
}

export interface CanonChapterInUseErrorInput {
	readonly bookId: string;
	readonly chapterId: string;
	readonly chapterTitle: string;
	readonly storyIds: readonly string[];
	readonly blockedChapters?: readonly CanonBlockedChapterReference[];
}

/** 有故事绑定、游标或事件修改引用其事件时拒绝删除该章事件的错误。 */
export class CanonChapterInUseError extends Error {
	readonly code = "canon_chapter_in_use";
	readonly status = 409;
	readonly bookId: string;
	readonly chapterId: string;
	readonly chapterTitle: string;
	readonly storyIds: readonly string[];
	readonly blockedChapters: readonly CanonBlockedChapterReference[];

	constructor(input: CanonChapterInUseErrorInput) {
		const blocked = input.blockedChapters ?? [
			{
				chapterId: input.chapterId,
				chapterTitle: input.chapterTitle,
				storyIds: input.storyIds,
			},
		];
		const detail = blocked
			.map(
				(item) =>
					`「${item.chapterTitle}」（故事：${item.storyIds.join("、")}）`,
			)
			.join("；");
		super(`这一章有故事绑定或游标引用，不能拆分或重新抽取：${detail}`);
		this.name = "CanonChapterInUseError";
		this.bookId = input.bookId;
		this.chapterId = input.chapterId;
		this.chapterTitle = input.chapterTitle;
		this.storyIds = input.storyIds;
		this.blockedChapters = blocked;
	}
}

/** 收集引用了该章事件的故事 id（绑定、游标、事件修改三处并集）。 */
export function findChapterEventStoryIds(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
): readonly string[] {
	const rows = db
		.prepare(
			`WITH target_events AS (
				SELECT id FROM canon_events WHERE book_id = ? AND chapter_id = ?
			)
			SELECT story_id FROM (
				SELECT story_id FROM story_canon
				WHERE start_event_id IN (SELECT id FROM target_events)
				UNION
				SELECT story_id FROM canon_cursors
				WHERE event_id IN (SELECT id FROM target_events)
				UNION
				SELECT story_id FROM canon_event_edits
				WHERE event_id IN (SELECT id FROM target_events)
			)
			ORDER BY story_id ASC`,
		)
		.all(bookId, chapterId) as { readonly story_id: string }[];
	return rows.map((row) => row.story_id);
}

/** 删除该章事件前检查引用；有引用就抛出可用于 409 映射的错误。 */
export function assertChapterEventsUnreferenced(
	db: SqliteExtensionPort,
	input: {
		readonly bookId: string;
		readonly chapterId: string;
		readonly chapterTitle: string;
	},
): void {
	const storyIds = findChapterEventStoryIds(db, input.bookId, input.chapterId);
	if (storyIds.length === 0) return;
	throw new CanonChapterInUseError({ ...input, storyIds });
}

/** 按章节 id 查章节标题与书后检查；章节不存在时没有可被删除的事件。 */
export function assertChapterEventsUnreferencedById(
	db: SqliteExtensionPort,
	chapterId: string,
): void {
	const row = db
		.prepare("SELECT book_id, title FROM canon_chapters WHERE id = ?")
		.get(chapterId) as
		| { readonly book_id: string; readonly title: string }
		| undefined;
	if (row === undefined) return;
	assertChapterEventsUnreferenced(db, {
		bookId: row.book_id,
		chapterId,
		chapterTitle: row.title,
	});
}

/** 整书重抽前一次查完所有将被清理的章节，列出全部被阻塞章节。 */
export function assertChaptersExtractable(
	db: SqliteExtensionPort,
	bookId: string,
	chapters: readonly {
		readonly chapterId: string;
		readonly chapterTitle: string;
	}[],
): void {
	const blocked: CanonBlockedChapterReference[] = [];
	for (const chapter of chapters) {
		const storyIds = findChapterEventStoryIds(db, bookId, chapter.chapterId);
		if (storyIds.length > 0) {
			blocked.push({ ...chapter, storyIds });
		}
	}
	if (blocked.length === 0) return;
	const first = blocked[0];
	if (first === undefined) return;
	const storyIds = [
		...new Set(blocked.flatMap((item) => item.storyIds)),
	].sort();
	throw new CanonChapterInUseError({
		bookId,
		chapterId: first.chapterId,
		chapterTitle: first.chapterTitle,
		storyIds,
		blockedChapters: blocked,
	});
}

export interface CanonBookBindingReferenceCounts {
	readonly storyCanon: number;
	readonly cursors: number;
	readonly eventEdits: number;
	readonly total: number;
}

/** 删除整本原著前统计会被级联删除的绑定、游标与事件修改行数。 */
export function countCanonBookBindingReferences(
	db: SqliteExtensionPort,
	bookId: string,
): CanonBookBindingReferenceCounts {
	const storyCanon = (
		db
			.prepare("SELECT COUNT(*) AS count FROM story_canon WHERE book_id = ?")
			.get(bookId) as { readonly count: number } | undefined
	)?.count;
	const cursors = (
		db
			.prepare(
				`SELECT COUNT(*) AS count FROM canon_cursors
				WHERE event_id IN (SELECT id FROM canon_events WHERE book_id = ?)`,
			)
			.get(bookId) as { readonly count: number } | undefined
	)?.count;
	const eventEdits = (
		db
			.prepare(
				`SELECT COUNT(*) AS count FROM canon_event_edits
				WHERE event_id IN (SELECT id FROM canon_events WHERE book_id = ?)`,
			)
			.get(bookId) as { readonly count: number } | undefined
	)?.count;
	const storyCanonCount = storyCanon ?? 0;
	const cursorCount = cursors ?? 0;
	const eventEditCount = eventEdits ?? 0;
	return {
		storyCanon: storyCanonCount,
		cursors: cursorCount,
		eventEdits: eventEditCount,
		total: storyCanonCount + cursorCount + eventEditCount,
	};
}
