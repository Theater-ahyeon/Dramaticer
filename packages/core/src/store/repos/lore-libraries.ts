import { randomUUID } from "node:crypto";
import {
	type LoreLibraryEntry,
	type LoreLibraryLinkRecord,
	type LoreLibraryRecord,
	type NewLoreLibraryInput,
	type UpdateLoreLibraryInput,
	assertAssetExt,
	assertAssetInteger,
	assertAssetName,
} from "../../domain/assets.js";
import {
	AssetRepo,
	normalizeEntry,
	parseAssetJson,
	parseJsonObject,
	serializeAssetJson,
} from "./assets-shared.js";
import { assertNonEmptyString } from "./shared.js";

interface LoreLibraryRow {
	id: string;
	name: string;
	description: string;
	entries_json: string;
	ext_json: string;
	created_at: string;
	updated_at: string;
}

function readEntries(raw: string): LoreLibraryEntry[] {
	const parsed = parseAssetJson(raw, "设定库条目");
	if (!Array.isArray(parsed)) throw new Error("设定库条目必须是数组");
	return parsed.map((entry) => normalizeEntry(entry as LoreLibraryEntry));
}

function rowToLoreLibrary(row: LoreLibraryRow): LoreLibraryRecord {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		entries: readEntries(row.entries_json),
		ext: parseJsonObject(row.ext_json, "设定库扩展"),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function validateLoreLibrary(
	input: NewLoreLibraryInput | UpdateLoreLibraryInput,
): {
	name: string;
	description: string;
	entries: readonly LoreLibraryEntry[];
	ext: Readonly<Record<string, unknown>>;
} {
	if (input.name === undefined) throw new Error("设定库名称不能为空");
	const entries = input.entries ?? [];
	if (!Array.isArray(entries)) throw new Error("设定库条目必须是数组");
	if (input.description !== undefined && typeof input.description !== "string")
		throw new Error("设定库描述必须是字符串");
	return {
		name: assertAssetName(input.name, "设定库名称"),
		description: input.description ?? "",
		entries: entries.map((entry) => normalizeEntry(entry)),
		ext: assertAssetExt(input.ext ?? {}),
	};
}

export class LoreLibrariesRepo extends AssetRepo {
	listLoreLibraries(): LoreLibraryRecord[] {
		return (
			this.db
				.prepare(
					"SELECT * FROM lore_libraries WHERE deleted_at IS NULL ORDER BY updated_at DESC, name ASC",
				)
				.all() as LoreLibraryRow[]
		).map(rowToLoreLibrary);
	}

	getLoreLibrary(id: string): LoreLibraryRecord | null {
		assertNonEmptyString(id, "设定库 id");
		const row = this.db
			.prepare(
				"SELECT * FROM lore_libraries WHERE id = ? AND deleted_at IS NULL",
			)
			.get(id) as LoreLibraryRow | undefined;
		return row ? rowToLoreLibrary(row) : null;
	}

	createLoreLibrary(input: NewLoreLibraryInput): LoreLibraryRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "设定库 id");
		const values = validateLoreLibrary(input);
		this.requireUniqueId(this.db, "lore_libraries", id);
		const now = input.createdAt ?? new Date().toISOString();
		this.db
			.prepare(
				"INSERT INTO lore_libraries (id, name, description, entries_json, ext_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			)
			.run(
				id,
				values.name,
				values.description,
				serializeAssetJson(values.entries),
				serializeAssetJson(values.ext),
				now,
				now,
			);
		const saved = this.getLoreLibrary(id);
		if (!saved) throw new Error(`设定库写入后读取失败：${id}`);
		return saved;
	}

	updateLoreLibrary(
		id: string,
		patch: UpdateLoreLibraryInput,
	): LoreLibraryRecord {
		const existing = this.getLoreLibrary(id);
		if (!existing) throw new Error(`设定库不存在：${id}`);
		const values = validateLoreLibrary({
			name: patch.name === undefined ? existing.name : patch.name,
			description:
				patch.description === undefined
					? existing.description
					: patch.description,
			entries: patch.entries === undefined ? existing.entries : patch.entries,
			ext: patch.ext === undefined ? existing.ext : patch.ext,
		});
		this.db
			.prepare(
				"UPDATE lore_libraries SET name = ?, description = ?, entries_json = ?, ext_json = ?, updated_at = ? WHERE id = ?",
			)
			.run(
				values.name,
				values.description,
				serializeAssetJson(values.entries),
				serializeAssetJson(values.ext),
				new Date().toISOString(),
				id,
			);
		const saved = this.getLoreLibrary(id);
		if (!saved) throw new Error(`设定库更新后读取失败：${id}`);
		return saved;
	}

	deleteLoreLibrary(id: string): boolean {
		assertNonEmptyString(id, "设定库 id");
		return (
			this.db
				.prepare(
					"UPDATE lore_libraries SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), id).changes > 0
		);
	}

	listLoreLibraryLinks(storyId: string): LoreLibraryLinkRecord[] {
		this.requireStory(storyId);
		return (
			this.db
				.prepare(
					"SELECT story_id, library_id, enabled, priority, updated_at FROM lore_library_links WHERE story_id = ? AND deleted_at IS NULL ORDER BY priority DESC, library_id ASC",
				)
				.all(storyId) as {
				story_id: string;
				library_id: string;
				enabled: number;
				priority: number;
				updated_at: string;
			}[]
		).map((row) => ({
			storyId: row.story_id,
			libraryId: row.library_id,
			enabled: row.enabled === 1,
			priority: row.priority,
			updatedAt: row.updated_at,
		}));
	}

	setLoreLibraryLink(input: LoreLibraryLinkRecord): void {
		this.requireStory(input.storyId);
		if (!this.getLoreLibrary(input.libraryId))
			throw new Error(`设定库不存在：${input.libraryId}`);
		if (typeof input.enabled !== "boolean")
			throw new Error("绑定启用状态必须是布尔值");
		assertAssetInteger(input.priority, "绑定优先级", Number.MIN_SAFE_INTEGER);
		this.db
			.prepare(`INSERT INTO lore_library_links (story_id, library_id, enabled, priority, updated_at)
			VALUES (?, ?, ?, ?, ?) ON CONFLICT(story_id, library_id) DO UPDATE SET
			enabled = excluded.enabled, priority = excluded.priority, updated_at = excluded.updated_at, deleted_at = NULL`)
			.run(
				input.storyId,
				input.libraryId,
				input.enabled ? 1 : 0,
				input.priority,
				input.updatedAt,
			);
	}

	removeLoreLibraryLink(storyId: string, libraryId: string): boolean {
		this.requireStory(storyId);
		return (
			this.db
				.prepare(
					"UPDATE lore_library_links SET deleted_at = ? WHERE story_id = ? AND library_id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), storyId, libraryId).changes > 0
		);
	}
}
