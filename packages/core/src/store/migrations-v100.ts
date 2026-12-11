import type { Migration } from "./migrations-v2.js";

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
];
