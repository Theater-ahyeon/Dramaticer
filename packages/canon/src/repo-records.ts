import type { SqliteExtensionPort } from "@dramaticer/core";
import {
	type CanonEntityInput,
	type CanonEntityRow,
	type CanonEventRow,
	type CanonFactRow,
	type CanonVoiceRow,
	parseStringArray,
	rowToEntity,
	rowToEvent,
	rowToFact,
	rowToVoice,
} from "./repo-mappers.js";
import type {
	CanonEntityRecord,
	CanonEventRecord,
	CanonFactRecord,
	CanonVoiceRecord,
} from "./types.js";

export function listCanonEntities(
	db: SqliteExtensionPort,
	bookId: string,
): readonly CanonEntityRecord[] {
	const rows = db
		.prepare(
			"SELECT * FROM canon_entities WHERE book_id = ? ORDER BY first_chapter_ordinal ASC, name ASC",
		)
		.all(bookId) as CanonEntityRow[];
	return rows.map(rowToEntity);
}

export function upsertCanonEntities(
	db: SqliteExtensionPort,
	bookId: string,
	entries: readonly CanonEntityInput[],
): void {
	const select = db.prepare(
		"SELECT * FROM canon_entities WHERE book_id = ? AND name = ?",
	);
	const upsert = db.prepare(
		`INSERT INTO canon_entities
		(book_id, name, aliases, kind, first_chapter_ordinal, last_chapter_ordinal)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(book_id, name) DO UPDATE SET
			aliases = excluded.aliases,
			kind = excluded.kind,
			first_chapter_ordinal = excluded.first_chapter_ordinal,
			last_chapter_ordinal = excluded.last_chapter_ordinal`,
	);
	db.transaction(() => {
		for (const entry of entries) {
			const existing = select.get(bookId, entry.name) as
				| CanonEntityRow
				| undefined;
			const aliases = new Set(
				existing === undefined
					? []
					: parseStringArray(existing.aliases, `实体 ${entry.name} 的别名`),
			);
			for (const alias of entry.aliases) {
				if (alias !== entry.name) aliases.add(alias);
			}
			upsert.run(
				bookId,
				entry.name,
				JSON.stringify([...aliases]),
				entry.kind,
				existing === undefined
					? entry.chapterOrdinal
					: Math.min(existing.first_chapter_ordinal, entry.chapterOrdinal),
				existing === undefined
					? entry.chapterOrdinal
					: Math.max(existing.last_chapter_ordinal, entry.chapterOrdinal),
			);
		}
	})();
}

/** 整章重跑后按剩余结果重建名册，避免旧别名继续影响下一章。 */
export function replaceCanonEntities(
	db: SqliteExtensionPort,
	bookId: string,
	entries: readonly CanonEntityInput[],
): void {
	db.transaction(() => {
		db.prepare("DELETE FROM canon_entities WHERE book_id = ?").run(bookId);
		for (const entry of entries) {
			db.prepare(
				`INSERT INTO canon_entities
				(book_id, name, aliases, kind, first_chapter_ordinal, last_chapter_ordinal)
				VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT(book_id, name) DO UPDATE SET
					aliases = excluded.aliases,
					kind = excluded.kind,
					first_chapter_ordinal = MIN(
						canon_entities.first_chapter_ordinal, excluded.first_chapter_ordinal
					),
					last_chapter_ordinal = MAX(
						canon_entities.last_chapter_ordinal, excluded.last_chapter_ordinal
					)`,
			).run(
				bookId,
				entry.name,
				JSON.stringify(entry.aliases),
				entry.kind,
				entry.chapterOrdinal,
				entry.chapterOrdinal,
			);
		}
	})();
}

export function listCanonEvents(
	db: SqliteExtensionPort,
	bookId: string,
	options: { readonly chapterId?: string } = {},
): readonly CanonEventRecord[] {
	const rows = db
		.prepare(
			`SELECT * FROM canon_events
			WHERE book_id = ? AND (? IS NULL OR chapter_id = ?)
			ORDER BY chapter_ordinal ASC, paragraph_start ASC, seq ASC`,
		)
		.all(
			bookId,
			options.chapterId ?? null,
			options.chapterId ?? null,
		) as CanonEventRow[];
	return rows.map(rowToEvent);
}

/** 主时间线：插叙、回忆、梦境不进这里，只留在事件全量里。 */
export function listCanonTimeline(
	db: SqliteExtensionPort,
	bookId: string,
	options: { readonly chapterId?: string } = {},
): readonly CanonEventRecord[] {
	const rows = db
		.prepare(
			`SELECT * FROM canon_events
			WHERE book_id = ? AND is_interlude = 0
				AND (? IS NULL OR chapter_id = ?)
			ORDER BY chapter_ordinal ASC, paragraph_start ASC, seq ASC`,
		)
		.all(
			bookId,
			options.chapterId ?? null,
			options.chapterId ?? null,
		) as CanonEventRow[];
	return rows.map(rowToEvent);
}

export function listCanonVoices(
	db: SqliteExtensionPort,
	bookId: string,
	options: { readonly chapterId?: string } = {},
): readonly CanonVoiceRecord[] {
	const rows = db
		.prepare(
			`SELECT * FROM canon_voices
			WHERE book_id = ? AND (? IS NULL OR chapter_id = ?)
			ORDER BY chapter_ordinal ASC, ordinal ASC`,
		)
		.all(
			bookId,
			options.chapterId ?? null,
			options.chapterId ?? null,
		) as CanonVoiceRow[];
	return rows.map(rowToVoice);
}

export function listCanonFacts(
	db: SqliteExtensionPort,
	bookId: string,
	options: { readonly chapterId?: string } = {},
): readonly CanonFactRecord[] {
	const rows = db
		.prepare(
			`SELECT * FROM canon_facts
			WHERE book_id = ? AND (? IS NULL OR chapter_id = ?)
			ORDER BY chapter_ordinal ASC, id ASC`,
		)
		.all(
			bookId,
			options.chapterId ?? null,
			options.chapterId ?? null,
		) as CanonFactRow[];
	return rows.map(rowToFact);
}
