import type Database from "better-sqlite3";
import {
	type CodePluginInstallationRecord,
	assertCodePluginInstallSource,
	diffCodePluginPermissions,
	parseCodePluginManifest,
	parseCodePluginPermissions,
} from "../../domain/code-plugins.js";
import type { JsonValue } from "../../json.js";
import { parseJsonUnknown } from "../json-value.js";
import {
	type NewStoryMediaInput,
	type StoryMediaRecord,
	type StoryMediaSlot,
	assertNewStoryMediaInput,
	isStoryMediaSlot,
} from "../story-media.js";
import { assertNonEmptyString } from "./shared.js";

interface StoryMediaRow {
	readonly story_id: string;
	readonly slot: string;
	readonly name: string;
	readonly file_name: string;
	readonly media_type: string;
	readonly byte_size: number;
	readonly created_at: string;
}

interface PluginInstallationRow {
	readonly name: string;
	readonly version: string;
	readonly manifest: string;
	readonly granted_permissions: string;
	readonly source_kind: string;
	readonly source_spec: string;
	readonly installed_at: string;
}

function rowToStoryMedia(row: StoryMediaRow): StoryMediaRecord {
	if (!isStoryMediaSlot(row.slot)) {
		throw new Error(`故事 ${row.story_id} 的媒体位置不合法：${row.slot}`);
	}
	return {
		storyId: row.story_id,
		slot: row.slot,
		name: row.name,
		fileName: row.file_name,
		mediaType: row.media_type,
		byteSize: row.byte_size,
		createdAt: row.created_at,
	};
}

function rowToPluginInstallation(
	row: PluginInstallationRow,
): CodePluginInstallationRecord {
	const manifest = parseCodePluginManifest(
		parseJsonUnknown(row.manifest),
		`插件 ${row.name} 的安装记录`,
	);
	if (manifest.name !== row.name || manifest.version !== row.version) {
		throw new Error(`插件 ${row.name} 的安装记录与清单的名称或版本不一致`);
	}
	return {
		name: row.name,
		version: row.version,
		manifest,
		grantedPermissions: parseCodePluginPermissions(
			parseJsonUnknown(row.granted_permissions),
			`插件 ${row.name} 的已授予权限`,
		),
		source: assertCodePluginInstallSource(
			{ kind: row.source_kind, spec: row.source_spec },
			`插件 ${row.name} 的安装来源`,
		),
		installedAt: row.installed_at,
	};
}

export function insertStoryMedia(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
	input: NewStoryMediaInput,
): StoryMediaRecord {
	assertNonEmptyString(storyId, "故事 id");
	assertNewStoryMediaInput(input);
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	db.prepare(
		`INSERT INTO story_media
			(story_id, slot, name, file_name, media_type, byte_size, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (story_id, slot, name) DO UPDATE SET
			file_name = excluded.file_name,
			media_type = excluded.media_type,
			byte_size = excluded.byte_size,
			created_at = excluded.created_at`,
	).run(
		storyId,
		input.slot,
		input.name,
		input.fileName,
		input.mediaType,
		input.byteSize,
		createdAt,
	);
	const saved = getStoryMedia(db, storyId, input.slot, input.name);
	if (saved === null) {
		throw new Error(
			`故事媒体写入后读取失败：${storyId}/${input.slot}/${input.name}`,
		);
	}
	return saved;
}

export function clearStoryMedia(
	db: Database.Database,
	storyId: string,
): number {
	assertNonEmptyString(storyId, "故事 id");
	return db.prepare("DELETE FROM story_media WHERE story_id = ?").run(storyId)
		.changes;
}

export function getStoryMedia(
	db: Database.Database,
	storyId: string,
	slot: StoryMediaSlot,
	name: string,
): StoryMediaRecord | null {
	assertNonEmptyString(storyId, "故事 id");
	assertNonEmptyString(name, "故事媒体名称");
	if (!isStoryMediaSlot(slot)) {
		throw new Error(`故事媒体位置不合法：${String(slot)}`);
	}
	const row = db
		.prepare(
			"SELECT * FROM story_media WHERE story_id = ? AND slot = ? AND name = ?",
		)
		.get(storyId, slot, name) as StoryMediaRow | undefined;
	return row === undefined ? null : rowToStoryMedia(row);
}

export function listStoryMedia(
	db: Database.Database,
	storyId: string,
	slot?: StoryMediaSlot,
): StoryMediaRecord[] {
	assertNonEmptyString(storyId, "故事 id");
	if (slot !== undefined && !isStoryMediaSlot(slot)) {
		throw new Error(`故事媒体位置不合法：${String(slot)}`);
	}
	const rows =
		slot === undefined
			? (db
					.prepare(
						"SELECT * FROM story_media WHERE story_id = ? ORDER BY slot ASC, name ASC",
					)
					.all(storyId) as StoryMediaRow[])
			: (db
					.prepare(
						`SELECT * FROM story_media
						WHERE story_id = ? AND slot = ?
						ORDER BY name ASC`,
					)
					.all(storyId, slot) as StoryMediaRow[]);
	return rows.map(rowToStoryMedia);
}

export function getCodePluginInstallation(
	db: Database.Database,
	name: string,
): CodePluginInstallationRecord | null {
	assertNonEmptyString(name, "插件名称");
	const row = db
		.prepare("SELECT * FROM plugin_installations WHERE name = ?")
		.get(name) as PluginInstallationRow | undefined;
	return row === undefined ? null : rowToPluginInstallation(row);
}

export function listCodePluginInstallations(
	db: Database.Database,
): CodePluginInstallationRecord[] {
	const rows = db
		.prepare("SELECT * FROM plugin_installations ORDER BY name")
		.all() as PluginInstallationRow[];
	return rows.map(rowToPluginInstallation);
}

export function saveCodePluginInstallation(
	db: Database.Database,
	record: CodePluginInstallationRecord,
): CodePluginInstallationRecord {
	const manifest = parseCodePluginManifest(record.manifest, "安装记录的清单");
	if (manifest.name !== record.name || manifest.version !== record.version) {
		throw new Error(
			`安装记录的名称或版本与清单不一致：${record.name}@${record.version}`,
		);
	}
	const grantedPermissions = parseCodePluginPermissions(
		record.grantedPermissions,
		"安装记录已授予的权限",
	);
	const changes = diffCodePluginPermissions(
		grantedPermissions,
		manifest.permissions,
	);
	if (changes.added.length > 0 || changes.removed.length > 0) {
		throw new Error(
			`安装记录已授予的权限与清单声明的权限不一致：${manifest.name}`,
		);
	}
	const source = assertCodePluginInstallSource(record.source, "安装记录的来源");
	assertNonEmptyString(record.installedAt, "安装记录的安装时间");
	db.prepare(
		`INSERT INTO plugin_installations
			(name, version, manifest, granted_permissions, source_kind, source_spec, installed_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (name) DO UPDATE SET
			version = excluded.version,
			manifest = excluded.manifest,
			granted_permissions = excluded.granted_permissions,
			source_kind = excluded.source_kind,
			source_spec = excluded.source_spec,
			installed_at = excluded.installed_at`,
	).run(
		manifest.name,
		manifest.version,
		JSON.stringify(manifest),
		JSON.stringify(manifest.permissions),
		source.kind,
		source.spec,
		record.installedAt,
	);
	const saved = getCodePluginInstallation(db, manifest.name);
	if (saved === null) {
		throw new Error(`安装记录写入后读取失败：${manifest.name}`);
	}
	return saved;
}

export function deleteCodePluginInstallation(
	db: Database.Database,
	name: string,
): boolean {
	assertNonEmptyString(name, "插件名称");
	const result = db
		.prepare("DELETE FROM plugin_installations WHERE name = ?")
		.run(name);
	return result.changes > 0;
}

export function getStoryValue(
	db: Database.Database,
	storyId: string,
	key: string,
): JsonValue | null {
	const row = db
		.prepare("SELECT value FROM story_kv WHERE story_id = ? AND key = ?")
		.get(storyId, key) as { value: string } | undefined;
	return row === undefined ? null : (JSON.parse(row.value) as JsonValue);
}

export function setStoryValue(
	db: Database.Database,
	storyId: string,
	key: string,
	value: JsonValue | null,
): void {
	if (value === null) {
		db.prepare("DELETE FROM story_kv WHERE story_id = ? AND key = ?").run(
			storyId,
			key,
		);
		return;
	}
	db.prepare(
		`INSERT INTO story_kv (story_id, key, value, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (story_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
	).run(storyId, key, JSON.stringify(value), new Date().toISOString());
}

/** 读取宿主级全局键值（单 SQLite 文件持久化，随数据库备份一致迁移）。 */
export function getAppValue(
	db: Database.Database,
	key: string,
): JsonValue | null {
	const row = db.prepare("SELECT value FROM app_kv WHERE key = ?").get(key) as
		| { value: string }
		| undefined;
	return row === undefined ? null : (JSON.parse(row.value) as JsonValue);
}

/** 写入或删除宿主级全局键值。 */
export function setAppValue(
	db: Database.Database,
	key: string,
	value: JsonValue | null,
): void {
	if (value === null) {
		db.prepare("DELETE FROM app_kv WHERE key = ?").run(key);
		return;
	}
	db.prepare(
		`INSERT INTO app_kv (key, value, updated_at) VALUES (?, ?, ?)
		ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
	).run(key, JSON.stringify(value), new Date().toISOString());
}
