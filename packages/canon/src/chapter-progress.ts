import type { SqliteExtensionPort } from "@dramaticer/core";
import { planCanonChunks } from "./estimate.js";
import {
	type CanonChapterExtractionPatch,
	type CanonChapterExtractionRow,
	rowToChapterExtraction,
} from "./repo-mappers.js";
import { countCanonChars } from "./split.js";
import type {
	CanonChapterExtractionRecord,
	CanonChapterRecord,
	CanonChunkProgress,
} from "./types.js";

/** 保留可定位的旧块，只按当前原文给未覆盖的间隔切块。 */
export function reconcileCanonChunkRanges(
	paragraphs: readonly string[],
	stored: readonly CanonChunkProgress[] = [],
): readonly CanonChunkProgress[] {
	const chunks: CanonChunkProgress[] = [];
	let next = 1;
	const addGap = (end: number) => {
		for (const chunk of planCanonChunks(paragraphs.slice(next - 1, end))) {
			chunks.push({
				...chunk,
				index: chunks.length,
				startParagraph: chunk.startParagraph + next - 1,
				endParagraph: chunk.endParagraph + next - 1,
				status: "pending",
				error: null,
				tokens: 0,
			});
		}
	};
	for (const chunk of stored) {
		const { startParagraph, endParagraph } = chunk;
		if (
			!Number.isInteger(startParagraph) ||
			!Number.isInteger(endParagraph) ||
			startParagraph < next ||
			endParagraph < startParagraph ||
			endParagraph > paragraphs.length
		) {
			return reconcileCanonChunkRanges(paragraphs);
		}
		addGap(startParagraph - 1);
		chunks.push({
			...chunk,
			index: chunks.length,
			charCount: countCanonChars(
				paragraphs.slice(startParagraph - 1, endParagraph),
			),
			status: chunk.status === "running" ? "pending" : chunk.status,
		});
		next = endParagraph + 1;
	}
	addGap(paragraphs.length);
	return chunks;
}

export function sliceCanonChunkRanges(
	chunks: readonly CanonChunkProgress[],
	paragraphs: readonly string[],
	start: number,
): readonly CanonChunkProgress[] {
	const end = start + paragraphs.length - 1;
	return chunks
		.filter(
			(chunk) => chunk.endParagraph >= start && chunk.startParagraph <= end,
		)
		.map((chunk, index) => {
			const startParagraph = Math.max(chunk.startParagraph, start) - start + 1;
			const endParagraph = Math.min(chunk.endParagraph, end) - start + 1;
			return {
				...chunk,
				index,
				startParagraph,
				endParagraph,
				charCount: countCanonChars(
					paragraphs.slice(startParagraph - 1, endParagraph),
				),
				// 被切开的块只在原起点一侧保留调用用量。
				tokens: chunk.startParagraph < start ? 0 : chunk.tokens,
			};
		});
}

export function settledCanonChapterProgress(
	chunks: readonly CanonChunkProgress[],
	tokens: number,
): CanonChapterExtractionPatch {
	const failed = chunks.find((chunk) => chunk.status === "failed");
	return {
		chunks,
		tokens,
		status: failed
			? "failed"
			: chunks.every((chunk) => chunk.status === "done")
				? "done"
				: "pending",
		lastError: failed?.error ?? null,
	};
}

export function getCanonChapterExtraction(
	db: SqliteExtensionPort,
	chapterId: string,
): CanonChapterExtractionRecord | null {
	const row = db
		.prepare("SELECT * FROM canon_chapter_extractions WHERE chapter_id = ?")
		.get(chapterId) as CanonChapterExtractionRow | undefined;
	return row === undefined ? null : rowToChapterExtraction(row);
}

export function saveCanonChapterProgress(
	db: SqliteExtensionPort,
	chapter: Pick<CanonChapterRecord, "id" | "bookId" | "ordinal">,
	patch: CanonChapterExtractionPatch,
): void {
	db.prepare(
		`INSERT INTO canon_chapter_extractions
		(chapter_id, book_id, chapter_ordinal, status, chunks, last_error, tokens, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(chapter_id) DO UPDATE SET
			chapter_ordinal = excluded.chapter_ordinal, status = excluded.status,
			chunks = excluded.chunks, last_error = excluded.last_error,
			tokens = excluded.tokens, updated_at = excluded.updated_at`,
	).run(
		chapter.id,
		chapter.bookId,
		chapter.ordinal,
		patch.status,
		JSON.stringify(patch.chunks),
		patch.lastError,
		patch.tokens,
		new Date().toISOString(),
	);
}

/** 合并章节时把下一章的抽取行并入保留章，块段落偏移到保留章末尾。 */
export function mergeCanonChapterProgress(
	db: SqliteExtensionPort,
	current: CanonChapterRecord,
	next: CanonChapterRecord,
	currentParagraphCount: number,
): void {
	const start = getCanonChapterExtraction(db, current.id);
	const end = getCanonChapterExtraction(db, next.id);
	const tokens = (start?.tokens ?? 0) + (end?.tokens ?? 0);
	if (current.paragraphs.length === 0 && next.paragraphs.length === 0) {
		if (end === null) return;
		const done = start?.status === "done" && end.status === "done";
		saveCanonChapterProgress(db, current, {
			chunks: [],
			tokens,
			status: done ? "done" : "pending",
			lastError: done ? null : (start?.lastError ?? end.lastError),
		});
		return;
	}
	const first = reconcileCanonChunkRanges(current.paragraphs, start?.chunks);
	const second = reconcileCanonChunkRanges(next.paragraphs, end?.chunks).map(
		(chunk, index) => ({
			...chunk,
			index: first.length + index,
			startParagraph: chunk.startParagraph + currentParagraphCount,
			endParagraph: chunk.endParagraph + currentParagraphCount,
		}),
	);
	const merged = [...first, ...second];
	saveCanonChapterProgress(
		db,
		current,
		settledCanonChapterProgress(merged, tokens),
	);
}
