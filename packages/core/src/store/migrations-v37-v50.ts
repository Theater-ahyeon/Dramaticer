import type { Migration } from "./migrations-v2.js";

export const MIGRATIONS_V37_V50: readonly Migration[] = [
	{
		version: 37,
		description: "世界书预筛：每个楼层保存下一轮要注入的非恒常条目 id",
		statements: [
			`CREATE TABLE lore_prefilter (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				entry_ids TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX lore_prefilter_story_idx ON lore_prefilter(story_id)",
			`CREATE TRIGGER lore_prefilter_story_matches_node
			BEFORE INSERT ON lore_prefilter
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '世界书预筛的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER lore_prefilter_identity_immutable
			BEFORE UPDATE ON lore_prefilter
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '世界书预筛的楼层与故事归属不可修改');
			END`,
		],
	},
	{
		version: 38,
		description: "上下文包：玩家楼层保存组装结果与引用",
		statements: [
			`CREATE TABLE context_packs (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				payload TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX context_packs_story_idx ON context_packs(story_id)",
			`CREATE TRIGGER context_packs_story_matches_node
			BEFORE INSERT ON context_packs
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '上下文包的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER context_packs_identity_immutable
			BEFORE UPDATE ON context_packs
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '上下文包的楼层与故事归属不可修改');
			END`,
		],
	},
	{
		version: 39,
		description: "深回合的防失控上限与上下文卫生设置",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN deep_max_tool_calls INTEGER NOT NULL
				DEFAULT 40 CHECK (deep_max_tool_calls BETWEEN 1 AND 200)`,
			`ALTER TABLE story_settings ADD COLUMN deep_timeout_ms INTEGER NOT NULL
				DEFAULT 600000 CHECK (deep_timeout_ms BETWEEN 60000 AND 3600000)`,
			`ALTER TABLE story_settings ADD COLUMN deep_context_token_limit INTEGER NOT NULL
				DEFAULT 48000 CHECK (deep_context_token_limit >= 1)`,
			`ALTER TABLE story_settings ADD COLUMN deep_recent_tool_steps INTEGER NOT NULL
				DEFAULT 4 CHECK (deep_recent_tool_steps BETWEEN 1 AND 20)`,
		],
	},
	{
		version: 40,
		description:
			"深回合运行日志：一次运行一行，运行内事件只追加且按序号严格递增",
		statements: [
			`CREATE TABLE turn_runs (
				run_id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				user_node_id TEXT NOT NULL REFERENCES nodes(id),
				node_id TEXT REFERENCES nodes(id),
				mode TEXT NOT NULL CHECK (mode IN ('fast', 'deep')),
				status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'interrupted', 'failed', 'aborted')),
				started_at TEXT NOT NULL,
				finished_at TEXT
			) STRICT`,
			"CREATE INDEX turn_runs_story_idx ON turn_runs(story_id, started_at)",
			`CREATE UNIQUE INDEX turn_runs_node_idx
			ON turn_runs(node_id) WHERE node_id IS NOT NULL`,
			`CREATE TRIGGER turn_runs_story_matches_user_node
			BEFORE INSERT ON turn_runs
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.user_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '运行记录的 story_id 必须与用户楼层一致');
			END`,
			`CREATE TRIGGER turn_runs_node_matches_story
			BEFORE UPDATE ON turn_runs
			WHEN NEW.node_id IS NOT NULL
				AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '运行记录的助手楼层必须属于同一故事');
			END`,
			`CREATE TABLE turn_run_events (
				run_id TEXT NOT NULL REFERENCES turn_runs(run_id),
				seq INTEGER NOT NULL CHECK (seq >= 1),
				kind TEXT NOT NULL,
				payload TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (run_id, seq)
			) STRICT`,
			`CREATE TRIGGER turn_run_events_append_only_update
			BEFORE UPDATE ON turn_run_events
			BEGIN
				SELECT RAISE(ABORT, '运行事件只追加，不能修改');
			END`,
			`CREATE TRIGGER turn_run_events_append_only_delete
			BEFORE DELETE ON turn_run_events
			BEGIN
				SELECT RAISE(ABORT, '运行事件只追加，不能删除');
			END`,
		],
	},
	{
		version: 41,
		description: "导演手记：每个楼层保存手记修改，沿路径累加",
		statements: [
			`CREATE TABLE director_notes (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				diffs TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX director_notes_story_idx ON director_notes(story_id)",
			`CREATE TRIGGER director_notes_story_matches_node
			BEFORE INSERT ON director_notes
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '导演手记的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER director_notes_identity_immutable
			BEFORE UPDATE ON director_notes
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '导演手记的楼层与故事归属不可修改');
			END`,
		],
	},
	{
		version: 42,
		description: "故事级插件开关与配置覆盖；同一故事的所有分支共享",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN plugin_overrides TEXT NOT NULL
				DEFAULT '{}'`,
		],
	},
	{
		version: 43,
		description: "代码插件的安装记录：清单、已授予权限、来源与时间",
		statements: [
			`CREATE TABLE plugin_installations (
				name TEXT PRIMARY KEY,
				version TEXT NOT NULL,
				manifest TEXT NOT NULL,
				granted_permissions TEXT NOT NULL,
				source_kind TEXT NOT NULL
					CHECK (source_kind IN ('npm', 'git', 'zip')),
				source_spec TEXT NOT NULL,
				installed_at TEXT NOT NULL
			) STRICT`,
		],
	},
	{
		version: 44,
		description: "应用内助手：会话、消息、只追加事件与消息正文 trigram 检索",
		statements: [
			`CREATE TABLE assistant_conversations (
				id TEXT PRIMARY KEY,
				story_id TEXT REFERENCES stories(id),
				skill TEXT NOT NULL CHECK (length(trim(skill)) > 0),
				title TEXT NOT NULL CHECK (length(trim(title)) > 0),
				permission TEXT NOT NULL
					CHECK (permission IN ('read_only', 'confirm', 'auto')),
				status TEXT NOT NULL CHECK (status IN (
					'idle', 'running', 'completed', 'failed', 'cancelled',
					'interrupted'
				)),
				model_alias TEXT,
				thinking TEXT NOT NULL CHECK (thinking IN ('off', 'low', 'high')),
				context_budget INTEGER NOT NULL DEFAULT 48000
					CHECK (context_budget >= 1),
				compaction_threshold REAL NOT NULL DEFAULT 0.8
					CHECK (compaction_threshold BETWEEN 0.5 AND 0.95),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				last_message_at TEXT
			) STRICT`,
			"CREATE INDEX assistant_conversations_story_idx ON assistant_conversations(story_id)",
			"CREATE INDEX assistant_conversations_title_idx ON assistant_conversations(title)",
			`CREATE TABLE assistant_messages (
				conversation_id TEXT NOT NULL
					REFERENCES assistant_conversations(id) ON DELETE CASCADE,
				ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
				role TEXT NOT NULL
					CHECK (role IN ('user', 'assistant', 'tool', 'system')),
				text TEXT NOT NULL,
				tool_name TEXT,
				tool_result TEXT,
				usage TEXT,
				created_at TEXT NOT NULL,
				PRIMARY KEY (conversation_id, ordinal),
				CHECK (role = 'tool' OR tool_name IS NULL),
				CHECK (role = 'tool' OR tool_result IS NULL),
				CHECK (role = 'assistant' OR usage IS NULL),
				CHECK (role <> 'tool' OR tool_name IS NOT NULL)
			) STRICT`,
			`CREATE VIRTUAL TABLE assistant_message_text USING fts5(
				conversation_id UNINDEXED,
				ordinal UNINDEXED,
				text,
				tokenize = 'trigram'
			)`,
			`CREATE TRIGGER assistant_messages_fts_insert AFTER INSERT ON assistant_messages
			BEGIN
				INSERT INTO assistant_message_text(rowid, conversation_id, ordinal, text)
				VALUES (new.rowid, new.conversation_id, new.ordinal, new.text);
			END`,
			`CREATE TRIGGER assistant_messages_fts_delete AFTER DELETE ON assistant_messages
			BEGIN
				DELETE FROM assistant_message_text WHERE rowid = old.rowid;
			END`,
			`CREATE TABLE assistant_events (
				conversation_id TEXT NOT NULL
					REFERENCES assistant_conversations(id) ON DELETE CASCADE,
				seq INTEGER NOT NULL CHECK (seq >= 1),
				kind TEXT NOT NULL,
				payload TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (conversation_id, seq)
			) STRICT`,
			`CREATE TRIGGER assistant_events_append_only_update
			BEFORE UPDATE ON assistant_events
			BEGIN
				SELECT RAISE(ABORT, '助手事件只追加，不能修改');
			END`,
			// 会话删除时父行已经不存在，触发器放行；单独删除事件仍然被拒绝。
			`CREATE TRIGGER assistant_events_append_only_delete
			BEFORE DELETE ON assistant_events
			WHEN EXISTS (
				SELECT 1 FROM assistant_conversations
				WHERE id = old.conversation_id
			)
			BEGIN
				SELECT RAISE(ABORT, '助手事件只追加，不能删除');
			END`,
		],
	},
	{
		version: 45,
		description: "助手待确认动作；台账变更卡允许助手来源并记录会话",
		statements: [
			`CREATE TABLE assistant_actions (
				id TEXT PRIMARY KEY,
				conversation_id TEXT NOT NULL
					REFERENCES assistant_conversations(id) ON DELETE CASCADE,
				story_id TEXT REFERENCES stories(id),
				kind TEXT NOT NULL CHECK (kind IN (
					'channels', 'settings', 'template', 'lore',
					'director_plan', 'card', 'image_config'
				)),
				summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
				payload TEXT NOT NULL,
				status TEXT NOT NULL
					CHECK (status IN ('pending', 'approved', 'rejected')),
				rejection_reason TEXT,
				created_at TEXT NOT NULL,
				decided_at TEXT,
				CHECK (
					(status = 'pending' AND decided_at IS NULL AND rejection_reason IS NULL)
					OR (status = 'approved' AND decided_at IS NOT NULL AND rejection_reason IS NULL)
					OR (status = 'rejected' AND decided_at IS NOT NULL AND rejection_reason IS NOT NULL)
				)
			) STRICT`,
			`CREATE UNIQUE INDEX assistant_actions_pending_payload_idx
				ON assistant_actions(conversation_id, kind, payload)
				WHERE status = 'pending'`,
			"CREATE INDEX assistant_actions_story_status_idx ON assistant_actions(story_id, status, created_at)",
			`CREATE TRIGGER assistant_actions_story_matches_conversation
			BEFORE INSERT ON assistant_actions
			WHEN COALESCE((SELECT story_id FROM assistant_conversations WHERE id = NEW.conversation_id), '') <> COALESCE(NEW.story_id, '')
			BEGIN
				SELECT RAISE(ABORT, '助手动作的 story_id 必须与会话一致');
			END`,
			`CREATE TRIGGER assistant_actions_identity_immutable
			BEFORE UPDATE ON assistant_actions
			WHEN NEW.id <> OLD.id
				OR NEW.conversation_id <> OLD.conversation_id
				OR COALESCE(NEW.story_id, '') <> COALESCE(OLD.story_id, '')
				OR NEW.kind <> OLD.kind
				OR NEW.summary <> OLD.summary
				OR NEW.payload <> OLD.payload
				OR NEW.created_at <> OLD.created_at
				OR OLD.status <> 'pending'
			BEGIN
				SELECT RAISE(ABORT, '助手动作的内容与归属不可修改');
			END`,
			`CREATE TABLE ledger_change_cards_next (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				source TEXT NOT NULL CHECK (source IN ('model', 'settler', 'player', 'import', 'assistant')),
				assistant_conversation_id TEXT
					REFERENCES assistant_conversations(id) ON DELETE SET NULL,
				source_node_id TEXT NOT NULL REFERENCES nodes(id),
				text TEXT NOT NULL,
				diffs TEXT NOT NULL,
				before TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'rolled_back')),
				rejection_reason TEXT,
				created_at TEXT NOT NULL,
				decided_at TEXT
			) STRICT`,
			`INSERT INTO ledger_change_cards_next
				(id, story_id, source, assistant_conversation_id, source_node_id, text, diffs, before, status, rejection_reason, created_at, decided_at)
			SELECT id, story_id, source, NULL, source_node_id, text, diffs, before, status, rejection_reason, created_at, decided_at
			FROM ledger_change_cards`,
			"DROP TABLE ledger_change_cards",
			"ALTER TABLE ledger_change_cards_next RENAME TO ledger_change_cards",
			"CREATE INDEX ledger_change_cards_story_idx ON ledger_change_cards(story_id, status)",
			"CREATE INDEX ledger_change_cards_assistant_idx ON ledger_change_cards(assistant_conversation_id)",
			`CREATE TRIGGER ledger_change_cards_story_matches_node
			BEFORE INSERT ON ledger_change_cards
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '变更卡的 story_id 必须与来源楼层一致');
			END`,
			`CREATE TRIGGER ledger_change_cards_identity_immutable
			BEFORE UPDATE ON ledger_change_cards
			WHEN NEW.id <> OLD.id
				OR NEW.story_id <> OLD.story_id
				OR NEW.source <> OLD.source
				OR COALESCE(NEW.assistant_conversation_id, '') <> COALESCE(OLD.assistant_conversation_id, '')
				OR NEW.source_node_id <> OLD.source_node_id
				OR NEW.text <> OLD.text
				OR NEW.diffs <> OLD.diffs
				OR NEW.before <> OLD.before
				OR NEW.created_at <> OLD.created_at
			BEGIN
				SELECT RAISE(ABORT, '变更卡的内容与归属不可修改');
			END`,
		],
	},
	{
		version: 46,
		description: "助手上下文压缩记录：摘要、被省略的消息序号与压缩前后 token",
		statements: [
			`CREATE TABLE assistant_compactions (
				id TEXT PRIMARY KEY,
				conversation_id TEXT NOT NULL
					REFERENCES assistant_conversations(id) ON DELETE CASCADE,
				seq INTEGER NOT NULL CHECK (seq >= 1),
				summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
				omitted_message_ids TEXT NOT NULL,
				before_tokens INTEGER NOT NULL CHECK (before_tokens >= 0),
				after_tokens INTEGER NOT NULL CHECK (after_tokens >= 0),
				created_at TEXT NOT NULL,
				UNIQUE (conversation_id, seq)
			) STRICT`,
			`CREATE TRIGGER assistant_compactions_append_only_update
			BEFORE UPDATE ON assistant_compactions
			BEGIN
				SELECT RAISE(ABORT, '助手压缩记录只追加，不能修改');
			END`,
			// 会话删除时父行已经不存在，触发器放行；单独删除压缩记录仍然被拒绝。
			`CREATE TRIGGER assistant_compactions_append_only_delete
			BEFORE DELETE ON assistant_compactions
			WHEN EXISTS (
				SELECT 1 FROM assistant_conversations
				WHERE id = old.conversation_id
			)
			BEGIN
				SELECT RAISE(ABORT, '助手压缩记录只追加，不能删除');
			END`,
		],
	},
	{
		version: 47,
		description: "世界模型的表示方式：台账、实体档案或时序知识图谱",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN world_model TEXT NOT NULL
				DEFAULT 'ledger' CHECK (world_model IN ('ledger', 'wiki', 'temporal_graph'))`,
		],
	},
	{
		version: 48,
		description: "实体档案修订：只追加的正文版本，按当前路径取最新一版",
		statements: [
			`CREATE TABLE world_wiki_revisions (
				id INTEGER PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
				node_id TEXT NOT NULL REFERENCES nodes(id),
				text TEXT NOT NULL CHECK (length(trim(text)) > 0),
				story_time_start TEXT,
				story_time_end TEXT,
				source TEXT NOT NULL CHECK (source IN ('model', 'settler', 'player', 'import')),
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX world_wiki_revisions_path_idx ON world_wiki_revisions(story_id, node_id)",
			`CREATE TRIGGER world_wiki_revisions_story_matches_node
			BEFORE INSERT ON world_wiki_revisions
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '实体档案修订的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER world_wiki_revisions_append_only_update
			BEFORE UPDATE ON world_wiki_revisions
			BEGIN
				SELECT RAISE(ABORT, '实体档案修订只追加，不能修改');
			END`,
			// 楼层仍然存在时拒绝删除；整段故事被清理后父行先消失，不会被挡住。
			`CREATE TRIGGER world_wiki_revisions_append_only_delete
			BEFORE DELETE ON world_wiki_revisions
			WHEN EXISTS (SELECT 1 FROM nodes WHERE id = old.node_id)
			BEGIN
				SELECT RAISE(ABORT, '实体档案修订只追加，不能删除');
			END`,
		],
	},
	{
		version: 49,
		description: "导演的组织方式：现有机制序列或剧情小品引擎",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN director_organization TEXT NOT NULL
				DEFAULT 'mechanisms' CHECK (director_organization IN ('mechanisms', 'bits'))`,
		],
	},
	{
		version: 50,
		description: "剧情小品的定义与按楼层缓存的条件判断",
		statements: [
			`CREATE TABLE story_director_bits (
				story_id TEXT NOT NULL REFERENCES stories(id),
				bit_id TEXT NOT NULL CHECK (length(trim(bit_id)) > 0),
				payload TEXT NOT NULL,
				source TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (story_id, bit_id)
			) STRICT`,
			"CREATE INDEX story_director_bits_story_idx ON story_director_bits(story_id)",
			`CREATE TABLE story_director_bit_judgments (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				fingerprint TEXT NOT NULL CHECK (length(trim(fingerprint)) > 0),
				judgments TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE TRIGGER story_director_bit_judgments_story_matches_node
			BEFORE INSERT ON story_director_bit_judgments
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '剧情小品条件判断的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER story_director_bit_judgments_identity_immutable
			BEFORE UPDATE OF node_id, story_id ON story_director_bit_judgments
			BEGIN
				SELECT RAISE(ABORT, '剧情小品条件判断的楼层与故事不能修改');
			END`,
		],
	},
];
