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

const CHARACTER_PROFILES_DDL = `CREATE TABLE character_profiles (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	avatar_media_id TEXT,
	source_blob_id TEXT REFERENCES media_blobs(id) ON DELETE SET NULL,
	format TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	ext_json TEXT NOT NULL DEFAULT '{}',
	tags_json TEXT NOT NULL DEFAULT '[]',
	folder TEXT,
	favorite INTEGER NOT NULL DEFAULT 0,
	creator_notes TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT
) STRICT`;

const LORE_LIBRARIES_DDL = `CREATE TABLE lore_libraries (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	entries_json TEXT NOT NULL DEFAULT '[]',
	ext_json TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT
) STRICT`;

const LORE_LIBRARY_LINKS_DDL = `CREATE TABLE lore_library_links (
	story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
	library_id TEXT NOT NULL REFERENCES lore_libraries(id) ON DELETE CASCADE,
	enabled INTEGER NOT NULL DEFAULT 1,
	priority INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL,
	deleted_at TEXT,
	PRIMARY KEY(story_id, library_id)
) STRICT`;

const LORE_LIBRARY_LINKS_INDEXES: readonly string[] = [
	"CREATE INDEX IF NOT EXISTS idx_lore_library_links_story ON lore_library_links(story_id)",
	"CREATE INDEX IF NOT EXISTS idx_lore_library_links_library ON lore_library_links(library_id)",
];

const TEXT_TRANSFORMS_DDL = `CREATE TABLE text_transforms (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	find_regex TEXT NOT NULL,
	replace_string TEXT NOT NULL,
	trim_strings_json TEXT NOT NULL DEFAULT '[]',
	placement_json TEXT NOT NULL DEFAULT '[]',
	disabled INTEGER NOT NULL DEFAULT 0,
	display_only INTEGER NOT NULL DEFAULT 0,
	prompt_only INTEGER NOT NULL DEFAULT 0,
	min_depth INTEGER,
	max_depth INTEGER,
	macro_mode INTEGER NOT NULL DEFAULT 0,
	sort_order INTEGER NOT NULL DEFAULT 0,
	ext_json TEXT NOT NULL DEFAULT '{}',
	updated_at TEXT NOT NULL,
	deleted_at TEXT
) STRICT`;

const STORY_CAST_MEMBERS_STATEMENTS: readonly string[] = [
	`CREATE TABLE story_cast_members (
		story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
		profile_id TEXT NOT NULL REFERENCES character_profiles(id) ON DELETE CASCADE,
		entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
		talkativeness REAL NOT NULL DEFAULT 0.5 CHECK (talkativeness >= 0 AND talkativeness <= 1),
		muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
		sort_order INTEGER NOT NULL DEFAULT 0,
		trigger_keywords_json TEXT NOT NULL DEFAULT '[]',
		updated_at TEXT NOT NULL,
		deleted_at TEXT,
		PRIMARY KEY(story_id, profile_id)
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS idx_story_cast_members_story ON story_cast_members(story_id, sort_order)",
	"CREATE INDEX IF NOT EXISTS idx_story_cast_members_entity ON story_cast_members(entity_id)",
	`CREATE TRIGGER story_cast_members_story_matches_entity BEFORE INSERT ON story_cast_members
	WHEN NEW.entity_id IS NOT NULL AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id
	BEGIN SELECT RAISE(ABORT, '故事演职员绑定的实体必须属于同一个故事'); END`,
	`CREATE TRIGGER story_cast_members_update_story_matches_entity BEFORE UPDATE ON story_cast_members
	WHEN NEW.story_id <> OLD.story_id OR (NEW.entity_id IS NOT NULL AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '故事演职员不可跨故事修改或绑定其他故事实体'); END`,
];

const NODE_FLAGS_STATEMENTS: readonly string[] = [
	`CREATE TABLE node_flags (
		story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
		node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
		hidden_from_prompt INTEGER NOT NULL DEFAULT 0 CHECK (hidden_from_prompt IN (0, 1)),
		branch_archived INTEGER NOT NULL DEFAULT 0 CHECK (branch_archived IN (0, 1)),
		updated_at TEXT NOT NULL,
		PRIMARY KEY(story_id, node_id)
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS idx_node_flags_story_hidden ON node_flags(story_id, hidden_from_prompt)",
	`CREATE TRIGGER node_flags_story_matches_node BEFORE INSERT ON node_flags
	WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
	BEGIN SELECT RAISE(ABORT, '楼层标记的 story_id 必须与所在楼层一致'); END`,
	`CREATE TRIGGER node_flags_update_story_matches_node BEFORE UPDATE ON node_flags
	WHEN NEW.story_id <> OLD.story_id OR NEW.node_id <> OLD.node_id
	BEGIN SELECT RAISE(ABORT, '楼层标记的楼层与故事归属不可修改'); END`,
];

const NODE_ATTACHMENTS_STATEMENTS: readonly string[] = [
	`CREATE TABLE node_attachments (
		id TEXT PRIMARY KEY,
		story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
		node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
		media_id TEXT NOT NULL REFERENCES media_blobs(id),
		kind TEXT NOT NULL,
		mime_type TEXT NOT NULL,
		filename TEXT NOT NULL DEFAULT '',
		caption TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS idx_node_attachments_story_node ON node_attachments(story_id, node_id, created_at)",
	"CREATE INDEX IF NOT EXISTS idx_node_attachments_media ON node_attachments(media_id)",
	`CREATE TRIGGER node_attachments_story_matches_node BEFORE INSERT ON node_attachments
	WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
	BEGIN SELECT RAISE(ABORT, '楼层附件的 story_id 必须与所在楼层一致'); END`,
	`CREATE TRIGGER node_attachments_update_story_matches_node BEFORE UPDATE ON node_attachments
	WHEN NEW.story_id <> OLD.story_id OR NEW.node_id <> OLD.node_id
	BEGIN SELECT RAISE(ABORT, '楼层附件的楼层与故事归属不可修改'); END`,
];

export const SYNC_OPLOG_BASELINE_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS sync_oplog (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		hlc TEXT NOT NULL,
		device_id TEXT NOT NULL,
		entity_table TEXT NOT NULL,
		entity_id TEXT NOT NULL,
		op TEXT NOT NULL CHECK (op IN ('upsert','delete')),
		payload_hash TEXT NOT NULL,
		payload_json TEXT NOT NULL,
		created_at TEXT NOT NULL
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS idx_sync_oplog_hlc ON sync_oplog(hlc)",
];

export const ASSET_TABLE_BASELINE_STATEMENTS: readonly string[] = [
	MEDIA_BLOB_BASELINE_STATEMENT,
	"CREATE INDEX IF NOT EXISTS idx_stories_card_id ON stories(card_id)",
	CHARACTER_PROFILES_DDL,
	LORE_LIBRARIES_DDL,
	LORE_LIBRARY_LINKS_DDL,
	...LORE_LIBRARY_LINKS_INDEXES,
	TEXT_TRANSFORMS_DDL,
	...STORY_CAST_MEMBERS_STATEMENTS,
	...NODE_FLAGS_STATEMENTS,
	...NODE_ATTACHMENTS_STATEMENTS,
];

/** ADR-0179 受控故事物理清除守卫表 DDL，供空库基线与 v109 共用。 */
export const STORY_PURGE_GUARD_BASELINE_STATEMENTS: readonly string[] = [
	"CREATE TABLE IF NOT EXISTS story_purge_guard (story_id TEXT PRIMARY KEY) STRICT",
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
	{
		version: 105,
		description:
			"D7 领域中性一等资产表迁移（character_profiles、lore_libraries、lore_library_links、text_transforms、story_cast_members）与 state_diffs 持久化出处锚点",
		statements: [
			CHARACTER_PROFILES_DDL,
			`INSERT INTO character_profiles (id, name, avatar_media_id, source_blob_id, format, payload_json, ext_json, tags_json, folder, favorite, creator_notes, created_at, updated_at, deleted_at)
			SELECT id, name, avatar_media_id, NULL, format, payload_json, '{}', tags_json, folder, favorite, creator_notes, created_at, updated_at, deleted_at FROM character_cards`,
			"DROP TABLE character_cards",
			LORE_LIBRARIES_DDL,
			`INSERT INTO lore_libraries (id, name, description, entries_json, ext_json, created_at, updated_at, deleted_at)
			SELECT id, name, description, entries_json, ext_json, created_at, updated_at, deleted_at FROM global_lorebooks`,
			LORE_LIBRARY_LINKS_DDL,
			`INSERT INTO lore_library_links (story_id, library_id, enabled, priority, updated_at, deleted_at)
			SELECT story_id, lorebook_id, enabled, priority, updated_at, deleted_at FROM story_lorebook_links`,
			"DROP TABLE story_lorebook_links",
			"DROP TABLE global_lorebooks",
			...LORE_LIBRARY_LINKS_INDEXES,
			TEXT_TRANSFORMS_DDL,
			`INSERT INTO text_transforms (id, name, find_regex, replace_string, trim_strings_json, placement_json, disabled, display_only, prompt_only, min_depth, max_depth, macro_mode, sort_order, ext_json, updated_at, deleted_at)
			SELECT id, name, find_regex, replace_string, trim_strings_json, placement_json, disabled, display_only, prompt_only, min_depth, max_depth, macro_mode, sort_order, '{}', updated_at, deleted_at FROM global_regex_scripts`,
			"DROP TABLE global_regex_scripts",
			...STORY_CAST_MEMBERS_STATEMENTS,
			"ALTER TABLE state_diffs ADD COLUMN anchor_start INTEGER",
			"ALTER TABLE state_diffs ADD COLUMN anchor_end INTEGER",
		],
	},
	{
		version: 106,
		description:
			"楼层标记表（node_flags）、楼层多模态附件表（node_attachments）与故事双轨修订号（stories.edit_revision）",
		statements: [
			...NODE_FLAGS_STATEMENTS,
			...NODE_ATTACHMENTS_STATEMENTS,
			"ALTER TABLE stories ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 0 CHECK (edit_revision >= 0)",
		],
	},
	{
		version: 107,
		description:
			"群聊发言档案（node_metadata.speaker_profile_id）、倒叙事件标记（memory_events.is_flashback）、关系失效锚点（entity_relations.superseded_at_node_id）与场记基调/日偏移（scene_logs.scene_tone, story_day_offset）",
		statements: [
			"ALTER TABLE node_metadata ADD COLUMN speaker_profile_id TEXT",
			"ALTER TABLE memory_events ADD COLUMN is_flashback INTEGER NOT NULL DEFAULT 0 CHECK (is_flashback IN (0, 1))",
			"ALTER TABLE entity_relations ADD COLUMN superseded_at_node_id TEXT REFERENCES nodes(id)",
			"DROP TRIGGER IF EXISTS entity_relations_story_matches",
			"DROP TRIGGER IF EXISTS entity_relations_update_story_matches",
			`CREATE TRIGGER entity_relations_story_matches BEFORE INSERT ON entity_relations
			WHEN COALESCE((SELECT story_id FROM entities WHERE id = NEW.source_entity_id), '') <> NEW.story_id
				OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.target_entity_id), '') <> NEW.story_id
				OR (NEW.anchor_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.anchor_node_id), '') <> NEW.story_id)
				OR (NEW.superseded_at_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.superseded_at_node_id), '') <> NEW.story_id)
			BEGIN SELECT RAISE(ABORT, '实体关系边的实体与锚点楼层必须属于同一个故事'); END`,
			`CREATE TRIGGER entity_relations_update_story_matches BEFORE UPDATE ON entity_relations
			WHEN NEW.story_id <> OLD.story_id
				OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.source_entity_id), '') <> NEW.story_id
				OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.target_entity_id), '') <> NEW.story_id
				OR (NEW.anchor_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.anchor_node_id), '') <> NEW.story_id)
				OR (NEW.superseded_at_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.superseded_at_node_id), '') <> NEW.story_id)
			BEGIN SELECT RAISE(ABORT, '实体关系边不可跨故事修改'); END`,
			"ALTER TABLE scene_logs ADD COLUMN scene_tone TEXT",
			"ALTER TABLE scene_logs ADD COLUMN story_day_offset INTEGER",
		],
	},
	{
		version: 108,
		description:
			"W4-A 端到端加密增量同步操作日志表（sync_oplog STRICT 与 HLC 索引）",
		statements: [...SYNC_OPLOG_BASELINE_STATEMENTS],
	},
	{
		version: 109,
		description:
			"ADR-0179 故事级原子物理删除守卫表（story_purge_guard）与受控删除触发器",
		statements: [
			...STORY_PURGE_GUARD_BASELINE_STATEMENTS,
			"DROP TRIGGER IF EXISTS nodes_no_delete",
			"CREATE TRIGGER IF NOT EXISTS nodes_no_delete BEFORE DELETE ON nodes WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, 'I4 violation: nodes cannot be deleted'); END",
			"DROP TRIGGER IF EXISTS player_edits_no_delete",
			"CREATE TRIGGER player_edits_no_delete BEFORE DELETE ON player_edits WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '玩家的修改不可删除'); END",
			"DROP TRIGGER IF EXISTS memory_event_quotes_no_delete",
			"CREATE TRIGGER memory_event_quotes_no_delete BEFORE DELETE ON memory_event_quotes WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '记录的出处不可删除'); END",
			"DROP TRIGGER IF EXISTS memory_rejections_no_delete",
			"CREATE TRIGGER memory_rejections_no_delete BEFORE DELETE ON memory_rejections WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '被拒绝的记录不可删除'); END",
			"DROP TRIGGER IF EXISTS memory_events_no_delete",
			"CREATE TRIGGER memory_events_no_delete BEFORE DELETE ON memory_events WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '事件记忆不可删除'); END",
			"DROP TRIGGER IF EXISTS plot_notes_no_delete",
			"CREATE TRIGGER plot_notes_no_delete BEFORE DELETE ON plot_notes WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '剧情笔记不可删除'); END",
			"DROP TRIGGER IF EXISTS preference_events_no_delete",
			"CREATE TRIGGER preference_events_no_delete BEFORE DELETE ON preference_events WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '偏好记录只追加，不能删除'); END",
			"DROP TRIGGER IF EXISTS turn_run_events_append_only_delete",
			"CREATE TRIGGER turn_run_events_append_only_delete BEFORE DELETE ON turn_run_events WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = (SELECT story_id FROM turn_runs WHERE run_id = old.run_id)) BEGIN SELECT RAISE(ABORT, '运行事件只追加，不能删除'); END",
			"DROP TRIGGER IF EXISTS assistant_events_append_only_delete",
			"CREATE TRIGGER assistant_events_append_only_delete BEFORE DELETE ON assistant_events WHEN EXISTS (SELECT 1 FROM assistant_conversations WHERE id = old.conversation_id) AND NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = (SELECT story_id FROM assistant_conversations WHERE id = old.conversation_id)) BEGIN SELECT RAISE(ABORT, '助手事件只追加，不能删除'); END",
			"DROP TRIGGER IF EXISTS assistant_compactions_append_only_delete",
			"CREATE TRIGGER assistant_compactions_append_only_delete BEFORE DELETE ON assistant_compactions WHEN EXISTS (SELECT 1 FROM assistant_conversations WHERE id = old.conversation_id) AND NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = (SELECT story_id FROM assistant_conversations WHERE id = old.conversation_id)) BEGIN SELECT RAISE(ABORT, '助手压缩记录只追加，不能删除'); END",
		],
	},
];
