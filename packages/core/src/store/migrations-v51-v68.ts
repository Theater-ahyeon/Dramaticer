import type { Migration } from "./migrations-v2.js";

export const MIGRATIONS_V51_V68: readonly Migration[] = [
	{
		version: 51,
		description: "故事自带的封面与人物立绘（导入的角色卡图片）",
		statements: [
			`CREATE TABLE story_media (
				story_id TEXT NOT NULL REFERENCES stories(id),
				slot TEXT NOT NULL CHECK (slot IN ('cover', 'portrait')),
				name TEXT NOT NULL CHECK (length(trim(name)) > 0),
				file_name TEXT NOT NULL CHECK (length(trim(file_name)) > 0),
				media_type TEXT NOT NULL CHECK (length(trim(media_type)) > 0),
				byte_size INTEGER NOT NULL CHECK (byte_size > 0),
				created_at TEXT NOT NULL,
				PRIMARY KEY (story_id, slot, name)
			) STRICT`,
			"CREATE INDEX story_media_story_idx ON story_media(story_id)",
		],
	},
	{
		version: 52,
		description: "默认模板的段落排布（按易变性排布或旧顺序）",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN context_layout TEXT NOT NULL
				DEFAULT 'volatility'`,
		],
	},
	{
		version: 53,
		description: "场记记录与开关：每楼一次调用的节拍、状态、在场者与场次边界",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN scene_log_enabled INTEGER NOT NULL
				DEFAULT 0 CHECK (scene_log_enabled IN (0, 1))`,
			`CREATE TABLE scene_logs (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				beat TEXT NOT NULL CHECK (length(trim(beat)) > 0),
				present TEXT NOT NULL,
				scene_ends INTEGER NOT NULL CHECK (scene_ends IN (0, 1)),
				bits TEXT NOT NULL,
				conditions TEXT NOT NULL,
				states TEXT NOT NULL,
				quote_submitted INTEGER NOT NULL CHECK (quote_submitted >= 0),
				quote_verified INTEGER NOT NULL CHECK (
					quote_verified >= 0 AND quote_verified <= quote_submitted
				),
				repairs TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX scene_logs_story_idx ON scene_logs(story_id)",
			`CREATE TRIGGER scene_logs_story_matches_node
			BEFORE INSERT ON scene_logs
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '场记记录的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER scene_logs_identity_immutable
			BEFORE UPDATE OF node_id, story_id ON scene_logs
			BEGIN
				SELECT RAISE(ABORT, '场记记录的楼层与故事不能修改');
			END`,
		],
	},
	{
		version: 54,
		description:
			"场次归档：每场结束时一次调用产出的摘要、在场者、状态变化与线索",
		statements: [
			`CREATE TABLE scene_archives (
				end_node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				start_node_id TEXT NOT NULL REFERENCES nodes(id),
				floor_count INTEGER NOT NULL CHECK (floor_count > 0),
				boundary TEXT NOT NULL CHECK (boundary IN ('scene-ends', 'max-floors')),
				summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
				present TEXT NOT NULL,
				state_changes TEXT NOT NULL,
				clues_opened TEXT NOT NULL,
				clues_closed TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX scene_archives_story_idx ON scene_archives(story_id)",
			`CREATE TRIGGER scene_archives_story_matches_node
			BEFORE INSERT ON scene_archives
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.end_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '场次归档的 story_id 必须与结束楼层一致');
			END`,
			`CREATE TRIGGER scene_archives_start_matches_story
			BEFORE INSERT ON scene_archives
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.start_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '场次归档的起始楼层必须属于同一故事');
			END`,
			`CREATE TRIGGER scene_archives_identity_immutable
			BEFORE UPDATE OF end_node_id, story_id ON scene_archives
			BEGIN
				SELECT RAISE(ABORT, '场次归档的结束楼层与故事不能修改');
			END`,
		],
	},
	{
		version: 55,
		description: "导入体检：分型结果逐条保存，故事记录升级或原样两种导入模式",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN import_mode TEXT NOT NULL
				DEFAULT 'upgrade' CHECK (import_mode IN ('upgrade', 'raw'))`,
			`CREATE TABLE import_audit_entries (
				story_id TEXT NOT NULL REFERENCES stories(id),
				source TEXT NOT NULL CHECK (length(source) > 0),
				title TEXT NOT NULL,
				content TEXT NOT NULL,
				matches TEXT NOT NULL,
				rule_primary TEXT NOT NULL,
				kind TEXT NOT NULL,
				kind_source TEXT NOT NULL
					CHECK (kind_source IN ('rule', 'model', 'player')),
				constant INTEGER NOT NULL CHECK (constant IN (0, 1)),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, source)
			) STRICT`,
			`CREATE TRIGGER import_audit_entries_identity_immutable
			BEFORE UPDATE OF story_id, source ON import_audit_entries
			BEGIN
				SELECT RAISE(ABORT, '导入审计的故事与来源不能修改');
			END`,
		],
	},
	{
		version: 56,
		description:
			"导入体检：插件残留可以转成初始记忆，转换后不再进入每轮常驻集合",
		statements: [
			`ALTER TABLE import_audit_entries ADD COLUMN memory INTEGER NOT NULL
				DEFAULT 0 CHECK (memory IN (0, 1))`,
		],
	},
	{
		version: 57,
		description: "规则层：卡声明的检定与资源扣减",
		statements: [
			`CREATE TABLE story_rules (
				story_id TEXT NOT NULL REFERENCES stories(id),
				rule_id TEXT NOT NULL CHECK (length(rule_id) > 0),
				payload TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (story_id, rule_id)
			) STRICT`,
			`CREATE TRIGGER story_rules_identity_immutable
			BEFORE UPDATE OF story_id, rule_id ON story_rules
			BEGIN
				SELECT RAISE(ABORT, '规则声明的故事与 id 不能修改');
			END`,
		],
	},
	{
		version: 58,
		description: "导演的线：每个楼层保存线修改，沿路径累加",
		statements: [
			`CREATE TABLE director_lines (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				diffs TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX director_lines_story_idx ON director_lines(story_id)",
			`CREATE TRIGGER director_lines_story_matches_node
			BEFORE INSERT ON director_lines
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '线修改的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER director_lines_identity_immutable
			BEFORE UPDATE ON director_lines
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '线修改的楼层与故事归属不可修改');
			END`,
		],
	},
	{
		version: 59,
		description: "章末清点：只追加的伏笔处理与下一章聚焦",
		statements: [
			`CREATE TABLE director_chapter_reviews (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				payload TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX director_chapter_reviews_story_idx ON director_chapter_reviews(story_id)",
			`CREATE TRIGGER director_chapter_reviews_story_matches_node
			BEFORE INSERT ON director_chapter_reviews
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '章末清点的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER director_chapter_reviews_append_only
			BEFORE UPDATE ON director_chapter_reviews
			BEGIN
				SELECT RAISE(ABORT, '章末清点记录只追加，不能修改');
			END`,
		],
	},
	{
		version: 60,
		description: "导演的组织方式允许线与动作引擎",
		statements: [
			`CREATE TABLE story_settings_next (
				story_id TEXT PRIMARY KEY REFERENCES stories(id),
				card_name TEXT,
				character_prompt TEXT,
				persona TEXT,
				template_id TEXT,
				model TEXT,
				budget_tokens INTEGER NOT NULL CHECK (budget_tokens >= 0),
				structured_output TEXT NOT NULL CHECK (structured_output IN ('function-call', 'text-tags')),
				temperature REAL NOT NULL CHECK (temperature >= 0 AND temperature <= 2),
				max_tokens INTEGER NOT NULL CHECK (max_tokens >= 1),
				reasoning TEXT NOT NULL,
				viewpoint TEXT,
				director_config TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				history_block_policy TEXT NOT NULL DEFAULT '{"mode":"default","overrides":{}}',
				gap_pass_enabled INTEGER NOT NULL DEFAULT 0 CHECK (gap_pass_enabled IN (0, 1)),
				gap_plan_seconds INTEGER NOT NULL DEFAULT 212 CHECK (gap_plan_seconds >= 0),
				turn_mode TEXT NOT NULL DEFAULT 'fast' CHECK (turn_mode IN ('fast', 'deep')),
				max_read_rounds INTEGER NOT NULL DEFAULT 3 CHECK (max_read_rounds >= 0),
				image_config TEXT,
				deep_max_tool_calls INTEGER NOT NULL DEFAULT 40 CHECK (deep_max_tool_calls BETWEEN 1 AND 200),
				deep_timeout_ms INTEGER NOT NULL DEFAULT 600000 CHECK (deep_timeout_ms BETWEEN 60000 AND 3600000),
				deep_context_token_limit INTEGER NOT NULL DEFAULT 48000 CHECK (deep_context_token_limit >= 1),
				deep_recent_tool_steps INTEGER NOT NULL DEFAULT 4 CHECK (deep_recent_tool_steps BETWEEN 1 AND 20),
				plugin_overrides TEXT NOT NULL DEFAULT '{}',
				world_model TEXT NOT NULL DEFAULT 'ledger' CHECK (world_model IN ('ledger', 'wiki', 'temporal_graph')),
				director_organization TEXT NOT NULL DEFAULT 'mechanisms' CHECK (director_organization IN ('mechanisms', 'bits', 'lines')),
				context_layout TEXT NOT NULL DEFAULT 'volatility',
				scene_log_enabled INTEGER NOT NULL DEFAULT 0 CHECK (scene_log_enabled IN (0, 1)),
				import_mode TEXT NOT NULL DEFAULT 'upgrade' CHECK (import_mode IN ('upgrade', 'raw'))
			) STRICT`,
			`INSERT INTO story_settings_next
				(story_id, card_name, character_prompt, persona, template_id, model,
				 budget_tokens, structured_output, temperature, max_tokens, reasoning,
				 viewpoint, director_config, updated_at, history_block_policy,
				 gap_pass_enabled, gap_plan_seconds, turn_mode, max_read_rounds,
				 image_config, deep_max_tool_calls, deep_timeout_ms,
				 deep_context_token_limit, deep_recent_tool_steps, plugin_overrides,
				 world_model, director_organization, context_layout,
				 scene_log_enabled, import_mode)
			SELECT story_id, card_name, character_prompt, persona, template_id, model,
				 budget_tokens, structured_output, temperature, max_tokens, reasoning,
				 viewpoint, director_config, updated_at, history_block_policy,
				 gap_pass_enabled, gap_plan_seconds, turn_mode, max_read_rounds,
				 image_config, deep_max_tool_calls, deep_timeout_ms,
				 deep_context_token_limit, deep_recent_tool_steps, plugin_overrides,
				 world_model, director_organization, context_layout,
				 scene_log_enabled, import_mode
			FROM story_settings`,
			"DROP TABLE story_settings",
			"ALTER TABLE story_settings_next RENAME TO story_settings",
		],
	},
	{
		version: 61,
		description: "场记记录增加场面卡",
		statements: ["ALTER TABLE scene_logs ADD COLUMN scene_card TEXT"],
	},
	{
		version: 62,
		description:
			"场面控制：玩家在场楼直接结束这一场、跳时间与调整节奏；场次归档允许玩家结束",
		statements: [
			`CREATE TABLE scene_archives_next (
				end_node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				start_node_id TEXT NOT NULL REFERENCES nodes(id),
				floor_count INTEGER NOT NULL CHECK (floor_count > 0),
				boundary TEXT NOT NULL CHECK (
					boundary IN ('scene-ends', 'max-floors', 'player-ends')
				),
				summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
				present TEXT NOT NULL,
				state_changes TEXT NOT NULL,
				clues_opened TEXT NOT NULL,
				clues_closed TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			`INSERT INTO scene_archives_next
				(end_node_id, story_id, start_node_id, floor_count, boundary, summary,
				 present, state_changes, clues_opened, clues_closed, created_at)
			SELECT end_node_id, story_id, start_node_id, floor_count, boundary, summary,
				 present, state_changes, clues_opened, clues_closed, created_at
			FROM scene_archives`,
			"DROP TABLE scene_archives",
			"ALTER TABLE scene_archives_next RENAME TO scene_archives",
			"CREATE INDEX scene_archives_story_idx ON scene_archives(story_id)",
			`CREATE TRIGGER scene_archives_story_matches_node
			BEFORE INSERT ON scene_archives
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.end_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '场次归档的 story_id 必须与结束楼层一致');
			END`,
			`CREATE TRIGGER scene_archives_start_matches_story
			BEFORE INSERT ON scene_archives
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.start_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '场次归档的起始楼层必须属于同一故事');
			END`,
			`CREATE TRIGGER scene_archives_identity_immutable
			BEFORE UPDATE OF end_node_id, story_id ON scene_archives
			BEGIN
				SELECT RAISE(ABORT, '场次归档的结束楼层与故事不能修改');
			END`,
			`CREATE TABLE scene_controls (
				node_id TEXT NOT NULL REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				kind TEXT NOT NULL CHECK (kind IN ('end-scene', 'jump-time', 'pace')),
				payload TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (node_id, kind)
			) STRICT`,
			"CREATE INDEX scene_controls_story_idx ON scene_controls(story_id)",
			`CREATE TRIGGER scene_controls_story_matches_node
			BEFORE INSERT ON scene_controls
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '场面控制的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER scene_controls_identity_immutable
			BEFORE UPDATE OF node_id, story_id, kind ON scene_controls
			BEGIN
				SELECT RAISE(ABORT, '场面控制的楼层、故事与种类不能修改');
			END`,
		],
	},
	{
		version: 63,
		description: "场次归档增加人物档案与知情记录",
		statements: [
			"ALTER TABLE scene_archives ADD COLUMN profiles TEXT NOT NULL DEFAULT '[]'",
			"ALTER TABLE scene_archives ADD COLUMN informed TEXT NOT NULL DEFAULT '[]'",
		],
	},
	{
		version: 64,
		description: "故事蓝图：每个楼层保存蓝图修改，沿路径累加，分支各自成版本",
		statements: [
			`CREATE TABLE story_blueprints (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				source TEXT NOT NULL CHECK (source IN ('player', 'ai')),
				diffs TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX story_blueprints_story_idx ON story_blueprints(story_id)",
			`CREATE TRIGGER story_blueprints_story_matches_node
			BEFORE INSERT ON story_blueprints
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '蓝图修改的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER story_blueprints_append_only
			BEFORE UPDATE ON story_blueprints
			BEGIN
				SELECT RAISE(ABORT, '蓝图修改的记录只追加，不能修改');
			END`,
		],
	},
	{
		version: 65,
		description: "蓝图同一楼层保存多批修改，逐条接受建议时按批次追加",
		statements: [
			`CREATE TABLE story_blueprints_next (
				node_id TEXT NOT NULL REFERENCES nodes(id),
				seq INTEGER NOT NULL CHECK (seq >= 1),
				story_id TEXT NOT NULL REFERENCES stories(id),
				source TEXT NOT NULL CHECK (source IN ('player', 'ai')),
				diffs TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (node_id, seq)
			) STRICT`,
			`INSERT INTO story_blueprints_next (node_id, seq, story_id, source, diffs, created_at)
			SELECT node_id, 1, story_id, source, diffs, created_at FROM story_blueprints`,
			"DROP TABLE story_blueprints",
			"ALTER TABLE story_blueprints_next RENAME TO story_blueprints",
			"CREATE INDEX story_blueprints_story_idx ON story_blueprints(story_id)",
			`CREATE TRIGGER story_blueprints_story_matches_node
			BEFORE INSERT ON story_blueprints
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '蓝图修改的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER story_blueprints_append_only
			BEFORE UPDATE ON story_blueprints
			BEGIN
				SELECT RAISE(ABORT, '蓝图修改的记录只追加，不能修改');
			END`,
		],
	},
	{
		version: 66,
		description: "蓝图建议请求与建议；生成时不写蓝图，玩家逐条接受",
		statements: [
			`CREATE TABLE blueprint_suggestion_requests (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				story_id TEXT NOT NULL REFERENCES stories(id),
				operation TEXT NOT NULL CHECK (operation IN (
					'complete', 'find-flaws', 'three-directions',
					'expand-volume', 'recent-update'
				)),
				note TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'done')),
				created_at TEXT NOT NULL,
				finished_at TEXT,
				CHECK (
					(status = 'pending' AND finished_at IS NULL)
					OR (status = 'done' AND finished_at IS NOT NULL)
				)
			) STRICT`,
			`CREATE INDEX blueprint_suggestion_requests_story_status_idx
				ON blueprint_suggestion_requests(story_id, status, created_at)`,
			`CREATE TRIGGER blueprint_suggestion_requests_identity_immutable
			BEFORE UPDATE ON blueprint_suggestion_requests
			WHEN NEW.id <> OLD.id
				OR NEW.story_id <> OLD.story_id
				OR NEW.operation <> OLD.operation
				OR NEW.note <> OLD.note
				OR NEW.created_at <> OLD.created_at
				OR OLD.status <> 'pending'
			BEGIN
				SELECT RAISE(ABORT, '蓝图建议请求的内容与归属不可修改');
			END`,
			`CREATE TABLE blueprint_suggestions (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				request_id INTEGER NOT NULL
					REFERENCES blueprint_suggestion_requests(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				title TEXT NOT NULL,
				reason TEXT NOT NULL,
				diffs TEXT NOT NULL,
				status TEXT NOT NULL
					CHECK (status IN ('pending', 'accepted', 'rejected')),
				created_at TEXT NOT NULL,
				decided_at TEXT,
				CHECK (
					(status = 'pending' AND decided_at IS NULL)
					OR (status IN ('accepted', 'rejected') AND decided_at IS NOT NULL)
				)
			) STRICT`,
			`CREATE INDEX blueprint_suggestions_story_status_idx
				ON blueprint_suggestions(story_id, status, created_at)`,
			`CREATE INDEX blueprint_suggestions_request_idx
				ON blueprint_suggestions(request_id)`,
			`CREATE TRIGGER blueprint_suggestions_story_matches_request
			BEFORE INSERT ON blueprint_suggestions
			WHEN COALESCE(
				(SELECT story_id FROM blueprint_suggestion_requests WHERE id = NEW.request_id),
				''
			) <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '蓝图建议的 story_id 必须与请求一致');
			END`,
			`CREATE TRIGGER blueprint_suggestions_identity_immutable
			BEFORE UPDATE ON blueprint_suggestions
			WHEN NEW.id <> OLD.id
				OR NEW.request_id <> OLD.request_id
				OR NEW.story_id <> OLD.story_id
				OR NEW.title <> OLD.title
				OR NEW.reason <> OLD.reason
				OR NEW.diffs <> OLD.diffs
				OR NEW.created_at <> OLD.created_at
				OR OLD.status <> 'pending'
			BEGIN
				SELECT RAISE(ABORT, '蓝图建议的内容与归属不可修改');
			END`,
		],
	},
	{
		version: 67,
		description: "蓝图剧透设置与卡导入的默认蓝图",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN blueprint_spoilers TEXT NOT NULL
				DEFAULT 'show' CHECK (blueprint_spoilers IN ('show', 'hide'))`,
			`CREATE TABLE story_blueprint_baselines (
				story_id TEXT PRIMARY KEY REFERENCES stories(id),
				entries TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
		],
	},
	{
		version: 68,
		description: "功能开关的档位与故事级覆盖",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN feature_tier TEXT NOT NULL
				DEFAULT 'standard'
				CHECK (feature_tier IN ('lite', 'standard', 'immersive'))`,
			`ALTER TABLE story_settings ADD COLUMN feature_switches TEXT NOT NULL
				DEFAULT '{}'`,
		],
	},
];
