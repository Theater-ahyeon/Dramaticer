import type { SqliteExtensionPort } from "@dramaticer/core";
import { requireCanonBook } from "./repo-books.js";
import {
	type AppendCanonEventEditInput,
	type CanonCursorRow,
	type CanonEventEditRow,
	type CanonStorySettingsUpdate,
	type SaveCanonCursorInput,
	type SaveStoryCanonBindingInput,
	type StoryCanonRow,
	assertNonEmptyString,
	requireNodeStoryMatch,
	rowToCursor,
	rowToEventEdit,
	rowToStoryCanon,
	storyExists,
} from "./repo-mappers.js";
import {
	type CanonCursorRecord,
	type CanonEventEditRecord,
	type CanonStoryBindingRecord,
	assertCanonEventFieldValue,
	isCanonEventEditSource,
	isCanonEventField,
	isCanonIdentityKind,
	isCanonWindowMode,
} from "./types.js";

/** 一个故事只能绑定一本原著；重复绑定直接失败，由调用方决定怎么处理。 */
export function saveStoryCanonBinding(
	db: SqliteExtensionPort,
	input: SaveStoryCanonBindingInput,
): CanonStoryBindingRecord {
	assertNonEmptyString(input.storyId, "故事 id");
	assertNonEmptyString(input.bookId, "原著 id");
	assertNonEmptyString(input.playerEntityName, "扮演人物名");
	if (!storyExists(db, input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	requireCanonBook(db, input.bookId);
	if (!isCanonIdentityKind(input.identityKind)) {
		throw new Error(`扮演身份不合法：${String(input.identityKind)}`);
	}
	if (
		!Number.isInteger(input.startChapterOrdinal) ||
		input.startChapterOrdinal < 1
	) {
		throw new Error("开局章节必须是正整数");
	}
	const event = db
		.prepare("SELECT book_id, chapter_ordinal FROM canon_events WHERE id = ?")
		.get(input.startEventId) as
		| { readonly book_id: string; readonly chapter_ordinal: number }
		| undefined;
	if (event === undefined) {
		throw new Error(`原著事件不存在：${input.startEventId}`);
	}
	if (event.book_id !== input.bookId) {
		throw new Error(
			`原著事件 ${input.startEventId} 不属于原著 ${input.bookId}`,
		);
	}
	if (input.identityKind === "canon" && input.playerPage === null) {
		throw new Error("扮演原著人物时必须给出这个人物的资料");
	}
	if (getStoryCanonBinding(db, input.storyId) !== null) {
		throw new Error(`故事 ${input.storyId} 已经绑定过原著`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	const allow = input.allowFullBookSpoilers === true;
	const windowMode = input.windowMode ?? "summary_voice";
	if (!isCanonWindowMode(windowMode)) {
		throw new Error(`原著窗口模式不合法：${String(windowMode)}`);
	}
	db.prepare(
		`INSERT INTO story_canon
			(story_id, book_id, start_event_id, start_chapter_ordinal,
			 identity_kind, player_entity_name, player_page,
			 allow_full_book_spoilers, window_mode, pending_advance, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
	).run(
		input.storyId,
		input.bookId,
		input.startEventId,
		input.startChapterOrdinal,
		input.identityKind,
		input.playerEntityName,
		input.playerPage === null ? null : JSON.stringify(input.playerPage),
		allow ? 1 : 0,
		windowMode,
		createdAt,
	);
	const saved = getStoryCanonBinding(db, input.storyId);
	if (saved === null) {
		throw new Error(`故事 ${input.storyId} 的原著绑定写入后读取失败`);
	}
	return saved;
}

export function getStoryCanonBinding(
	db: SqliteExtensionPort,
	storyId: string,
): CanonStoryBindingRecord | null {
	assertNonEmptyString(storyId, "故事 id");
	const row = db
		.prepare("SELECT * FROM story_canon WHERE story_id = ?")
		.get(storyId) as StoryCanonRow | undefined;
	return row === undefined ? null : rowToStoryCanon(row);
}

/** 合并式更新原著的窗口设置；未出现的字段保持原值。 */
export function updateStoryCanonSettings(
	db: SqliteExtensionPort,
	storyId: string,
	update: CanonStorySettingsUpdate,
): CanonStoryBindingRecord {
	assertNonEmptyString(storyId, "故事 id");
	const current = getStoryCanonBinding(db, storyId);
	if (current === null) {
		throw new Error(`故事 ${storyId} 还没有绑定原著`);
	}
	const windowMode = update.windowMode ?? current.windowMode;
	if (!isCanonWindowMode(windowMode)) {
		throw new Error(`原著窗口模式不合法：${String(update.windowMode)}`);
	}
	const pendingAdvance =
		update.pendingAdvance === undefined
			? current.pendingAdvance
			: update.pendingAdvance;
	if (!Number.isInteger(pendingAdvance) || pendingAdvance < 0) {
		throw new Error("待推进件数必须是非负整数");
	}
	const allow =
		update.allowFullBookSpoilers === undefined
			? current.allowFullBookSpoilers
			: update.allowFullBookSpoilers;
	db.prepare(
		`UPDATE story_canon
		SET allow_full_book_spoilers = ?, window_mode = ?, pending_advance = ?
		WHERE story_id = ?`,
	).run(allow ? 1 : 0, windowMode, pendingAdvance, storyId);
	const saved = getStoryCanonBinding(db, storyId);
	if (saved === null) {
		throw new Error(`故事 ${storyId} 的原著设置写入后读取失败`);
	}
	return saved;
}

/** 在回合提交的同步事务内清空单次推进标记；若故事未绑定原著则静默跳过。 */
export function clearPendingAdvanceInTx(
	db: SqliteExtensionPort,
	storyId: string,
): void {
	db.prepare(
		"UPDATE story_canon SET pending_advance = 0 WHERE story_id = ? AND pending_advance > 0",
	).run(storyId);
}

/**
 * 写入某一楼层的原著游标；同一楼层重复写入覆盖旧游标。
 * 游标的事件必须属于这个故事绑定的原著，避免两本书混在一起。
 */
export function saveCanonCursor(
	db: SqliteExtensionPort,
	input: SaveCanonCursorInput,
): CanonCursorRecord {
	assertNonEmptyString(input.storyId, "故事 id");
	assertNonEmptyString(input.nodeId, "楼层 id");
	if (!Number.isInteger(input.eventOrdinal) || input.eventOrdinal < 1) {
		throw new Error("原著游标的事件序号必须是正整数");
	}
	if (!Number.isInteger(input.chapterOrdinal) || input.chapterOrdinal < 1) {
		throw new Error("原著游标的章节必须是正整数");
	}
	const binding = getStoryCanonBinding(db, input.storyId);
	if (binding === null) {
		throw new Error(`故事 ${input.storyId} 还没有绑定原著`);
	}
	requireNodeStoryMatch(db, input.storyId, input.nodeId);
	const event = db
		.prepare("SELECT book_id, chapter_ordinal FROM canon_events WHERE id = ?")
		.get(input.eventId) as
		| { readonly book_id: string; readonly chapter_ordinal: number }
		| undefined;
	if (event === undefined) {
		throw new Error(`原著事件不存在：${input.eventId}`);
	}
	if (event.book_id !== binding.bookId) {
		throw new Error(`原著事件 ${input.eventId} 不属于绑定的原著`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	db.prepare(
		`INSERT INTO canon_cursors
			(story_id, node_id, event_id, event_ordinal, chapter_ordinal, from_here, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (story_id, node_id) DO UPDATE SET
			event_id = excluded.event_id,
			event_ordinal = excluded.event_ordinal,
			chapter_ordinal = excluded.chapter_ordinal,
			from_here = excluded.from_here,
			created_at = excluded.created_at`,
	).run(
		input.storyId,
		input.nodeId,
		input.eventId,
		input.eventOrdinal,
		input.chapterOrdinal,
		input.fromHere === true ? 1 : 0,
		createdAt,
	);
	const saved = getCanonCursor(db, input.storyId, input.nodeId);
	if (saved === null) {
		throw new Error(`原著游标写入后读取失败：${input.nodeId}`);
	}
	return saved;
}

export function getCanonCursor(
	db: SqliteExtensionPort,
	storyId: string,
	nodeId: string,
): CanonCursorRecord | null {
	assertNonEmptyString(storyId, "故事 id");
	assertNonEmptyString(nodeId, "楼层 id");
	const row = db
		.prepare("SELECT * FROM canon_cursors WHERE story_id = ? AND node_id = ?")
		.get(storyId, nodeId) as CanonCursorRow | undefined;
	return row === undefined ? null : rowToCursor(row);
}

export function listCanonCursors(
	db: SqliteExtensionPort,
	storyId: string,
): readonly CanonCursorRecord[] {
	assertNonEmptyString(storyId, "故事 id");
	const rows = db
		.prepare(
			`SELECT * FROM canon_cursors
			WHERE story_id = ? ORDER BY created_at ASC, node_id ASC`,
		)
		.all(storyId) as CanonCursorRow[];
	return rows.map(rowToCursor);
}

/** 最近写入的一个游标；当前楼没有游标时用它给界面一个可读的位置。 */
export function getLatestCanonCursor(
	db: SqliteExtensionPort,
	storyId: string,
): CanonCursorRecord | null {
	assertNonEmptyString(storyId, "故事 id");
	const row = db
		.prepare(
			`SELECT * FROM canon_cursors
			WHERE story_id = ? ORDER BY created_at DESC, node_id DESC LIMIT 1`,
		)
		.get(storyId) as CanonCursorRow | undefined;
	return row === undefined ? null : rowToCursor(row);
}

/**
 * 追加一版原著事件的某一格。底层 `canon_events` 不动；事件必须属于这个
 * 故事绑定的原著，楼层必须属于这个故事。
 */
export function appendCanonEventEdit(
	db: SqliteExtensionPort,
	input: AppendCanonEventEditInput,
): CanonEventEditRecord {
	assertNonEmptyString(input.storyId, "故事 id");
	if (!isCanonEventField(input.field)) {
		throw new Error(`原著事件修改的格不合法：${String(input.field)}`);
	}
	if (!isCanonEventEditSource(input.source)) {
		throw new Error(`原著事件修改的来源不合法：${String(input.source)}`);
	}
	const binding = getStoryCanonBinding(db, input.storyId);
	if (binding === null) {
		throw new Error(`故事 ${input.storyId} 还没有绑定原著`);
	}
	const event = db
		.prepare("SELECT book_id FROM canon_events WHERE id = ?")
		.get(input.eventId) as { readonly book_id: string } | undefined;
	if (event === undefined) {
		throw new Error(`原著事件不存在：${input.eventId}`);
	}
	if (event.book_id !== binding.bookId) {
		throw new Error(`原著事件 ${input.eventId} 不属于绑定的原著`);
	}
	if (input.nodeId !== null) {
		requireNodeStoryMatch(db, input.storyId, input.nodeId);
	}
	const value = assertCanonEventFieldValue(input.field, input.value);
	const createdAt = input.createdAt ?? new Date().toISOString();
	const result = db
		.prepare(
			`INSERT INTO canon_event_edits
				(story_id, event_id, node_id, field, value, source, note, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			input.storyId,
			input.eventId,
			input.nodeId,
			input.field,
			JSON.stringify(value),
			input.source,
			input.note === undefined ? null : input.note,
			createdAt,
		);
	const row = db
		.prepare("SELECT * FROM canon_event_edits WHERE id = ?")
		.get(Number(result.lastInsertRowid)) as CanonEventEditRow | undefined;
	if (row === undefined) {
		throw new Error("原著事件修改写入后读取失败");
	}
	return rowToEventEdit(row);
}

/** 一个故事的全部事件修改，按写入顺序；调用方按楼层路径筛选。 */
export function listCanonEventEdits(
	db: SqliteExtensionPort,
	storyId: string,
	eventId?: number,
): readonly CanonEventEditRecord[] {
	assertNonEmptyString(storyId, "故事 id");
	const rows = db
		.prepare(
			`SELECT * FROM canon_event_edits
			WHERE story_id = ? AND (? IS NULL OR event_id = ?)
			ORDER BY id ASC`,
		)
		.all(storyId, eventId ?? null, eventId ?? null) as CanonEventEditRow[];
	return rows.map(rowToEventEdit);
}
