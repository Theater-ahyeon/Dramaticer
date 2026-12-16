import type { SqliteExtensionPort } from "@dramaticer/core";
import {
	getCanonChapterExtraction,
	saveCanonChapterProgress,
} from "./chapter-progress.js";
import {
	canonChapterCount,
	requireCanonBook,
	syncCanonBookStatus,
} from "./repo-books.js";
import {
	type CanonChapterExtractionDefaults,
	type CanonChapterExtractionPatch,
	type CanonChapterExtractionRow,
	type CanonChunkResultsInput,
	type CanonExtractionRow,
	rowToChapterExtraction,
	rowToExtraction,
} from "./repo-mappers.js";
import type {
	CanonChapterExtractionRecord,
	CanonChunkProgress,
	CanonExtractionRecord,
} from "./types.js";

function requireExtraction(
	db: SqliteExtensionPort,
	bookId: string,
): CanonExtractionRecord {
	const record = getCanonExtraction(db, bookId);
	if (record === null) throw new Error(`原著 ${bookId} 的抽取任务不存在`);
	return record;
}

export function getCanonExtraction(
	db: SqliteExtensionPort,
	bookId: string,
): CanonExtractionRecord | null {
	const row = db
		.prepare("SELECT * FROM canon_extractions WHERE book_id = ?")
		.get(bookId) as CanonExtractionRow | undefined;
	return row === undefined ? null : rowToExtraction(row);
}

/** 还没有抽取任务时建一条 idle；总章数取当前分章数。 */
export function ensureCanonExtraction(
	db: SqliteExtensionPort,
	bookId: string,
): CanonExtractionRecord {
	requireCanonBook(db, bookId);
	const now = new Date().toISOString();
	const total = canonChapterCount(db, bookId);
	db.prepare(
		`INSERT OR IGNORE INTO canon_extractions
		(book_id, status, model, total_chapters, done_chapters,
		 failed_chapters, llm_calls, llm_tokens, last_error, started_at, updated_at)
		VALUES (?, 'idle', NULL, ?, 0, 0, 0, 0, NULL, NULL, ?)`,
	).run(bookId, total, now);
	const record = getCanonExtraction(db, bookId);
	if (record === null) throw new Error(`原著 ${bookId} 的抽取任务创建失败`);
	return record;
}

export function markCanonExtractionRunning(
	db: SqliteExtensionPort,
	bookId: string,
	model: string | null,
): CanonExtractionRecord {
	const current = ensureCanonExtraction(db, bookId);
	const now = new Date().toISOString();
	db.prepare(
		`UPDATE canon_extractions
		SET status = 'running', model = ?, last_error = NULL,
			started_at = ?, updated_at = ?
		WHERE book_id = ?`,
	).run(model, current.startedAt ?? now, now, bookId);
	syncCanonBookStatus(db, bookId, "running");
	return requireExtraction(db, bookId);
}

export function pauseCanonExtraction(
	db: SqliteExtensionPort,
	bookId: string,
): CanonExtractionRecord {
	const current = ensureCanonExtraction(db, bookId);
	if (current.status !== "running") return current;
	db.prepare(
		`UPDATE canon_extractions
		SET status = 'paused', updated_at = ?
		WHERE book_id = ?`,
	).run(new Date().toISOString(), bookId);
	syncCanonBookStatus(db, bookId, "paused");
	return requireExtraction(db, bookId);
}

/** 全书跑完或中断后写终态；计数由 refreshCanonExtraction 重新数。 */
export function finishCanonExtraction(
	db: SqliteExtensionPort,
	bookId: string,
	status: "done" | "failed" | "paused",
	lastError: string | null,
): CanonExtractionRecord {
	ensureCanonExtraction(db, bookId);
	db.prepare(
		`UPDATE canon_extractions
		SET status = ?, last_error = ?, updated_at = ?
		WHERE book_id = ?`,
	).run(status, lastError, new Date().toISOString(), bookId);
	refreshCanonExtraction(db, bookId);
	syncCanonBookStatus(db, bookId, status);
	return requireExtraction(db, bookId);
}

export function addCanonExtractionUsage(
	db: SqliteExtensionPort,
	bookId: string,
	calls: number,
	tokens: number,
): void {
	if (calls < 0 || tokens < 0) throw new Error("调用次数与 token 不能是负数");
	db.prepare(
		`UPDATE canon_extractions
		SET llm_calls = llm_calls + ?, llm_tokens = llm_tokens + ?,
			updated_at = ?
		WHERE book_id = ?`,
	).run(calls, tokens, new Date().toISOString(), bookId);
}

/**
 * 重新数总章数与完成、失败章数。正在跑或已暂停的任务保留状态，
 * 其余按实际进度回到 done / failed / idle。
 */
export function refreshCanonExtraction(
	db: SqliteExtensionPort,
	bookId: string,
): CanonExtractionRecord {
	const current = ensureCanonExtraction(db, bookId);
	const counts = db
		.prepare(
			`SELECT
				(SELECT COUNT(*) FROM canon_chapters WHERE book_id = ?) AS total,
				(SELECT COUNT(*) FROM canon_chapter_extractions
					WHERE book_id = ? AND status = 'done') AS done,
				(SELECT COUNT(*) FROM canon_chapter_extractions
					WHERE book_id = ? AND status = 'failed') AS failed`,
		)
		.get(bookId, bookId, bookId) as {
		readonly total: number;
		readonly done: number;
		readonly failed: number;
	};
	let status = current.status;
	if (status !== "running" && status !== "paused") {
		if (counts.total > 0 && counts.done === counts.total) {
			status = "done";
		} else if (counts.failed > 0) {
			status = "failed";
		} else {
			status = "idle";
		}
	}
	db.prepare(
		`UPDATE canon_extractions
		SET total_chapters = ?, done_chapters = ?, failed_chapters = ?,
			status = ?, updated_at = ?
		WHERE book_id = ?`,
	).run(
		counts.total,
		counts.done,
		counts.failed,
		status,
		new Date().toISOString(),
		bookId,
	);
	syncCanonBookStatus(db, bookId, status);
	return requireExtraction(db, bookId);
}

/** 进程中断时把 running 退回 paused，块退回 pending，便于下次续跑。 */
export function markInterruptedCanonExtractions(
	db: SqliteExtensionPort,
): number {
	const rows = db
		.prepare("SELECT book_id FROM canon_extractions WHERE status = 'running'")
		.all() as { readonly book_id: string }[];
	const now = new Date().toISOString();
	db.transaction(() => {
		for (const row of rows) {
			db.prepare(
				`UPDATE canon_extractions
				SET status = 'paused', updated_at = ?
				WHERE book_id = ?`,
			).run(now, row.book_id);
			db.prepare(
				`UPDATE canon_chapter_extractions
				SET status = 'pending', updated_at = ?
				WHERE book_id = ? AND status = 'running'`,
			).run(now, row.book_id);
			syncCanonBookStatus(db, row.book_id, "paused");
		}
	})();
	return rows.length;
}

export function ensureCanonChapterExtraction(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
	defaults: CanonChapterExtractionDefaults,
): CanonChapterExtractionRecord {
	const now = new Date().toISOString();
	const chunks: CanonChunkProgress[] = defaults.chunks.map((chunk) => ({
		...chunk,
		status: "pending",
		error: null,
		tokens: 0,
	}));
	db.prepare(
		`INSERT OR IGNORE INTO canon_chapter_extractions
		(chapter_id, book_id, chapter_ordinal, status, chunks,
		 last_error, tokens, updated_at)
		VALUES (?, ?, ?, 'pending', ?, NULL, 0, ?)`,
	).run(
		chapterId,
		bookId,
		defaults.chapterOrdinal,
		JSON.stringify(chunks),
		now,
	);
	const record = getCanonChapterExtraction(db, chapterId);
	if (record === null) {
		throw new Error(`章节 ${chapterId} 的抽取进度创建失败`);
	}
	return record;
}

export function listCanonChapterExtractions(
	db: SqliteExtensionPort,
	bookId: string,
): readonly CanonChapterExtractionRecord[] {
	const rows = db
		.prepare(
			`SELECT * FROM canon_chapter_extractions
			WHERE book_id = ? ORDER BY chapter_ordinal ASC`,
		)
		.all(bookId) as CanonChapterExtractionRow[];
	return rows.map(rowToChapterExtraction);
}

export function setCanonChapterExtraction(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
	patch: CanonChapterExtractionPatch,
): CanonChapterExtractionRecord {
	db.prepare(
		`UPDATE canon_chapter_extractions
		SET status = ?, chunks = ?, last_error = ?, tokens = ?, updated_at = ?
		WHERE book_id = ? AND chapter_id = ?`,
	).run(
		patch.status,
		JSON.stringify(patch.chunks),
		patch.lastError,
		patch.tokens,
		new Date().toISOString(),
		bookId,
		chapterId,
	);
	const record = getCanonChapterExtraction(db, chapterId);
	if (record === null) {
		throw new Error(`章节 ${chapterId} 的抽取进度不存在`);
	}
	return record;
}

/** 整章重跑：进度换回按当前原文重新切的块，旧结果由调用方清理。 */
export function resetCanonChapterExtraction(
	db: SqliteExtensionPort,
	bookId: string,
	chapterId: string,
	defaults: CanonChapterExtractionDefaults,
): CanonChapterExtractionRecord {
	const chunks: CanonChunkProgress[] = defaults.chunks.map((chunk) => ({
		...chunk,
		status: "pending",
		error: null,
		tokens: 0,
	}));
	saveCanonChapterProgress(
		db,
		{ id: chapterId, bookId, ordinal: defaults.chapterOrdinal },
		{ status: "pending", chunks, lastError: null, tokens: 0 },
	);
	const record = getCanonChapterExtraction(db, chapterId);
	if (record === null) {
		throw new Error(`章节 ${chapterId} 的抽取进度重建失败`);
	}
	return record;
}

/** 一块的结果整体落库；事件段落范围与参与人物已在引擎里校验过。 */
export function insertCanonChunkResults(
	db: SqliteExtensionPort,
	input: CanonChunkResultsInput,
): void {
	const now = new Date().toISOString();
	db.transaction(() => {
		let seq = (
			db
				.prepare(
					"SELECT COALESCE(MAX(seq), 0) AS seq FROM canon_events WHERE chapter_id = ?",
				)
				.get(input.chapterId) as { readonly seq: number }
		).seq;
		const existingEvent = db.prepare(
			`SELECT 1 FROM canon_events
			WHERE chapter_id = ? AND paragraph_start = ? AND paragraph_end = ?
				AND title = ? AND summary = ? AND digest = ? AND participants = ?
				AND location IS ? AND time_text IS ? AND is_interlude = ?
			LIMIT 1`,
		);
		const insertEvent = db.prepare(
			`INSERT INTO canon_events
			(book_id, chapter_id, chapter_ordinal, seq, title, summary, digest,
			 participants, location, time_text, paragraph_start, paragraph_end,
			 is_interlude, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		for (const event of input.events) {
			const participants = JSON.stringify(event.participants);
			const interlude = event.isInterlude ? 1 : 0;
			// 缺进度的旧结果可与新事件共用段落，只有逐项相同才复用旧记录。
			if (
				existingEvent.get(
					input.chapterId,
					event.paragraphStart,
					event.paragraphEnd,
					event.title,
					event.summary,
					event.digest,
					participants,
					event.location,
					event.timeText,
					interlude,
				) !== undefined
			)
				continue;
			seq += 1;
			insertEvent.run(
				input.bookId,
				input.chapterId,
				input.chapterOrdinal,
				seq,
				event.title,
				event.summary,
				event.digest,
				participants,
				event.location,
				event.timeText,
				event.paragraphStart,
				event.paragraphEnd,
				interlude,
				now,
			);
		}
		const countVoices = db.prepare(
			"SELECT COUNT(*) AS count FROM canon_voices WHERE chapter_id = ? AND character = ?",
		);
		const textExists = db.prepare(
			"SELECT 1 FROM canon_voices WHERE chapter_id = ? AND character = ? AND text = ?",
		);
		let voiceOrdinal = (
			db
				.prepare(
					"SELECT COALESCE(MAX(ordinal), 0) AS ordinal FROM canon_voices WHERE chapter_id = ?",
				)
				.get(input.chapterId) as { readonly ordinal: number }
		).ordinal;
		const insertVoice = db.prepare(
			`INSERT INTO canon_voices
			(book_id, chapter_id, chapter_ordinal, ordinal, character, kind, text, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		for (const voice of input.voices) {
			const existing = (
				countVoices.get(input.chapterId, voice.character) as {
					readonly count: number;
				}
			).count;
			if (existing >= 5) continue;
			if (textExists.get(input.chapterId, voice.character, voice.text)) {
				continue;
			}
			voiceOrdinal += 1;
			insertVoice.run(
				input.bookId,
				input.chapterId,
				input.chapterOrdinal,
				voiceOrdinal,
				voice.character,
				voice.kind,
				voice.text,
				now,
			);
		}
		const insertFact = db.prepare(
			`INSERT INTO canon_facts
			(book_id, chapter_id, chapter_ordinal, entity_name, aliases,
			 entity_kind, fact, created_at)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?
			WHERE NOT EXISTS (
				SELECT 1 FROM canon_facts
				WHERE chapter_id = ? AND entity_name = ? AND aliases = ?
					AND entity_kind = ? AND fact = ?
			)`,
		);
		for (const fact of input.facts) {
			const aliases = JSON.stringify(fact.aliases);
			insertFact.run(
				input.bookId,
				input.chapterId,
				input.chapterOrdinal,
				fact.name,
				aliases,
				fact.kind,
				fact.fact,
				now,
				input.chapterId,
				fact.name,
				aliases,
				fact.kind,
				fact.fact,
			);
		}
	})();
}
