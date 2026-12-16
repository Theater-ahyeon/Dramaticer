import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "@dramaticer/core";
import { assertChapterEventsUnreferencedById } from "./chapter-references.js";
import {
	type CanonBookRow,
	type CanonChapterRow,
	type CanonChapterSplitResult,
	type CanonChapterUpdate,
	type CreateCanonBookInput,
	parseChunkProgress,
	rowToBook,
	rowToChapterRecord,
	rowToChapterSummary,
} from "./repo-mappers.js";
import { countCanonChars } from "./split.js";
import {
	type CanonBookRecord,
	type CanonBookStatus,
	type CanonChapterRecord,
	type CanonChapterSummary,
	type CanonChunkProgress,
	type CanonExtractionStatus,
	type NewCanonChapter,
	assertCanonChapterKind,
} from "./types.js";
import { CANON_TEXT_ENCODINGS } from "./types.js";

const RENUMBER_OFFSET = 1_000_000;

export function getCanonBook(
	db: SqliteExtensionPort,
	bookId: string,
): CanonBookRecord | null {
	const row = db
		.prepare("SELECT * FROM canon_books WHERE id = ?")
		.get(bookId) as CanonBookRow | undefined;
	return row === undefined ? null : rowToBook(row);
}

export function requireCanonBook(
	db: SqliteExtensionPort,
	bookId: string,
): CanonBookRecord {
	const book = getCanonBook(db, bookId);
	if (book === null) {
		throw new Error(`原著 ${bookId} 不存在`);
	}
	return book;
}

export function listCanonBooks(
	db: SqliteExtensionPort,
): readonly CanonBookRecord[] {
	const rows = db
		.prepare("SELECT * FROM canon_books ORDER BY created_at DESC, id ASC")
		.all() as CanonBookRow[];
	return rows.map(rowToBook);
}

export function listCanonChapters(
	db: SqliteExtensionPort,
	bookId: string,
): readonly CanonChapterSummary[] {
	const rows = db
		.prepare(
			`SELECT * FROM canon_chapters
			WHERE book_id = ? ORDER BY ordinal ASC`,
		)
		.all(bookId) as CanonChapterRow[];
	return rows.map(rowToChapterSummary);
}

export function listCanonChapterRecords(
	db: SqliteExtensionPort,
	bookId: string,
): readonly CanonChapterRecord[] {
	const rows = db
		.prepare(
			`SELECT * FROM canon_chapters
			WHERE book_id = ? ORDER BY ordinal ASC`,
		)
		.all(bookId) as CanonChapterRow[];
	return rows.map(rowToChapterRecord);
}

export function getCanonChapter(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
): CanonChapterRecord | null {
	const row = db
		.prepare("SELECT * FROM canon_chapters WHERE book_id = ? AND id = ?")
		.get(bookId, chapterId) as CanonChapterRow | undefined;
	return row === undefined ? null : rowToChapterRecord(row);
}

export function createCanonBook(
	db: SqliteExtensionPort,
	input: CreateCanonBookInput,
): {
	readonly book: CanonBookRecord;
	readonly chapters: readonly CanonChapterRecord[];
} {
	const title = input.title.trim();
	if (title.length === 0) {
		throw new Error("原著书名不能为空");
	}
	if (!CANON_TEXT_ENCODINGS.some((value) => value === input.encoding)) {
		throw new Error(`不支持的原文编码：${input.encoding}`);
	}
	if (input.chapters.length === 0) {
		throw new Error("原著至少要有一章");
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	const bookId = input.id ?? randomUUID();
	const chapters = input.chapters.map((chapter, index) =>
		normalizeChapter(chapter, index, bookId, createdAt),
	);
	const charCount = chapters.reduce(
		(total, chapter) => total + chapter.charCount,
		0,
	);
	db.transaction(() => {
		db.prepare(
			`INSERT INTO canon_books
			(id, title, filename, encoding, char_count, chapter_count, status, created_at)
			VALUES (?, ?, ?, ?, ?, ?, 'ready', ?)`,
		).run(
			bookId,
			title,
			input.filename?.trim() || null,
			input.encoding,
			charCount,
			chapters.length,
			createdAt,
		);
		const insert = db.prepare(
			`INSERT INTO canon_chapters
			(id, book_id, ordinal, volume_title, title, kind, paragraphs,
			 paragraph_count, char_count, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		chapters.forEach((chapter, index) => {
			insert.run(
				chapter.id,
				bookId,
				index + 1,
				chapter.volumeTitle,
				chapter.title,
				chapter.kind,
				JSON.stringify(chapter.paragraphs),
				chapter.paragraphs.length,
				chapter.charCount,
				createdAt,
			);
		});
	})();
	return {
		book: requireCanonBook(db, bookId),
		chapters: listCanonChapterRecords(db, bookId),
	};
}

export function updateCanonChapter(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
	update: CanonChapterUpdate,
): CanonChapterRecord | null {
	const current = getCanonChapter(db, bookId, chapterId);
	if (current === null) return null;
	const title =
		update.title === undefined ? current.title : update.title.trim();
	if (title.length === 0) {
		throw new Error("章节标题不能为空");
	}
	const kind =
		update.kind === undefined
			? current.kind
			: assertCanonChapterKind(update.kind, "章节类型");
	db.prepare(
		"UPDATE canon_chapters SET title = ?, kind = ? WHERE book_id = ? AND id = ?",
	).run(title, kind, bookId, chapterId);
	return getCanonChapter(db, bookId, chapterId);
}

/** 把下一章的段落并入这一章；最后一章没有下一章可合并。 */
export function mergeCanonChapterWithNext(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
	afterMutate: (bookId: string) => void,
): CanonChapterRecord | null {
	const current = getCanonChapter(db, bookId, chapterId);
	if (current === null) return null;
	const nextRow = db
		.prepare(
			`SELECT * FROM canon_chapters
			WHERE book_id = ? AND ordinal > ?
			ORDER BY ordinal ASC LIMIT 1`,
		)
		.get(bookId, current.ordinal) as CanonChapterRow | undefined;
	if (nextRow === undefined) {
		throw new Error("已经是最后一章，没有下一章可以合并");
	}
	const next = rowToChapterRecord(nextRow);
	const paragraphs = [...current.paragraphs, ...next.paragraphs];
	const currentParagraphCount =
		current.paragraphs.length > 0
			? current.paragraphs.length
			: current.paragraphCount;
	const nextParagraphCount =
		next.paragraphs.length > 0 ? next.paragraphs.length : next.paragraphCount;
	const mergedParagraphCount =
		paragraphs.length > 0
			? paragraphs.length
			: currentParagraphCount + nextParagraphCount;
	const mergedCharCount =
		paragraphs.length > 0
			? countCanonChars(paragraphs)
			: current.charCount + next.charCount;
	db.transaction(() => {
		mergeChapterExtractionRows(
			db,
			bookId,
			chapterId,
			next.id,
			current.ordinal,
			currentParagraphCount,
		);
		const maxSeqRow = db
			.prepare(
				"SELECT COALESCE(MAX(seq), 0) AS seq FROM canon_events WHERE chapter_id = ?",
			)
			.get(chapterId) as { readonly seq: number } | undefined;
		const maxSeq = maxSeqRow?.seq ?? 0;
		db.prepare(
			`UPDATE canon_events
			SET chapter_id = ?, chapter_ordinal = ?, seq = seq + ?,
				paragraph_start = paragraph_start + ?, paragraph_end = paragraph_end + ?
			WHERE book_id = ? AND chapter_id = ?`,
		).run(
			chapterId,
			current.ordinal,
			maxSeq,
			currentParagraphCount,
			currentParagraphCount,
			bookId,
			next.id,
		);
		const maxVoiceOrdinalRow = db
			.prepare(
				"SELECT COALESCE(MAX(ordinal), 0) AS ordinal FROM canon_voices WHERE chapter_id = ?",
			)
			.get(chapterId) as { readonly ordinal: number } | undefined;
		const maxVoiceOrdinal = maxVoiceOrdinalRow?.ordinal ?? 0;
		db.prepare(
			`UPDATE canon_voices
			SET chapter_id = ?, chapter_ordinal = ?, ordinal = ordinal + ?
			WHERE book_id = ? AND chapter_id = ?`,
		).run(chapterId, current.ordinal, maxVoiceOrdinal, bookId, next.id);
		db.prepare(
			`UPDATE canon_facts
			SET chapter_id = ?, chapter_ordinal = ?
			WHERE book_id = ? AND chapter_id = ?`,
		).run(chapterId, current.ordinal, bookId, next.id);
		db.prepare(
			`UPDATE canon_chapters
			SET paragraphs = ?, paragraph_count = ?, char_count = ?
			WHERE book_id = ? AND id = ?`,
		).run(
			JSON.stringify(paragraphs),
			mergedParagraphCount,
			mergedCharCount,
			bookId,
			chapterId,
		);
		db.prepare("DELETE FROM canon_chapters WHERE book_id = ? AND id = ?").run(
			bookId,
			next.id,
		);
		renumberChapters(db, bookId);
		syncChapterOrdinals(db, bookId);
		syncStoryAndCursorChapterOrdinals(db, bookId);
	})();
	afterMutate(bookId);
	return getCanonChapter(db, bookId, chapterId);
}

/** 在第 `paragraphIndex` 段之后切开；前半保留原章，后半作为新章插在后面。 */
export function splitCanonChapter(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
	paragraphIndex: number,
	afterMutate: (bookId: string) => void,
): CanonChapterSplitResult | null {
	const current = getCanonChapter(db, bookId, chapterId);
	if (current === null) return null;
	const total = current.paragraphs.length;
	if (total < 2) {
		throw new Error("这一章只有一段，无法再拆");
	}
	if (
		!Number.isInteger(paragraphIndex) ||
		paragraphIndex < 1 ||
		paragraphIndex >= total
	) {
		throw new Error(`拆分位置必须是 1 到 ${total - 1} 之间的整数`);
	}
	const firstParagraphs = current.paragraphs.slice(0, paragraphIndex);
	const secondParagraphs = current.paragraphs.slice(paragraphIndex);
	const secondId = randomUUID();
	const secondTitle = `${current.title}（续）`;
	db.transaction(() => {
		db.prepare(
			"UPDATE canon_chapters SET ordinal = ordinal + ? WHERE book_id = ?",
		).run(RENUMBER_OFFSET, bookId);
		db.prepare(
			`INSERT INTO canon_chapters
			(id, book_id, ordinal, volume_title, title, kind, paragraphs,
			 paragraph_count, char_count, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			secondId,
			bookId,
			RENUMBER_OFFSET * 2,
			current.volumeTitle,
			secondTitle,
			current.kind,
			JSON.stringify(secondParagraphs),
			secondParagraphs.length,
			countCanonChars(secondParagraphs),
			new Date().toISOString(),
		);
		db.prepare(
			`UPDATE canon_chapters
			SET paragraphs = ?, paragraph_count = ?, char_count = ?
			WHERE book_id = ? AND id = ?`,
		).run(
			JSON.stringify(firstParagraphs),
			firstParagraphs.length,
			countCanonChars(firstParagraphs),
			bookId,
			chapterId,
		);
		const ids = (
			db
				.prepare(
					`SELECT id FROM canon_chapters
					WHERE book_id = ? AND id <> ?
					ORDER BY ordinal ASC`,
				)
				.all(bookId, secondId) as { readonly id: string }[]
		).map((row) => row.id);
		const position = ids.indexOf(chapterId);
		ids.splice(position + 1, 0, secondId);
		assignOrdinals(db, bookId, ids);
		const secondOrdinal = ids.indexOf(secondId) + 1;
		db.prepare(
			`UPDATE canon_events
			SET chapter_id = ?, chapter_ordinal = ?,
				paragraph_start = paragraph_start - ?, paragraph_end = paragraph_end - ?
			WHERE book_id = ? AND chapter_id = ? AND paragraph_start > ?`,
		).run(
			secondId,
			secondOrdinal,
			paragraphIndex,
			paragraphIndex,
			bookId,
			chapterId,
			paragraphIndex,
		);
		recountBook(db, bookId);
		dropChapterExtraction(db, chapterId);
		syncChapterOrdinals(db, bookId);
		syncStoryAndCursorChapterOrdinals(db, bookId);
	})();
	afterMutate(bookId);
	const first = getCanonChapter(db, bookId, chapterId);
	const second = getCanonChapter(db, bookId, secondId);
	if (first === null || second === null) {
		throw new Error("拆分后的章节读取失败");
	}
	return { first, second };
}

export function deleteCanonBook(
	db: SqliteExtensionPort,
	bookId: string,
): boolean {
	const result = db.prepare("DELETE FROM canon_books WHERE id = ?").run(bookId);
	return result.changes > 0;
}

export function canonChapterCount(
	db: SqliteExtensionPort,
	bookId: string,
): number {
	return (
		db
			.prepare("SELECT COUNT(*) AS count FROM canon_chapters WHERE book_id = ?")
			.get(bookId) as { readonly count: number }
	).count;
}

export function syncCanonBookStatus(
	db: SqliteExtensionPort,
	bookId: string,
	status: CanonExtractionStatus,
): void {
	const mapped: CanonBookStatus =
		status === "running"
			? "extracting"
			: status === "done"
				? "extracted"
				: status === "failed"
					? "failed"
					: "ready";
	db.prepare("UPDATE canon_books SET status = ? WHERE id = ?").run(
		mapped,
		bookId,
	);
}

export function clearCanonChapterResults(
	db: SqliteExtensionPort,
	chapterId: string,
): void {
	assertChapterEventsUnreferencedById(db, chapterId);
	db.transaction(() => {
		db.prepare("DELETE FROM canon_events WHERE chapter_id = ?").run(chapterId);
		db.prepare("DELETE FROM canon_voices WHERE chapter_id = ?").run(chapterId);
		db.prepare("DELETE FROM canon_facts WHERE chapter_id = ?").run(chapterId);
	})();
}

function dropChapterExtraction(
	db: SqliteExtensionPort,
	chapterId: string,
): void {
	db.prepare("DELETE FROM canon_chapter_extractions WHERE chapter_id = ?").run(
		chapterId,
	);
	clearCanonChapterResults(db, chapterId);
}

interface ChapterExtractionRowShape {
	readonly chapter_id: string;
	readonly book_id: string;
	readonly chapter_ordinal: number;
	readonly status: string;
	readonly chunks: string;
	readonly last_error: string | null;
	readonly tokens: number;
	readonly updated_at: string;
}

/** 合并章节时把下一章的抽取行并入保留章，块段落偏移到保留章末尾。 */
function mergeChapterExtractionRows(
	db: SqliteExtensionPort,
	bookId: string,
	currentId: string,
	nextId: string,
	retainedOrdinal: number,
	currentParagraphCount: number,
): void {
	const select = db.prepare(
		"SELECT * FROM canon_chapter_extractions WHERE chapter_id = ?",
	);
	const currentRow = select.get(currentId) as
		| ChapterExtractionRowShape
		| undefined;
	const nextRow = select.get(nextId) as ChapterExtractionRowShape | undefined;
	if (nextRow === undefined) return;
	const currentChunks: readonly CanonChunkProgress[] =
		currentRow === undefined
			? []
			: parseChunkProgress(currentRow.chunks, `章节 ${currentId} 的块进度`);
	const nextChunks: readonly CanonChunkProgress[] = parseChunkProgress(
		nextRow.chunks,
		`章节 ${nextId} 的块进度`,
	).map((chunk, index) => ({
		...chunk,
		index: currentChunks.length + index + 1,
		startParagraph: chunk.startParagraph + currentParagraphCount,
		endParagraph: chunk.endParagraph + currentParagraphCount,
	}));
	const chunks = [...currentChunks, ...nextChunks];
	const bothDone =
		currentRow !== undefined &&
		currentRow.status === "done" &&
		nextRow.status === "done";
	const status = bothDone ? "done" : "pending";
	const tokens = (currentRow?.tokens ?? 0) + nextRow.tokens;
	db.prepare(
		"DELETE FROM canon_chapter_extractions WHERE chapter_id = ? OR chapter_id = ?",
	).run(currentId, nextId);
	db.prepare(
		`INSERT INTO canon_chapter_extractions
		(chapter_id, book_id, chapter_ordinal, status, chunks,
		 last_error, tokens, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		currentId,
		bookId,
		retainedOrdinal,
		status,
		JSON.stringify(chunks),
		bothDone ? null : (currentRow?.last_error ?? nextRow.last_error),
		tokens,
		new Date().toISOString(),
	);
}

/** 章节重排或事件改指后，故事绑定与楼层的章节序号跟随事件所在章。 */
function syncStoryAndCursorChapterOrdinals(
	db: SqliteExtensionPort,
	bookId: string,
): void {
	db.prepare(
		`UPDATE story_canon
		SET start_chapter_ordinal = (
			SELECT chapter_ordinal FROM canon_events WHERE canon_events.id = story_canon.start_event_id
		)
		WHERE book_id = ? AND EXISTS (
			SELECT 1 FROM canon_events WHERE canon_events.id = story_canon.start_event_id
		)`,
	).run(bookId);
	db.prepare(
		`UPDATE canon_cursors
		SET chapter_ordinal = (
			SELECT chapter_ordinal FROM canon_events WHERE canon_events.id = canon_cursors.event_id
		)
		WHERE event_id IN (SELECT id FROM canon_events WHERE book_id = ?)`,
	).run(bookId);
}

/** 章节序号变化后，所有锚点一起跟上；不然后面的防剧透切片会错位。 */
function syncChapterOrdinals(db: SqliteExtensionPort, bookId: string): void {
	for (const table of [
		"canon_chapter_extractions",
		"canon_events",
		"canon_voices",
		"canon_facts",
	]) {
		db.prepare(
			`UPDATE ${table}
			SET chapter_ordinal = (
				SELECT ordinal FROM canon_chapters WHERE id = ${table}.chapter_id
			)
			WHERE book_id = ?`,
		).run(bookId);
	}
}

function normalizeChapter(
	chapter: NewCanonChapter,
	index: number,
	bookId: string,
	createdAt: string,
): CanonChapterRecord {
	const label = `第 ${index + 1} 章`;
	const title = chapter.title.trim();
	if (title.length === 0) {
		throw new Error(`${label}的标题不能为空`);
	}
	const volumeTitle = chapter.volumeTitle?.trim() || null;
	const kind = assertCanonChapterKind(chapter.kind, `${label}的类型`);
	if (chapter.paragraphs.length === 0) {
		throw new Error(`${label}没有正文`);
	}
	const paragraphs = chapter.paragraphs.map((paragraph, paragraphIndex) => {
		const trimmed = paragraph.trim();
		if (trimmed.length === 0) {
			throw new Error(`${label}第 ${paragraphIndex + 1} 段是空的`);
		}
		return trimmed;
	});
	return {
		id: randomUUID(),
		bookId,
		ordinal: index + 1,
		volumeTitle,
		title,
		kind,
		paragraphCount: paragraphs.length,
		charCount: countCanonChars(paragraphs),
		paragraphs,
		createdAt,
	};
}

function renumberChapters(db: SqliteExtensionPort, bookId: string): void {
	const ids = (
		db
			.prepare(
				`SELECT id FROM canon_chapters
				WHERE book_id = ? ORDER BY ordinal ASC`,
			)
			.all(bookId) as { readonly id: string }[]
	).map((row) => row.id);
	assignOrdinals(db, bookId, ids);
	recountBook(db, bookId);
}

/** 先把序号整体挪到高处，避免 UNIQUE(book_id, ordinal) 在逐行更新时撞车。 */
function assignOrdinals(
	db: SqliteExtensionPort,
	bookId: string,
	ids: readonly string[],
): void {
	if (ids.length === 0) return;
	db.prepare(
		"UPDATE canon_chapters SET ordinal = ordinal + ? WHERE book_id = ?",
	).run(RENUMBER_OFFSET, bookId);
	const update = db.prepare(
		"UPDATE canon_chapters SET ordinal = ? WHERE id = ?",
	);
	ids.forEach((id, index) => {
		update.run(index + 1, id);
	});
}

function recountBook(db: SqliteExtensionPort, bookId: string): void {
	const row = db
		.prepare(
			`SELECT COUNT(*) AS chapters, COALESCE(SUM(char_count), 0) AS chars
			FROM canon_chapters WHERE book_id = ?`,
		)
		.get(bookId) as { readonly chapters: number; readonly chars: number };
	db.prepare(
		"UPDATE canon_books SET chapter_count = ?, char_count = ? WHERE id = ?",
	).run(row.chapters, row.chars, bookId);
}
