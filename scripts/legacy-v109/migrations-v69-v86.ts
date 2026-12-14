import type { Migration } from "./migrations-v2.js";

export const MIGRATIONS_V69_V86: readonly Migration[] = [
	{
		version: 69,
		description: "玩家撤回的剧情线",
		statements: [
			`CREATE TABLE director_muted_lines (
				story_id TEXT NOT NULL REFERENCES stories(id),
				line_id TEXT NOT NULL,
				node_id TEXT,
				created_at TEXT NOT NULL,
				PRIMARY KEY (story_id, line_id)
			) STRICT`,
		],
	},
	{
		version: 70,
		description: "玩家的直接修改、记录的逐字出处与被拒绝的写入",
		statements: [
			`CREATE TABLE player_edits (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT,
				kind TEXT NOT NULL,
				target TEXT NOT NULL,
				value TEXT,
				locked INTEGER NOT NULL DEFAULT 0,
				disabled INTEGER NOT NULL DEFAULT 0,
				source TEXT NOT NULL,
				note TEXT,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX player_edits_lookup ON player_edits (story_id, kind, target)",
			`CREATE TABLE memory_event_quotes (
				event_id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				quote TEXT NOT NULL
			) STRICT`,
			`CREATE TABLE memory_rejections (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT,
				kind TEXT NOT NULL,
				text TEXT NOT NULL,
				reason TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE TABLE story_kv (
				story_id TEXT NOT NULL REFERENCES stories(id),
				key TEXT NOT NULL,
				value TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, key)
			) STRICT`,
		],
	},
	{
		version: 71,
		description: "记录的逐字出处与记录本身一样只追加",
		statements: [
			`CREATE TRIGGER memory_event_quotes_immutable
			BEFORE UPDATE ON memory_event_quotes
			BEGIN
				SELECT RAISE(ABORT, '记录的出处不可修改');
			END`,
			`CREATE TRIGGER memory_event_quotes_no_delete
			BEFORE DELETE ON memory_event_quotes
			BEGIN
				SELECT RAISE(ABORT, '记录的出处不可删除');
			END`,
		],
	},
	{
		version: 72,
		description: "玩家的修改与被拒绝的记录只追加",
		statements: [
			`CREATE TRIGGER player_edits_immutable
			BEFORE UPDATE ON player_edits
			BEGIN
				SELECT RAISE(ABORT, '玩家的修改不可修改');
			END`,
			`CREATE TRIGGER player_edits_no_delete
			BEFORE DELETE ON player_edits
			BEGIN
				SELECT RAISE(ABORT, '玩家的修改不可删除');
			END`,
			`CREATE TRIGGER memory_rejections_immutable
			BEFORE UPDATE ON memory_rejections
			BEGIN
				SELECT RAISE(ABORT, '被拒绝的记录不可修改');
			END`,
			`CREATE TRIGGER memory_rejections_no_delete
			BEFORE DELETE ON memory_rejections
			BEGIN
				SELECT RAISE(ABORT, '被拒绝的记录不可删除');
			END`,
		],
	},
	{
		version: 73,
		description: "出图模板区分后端：comfyui 或 novelai",
		statements: [
			"ALTER TABLE image_workflows ADD COLUMN kind TEXT NOT NULL DEFAULT 'comfyui' CHECK (kind IN ('comfyui', 'novelai'))",
		],
	},
	{
		version: 74,
		description: "后台任务记下实际的模型调用次数与 token，检视器按它算每楼调用",
		statements: [
			"ALTER TABLE background_jobs ADD COLUMN llm_calls INTEGER NOT NULL DEFAULT 0 CHECK (llm_calls >= 0)",
			"ALTER TABLE background_jobs ADD COLUMN llm_tokens INTEGER NOT NULL DEFAULT 0 CHECK (llm_tokens >= 0)",
		],
	},
	{
		version: 75,
		description:
			"记事页版本（v5 §3.1）：每个实体一页，底色、现在、经历三节；每个版本是整页快照，挂在产生它的楼层上，只追加",
		statements: [
			`CREATE TABLE notebook_versions (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				entity_id TEXT NOT NULL,
				node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
				base TEXT NOT NULL,
				now TEXT NOT NULL,
				past TEXT NOT NULL,
				locked TEXT NOT NULL DEFAULT '[]',
				source TEXT NOT NULL CHECK (source IN ('init', 'compile', 'player', 'rollback')),
				note TEXT,
				created_at TEXT NOT NULL
			)`,
			"CREATE INDEX notebook_versions_story_entity ON notebook_versions(story_id, entity_id, id)",
			`CREATE TRIGGER notebook_versions_immutable
			BEFORE UPDATE ON notebook_versions
			BEGIN
				SELECT RAISE(ABORT, '记事页版本只追加，不可修改');
			END`,
		],
	},
	{
		version: 76,
		description:
			"原著（v5 §5.3）：书与按章分段的原文；章可按段落合并、拆分、改标题",
		statements: [
			`CREATE TABLE canon_books (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				filename TEXT,
				encoding TEXT NOT NULL,
				char_count INTEGER NOT NULL CHECK (char_count >= 0),
				chapter_count INTEGER NOT NULL CHECK (chapter_count >= 0),
				status TEXT NOT NULL DEFAULT 'ready'
					CHECK (status IN ('ready', 'extracting', 'extracted', 'failed')),
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE TABLE canon_chapters (
				id TEXT PRIMARY KEY,
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
				volume_title TEXT,
				title TEXT NOT NULL,
				kind TEXT NOT NULL
					CHECK (kind IN ('chapter', 'prologue', 'epilogue', 'extra')),
				paragraphs TEXT NOT NULL,
				paragraph_count INTEGER NOT NULL CHECK (paragraph_count >= 0),
				char_count INTEGER NOT NULL CHECK (char_count >= 0),
				created_at TEXT NOT NULL,
				UNIQUE (book_id, ordinal)
			) STRICT`,
			"CREATE INDEX canon_chapters_book ON canon_chapters(book_id, ordinal)",
		],
	},
	{
		version: 77,
		description:
			"原著抽取（v5 §5.3）：任务进度、按块状态、事件、话术、带章节锚点的实体事实与书级名册",
		statements: [
			`CREATE TABLE canon_extractions (
				book_id TEXT PRIMARY KEY REFERENCES canon_books(id) ON DELETE CASCADE,
				status TEXT NOT NULL DEFAULT 'idle'
					CHECK (status IN ('idle', 'running', 'paused', 'done', 'failed')),
				model TEXT,
				total_chapters INTEGER NOT NULL DEFAULT 0 CHECK (total_chapters >= 0),
				done_chapters INTEGER NOT NULL DEFAULT 0 CHECK (done_chapters >= 0),
				failed_chapters INTEGER NOT NULL DEFAULT 0 CHECK (failed_chapters >= 0),
				llm_calls INTEGER NOT NULL DEFAULT 0 CHECK (llm_calls >= 0),
				llm_tokens INTEGER NOT NULL DEFAULT 0 CHECK (llm_tokens >= 0),
				last_error TEXT,
				started_at TEXT,
				updated_at TEXT NOT NULL
			) STRICT`,
			`CREATE TABLE canon_chapter_extractions (
				chapter_id TEXT PRIMARY KEY
					REFERENCES canon_chapters(id) ON DELETE CASCADE,
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1),
				status TEXT NOT NULL DEFAULT 'pending'
					CHECK (status IN ('pending', 'running', 'done', 'failed')),
				chunks TEXT NOT NULL DEFAULT '[]',
				last_error TEXT,
				tokens INTEGER NOT NULL DEFAULT 0 CHECK (tokens >= 0),
				updated_at TEXT NOT NULL
			) STRICT`,
			`CREATE INDEX canon_chapter_extractions_book
				ON canon_chapter_extractions(book_id, chapter_ordinal)`,
			`CREATE TABLE canon_entities (
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				name TEXT NOT NULL,
				aliases TEXT NOT NULL DEFAULT '[]',
				kind TEXT NOT NULL
					CHECK (kind IN ('人物', '地点', '势力', '物品', '其他')),
				first_chapter_ordinal INTEGER NOT NULL
					CHECK (first_chapter_ordinal >= 1),
				last_chapter_ordinal INTEGER NOT NULL
					CHECK (last_chapter_ordinal >= 1),
				PRIMARY KEY (book_id, name)
			) STRICT`,
			`CREATE TABLE canon_events (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				chapter_id TEXT NOT NULL
					REFERENCES canon_chapters(id) ON DELETE CASCADE,
				chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1),
				seq INTEGER NOT NULL CHECK (seq >= 1),
				title TEXT NOT NULL,
				summary TEXT NOT NULL,
				digest TEXT NOT NULL,
				participants TEXT NOT NULL DEFAULT '[]',
				location TEXT,
				time_text TEXT,
				paragraph_start INTEGER NOT NULL CHECK (paragraph_start >= 1),
				paragraph_end INTEGER NOT NULL CHECK (paragraph_end >= 1),
				is_interlude INTEGER NOT NULL DEFAULT 0
					CHECK (is_interlude IN (0, 1)),
				created_at TEXT NOT NULL,
				UNIQUE (chapter_id, seq),
				CHECK (paragraph_end >= paragraph_start)
			) STRICT`,
			`CREATE INDEX canon_events_book
				ON canon_events(book_id, chapter_ordinal, is_interlude, seq)`,
			`CREATE TABLE canon_voices (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				chapter_id TEXT NOT NULL
					REFERENCES canon_chapters(id) ON DELETE CASCADE,
				chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1),
				ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
				character TEXT NOT NULL,
				kind TEXT NOT NULL CHECK (kind IN ('speech', 'thought')),
				text TEXT NOT NULL,
				created_at TEXT NOT NULL,
				UNIQUE (chapter_id, ordinal)
			) STRICT`,
			`CREATE INDEX canon_voices_book
				ON canon_voices(book_id, chapter_ordinal)`,
			`CREATE TABLE canon_facts (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				chapter_id TEXT NOT NULL
					REFERENCES canon_chapters(id) ON DELETE CASCADE,
				chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1),
				entity_name TEXT NOT NULL,
				aliases TEXT NOT NULL DEFAULT '[]',
				entity_kind TEXT NOT NULL
					CHECK (entity_kind IN ('人物', '地点', '势力', '物品', '其他')),
				fact TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE INDEX canon_facts_book
				ON canon_facts(book_id, chapter_ordinal)`,
		],
	},
	{
		version: 78,
		description:
			"全书汇编（v5 §5.3、§5.4）：每本原著一条汇编任务、合并后的实体页（一行简介与带章节锚点的底色）、主时间线顺序与关键转折；导入的原著包可能不带原文",
		statements: [
			`ALTER TABLE canon_books
				ADD COLUMN has_text INTEGER NOT NULL DEFAULT 1
					CHECK (has_text IN (0, 1))`,
			`CREATE TABLE canon_compilations (
				book_id TEXT PRIMARY KEY REFERENCES canon_books(id) ON DELETE CASCADE,
				status TEXT NOT NULL DEFAULT 'idle'
					CHECK (status IN ('idle', 'running', 'done', 'failed')),
				model TEXT,
				llm_calls INTEGER NOT NULL DEFAULT 0 CHECK (llm_calls >= 0),
				llm_tokens INTEGER NOT NULL DEFAULT 0 CHECK (llm_tokens >= 0),
				last_error TEXT,
				started_at TEXT,
				updated_at TEXT NOT NULL
			) STRICT`,
			`CREATE TABLE canon_compiled_entities (
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				name TEXT NOT NULL,
				aliases TEXT NOT NULL DEFAULT '[]',
				kind TEXT NOT NULL
					CHECK (kind IN ('人物', '地点', '势力', '物品', '其他')),
				lead TEXT NOT NULL,
				base TEXT NOT NULL,
				base_entries TEXT NOT NULL DEFAULT '[]',
				first_chapter_ordinal INTEGER NOT NULL
					CHECK (first_chapter_ordinal >= 1),
				last_chapter_ordinal INTEGER NOT NULL
					CHECK (last_chapter_ordinal >= 1),
				PRIMARY KEY (book_id, name)
			) STRICT`,
			`CREATE INDEX canon_compiled_entities_book
				ON canon_compiled_entities(book_id, first_chapter_ordinal)`,
			`ALTER TABLE canon_events
				ADD COLUMN timeline_order INTEGER
					CHECK (timeline_order IS NULL OR timeline_order >= 1)`,
			`ALTER TABLE canon_events
				ADD COLUMN is_turning_point INTEGER NOT NULL DEFAULT 0
					CHECK (is_turning_point IN (0, 1))`,
			`CREATE INDEX canon_events_timeline
				ON canon_events(book_id, timeline_order)`,
		],
	},
	{
		version: 79,
		description:
			"从原著开局（v5 §5.2）：故事与原著的绑定、扮演身份、开局事件，以及按楼层存的原著游标",
		statements: [
			`CREATE TABLE story_canon (
				story_id TEXT PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE,
				book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
				start_event_id INTEGER NOT NULL
					REFERENCES canon_events(id) ON DELETE CASCADE,
				start_chapter_ordinal INTEGER NOT NULL
					CHECK (start_chapter_ordinal >= 1),
				identity_kind TEXT NOT NULL
					CHECK (identity_kind IN ('canon', 'custom')),
				player_entity_name TEXT NOT NULL,
				player_page TEXT,
				allow_full_book_spoilers INTEGER NOT NULL DEFAULT 0
					CHECK (allow_full_book_spoilers IN (0, 1)),
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE TABLE canon_cursors (
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
				event_id INTEGER NOT NULL
					REFERENCES canon_events(id) ON DELETE CASCADE,
				event_ordinal INTEGER NOT NULL CHECK (event_ordinal >= 1),
				chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1),
				created_at TEXT NOT NULL,
				PRIMARY KEY (story_id, node_id)
			) STRICT`,
		],
	},
	{
		version: 80,
		description:
			"原著窗口（v5 §5.5）：窗口模式、待推进件数，以及「从这里开始」的待演出游标",
		statements: [
			`ALTER TABLE story_canon ADD COLUMN window_mode TEXT NOT NULL
				DEFAULT 'summary_voice'
				CHECK (window_mode IN ('summary_only', 'summary_voice', 'full_text'))`,
			`ALTER TABLE story_canon ADD COLUMN pending_advance INTEGER NOT NULL
				DEFAULT 0 CHECK (pending_advance >= 0)`,
			`ALTER TABLE canon_cursors ADD COLUMN from_here INTEGER NOT NULL
				DEFAULT 0 CHECK (from_here IN (0, 1))`,
		],
	},
	{
		version: 81,
		description:
			"玩家改原著（v5 §5.5）：按格版本化的事件编辑，只追加；底层原文表不动，沿楼层路径取各格最新一版",
		statements: [
			`CREATE TABLE canon_event_edits (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				event_id INTEGER NOT NULL
					REFERENCES canon_events(id) ON DELETE CASCADE,
				node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
				field TEXT NOT NULL
					CHECK (field IN ('title', 'summary', 'digest', 'voices', 'passage')),
				value TEXT NOT NULL,
				source TEXT NOT NULL CHECK (source IN ('player', 'rollback')),
				note TEXT,
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE INDEX canon_event_edits_story_event
				ON canon_event_edits(story_id, event_id, field, id)`,
			`CREATE TRIGGER canon_event_edits_immutable
			BEFORE UPDATE ON canon_event_edits
			BEGIN
				SELECT RAISE(ABORT, '原著事件修改只追加，不可修改');
			END`,
		],
	},
	{
		version: 82,
		description:
			"卡片前端沙箱（v5 §7）：交互桥与联网拒绝记录；允许名单与检测结果存在故事的 kv 上，默认不联网",
		statements: [
			`CREATE TABLE sandbox_rejections (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
				renderer TEXT NOT NULL,
				kind TEXT NOT NULL CHECK (kind IN ('bridge', 'network')),
				target TEXT NOT NULL,
				reason TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT`,
			`CREATE INDEX sandbox_rejections_story
				ON sandbox_rejections(story_id, id)`,
		],
	},
	{
		version: 83,
		description:
			"剧情插图（v5 §6）：独立服装按上身 / 全身 × 可见 / 隐藏存标签；标签库与写作条目同构，按关键词触发",
		statements: [
			`CREATE TABLE character_outfits (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				character TEXT NOT NULL CHECK (length(character) > 0),
				name TEXT NOT NULL CHECK (length(name) > 0),
				upper_visible TEXT NOT NULL,
				upper_hidden TEXT NOT NULL,
				full_visible TEXT NOT NULL,
				full_hidden TEXT NOT NULL,
				is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
				locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE (story_id, character, name)
			) STRICT`,
			`CREATE INDEX character_outfits_story
				ON character_outfits(story_id, character)`,
			`CREATE TABLE tag_library_entries (
				id TEXT PRIMARY KEY,
				story_id TEXT REFERENCES stories(id) ON DELETE CASCADE,
				scope TEXT NOT NULL DEFAULT 'story' CHECK (scope IN ('story', 'global')),
				category TEXT NOT NULL
					CHECK (category IN ('action', 'pose', 'composition', 'expression', 'clothing', 'scene', 'style', 'other')),
				name TEXT NOT NULL CHECK (length(name) > 0),
				content TEXT NOT NULL CHECK (length(content) > 0),
				keywords TEXT NOT NULL,
				constant INTEGER NOT NULL DEFAULT 0 CHECK (constant IN (0, 1)),
				enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
				priority INTEGER NOT NULL DEFAULT 0,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				CHECK ((scope = 'story' AND story_id IS NOT NULL) OR (scope = 'global' AND story_id IS NULL))
			) STRICT`,
			`CREATE INDEX tag_library_entries_story
				ON tag_library_entries(story_id, category, priority)`,
		],
	},
	{
		version: 84,
		description:
			"画面整理（v5 §6）：楼层插图记录插入段落、标题与整理结果；结果里的展开提示词供出图重试与重绘复用",
		statements: [
			`ALTER TABLE node_images ADD COLUMN insert_after_paragraph INTEGER
				CHECK (insert_after_paragraph IS NULL OR insert_after_paragraph >= 0)`,
			"ALTER TABLE node_images ADD COLUMN title TEXT",
			"ALTER TABLE node_images ADD COLUMN organizer_result TEXT",
		],
	},
	{
		version: 85,
		description:
			"插图重绘（v5 §6）：记录玩家改过的提示词，出图时不再套用旧的整理展开结果",
		statements: [
			`ALTER TABLE node_images ADD COLUMN prompt_edited INTEGER NOT NULL DEFAULT 0
				CHECK (prompt_edited IN (0, 1))`,
		],
	},
	{
		version: 86,
		description: "书架移出：故事支持软归档，保留不可变楼层与日志约束",
		statements: ["ALTER TABLE stories ADD COLUMN archived_at TEXT"],
	},
];
