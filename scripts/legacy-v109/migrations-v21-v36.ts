import type { Migration } from "./migrations-v2.js";

export const MIGRATIONS_V21_V36: readonly Migration[] = [
	{
		version: 21,
		description: "现场分析：每个已结算的助手楼层一行，同一楼层重跑覆盖",
		statements: [
			`CREATE TABLE scene_analyses (
				node_id TEXT PRIMARY KEY NOT NULL REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				text TEXT NOT NULL,
				token_count INTEGER NOT NULL CHECK (token_count >= 0),
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX scene_analyses_story_idx ON scene_analyses(story_id)",
			`CREATE TRIGGER scene_analyses_story_matches_node
			BEFORE INSERT ON scene_analyses
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '现场分析的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER scene_analyses_identity_immutable
			BEFORE UPDATE ON scene_analyses
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '现场分析的楼层与故事归属不可修改');
			END`,
		],
	},
	{
		version: 22,
		description: "历史槽位的块 prompt 视图策略",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN history_block_policy TEXT NOT NULL
				DEFAULT '{"mode":"default","overrides":{}}'`,
		],
	},
	{
		version: 23,
		description: "事件抽取记录：窗口内每个楼层一行，含没有抽到事件的楼层",
		statements: [
			`CREATE TABLE event_extractions (
				node_id TEXT PRIMARY KEY NOT NULL REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				event_count INTEGER NOT NULL CHECK (event_count >= 0),
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX event_extractions_story_idx ON event_extractions(story_id)",
			`CREATE TRIGGER event_extractions_story_matches_node
			BEFORE INSERT ON event_extractions
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '事件抽取记录的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER event_extractions_identity_immutable
			BEFORE UPDATE ON event_extractions
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '事件抽取记录的楼层与故事归属不可修改');
			END`,
		],
	},
	{
		version: 24,
		description: "台账变更卡：玩家修订与结算冲突都先落成待审卡片",
		statements: [
			`CREATE TABLE ledger_change_cards (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				source TEXT NOT NULL CHECK (source IN ('model', 'settler', 'player', 'import')),
				source_node_id TEXT NOT NULL REFERENCES nodes(id),
				text TEXT NOT NULL,
				diffs TEXT NOT NULL,
				before TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'rolled_back')),
				rejection_reason TEXT,
				created_at TEXT NOT NULL,
				decided_at TEXT
			) STRICT`,
			"CREATE INDEX ledger_change_cards_story_idx ON ledger_change_cards(story_id, status)",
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
		version: 25,
		description: "间隙合并调用：故事开关与每个楼层的执行记录",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN gap_pass_enabled INTEGER NOT NULL DEFAULT 0
				CHECK (gap_pass_enabled IN (0, 1))`,
			`CREATE TABLE gap_pass_runs (
				node_id TEXT PRIMARY KEY NOT NULL REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				rejected_segments TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX gap_pass_runs_story_idx ON gap_pass_runs(story_id)",
			`CREATE TRIGGER gap_pass_runs_story_matches_node
			BEFORE INSERT ON gap_pass_runs
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '间隙合并调用记录的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER gap_pass_runs_identity_immutable
			BEFORE UPDATE ON gap_pass_runs
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '间隙合并调用记录的楼层与故事归属不可修改');
			END`,
		],
	},
	{
		version: 26,
		description: "间隙档位：长间隙阈值、后置任务与过期任务丢弃",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN gap_plan_seconds INTEGER NOT NULL
				DEFAULT 212 CHECK (gap_plan_seconds >= 0)`,
			`CREATE TABLE background_jobs_next (
				id INTEGER PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT NOT NULL REFERENCES nodes(id),
				kind TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed', 'discarded')),
				attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
				last_error TEXT,
				created_at TEXT NOT NULL,
				started_at TEXT,
				finished_at TEXT,
				UNIQUE (node_id, kind)
			) STRICT`,
			`INSERT INTO background_jobs_next
				(id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at)
			SELECT id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at
			FROM background_jobs`,
			"DROP TABLE background_jobs",
			"ALTER TABLE background_jobs_next RENAME TO background_jobs",
			"CREATE INDEX background_jobs_story_status_idx ON background_jobs(story_id, status, created_at)",
			`CREATE TRIGGER background_jobs_story_matches_node
			BEFORE INSERT ON background_jobs
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '后台任务的 story_id 必须与所在楼层一致');
			END`,
		],
	},
	{
		version: 27,
		description: "间隙合并调用记录：逐条丢弃的窗口外条目",
		statements: [
			`ALTER TABLE gap_pass_runs ADD COLUMN dropped_entries TEXT NOT NULL DEFAULT '[]'`,
		],
	},
	{
		version: 28,
		description: "回合模式与读取工具软上限",
		statements: [
			`ALTER TABLE story_settings ADD COLUMN turn_mode TEXT NOT NULL DEFAULT 'fast'
				CHECK (turn_mode IN ('fast', 'deep'))`,
			`ALTER TABLE story_settings ADD COLUMN max_read_rounds INTEGER NOT NULL
				DEFAULT 3 CHECK (max_read_rounds >= 0)`,
		],
	},
	{
		version: 29,
		description: "开局包与故事级后台任务",
		statements: [
			`CREATE TABLE opening_packs (
				story_id TEXT PRIMARY KEY REFERENCES stories(id),
				payload TEXT NOT NULL,
				input_hash TEXT NOT NULL,
				source_node_id TEXT REFERENCES nodes(id),
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE TRIGGER opening_packs_story_matches_node
			BEFORE INSERT ON opening_packs
			WHEN NEW.source_node_id IS NOT NULL
				AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '开局包的 story_id 必须与来源楼层一致');
			END`,
			`CREATE TABLE background_jobs_next (
				id INTEGER PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT REFERENCES nodes(id),
				kind TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed', 'discarded')),
				attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
				last_error TEXT,
				created_at TEXT NOT NULL,
				started_at TEXT,
				finished_at TEXT,
				UNIQUE (node_id, kind)
			) STRICT`,
			`INSERT INTO background_jobs_next
				(id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at)
			SELECT id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at
			FROM background_jobs`,
			"DROP TABLE background_jobs",
			"ALTER TABLE background_jobs_next RENAME TO background_jobs",
			"CREATE INDEX background_jobs_story_status_idx ON background_jobs(story_id, status, created_at)",
			`CREATE UNIQUE INDEX background_jobs_story_kind_idx
			ON background_jobs(story_id, kind) WHERE node_id IS NULL`,
			`CREATE TRIGGER background_jobs_story_matches_node
			BEFORE INSERT ON background_jobs
			WHEN NEW.node_id IS NOT NULL
				AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '后台任务的 story_id 必须与所在楼层一致');
			END`,
		],
	},
	{
		version: 30,
		description: "首楼开场候选",
		statements: [
			`CREATE TABLE opening_candidates (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
				raw TEXT NOT NULL CHECK (length(raw) > 0),
				status TEXT NOT NULL CHECK (status IN ('pending', 'chosen', 'discarded')),
				created_at TEXT NOT NULL,
				UNIQUE (story_id, ordinal)
			) STRICT`,
			`CREATE INDEX opening_candidates_story_status_idx
			ON opening_candidates(story_id, status)`,
		],
	},
	{
		version: 31,
		description: "偏好信号：swipe、选项选择、变更卡决定与编辑，只追加",
		statements: [
			`CREATE TABLE preference_events (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT NOT NULL REFERENCES nodes(id),
				kind TEXT NOT NULL CHECK (kind IN ('swipe', 'choice', 'card_decision', 'edit')),
				payload TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE INDEX preference_events_story_kind_idx
			ON preference_events(story_id, kind, created_at)`,
			`CREATE TRIGGER preference_events_story_matches_node
			BEFORE INSERT ON preference_events
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '偏好记录的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER preference_events_immutable
			BEFORE UPDATE ON preference_events
			BEGIN
				SELECT RAISE(ABORT, '偏好记录只追加，不能修改');
			END`,
			`CREATE TRIGGER preference_events_no_delete
			BEFORE DELETE ON preference_events
			BEGIN
				SELECT RAISE(ABORT, '偏好记录只追加，不能删除');
			END`,
		],
	},
	{
		version: 32,
		description: "导演计划：弧线、序列、节拍与楼层拍状态",
		statements: [
			`CREATE TABLE story_arcs (
				story_id TEXT NOT NULL REFERENCES stories(id),
				arc_id TEXT NOT NULL CHECK (length(arc_id) > 0),
				title TEXT NOT NULL CHECK (length(title) > 0),
				through_line TEXT NOT NULL CHECK (length(through_line) > 0),
				difficulty REAL NOT NULL CHECK (difficulty >= 0 AND difficulty <= 1),
				red_lines TEXT NOT NULL,
				source TEXT NOT NULL CHECK (source IN ('player', 'model', 'import')),
				ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, arc_id)
			) STRICT`,
			`CREATE INDEX story_arcs_story_ordinal_idx
			ON story_arcs(story_id, ordinal)`,
			`CREATE TABLE story_sequences (
				story_id TEXT NOT NULL REFERENCES stories(id),
				sequence_id TEXT NOT NULL CHECK (length(sequence_id) > 0),
				arc_id TEXT NOT NULL,
				ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
				title TEXT NOT NULL CHECK (length(title) > 0),
				source TEXT NOT NULL CHECK (source IN ('player', 'model', 'import')),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, sequence_id)
			) STRICT`,
			`CREATE INDEX story_sequences_arc_ordinal_idx
			ON story_sequences(story_id, arc_id, ordinal)`,
			`CREATE TRIGGER story_sequences_arc_same_story
			BEFORE INSERT ON story_sequences
			WHEN COALESCE(
				(SELECT story_id FROM story_arcs
					WHERE story_id = NEW.story_id AND arc_id = NEW.arc_id),
				''
			) <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '序列的弧线必须存在且属于同一个故事');
			END`,
			`CREATE TRIGGER story_sequences_identity_immutable
			BEFORE UPDATE ON story_sequences
			WHEN NEW.story_id <> OLD.story_id
				OR NEW.sequence_id <> OLD.sequence_id
				OR NEW.arc_id <> OLD.arc_id
			BEGIN
				SELECT RAISE(ABORT, '序列的故事、id 与所属弧线不可修改');
			END`,
			`CREATE TABLE story_beats (
				story_id TEXT NOT NULL REFERENCES stories(id),
				beat_id TEXT NOT NULL CHECK (length(beat_id) > 0),
				sequence_id TEXT NOT NULL,
				ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
				goal TEXT NOT NULL CHECK (length(goal) > 0),
				entry_signs TEXT NOT NULL,
				fit_points TEXT NOT NULL,
				source TEXT NOT NULL CHECK (source IN ('player', 'model', 'import')),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, beat_id)
			) STRICT`,
			`CREATE INDEX story_beats_sequence_ordinal_idx
			ON story_beats(story_id, sequence_id, ordinal)`,
			`CREATE TRIGGER story_beats_sequence_same_story
			BEFORE INSERT ON story_beats
			WHEN COALESCE(
				(SELECT story_id FROM story_sequences
					WHERE story_id = NEW.story_id AND sequence_id = NEW.sequence_id),
				''
			) <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '节拍的序列必须存在且属于同一个故事');
			END`,
			`CREATE TRIGGER story_beats_identity_immutable
			BEFORE UPDATE ON story_beats
			WHEN NEW.story_id <> OLD.story_id
				OR NEW.beat_id <> OLD.beat_id
				OR NEW.sequence_id <> OLD.sequence_id
			BEGIN
				SELECT RAISE(ABORT, '节拍的故事、id 与所属序列不可修改');
			END`,
			`CREATE TABLE director_beat_states (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				beat_id TEXT NOT NULL,
				completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE INDEX director_beat_states_story_beat_idx
			ON director_beat_states(story_id, beat_id)`,
			`CREATE TRIGGER director_beat_states_story_matches_node
			BEFORE INSERT ON director_beat_states
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '拍状态的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER director_beat_states_beat_same_story
			BEFORE INSERT ON director_beat_states
			WHEN COALESCE(
				(SELECT story_id FROM story_beats
					WHERE story_id = NEW.story_id AND beat_id = NEW.beat_id),
				''
			) <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '拍状态的节拍必须存在且属于同一个故事');
			END`,
			`CREATE TRIGGER director_beat_states_identity_immutable
			BEFORE UPDATE ON director_beat_states
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '拍状态的楼层与故事归属不可修改');
			END`,
			`CREATE TRIGGER director_beat_states_beat_same_story_update
			BEFORE UPDATE ON director_beat_states
			WHEN NEW.beat_id <> OLD.beat_id
				AND COALESCE(
					(SELECT story_id FROM story_beats
						WHERE story_id = NEW.story_id AND beat_id = NEW.beat_id),
					''
				) <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '拍状态的节拍必须存在且属于同一个故事');
			END`,
		],
	},
	{
		version: 33,
		description: "导演候选行动：每个楼层 4 条行动与 1 条场景变化",
		statements: [
			`CREATE TABLE director_candidate_actions (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT NOT NULL REFERENCES nodes(id),
				ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
				kind TEXT NOT NULL CHECK (kind IN ('action', 'scene_change')),
				text TEXT NOT NULL CHECK (length(text) > 0),
				created_at TEXT NOT NULL,
				UNIQUE (node_id, ordinal)
			) STRICT`,
			`CREATE INDEX director_candidate_actions_story_idx
			ON director_candidate_actions(story_id)`,
			`CREATE TRIGGER director_candidate_actions_story_matches_node
			BEFORE INSERT ON director_candidate_actions
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '候选行动的 story_id 必须与所在楼层一致');
			END`,
		],
	},
	{
		version: 34,
		description: "生图表：workflow 模板、角色视觉档案、楼层图片与故事生图配置",
		statements: [
			`CREATE TABLE image_workflows (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL CHECK (length(name) > 0),
				provider TEXT NOT NULL CHECK (length(provider) > 0),
				payload TEXT NOT NULL,
				slots TEXT NOT NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE (name)
			) STRICT`,
			`CREATE TABLE character_visual_profiles (
				story_id TEXT NOT NULL REFERENCES stories(id),
				character TEXT NOT NULL CHECK (length(character) > 0),
				profile TEXT NOT NULL,
				source TEXT NOT NULL CHECK (source IN ('model', 'player', 'import')),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, character)
			) STRICT`,
			`CREATE TABLE node_images (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT NOT NULL REFERENCES nodes(id),
				ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
				status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
				request TEXT NOT NULL,
				prompt TEXT,
				negative_prompt TEXT,
				workflow_id TEXT NOT NULL REFERENCES image_workflows(id),
				seed INTEGER,
				attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
				file_name TEXT,
				media_type TEXT,
				width INTEGER,
				height INTEGER,
				error TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE (node_id, ordinal)
			) STRICT`,
			`CREATE INDEX node_images_story_status_idx
			ON node_images(story_id, status, created_at)`,
			`CREATE INDEX node_images_workflow_idx
			ON node_images(workflow_id)`,
			`CREATE TRIGGER node_images_story_matches_node
			BEFORE INSERT ON node_images
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '图片记录的 story_id 必须与所在楼层一致');
			END`,
			`CREATE TRIGGER node_images_identity_immutable
			BEFORE UPDATE ON node_images
			WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id
			BEGIN
				SELECT RAISE(ABORT, '图片记录的楼层与故事归属不可修改');
			END`,
			"ALTER TABLE story_settings ADD COLUMN image_config TEXT",
		],
	},
	{
		version: 35,
		description:
			"父子分块：块表增加父段字段，清空旧块与向量，并把 embedding 任务退回待执行",
		statements: [
			"ALTER TABLE chunks ADD COLUMN parent_ordinal INTEGER",
			"ALTER TABLE chunks ADD COLUMN parent_text TEXT",
			"DELETE FROM chunk_vectors",
			"DELETE FROM chunks_fts",
			"DELETE FROM chunks",
			`UPDATE background_jobs
			SET status = 'pending', attempts = 0, last_error = NULL,
				started_at = NULL, finished_at = NULL
			WHERE kind = 'embeddings'`,
		],
	},
	{
		version: 36,
		description:
			"八段式章节压缩：章节与主线压缩的起止楼层、八段正文与 token 数",
		statements: [
			`CREATE TABLE chapter_compressions (
				row_id INTEGER PRIMARY KEY,
				id TEXT NOT NULL UNIQUE,
				story_id TEXT NOT NULL REFERENCES stories(id),
				level TEXT NOT NULL CHECK (level IN ('chapter', 'mainline')),
				start_node_id TEXT NOT NULL REFERENCES nodes(id),
				end_node_id TEXT NOT NULL REFERENCES nodes(id),
				sections TEXT NOT NULL,
				token_count INTEGER NOT NULL CHECK (token_count > 0),
				created_at TEXT NOT NULL,
				UNIQUE (story_id, level, start_node_id, end_node_id)
			) STRICT`,
			`CREATE INDEX chapter_compressions_story_level_idx
			ON chapter_compressions(story_id, level)`,
			`CREATE TRIGGER chapter_compressions_story_matches_nodes
			BEFORE INSERT ON chapter_compressions
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.start_node_id), '') <> NEW.story_id
				OR COALESCE((SELECT story_id FROM nodes WHERE id = NEW.end_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '压缩的 story_id 必须与起止楼层一致');
			END`,
		],
	},
];
