import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { ROLLING_REVISION_KV_KEY } from "../domain/compiled-turn.js";
import type { JsonValue } from "../json.js";

/** `story_kv` 窄接口（零 StoryStore 依赖，杜绝 store 内文件级环）。 */
export interface StoryKvRevisionStore {
	getStoryValue(storyId: string, key: string): JsonValue | null;
	setStoryValue(storyId: string, key: string, value: JsonValue | null): void;
}

/** `story_kv` 中维护的单调递增版本号键（零 DDL 迁移冲突，供 context_pack O(1) 失效校验）。 */
export const LORE_REVISION_KV_KEY = "context.lore_revision";
export const WRITING_REVISION_KV_KEY = "context.writing_revision";
export const CODEX_REVISION_KV_KEY = "context.codex_revision";
export const PLUGINS_SCOPE_OVERRIDES_KV_KEY = "plugins.scope_overrides";
export const PLUGINS_SCOPE_REVISION_KV_KEY = "plugins.scope_revision";
export const WRITING_PRESET_SOURCE_DIGEST_KV_KEY =
	"writing.preset_source_digest";

function canonicalizePresetValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalizePresetValue);
	if (typeof value === "object" && value !== null) {
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			sorted[key] = canonicalizePresetValue(
				(value as Record<string, unknown>)[key],
			);
		}
		return sorted;
	}
	return value;
}

/** 预设原件的内容指纹（键顺序与空白不影响结果），用于确认绑定是否仍指向同一份副本。 */
export function writingPresetSourceDigest(source: unknown): string {
	const canonical =
		JSON.stringify(canonicalizePresetValue(source)) ?? "undefined";
	return createHash("sha256").update(canonical).digest("hex");
}

export function writingPresetJsonSourceDigest(
	rawJson: string,
	label = "预设内容",
): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		throw new Error(`${label} 不是合法的 JSON`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`${label} 必须是 JSON 对象`);
	}
	return writingPresetSourceDigest(parsed);
}
export { ROLLING_REVISION_KV_KEY };

export type StoryRevisionKey =
	| typeof LORE_REVISION_KV_KEY
	| typeof WRITING_REVISION_KV_KEY
	| typeof CODEX_REVISION_KV_KEY
	| typeof ROLLING_REVISION_KV_KEY
	| typeof PLUGINS_SCOPE_REVISION_KV_KEY;

export const ALL_STORY_REVISION_KEYS: readonly StoryRevisionKey[] = [
	LORE_REVISION_KV_KEY,
	WRITING_REVISION_KV_KEY,
	CODEX_REVISION_KV_KEY,
	PLUGINS_SCOPE_REVISION_KV_KEY,
	ROLLING_REVISION_KV_KEY,
];

/** 恢复数据库或全局重置后，为全部故事（含归档）递增所有作用域版本号。 */
export function bumpAllStoryRevisionsByDb(
	db: Database.Database,
	nowIso?: string,
): string[] {
	const rows = db.prepare("SELECT id FROM stories").all() as {
		readonly id: string;
	}[];
	const ts = nowIso ?? new Date().toISOString();
	for (const row of rows) {
		for (const key of ALL_STORY_REVISION_KEYS) {
			bumpStoryRevisionByDb(db, row.id, key, ts);
		}
	}
	return rows.map((row) => row.id);
}

function parseRevision(raw: unknown): number {
	if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) {
		return raw;
	}
	return 0;
}

/** 直接在 SQLite 连接上读取故事单调版本号（未写入过返回 0）。 */
export function readStoryRevisionByDb(
	db: Database.Database,
	storyId: string,
	key: StoryRevisionKey,
): number {
	const row = db
		.prepare("SELECT value FROM story_kv WHERE story_id = ? AND key = ?")
		.get(storyId, key) as { readonly value: string } | undefined;
	if (row === undefined) return 0;
	try {
		const parsed: unknown = JSON.parse(row.value);
		return parseRevision(parsed);
	} catch {
		return 0;
	}
}

/** 直接在 SQLite 连接上递增故事单调版本号并返回最新值。 */
export function bumpStoryRevisionByDb(
	db: Database.Database,
	storyId: string,
	key: StoryRevisionKey,
	nowIso?: string,
): number {
	const next = readStoryRevisionByDb(db, storyId, key) + 1;
	const updatedAt = nowIso ?? new Date().toISOString();
	db.prepare(
		`INSERT INTO story_kv (story_id, key, value, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(story_id, key) DO UPDATE
		SET value = excluded.value, updated_at = excluded.updated_at`,
	).run(storyId, key, JSON.stringify(next), updatedAt);
	return next;
}

export function readLoreRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	return parseRevision(store.getStoryValue(storyId, LORE_REVISION_KV_KEY));
}

export function bumpLoreRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	const next = readLoreRevision(store, storyId) + 1;
	store.setStoryValue(storyId, LORE_REVISION_KV_KEY, next);
	return next;
}

export function readWritingRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	return parseRevision(store.getStoryValue(storyId, WRITING_REVISION_KV_KEY));
}

export function bumpWritingRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	const next = readWritingRevision(store, storyId) + 1;
	store.setStoryValue(storyId, WRITING_REVISION_KV_KEY, next);
	return next;
}

export function readRollingRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	return parseRevision(store.getStoryValue(storyId, ROLLING_REVISION_KV_KEY));
}

export function bumpRollingRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	const next = readRollingRevision(store, storyId) + 1;
	store.setStoryValue(storyId, ROLLING_REVISION_KV_KEY, next);
	return next;
}

export function readPluginsScopeRevision(
	store: Pick<StoryKvRevisionStore, "getStoryValue">,
	storyId: string,
): number {
	return parseRevision(
		store.getStoryValue(storyId, PLUGINS_SCOPE_REVISION_KV_KEY),
	);
}

export function bumpPluginsScopeRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	const next = readPluginsScopeRevision(store, storyId) + 1;
	store.setStoryValue(storyId, PLUGINS_SCOPE_REVISION_KV_KEY, next);
	return next;
}

export function readCodexRevision(
	store: Pick<StoryKvRevisionStore, "getStoryValue">,
	storyId: string,
): number {
	return parseRevision(store.getStoryValue(storyId, CODEX_REVISION_KV_KEY));
}

export function bumpCodexRevision(
	store: StoryKvRevisionStore,
	storyId: string,
): number {
	const next = readCodexRevision(store, storyId) + 1;
	store.setStoryValue(storyId, CODEX_REVISION_KV_KEY, next);
	return next;
}
