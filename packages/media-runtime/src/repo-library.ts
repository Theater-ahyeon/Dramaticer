import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "@dramaticer/core";
import type {
	CharacterOutfit,
	CharacterOutfitInput,
	SaveCharacterOutfitsInput,
	SaveTagLibraryEntriesInput,
	TagLibraryEntry,
	TagLibraryEntryInput,
	VisualProfileSource,
} from "@dramaticer/protocol";
import {
	assertUniqueCharacterOutfits,
	assertUniqueTagLibraryEntries,
	normalizeCharacterOutfit,
	normalizeTagLibraryEntry,
	sortTagLibraryEntries,
} from "@dramaticer/visual-stage";
import { resolveEffectiveLockedFields } from "@dramaticer/visual-stage";
import { getCharacterVisualProfile } from "./repo-profiles.js";
import {
	assertNonEmptyText,
	readSqliteBoolean,
	requireStoryExists,
	serializeJson,
} from "./repo-shared.js";

interface CharacterOutfitRow {
	readonly id: string;
	readonly story_id: string;
	readonly character: string;
	readonly name: string;
	readonly upper_visible: string;
	readonly upper_hidden: string;
	readonly full_visible: string;
	readonly full_hidden: string;
	readonly is_default: number;
	readonly locked: number;
	readonly created_at: string;
	readonly updated_at: string;
}

interface TagLibraryEntryRow {
	readonly id: string;
	readonly story_id: string | null;
	readonly scope: string;
	readonly category: string;
	readonly name: string;
	readonly content: string;
	readonly keywords: string;
	readonly constant: number;
	readonly enabled: number;
	readonly priority: number;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToCharacterOutfit(row: CharacterOutfitRow): CharacterOutfit {
	return normalizeCharacterOutfit(
		{
			id: row.id,
			storyId: row.story_id,
			character: row.character,
			name: row.name,
			upperVisible: JSON.parse(row.upper_visible) as unknown,
			upperHidden: JSON.parse(row.upper_hidden) as unknown,
			fullVisible: JSON.parse(row.full_visible) as unknown,
			fullHidden: JSON.parse(row.full_hidden) as unknown,
			isDefault: readSqliteBoolean(row.is_default, `服装 ${row.id}.is_default`),
			locked: readSqliteBoolean(row.locked, `服装 ${row.id}.locked`),
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		},
		{
			id: row.id,
			storyId: row.story_id,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		},
		`服装 ${row.id}`,
	);
}

function rowToTagLibraryEntry(row: TagLibraryEntryRow): TagLibraryEntry {
	return normalizeTagLibraryEntry(
		{
			id: row.id,
			storyId: row.story_id,
			scope: row.scope,
			category: row.category,
			name: row.name,
			content: row.content,
			keywords: JSON.parse(row.keywords) as unknown,
			constant: readSqliteBoolean(row.constant, `标签 ${row.id}.constant`),
			enabled: readSqliteBoolean(row.enabled, `标签 ${row.id}.enabled`),
			priority: row.priority,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		},
		{
			id: row.id,
			storyId: row.story_id ?? "",
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		},
		`标签库条目 ${row.id}`,
	);
}

export function listCharacterOutfits(
	db: SqliteExtensionPort,
	storyId: string,
): CharacterOutfit[] {
	requireStoryExists(db, storyId, "服装");
	const rows = db
		.prepare(
			"SELECT * FROM character_outfits WHERE story_id = ? ORDER BY character ASC, is_default DESC, name ASC",
		)
		.all(storyId) as CharacterOutfitRow[];
	return rows.map(rowToCharacterOutfit);
}

function hasOutfitLockOnProfile(
	db: SqliteExtensionPort,
	storyId: string,
	character: string,
): boolean {
	const record = getCharacterVisualProfile(db, storyId, character);
	if (record === null) return false;
	return resolveEffectiveLockedFields(record.profile).includes("outfit");
}

function insertOutfitRow(
	db: SqliteExtensionPort,
	outfit: CharacterOutfit,
): void {
	db.prepare(
		`INSERT INTO character_outfits
			(id, story_id, character, name, upper_visible, upper_hidden, full_visible, full_hidden, is_default, locked, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		outfit.id,
		outfit.storyId,
		outfit.character,
		outfit.name,
		serializeJson(outfit.upperVisible, `服装 ${outfit.name}.upperVisible`),
		serializeJson(outfit.upperHidden, `服装 ${outfit.name}.upperHidden`),
		serializeJson(outfit.fullVisible, `服装 ${outfit.name}.fullVisible`),
		serializeJson(outfit.fullHidden, `服装 ${outfit.name}.fullHidden`),
		outfit.isDefault ? 1 : 0,
		outfit.locked ? 1 : 0,
		outfit.createdAt,
		outfit.updatedAt,
	);
}

export function replaceCharacterOutfits(
	db: SqliteExtensionPort,
	input: SaveCharacterOutfitsInput,
): CharacterOutfit[] {
	requireStoryExists(db, input.storyId, "服装");
	const now = new Date().toISOString();
	const normalized = input.outfits.map((item, index) => {
		const outfit = normalizeCharacterOutfit(
			item,
			{
				id: randomUUID(),
				storyId: input.storyId,
				createdAt: now,
				updatedAt: now,
			},
			`服装[${index}]`,
		);
		if (outfit.storyId !== input.storyId) {
			throw new Error(`服装[${index}].storyId 不能指向别的故事`);
		}
		return outfit;
	});
	assertUniqueCharacterOutfits(normalized);
	db.transaction(() => {
		db.prepare("DELETE FROM character_outfits WHERE story_id = ?").run(
			input.storyId,
		);
		for (const outfit of normalized) {
			insertOutfitRow(db, outfit);
		}
	})();
	return listCharacterOutfits(db, input.storyId);
}

export interface UpsertCharacterOutfitOptions {
	readonly source?: VisualProfileSource;
}

export function upsertCharacterOutfit(
	db: SqliteExtensionPort,
	input: CharacterOutfitInput,
	options: UpsertCharacterOutfitOptions = {},
): CharacterOutfit {
	const storyId = assertNonEmptyText(input.storyId ?? "", "服装的 storyId");
	requireStoryExists(db, storyId, "服装");
	const character = assertNonEmptyText(input.character, "服装的 character");
	const name = assertNonEmptyText(input.name, "服装的 name");
	const existingRow = db
		.prepare(
			"SELECT * FROM character_outfits WHERE story_id = ? AND character = ? AND name = ?",
		)
		.get(storyId, character, name) as CharacterOutfitRow | undefined;
	const existing =
		existingRow === undefined ? null : rowToCharacterOutfit(existingRow);

	const source = options.source ?? "player";
	const profileOutfitLocked = hasOutfitLockOnProfile(db, storyId, character);
	if (
		source !== "player" &&
		(existing?.locked ||
			(profileOutfitLocked && (existing !== null || input.isDefault === true)))
	) {
		if (existing !== null) return existing;
	}

	const now = new Date().toISOString();
	const effectiveIsDefault =
		source !== "player" && profileOutfitLocked ? false : input.isDefault;
	const outfit = normalizeCharacterOutfit(
		{
			...input,
			isDefault: effectiveIsDefault,
			id: existing?.id ?? input.id,
			storyId,
			createdAt: existing?.createdAt ?? input.createdAt ?? now,
			updatedAt: input.updatedAt ?? now,
		},
		{
			id: existing?.id ?? randomUUID(),
			storyId,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		},
		`服装 ${character}/${name}`,
	);
	db.transaction(() => {
		if (outfit.isDefault) {
			db.prepare(
				"UPDATE character_outfits SET is_default = 0 WHERE story_id = ? AND character = ? AND id != ?",
			).run(storyId, character, outfit.id);
		}
		if (existing === null) {
			insertOutfitRow(db, outfit);
		} else {
			db.prepare(
				`UPDATE character_outfits
				 SET upper_visible = ?, upper_hidden = ?, full_visible = ?, full_hidden = ?,
				     is_default = ?, locked = ?, updated_at = ?
				 WHERE id = ?`,
			).run(
				serializeJson(outfit.upperVisible, `服装 ${name}.upperVisible`),
				serializeJson(outfit.upperHidden, `服装 ${name}.upperHidden`),
				serializeJson(outfit.fullVisible, `服装 ${name}.fullVisible`),
				serializeJson(outfit.fullHidden, `服装 ${name}.fullHidden`),
				outfit.isDefault ? 1 : 0,
				outfit.locked ? 1 : 0,
				outfit.updatedAt,
				outfit.id,
			);
		}
	})();
	const saved = db
		.prepare("SELECT * FROM character_outfits WHERE id = ?")
		.get(outfit.id) as CharacterOutfitRow | undefined;
	if (saved === undefined) {
		throw new Error(`服装写入后读取失败：${character}/${name}`);
	}
	return rowToCharacterOutfit(saved);
}

export function deleteCharacterOutfit(
	db: SqliteExtensionPort,
	id: string,
): boolean {
	assertNonEmptyText(id, "服装 id");
	const result = db
		.prepare("DELETE FROM character_outfits WHERE id = ?")
		.run(id);
	return result.changes > 0;
}

export function listTagLibraryEntries(
	db: SqliteExtensionPort,
	storyId: string,
): TagLibraryEntry[] {
	requireStoryExists(db, storyId, "标签库");
	const rows = db
		.prepare(
			"SELECT * FROM tag_library_entries WHERE story_id = ? OR scope = 'global'",
		)
		.all(storyId) as TagLibraryEntryRow[];
	return sortTagLibraryEntries(rows.map(rowToTagLibraryEntry));
}

function insertTagLibraryRow(
	db: SqliteExtensionPort,
	entry: TagLibraryEntry,
): void {
	db.prepare(
		`INSERT INTO tag_library_entries
			(id, story_id, scope, category, name, content, keywords, constant, enabled, priority, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		entry.id,
		entry.storyId,
		entry.scope,
		entry.category,
		entry.name,
		entry.content,
		serializeJson(entry.keywords, `标签 ${entry.name}.keywords`),
		entry.constant ? 1 : 0,
		entry.enabled ? 1 : 0,
		entry.priority,
		entry.createdAt,
		entry.updatedAt,
	);
}

export function replaceTagLibraryEntries(
	db: SqliteExtensionPort,
	input: SaveTagLibraryEntriesInput,
): TagLibraryEntry[] {
	requireStoryExists(db, input.storyId, "标签库");
	const now = new Date().toISOString();
	const normalized = input.entries.map((item, index) => {
		const entry = normalizeTagLibraryEntry(
			item,
			{
				id: randomUUID(),
				storyId: input.storyId,
				createdAt: now,
				updatedAt: now,
			},
			`标签库条目[${index}]`,
		);
		if (entry.scope !== "story" || entry.storyId !== input.storyId) {
			throw new Error(`标签库条目[${index}] 必须属于当前故事`);
		}
		return entry;
	});
	assertUniqueTagLibraryEntries(normalized);
	db.transaction(() => {
		db.prepare(
			"DELETE FROM tag_library_entries WHERE story_id = ? AND scope = 'story'",
		).run(input.storyId);
		for (const entry of normalized) {
			insertTagLibraryRow(db, entry);
		}
	})();
	return sortTagLibraryEntries(normalized);
}

export function upsertTagLibraryEntry(
	db: SqliteExtensionPort,
	input: TagLibraryEntryInput,
): TagLibraryEntry {
	const now = new Date().toISOString();
	const id = input.id ?? randomUUID();
	const existingRow = db
		.prepare("SELECT * FROM tag_library_entries WHERE id = ?")
		.get(id) as TagLibraryEntryRow | undefined;
	const existing =
		existingRow === undefined ? null : rowToTagLibraryEntry(existingRow);
	const storyId =
		input.storyId === undefined ? (existing?.storyId ?? "") : input.storyId;
	if (typeof storyId === "string" && storyId.length > 0) {
		requireStoryExists(db, storyId, "标签库");
	}
	const entry = normalizeTagLibraryEntry(
		{
			...input,
			id,
			storyId,
			createdAt: existing?.createdAt ?? input.createdAt ?? now,
			updatedAt: input.updatedAt ?? now,
		},
		{
			id,
			storyId: storyId ?? "",
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		},
		`标签库条目 ${input.name}`,
	);
	db.transaction(() => {
		if (existing === null) {
			insertTagLibraryRow(db, entry);
		} else {
			db.prepare(
				`UPDATE tag_library_entries
				 SET story_id = ?, scope = ?, category = ?, name = ?, content = ?, keywords = ?,
				     constant = ?, enabled = ?, priority = ?, updated_at = ?
				 WHERE id = ?`,
			).run(
				entry.storyId,
				entry.scope,
				entry.category,
				entry.name,
				entry.content,
				serializeJson(entry.keywords, `标签 ${entry.name}.keywords`),
				entry.constant ? 1 : 0,
				entry.enabled ? 1 : 0,
				entry.priority,
				entry.updatedAt,
				entry.id,
			);
		}
	})();
	const saved = db
		.prepare("SELECT * FROM tag_library_entries WHERE id = ?")
		.get(entry.id) as TagLibraryEntryRow | undefined;
	if (saved === undefined) {
		throw new Error(`标签库条目写入后读取失败：${entry.name}`);
	}
	return rowToTagLibraryEntry(saved);
}
