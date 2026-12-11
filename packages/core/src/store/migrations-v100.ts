import type { Migration } from "./migrations-v2.js";

/** v104 的静态资产表 DDL，供空库基线共用。 */
export const MEDIA_BLOB_BASELINE_STATEMENT = `CREATE TABLE IF NOT EXISTS media_blobs (
	id TEXT PRIMARY KEY,
	sha256 TEXT NOT NULL UNIQUE,
	mime_type TEXT NOT NULL,
	byte_size INTEGER NOT NULL,
	kind TEXT NOT NULL,
	filename TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
) STRICT`;

export const ASSET_TABLE_BASELINE_STATEMENTS: readonly string[] = [
	MEDIA_BLOB_BASELINE_STATEMENT,
	"CREATE INDEX IF NOT EXISTS idx_stories_card_id ON stories(card_id)",
	"CREATE TABLE IF NOT EXISTS character_cards (id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar_media_id TEXT, format TEXT NOT NULL, payload_json TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', folder TEXT, favorite INTEGER NOT NULL DEFAULT 0, creator_notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT) STRICT",
	"CREATE TABLE IF NOT EXISTS global_lorebooks (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', entries_json TEXT NOT NULL DEFAULT '[]', ext_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT) STRICT",
	"CREATE TABLE IF NOT EXISTS story_lorebook_links (story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, lorebook_id TEXT NOT NULL REFERENCES global_lorebooks(id) ON DELETE CASCADE, enabled INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, deleted_at TEXT, PRIMARY KEY(story_id, lorebook_id)) STRICT",
	"CREATE INDEX IF NOT EXISTS idx_story_lorebook_links_story ON story_lorebook_links(story_id)",
	"CREATE INDEX IF NOT EXISTS idx_story_lorebook_links_lorebook ON story_lorebook_links(lorebook_id)",
	"CREATE TABLE IF NOT EXISTS global_regex_scripts (id TEXT PRIMARY KEY, name TEXT NOT NULL, find_regex TEXT NOT NULL, replace_string TEXT NOT NULL, trim_strings_json TEXT NOT NULL DEFAULT '[]', placement_json TEXT NOT NULL DEFAULT '[]', disabled INTEGER NOT NULL DEFAULT 0, display_only INTEGER NOT NULL DEFAULT 0, prompt_only INTEGER NOT NULL DEFAULT 0, min_depth INTEGER, max_depth INTEGER, macro_mode INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, deleted_at TEXT) STRICT",
];

/** v100 起的性能索引与宿主级持久化迁移。 */
export const MIGRATIONS_V100: readonly Migration[] = [
	{
		version: 100,
		description:
			"千楼读路径与用量统计复合索引（nodes 同父排序、角色统计、traces 时间窗口）",
		statements: [
			"CREATE INDEX IF NOT EXISTS idx_nodes_story_parent_created ON nodes(story_id, parent_id, created_at, row_id)",
			"CREATE INDEX IF NOT EXISTS idx_nodes_story_role ON nodes(story_id, role)",
			"CREATE INDEX IF NOT EXISTS idx_traces_created_at ON traces(created_at)",
		],
	},
	{
		version: 101,
		description:
			"高频查询缺失索引补齐（memory_event_quotes、memory_rejections、notebook_versions、player_edits、summaries、state_snapshots）",
		statements: [
			"CREATE INDEX IF NOT EXISTS idx_memory_event_quotes_story ON memory_event_quotes(story_id)",
			"CREATE INDEX IF NOT EXISTS idx_memory_rejections_story_id ON memory_rejections(story_id, id)",
			"CREATE INDEX IF NOT EXISTS idx_notebook_versions_story_id ON notebook_versions(story_id, id)",
			"CREATE INDEX IF NOT EXISTS idx_player_edits_story_kind_id ON player_edits(story_id, kind, id)",
			"CREATE INDEX IF NOT EXISTS idx_summaries_story_end_node ON summaries(story_id, end_node_id)",
			"CREATE INDEX IF NOT EXISTS idx_state_snapshots_story ON state_snapshots(story_id)",
		],
	},
	{
		version: 102,
		description:
			"宿主级键值对表（app_kv STRICT）：统一持久化全局插件默认开关等单库配置",
		statements: [
			`CREATE TABLE IF NOT EXISTS app_kv (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL,
				updated_at TEXT NOT NULL
			) STRICT`,
		],
	},
	{
		version: 103,
		description: "全局角色卡、设定书、正则脚本及故事资产绑定",
		statements: [
			"CREATE TABLE IF NOT EXISTS character_cards (id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar_media_id TEXT, format TEXT NOT NULL, payload_json TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', folder TEXT, favorite INTEGER NOT NULL DEFAULT 0, creator_notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT",
			"CREATE TABLE IF NOT EXISTS global_lorebooks (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', entries_json TEXT NOT NULL DEFAULT '[]', ext_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT",
			"CREATE TABLE IF NOT EXISTS story_lorebook_links (story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, lorebook_id TEXT NOT NULL REFERENCES global_lorebooks(id) ON DELETE CASCADE, enabled INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY(story_id, lorebook_id)) STRICT",
			"CREATE INDEX IF NOT EXISTS idx_story_lorebook_links_story ON story_lorebook_links(story_id)",
			"CREATE INDEX IF NOT EXISTS idx_story_lorebook_links_lorebook ON story_lorebook_links(lorebook_id)",
			"CREATE TABLE IF NOT EXISTS global_regex_scripts (id TEXT PRIMARY KEY, name TEXT NOT NULL, find_regex TEXT NOT NULL, replace_string TEXT NOT NULL, trim_strings_json TEXT NOT NULL DEFAULT '[]', placement_json TEXT NOT NULL DEFAULT '[]', disabled INTEGER NOT NULL DEFAULT 0, display_only INTEGER NOT NULL DEFAULT 0, prompt_only INTEGER NOT NULL DEFAULT 0, min_depth INTEGER, max_depth INTEGER, macro_mode INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL) STRICT",
			"ALTER TABLE stories ADD COLUMN card_id TEXT",
			"CREATE INDEX IF NOT EXISTS idx_stories_card_id ON stories(card_id)",
			"ALTER TABLE personas ADD COLUMN avatar_media_id TEXT",
			"ALTER TABLE personas ADD COLUMN inject_position TEXT",
			"ALTER TABLE personas ADD COLUMN inject_depth INTEGER",
			"ALTER TABLE personas ADD COLUMN inject_role TEXT",
			"ALTER TABLE personas ADD COLUMN default_card_id TEXT",
		],
	},
	{
		version: 104,
		description:
			"统一内容寻址媒体、资产软删除、玩家修改同步标识与沙箱存储作用域",
		statements: [
			MEDIA_BLOB_BASELINE_STATEMENT,
			"ALTER TABLE character_cards ADD COLUMN deleted_at TEXT",
			"ALTER TABLE global_lorebooks ADD COLUMN deleted_at TEXT",
			"ALTER TABLE story_lorebook_links ADD COLUMN deleted_at TEXT",
			"ALTER TABLE global_regex_scripts ADD COLUMN deleted_at TEXT",
			"DROP TRIGGER player_edits_immutable",
			"ALTER TABLE player_edits ADD COLUMN sync_uid TEXT",
			"UPDATE player_edits SET sync_uid = 'pe_' || lower(hex(randomblob(16))) WHERE sync_uid IS NULL",
			"CREATE UNIQUE INDEX idx_player_edits_sync_uid ON player_edits(sync_uid)",
			"CREATE TRIGGER player_edits_immutable BEFORE UPDATE ON player_edits BEGIN SELECT RAISE(ABORT, '玩家的修改不可修改'); END",
			`CREATE TABLE sandbox_storage_v104 (
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				scope_kind TEXT NOT NULL DEFAULT 'local' CHECK (scope_kind IN ('local', 'session', 'chat', 'message', 'script')),
				scope TEXT NOT NULL CHECK (scope IN ('local', 'session', 'chat', 'message', 'script')),
				node_id TEXT REFERENCES nodes(id),
				script_id TEXT,
				key TEXT NOT NULL,
				value TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, scope, key),
				CHECK (scope_kind = scope),
				CHECK (
					(scope_kind IN ('local', 'session') AND node_id IS NULL AND script_id IS NULL)
					OR (scope_kind = 'chat' AND script_id IS NULL)
					OR (scope_kind = 'message' AND node_id IS NOT NULL)
					OR (scope_kind = 'script' AND script_id IS NOT NULL)
				)
			) STRICT`,
			`INSERT INTO sandbox_storage_v104 (story_id, scope_kind, scope, node_id, script_id, key, value, updated_at)
			SELECT story_id, scope, scope, NULL, NULL, key, value, updated_at FROM sandbox_storage`,
			"DROP TABLE sandbox_storage",
			"ALTER TABLE sandbox_storage_v104 RENAME TO sandbox_storage",
			"CREATE INDEX sandbox_storage_story_idx ON sandbox_storage(story_id, scope)",
			`CREATE TRIGGER sandbox_storage_story_matches_node BEFORE INSERT ON sandbox_storage
			WHEN NEW.node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN SELECT RAISE(ABORT, '沙箱存储的 story_id 必须与所在楼层一致'); END`,
			`CREATE TRIGGER sandbox_storage_update_story_matches_node BEFORE UPDATE ON sandbox_storage
			WHEN NEW.node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN SELECT RAISE(ABORT, '沙箱存储的 story_id 必须与所在楼层一致'); END`,
		],
	},
];
