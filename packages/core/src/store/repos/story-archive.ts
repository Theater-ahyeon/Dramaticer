import type Database from "better-sqlite3";
import type { Story } from "../../timeline.js";
import { assertNonEmptyString } from "./shared.js";

export type StoryArchiveFilter = "active" | "archived" | "all";

export interface ListStoriesOptions {
	readonly archived?: StoryArchiveFilter;
}

export interface StoryArchiveRow {
	readonly id: string;
	readonly title: string;
	readonly created_at: string;
	readonly archived_at: string | null;
	readonly card_id?: string | null;
}

export class StoryNotFoundError extends Error {
	constructor(storyId: string) {
		super(`故事不存在：${storyId}`);
		this.name = "StoryNotFoundError";
	}
}

export class StoryNotArchivedError extends Error {
	constructor(storyId: string) {
		super(`故事未被移出书架：${storyId}`);
		this.name = "StoryNotArchivedError";
	}
}

export function archiveRowToStory(row: StoryArchiveRow): Story {
	return {
		id: row.id,
		title: row.title,
		createdAt: row.created_at,
		archivedAt: row.archived_at,
		...(row.card_id == null ? {} : { cardId: row.card_id }),
	};
}

export function archiveActiveStory(db: Database.Database, id: string): void {
	assertNonEmptyString(id, "故事 id");
	const info = db
		.prepare(
			"UPDATE stories SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
		)
		.run(new Date().toISOString(), id);
	if (info.changes === 0) {
		throw new StoryNotFoundError(id);
	}
}

export function listStoriesWithArchiveFilter(
	db: Database.Database,
	options: ListStoriesOptions = {},
	cardId?: string,
): Story[] {
	const filter = options.archived ?? "active";
	if (filter !== "active" && filter !== "archived" && filter !== "all") {
		throw new Error(`故事列表筛选条件不合法：${String(filter)}`);
	}
	const cardFilter = cardId === undefined ? "" : " AND card_id = ?";
	const sql =
		filter === "active"
			? `SELECT id, title, created_at, archived_at, card_id FROM stories WHERE archived_at IS NULL${cardFilter} ORDER BY rowid ASC`
			: filter === "archived"
				? `SELECT id, title, created_at, archived_at, card_id FROM stories WHERE archived_at IS NOT NULL${cardFilter} ORDER BY archived_at DESC, rowid DESC`
				: `SELECT id, title, created_at, archived_at, card_id FROM stories${cardId === undefined ? "" : " WHERE card_id = ?"} ORDER BY rowid ASC`;
	const rows = (
		cardId === undefined ? db.prepare(sql).all() : db.prepare(sql).all(cardId)
	) as StoryArchiveRow[];
	return rows.map(archiveRowToStory);
}

export function restoreArchivedStory(db: Database.Database, id: string): Story {
	assertNonEmptyString(id, "故事 id");
	const existing = db
		.prepare(
			"SELECT id, title, created_at, archived_at, card_id FROM stories WHERE id = ?",
		)
		.get(id) as StoryArchiveRow | undefined;
	if (!existing) {
		throw new StoryNotFoundError(id);
	}
	if (existing.archived_at === null) {
		throw new StoryNotArchivedError(id);
	}
	db.prepare(
		"UPDATE stories SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL",
	).run(id);
	const restored = db
		.prepare(
			"SELECT id, title, created_at, archived_at, card_id FROM stories WHERE id = ?",
		)
		.get(id) as StoryArchiveRow | undefined;
	if (!restored) {
		throw new Error(`故事恢复后读取失败：${id}`);
	}
	return archiveRowToStory(restored);
}
