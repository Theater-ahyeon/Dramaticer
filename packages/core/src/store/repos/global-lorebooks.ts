import { randomUUID } from "node:crypto";
import {
	type GlobalLorebookEntry,
	type GlobalLorebookRecord,
	type NewGlobalLorebookInput,
	type StoryLorebookLinkRecord,
	type UpdateGlobalLorebookInput,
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

interface LorebookRow {
	id: string;
	name: string;
	description: string;
	entries_json: string;
	ext_json: string;
	created_at: string;
	updated_at: string;
}

function readEntries(raw: string): GlobalLorebookEntry[] {
	const parsed = parseAssetJson(raw, "设定书条目");
	if (!Array.isArray(parsed)) throw new Error("设定书条目必须是数组");
	return parsed.map((entry) => normalizeEntry(entry as GlobalLorebookEntry));
}

function rowToLorebook(row: LorebookRow): GlobalLorebookRecord {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		entries: readEntries(row.entries_json),
		ext: parseJsonObject(row.ext_json, "设定书扩展"),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function validateLorebook(
	input: NewGlobalLorebookInput | UpdateGlobalLorebookInput,
): {
	name: string;
	description: string;
	entries: readonly GlobalLorebookEntry[];
	ext: Readonly<Record<string, unknown>>;
} {
	if (input.name === undefined) throw new Error("设定书名称不能为空");
	const entries = input.entries ?? [];
	if (!Array.isArray(entries)) throw new Error("设定书条目必须是数组");
	if (input.description !== undefined && typeof input.description !== "string")
		throw new Error("设定书描述必须是字符串");
	return {
		name: assertAssetName(input.name, "设定书名称"),
		description: input.description ?? "",
		entries: entries.map((entry) => normalizeEntry(entry)),
		ext: assertAssetExt(input.ext ?? {}),
	};
}

export class GlobalLorebooksRepo extends AssetRepo {
	listGlobalLorebooks(): GlobalLorebookRecord[] {
		return (
			this.db
				.prepare(
					"SELECT * FROM global_lorebooks WHERE deleted_at IS NULL ORDER BY updated_at DESC, name ASC",
				)
				.all() as LorebookRow[]
		).map(rowToLorebook);
	}

	getGlobalLorebook(id: string): GlobalLorebookRecord | null {
		assertNonEmptyString(id, "设定书 id");
		const row = this.db
			.prepare(
				"SELECT * FROM global_lorebooks WHERE id = ? AND deleted_at IS NULL",
			)
			.get(id) as LorebookRow | undefined;
		return row ? rowToLorebook(row) : null;
	}

	createGlobalLorebook(input: NewGlobalLorebookInput): GlobalLorebookRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "设定书 id");
		const values = validateLorebook(input);
		this.requireUniqueId(this.db, "global_lorebooks", id);
		const now = input.createdAt ?? new Date().toISOString();
		this.db
			.prepare(
				"INSERT INTO global_lorebooks (id, name, description, entries_json, ext_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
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
		const saved = this.getGlobalLorebook(id);
		if (!saved) throw new Error(`设定书写入后读取失败：${id}`);
		return saved;
	}

	updateGlobalLorebook(
		id: string,
		patch: UpdateGlobalLorebookInput,
	): GlobalLorebookRecord {
		const existing = this.getGlobalLorebook(id);
		if (!existing) throw new Error(`设定书不存在：${id}`);
		const values = validateLorebook({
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
				"UPDATE global_lorebooks SET name = ?, description = ?, entries_json = ?, ext_json = ?, updated_at = ? WHERE id = ?",
			)
			.run(
				values.name,
				values.description,
				serializeAssetJson(values.entries),
				serializeAssetJson(values.ext),
				new Date().toISOString(),
				id,
			);
		const saved = this.getGlobalLorebook(id);
		if (!saved) throw new Error(`设定书更新后读取失败：${id}`);
		return saved;
	}

	deleteGlobalLorebook(id: string): boolean {
		assertNonEmptyString(id, "设定书 id");
		return (
			this.db
				.prepare(
					"UPDATE global_lorebooks SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), id).changes > 0
		);
	}

	listStoryLorebookLinks(storyId: string): StoryLorebookLinkRecord[] {
		this.requireStory(storyId);
		return (
			this.db
				.prepare(
					"SELECT story_id, lorebook_id, enabled, priority, updated_at FROM story_lorebook_links WHERE story_id = ? AND deleted_at IS NULL ORDER BY priority DESC, lorebook_id ASC",
				)
				.all(storyId) as {
				story_id: string;
				lorebook_id: string;
				enabled: number;
				priority: number;
				updated_at: string;
			}[]
		).map((row) => ({
			storyId: row.story_id,
			lorebookId: row.lorebook_id,
			enabled: row.enabled === 1,
			priority: row.priority,
			updatedAt: row.updated_at,
		}));
	}

	setStoryLorebookLink(input: StoryLorebookLinkRecord): void {
		this.requireStory(input.storyId);
		if (!this.getGlobalLorebook(input.lorebookId))
			throw new Error(`设定书不存在：${input.lorebookId}`);
		if (typeof input.enabled !== "boolean")
			throw new Error("绑定启用状态必须是布尔值");
		assertAssetInteger(input.priority, "绑定优先级", Number.MIN_SAFE_INTEGER);
		this.db
			.prepare(`INSERT INTO story_lorebook_links (story_id, lorebook_id, enabled, priority, updated_at)
			VALUES (?, ?, ?, ?, ?) ON CONFLICT(story_id, lorebook_id) DO UPDATE SET
			enabled = excluded.enabled, priority = excluded.priority, updated_at = excluded.updated_at, deleted_at = NULL`)
			.run(
				input.storyId,
				input.lorebookId,
				input.enabled ? 1 : 0,
				input.priority,
				input.updatedAt,
			);
	}

	removeStoryLorebookLink(storyId: string, lorebookId: string): boolean {
		this.requireStory(storyId);
		return (
			this.db
				.prepare(
					"UPDATE story_lorebook_links SET deleted_at = ? WHERE story_id = ? AND lorebook_id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), storyId, lorebookId).changes > 0
		);
	}
}
