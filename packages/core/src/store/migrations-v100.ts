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
];
