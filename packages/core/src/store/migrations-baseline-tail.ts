// 合并基准 DDL 后半段（<= 600L，符合 G3）：import_audit_entries .. app_kv。
export const BASELINE_TAIL_STATEMENTS: readonly string[] = [
	`CREATE TABLE import_audit_entries (story_id TEXT NOT NULL REFERENCES stories(id), source TEXT NOT NULL CHECK (length(source) > 0), title TEXT NOT NULL, content TEXT NOT NULL, matches TEXT NOT NULL, rule_primary TEXT NOT NULL, kind TEXT NOT NULL, kind_source TEXT NOT NULL CHECK (kind_source IN ('rule', 'model', 'player')), constant INTEGER NOT NULL CHECK (constant IN (0, 1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, memory INTEGER NOT NULL DEFAULT 0 CHECK (memory IN (0, 1)), PRIMARY KEY (story_id, source)) STRICT`,
	`CREATE TRIGGER import_audit_entries_identity_immutable BEFORE UPDATE OF story_id, source ON import_audit_entries BEGIN SELECT RAISE(ABORT, '导入审计的故事与来源不能修改'); END`,
	"CREATE TABLE story_rules (story_id TEXT NOT NULL REFERENCES stories(id), rule_id TEXT NOT NULL CHECK (length(rule_id) > 0), payload TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (story_id, rule_id)) STRICT",
	`CREATE TRIGGER story_rules_identity_immutable BEFORE UPDATE OF story_id, rule_id ON story_rules BEGIN SELECT RAISE(ABORT, '规则声明的故事与 id 不能修改'); END`,
	"CREATE TABLE director_lines (node_id TEXT PRIMARY KEY REFERENCES nodes(id), story_id TEXT NOT NULL REFERENCES stories(id), diffs TEXT NOT NULL, created_at TEXT NOT NULL) STRICT",
	"CREATE INDEX director_lines_story_idx ON director_lines(story_id)",
	`CREATE TRIGGER director_lines_story_matches_node BEFORE INSERT ON director_lines WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '线修改的 story_id 必须与所在楼层一致'); END`,
	`CREATE TRIGGER director_lines_identity_immutable BEFORE UPDATE ON director_lines WHEN NEW.node_id <> OLD.node_id OR NEW.story_id <> OLD.story_id BEGIN SELECT RAISE(ABORT, '线修改的楼层与故事归属不可修改'); END`,
	"CREATE TABLE director_chapter_reviews (node_id TEXT PRIMARY KEY REFERENCES nodes(id), story_id TEXT NOT NULL REFERENCES stories(id), payload TEXT NOT NULL, created_at TEXT NOT NULL) STRICT",
	"CREATE INDEX director_chapter_reviews_story_idx ON director_chapter_reviews(story_id)",
	`CREATE TRIGGER director_chapter_reviews_story_matches_node BEFORE INSERT ON director_chapter_reviews WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '章末清点的 story_id 必须与所在楼层一致'); END`,
	`CREATE TRIGGER director_chapter_reviews_append_only BEFORE UPDATE ON director_chapter_reviews BEGIN SELECT RAISE(ABORT, '章末清点记录只追加，不能修改'); END`,
	`CREATE TABLE story_blueprints (node_id TEXT NOT NULL REFERENCES nodes(id), seq INTEGER NOT NULL CHECK (seq >= 1), story_id TEXT NOT NULL REFERENCES stories(id), source TEXT NOT NULL CHECK (source IN ('player', 'ai')), diffs TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (node_id, seq)) STRICT`,
	"CREATE INDEX story_blueprints_story_idx ON story_blueprints(story_id)",
	`CREATE TRIGGER story_blueprints_story_matches_node BEFORE INSERT ON story_blueprints WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '蓝图修改的 story_id 必须与所在楼层一致'); END`,
	`CREATE TRIGGER story_blueprints_append_only BEFORE UPDATE ON story_blueprints BEGIN SELECT RAISE(ABORT, '蓝图修改的记录只追加，不能修改'); END`,
	`CREATE TABLE blueprint_suggestion_requests (
		id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT NOT NULL REFERENCES stories(id),
		operation TEXT NOT NULL CHECK (operation IN ('complete', 'find-flaws', 'three-directions', 'expand-volume', 'recent-update')),
		note TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending', 'done')), created_at TEXT NOT NULL, finished_at TEXT,
		CHECK ((status = 'pending' AND finished_at IS NULL) OR (status = 'done' AND finished_at IS NOT NULL))
	) STRICT`,
	"CREATE INDEX blueprint_suggestion_requests_story_status_idx ON blueprint_suggestion_requests(story_id, status, created_at)",
	`CREATE TRIGGER blueprint_suggestion_requests_identity_immutable BEFORE UPDATE ON blueprint_suggestion_requests
	WHEN NEW.id <> OLD.id OR NEW.story_id <> OLD.story_id OR NEW.operation <> OLD.operation OR NEW.note <> OLD.note OR NEW.created_at <> OLD.created_at OR OLD.status <> 'pending'
	BEGIN SELECT RAISE(ABORT, '蓝图建议请求的内容与归属不可修改'); END`,
	`CREATE TABLE blueprint_suggestions (
		id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL REFERENCES blueprint_suggestion_requests(id),
		story_id TEXT NOT NULL REFERENCES stories(id), title TEXT NOT NULL, reason TEXT NOT NULL, diffs TEXT NOT NULL,
		status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')), created_at TEXT NOT NULL, decided_at TEXT,
		CHECK ((status = 'pending' AND decided_at IS NULL) OR (status IN ('accepted', 'rejected') AND decided_at IS NOT NULL))
	) STRICT`,
	"CREATE INDEX blueprint_suggestions_story_status_idx ON blueprint_suggestions(story_id, status, created_at)",
	"CREATE INDEX blueprint_suggestions_request_idx ON blueprint_suggestions(request_id)",
	`CREATE TRIGGER blueprint_suggestions_story_matches_request BEFORE INSERT ON blueprint_suggestions WHEN COALESCE((SELECT story_id FROM blueprint_suggestion_requests WHERE id = NEW.request_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '蓝图建议的 story_id 必须与请求一致'); END`,
	`CREATE TRIGGER blueprint_suggestions_identity_immutable BEFORE UPDATE ON blueprint_suggestions
	WHEN NEW.id <> OLD.id OR NEW.request_id <> OLD.request_id OR NEW.story_id <> OLD.story_id OR NEW.title <> OLD.title OR NEW.reason <> OLD.reason OR NEW.diffs <> OLD.diffs OR NEW.created_at <> OLD.created_at OR OLD.status <> 'pending'
	BEGIN SELECT RAISE(ABORT, '蓝图建议的内容与归属不可修改'); END`,
	"CREATE TABLE story_blueprint_baselines (story_id TEXT PRIMARY KEY REFERENCES stories(id), entries TEXT NOT NULL, created_at TEXT NOT NULL) STRICT",
	"CREATE TABLE director_muted_lines (story_id TEXT NOT NULL REFERENCES stories(id), line_id TEXT NOT NULL, node_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY (story_id, line_id)) STRICT",
	`CREATE TABLE player_edits (
		id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT NOT NULL REFERENCES stories(id), node_id TEXT, kind TEXT NOT NULL,
		target TEXT NOT NULL, value TEXT, locked INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0,
		source TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL, sync_uid TEXT
	) STRICT`,
	"CREATE INDEX player_edits_lookup ON player_edits (story_id, kind, target)",
	"CREATE INDEX IF NOT EXISTS idx_player_edits_story_kind_id ON player_edits(story_id, kind, id)",
	"CREATE UNIQUE INDEX idx_player_edits_sync_uid ON player_edits(sync_uid)",
	`CREATE TRIGGER player_edits_immutable BEFORE UPDATE ON player_edits BEGIN SELECT RAISE(ABORT, '玩家的修改不可修改'); END`,
	`CREATE TRIGGER player_edits_no_delete BEFORE DELETE ON player_edits WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '玩家的修改不可删除'); END`,
	"CREATE TABLE memory_event_quotes (event_id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id), quote TEXT NOT NULL) STRICT",
	"CREATE INDEX IF NOT EXISTS idx_memory_event_quotes_story ON memory_event_quotes(story_id)",
	`CREATE TRIGGER memory_event_quotes_immutable BEFORE UPDATE ON memory_event_quotes BEGIN SELECT RAISE(ABORT, '记录的出处不可修改'); END`,
	`CREATE TRIGGER memory_event_quotes_no_delete BEFORE DELETE ON memory_event_quotes WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '记录的出处不可删除'); END`,
	"CREATE TABLE memory_rejections (id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT NOT NULL REFERENCES stories(id), node_id TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL) STRICT",
	"CREATE INDEX IF NOT EXISTS idx_memory_rejections_story_id ON memory_rejections(story_id, id)",
	`CREATE TRIGGER memory_rejections_immutable BEFORE UPDATE ON memory_rejections BEGIN SELECT RAISE(ABORT, '被拒绝的记录不可修改'); END`,
	`CREATE TRIGGER memory_rejections_no_delete BEFORE DELETE ON memory_rejections WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id) BEGIN SELECT RAISE(ABORT, '被拒绝的记录不可删除'); END`,
	"CREATE TABLE story_kv (story_id TEXT NOT NULL REFERENCES stories(id), key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (story_id, key)) STRICT",
	`CREATE TABLE notebook_versions (
		id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, entity_id TEXT NOT NULL,
		node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE, base TEXT NOT NULL, now TEXT NOT NULL, past TEXT NOT NULL,
		locked TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL CHECK (source IN ('init', 'compile', 'player', 'rollback')), note TEXT, created_at TEXT NOT NULL
	)`,
	"CREATE INDEX notebook_versions_story_entity ON notebook_versions(story_id, entity_id, id)",
	"CREATE INDEX IF NOT EXISTS idx_notebook_versions_story_id ON notebook_versions(story_id, id)",
	`CREATE TRIGGER notebook_versions_immutable BEFORE UPDATE ON notebook_versions BEGIN SELECT RAISE(ABORT, '记事页版本只追加，不可修改'); END`,
	`CREATE TABLE canon_books (id TEXT PRIMARY KEY, title TEXT NOT NULL, filename TEXT, encoding TEXT NOT NULL, char_count INTEGER NOT NULL CHECK (char_count >= 0), chapter_count INTEGER NOT NULL CHECK (chapter_count >= 0), status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'extracting', 'extracted', 'failed')), created_at TEXT NOT NULL, has_text INTEGER NOT NULL DEFAULT 1 CHECK (has_text IN (0, 1))) STRICT`,
	`CREATE TABLE canon_chapters (id TEXT PRIMARY KEY, book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL CHECK (ordinal >= 1), volume_title TEXT, title TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('chapter', 'prologue', 'epilogue', 'extra')), paragraphs TEXT NOT NULL, paragraph_count INTEGER NOT NULL CHECK (paragraph_count >= 0), char_count INTEGER NOT NULL CHECK (char_count >= 0), created_at TEXT NOT NULL, UNIQUE (book_id, ordinal)) STRICT`,
	"CREATE INDEX canon_chapters_book ON canon_chapters(book_id, ordinal)",
	`CREATE TABLE canon_extractions (book_id TEXT PRIMARY KEY REFERENCES canon_books(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'paused', 'done', 'failed')), model TEXT, total_chapters INTEGER NOT NULL DEFAULT 0 CHECK (total_chapters >= 0), done_chapters INTEGER NOT NULL DEFAULT 0 CHECK (done_chapters >= 0), failed_chapters INTEGER NOT NULL DEFAULT 0 CHECK (failed_chapters >= 0), llm_calls INTEGER NOT NULL DEFAULT 0 CHECK (llm_calls >= 0), llm_tokens INTEGER NOT NULL DEFAULT 0 CHECK (llm_tokens >= 0), last_error TEXT, started_at TEXT, updated_at TEXT NOT NULL) STRICT`,
	`CREATE TABLE canon_chapter_extractions (chapter_id TEXT PRIMARY KEY REFERENCES canon_chapters(id) ON DELETE CASCADE, book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE, chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1), status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')), chunks TEXT NOT NULL DEFAULT '[]', last_error TEXT, tokens INTEGER NOT NULL DEFAULT 0 CHECK (tokens >= 0), updated_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX canon_chapter_extractions_book ON canon_chapter_extractions(book_id, chapter_ordinal)",
	`CREATE TABLE canon_entities (book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE, name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', kind TEXT NOT NULL CHECK (kind IN ('人物', '地点', '势力', '物品', '其他')), first_chapter_ordinal INTEGER NOT NULL CHECK (first_chapter_ordinal >= 1), last_chapter_ordinal INTEGER NOT NULL CHECK (last_chapter_ordinal >= 1), PRIMARY KEY (book_id, name)) STRICT`,
	`CREATE TABLE canon_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT, book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
		chapter_id TEXT NOT NULL REFERENCES canon_chapters(id) ON DELETE CASCADE, chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1),
		seq INTEGER NOT NULL CHECK (seq >= 1), title TEXT NOT NULL, summary TEXT NOT NULL, digest TEXT NOT NULL,
		participants TEXT NOT NULL DEFAULT '[]', location TEXT, time_text TEXT,
		paragraph_start INTEGER NOT NULL CHECK (paragraph_start >= 1), paragraph_end INTEGER NOT NULL CHECK (paragraph_end >= 1),
		is_interlude INTEGER NOT NULL DEFAULT 0 CHECK (is_interlude IN (0, 1)), created_at TEXT NOT NULL,
		timeline_order INTEGER CHECK (timeline_order IS NULL OR timeline_order >= 1),
		is_turning_point INTEGER NOT NULL DEFAULT 0 CHECK (is_turning_point IN (0, 1)),
		UNIQUE (chapter_id, seq), CHECK (paragraph_end >= paragraph_start)
	) STRICT`,
	"CREATE INDEX canon_events_book ON canon_events(book_id, chapter_ordinal, is_interlude, seq)",
	"CREATE INDEX canon_events_timeline ON canon_events(book_id, timeline_order)",
	`CREATE TABLE canon_voices (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE, chapter_id TEXT NOT NULL REFERENCES canon_chapters(id) ON DELETE CASCADE, chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1), ordinal INTEGER NOT NULL CHECK (ordinal >= 1), character TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('speech', 'thought')), text TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (chapter_id, ordinal)) STRICT`,
	"CREATE INDEX canon_voices_book ON canon_voices(book_id, chapter_ordinal)",
	`CREATE TABLE canon_facts (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE, chapter_id TEXT NOT NULL REFERENCES canon_chapters(id) ON DELETE CASCADE, chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1), entity_name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', entity_kind TEXT NOT NULL CHECK (entity_kind IN ('人物', '地点', '势力', '物品', '其他')), fact TEXT NOT NULL, created_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX canon_facts_book ON canon_facts(book_id, chapter_ordinal)",
	`CREATE TABLE canon_compilations (book_id TEXT PRIMARY KEY REFERENCES canon_books(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'done', 'failed')), model TEXT, llm_calls INTEGER NOT NULL DEFAULT 0 CHECK (llm_calls >= 0), llm_tokens INTEGER NOT NULL DEFAULT 0 CHECK (llm_tokens >= 0), last_error TEXT, started_at TEXT, updated_at TEXT NOT NULL) STRICT`,
	`CREATE TABLE canon_compiled_entities (book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE, name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', kind TEXT NOT NULL CHECK (kind IN ('人物', '地点', '势力', '物品', '其他')), lead TEXT NOT NULL, base TEXT NOT NULL, base_entries TEXT NOT NULL DEFAULT '[]', first_chapter_ordinal INTEGER NOT NULL CHECK (first_chapter_ordinal >= 1), last_chapter_ordinal INTEGER NOT NULL CHECK (last_chapter_ordinal >= 1), PRIMARY KEY (book_id, name)) STRICT`,
	"CREATE INDEX canon_compiled_entities_book ON canon_compiled_entities(book_id, first_chapter_ordinal)",
	`CREATE TABLE story_canon (
		story_id TEXT PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE, book_id TEXT NOT NULL REFERENCES canon_books(id) ON DELETE CASCADE,
		start_event_id INTEGER NOT NULL REFERENCES canon_events(id) ON DELETE CASCADE, start_chapter_ordinal INTEGER NOT NULL CHECK (start_chapter_ordinal >= 1),
		identity_kind TEXT NOT NULL CHECK (identity_kind IN ('canon', 'custom')), player_entity_name TEXT NOT NULL, player_page TEXT,
		allow_full_book_spoilers INTEGER NOT NULL DEFAULT 0 CHECK (allow_full_book_spoilers IN (0, 1)), created_at TEXT NOT NULL,
		window_mode TEXT NOT NULL DEFAULT 'summary_voice' CHECK (window_mode IN ('summary_only', 'summary_voice', 'full_text')),
		pending_advance INTEGER NOT NULL DEFAULT 0 CHECK (pending_advance >= 0)
	) STRICT`,
	"CREATE TABLE canon_cursors (story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, event_id INTEGER NOT NULL REFERENCES canon_events(id) ON DELETE CASCADE, event_ordinal INTEGER NOT NULL CHECK (event_ordinal >= 1), chapter_ordinal INTEGER NOT NULL CHECK (chapter_ordinal >= 1), created_at TEXT NOT NULL, from_here INTEGER NOT NULL DEFAULT 0 CHECK (from_here IN (0, 1)), PRIMARY KEY (story_id, node_id)) STRICT",
	`CREATE TABLE canon_event_edits (id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, event_id INTEGER NOT NULL REFERENCES canon_events(id) ON DELETE CASCADE, node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE, field TEXT NOT NULL CHECK (field IN ('title', 'summary', 'digest', 'voices', 'passage')), value TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('player', 'rollback')), note TEXT, created_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX canon_event_edits_story_event ON canon_event_edits(story_id, event_id, field, id)",
	`CREATE TRIGGER canon_event_edits_immutable BEFORE UPDATE ON canon_event_edits BEGIN SELECT RAISE(ABORT, '原著事件修改只追加，不可修改'); END`,
	`CREATE TABLE sandbox_rejections (id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL, renderer TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('bridge', 'network')), target TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX sandbox_rejections_story ON sandbox_rejections(story_id, id)",
	"CREATE TABLE character_outfits (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, character TEXT NOT NULL CHECK (length(character) > 0), name TEXT NOT NULL CHECK (length(name) > 0), upper_visible TEXT NOT NULL, upper_hidden TEXT NOT NULL, full_visible TEXT NOT NULL, full_hidden TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)), locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (story_id, character, name)) STRICT",
	"CREATE INDEX character_outfits_story ON character_outfits(story_id, character)",
	`CREATE TABLE tag_library_entries (
		id TEXT PRIMARY KEY, story_id TEXT REFERENCES stories(id) ON DELETE CASCADE, scope TEXT NOT NULL DEFAULT 'story' CHECK (scope IN ('story', 'global')),
		category TEXT NOT NULL CHECK (category IN ('action', 'pose', 'composition', 'expression', 'clothing', 'scene', 'style', 'other')),
		name TEXT NOT NULL CHECK (length(name) > 0), content TEXT NOT NULL CHECK (length(content) > 0), keywords TEXT NOT NULL,
		constant INTEGER NOT NULL DEFAULT 0 CHECK (constant IN (0, 1)), enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
		priority INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
		CHECK ((scope = 'story' AND story_id IS NOT NULL) OR (scope = 'global' AND story_id IS NULL))
	) STRICT`,
	"CREATE INDEX tag_library_entries_story ON tag_library_entries(story_id, category, priority)",
	`CREATE TABLE node_metadata (node_id TEXT PRIMARY KEY REFERENCES nodes(id), story_id TEXT NOT NULL REFERENCES stories(id), reasoning_signature TEXT, native_content TEXT, created_at TEXT NOT NULL, ooc_directive TEXT, turn_kind TEXT NOT NULL DEFAULT 'normal' CHECK (turn_kind IN ('normal', 'director_cue')), rewrite_source_node_id TEXT, rewrite_range_json TEXT, speaker_profile_id TEXT) STRICT`,
	"CREATE INDEX node_metadata_story_idx ON node_metadata(story_id)",
	`CREATE TRIGGER node_metadata_same_story BEFORE INSERT ON node_metadata WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '楼层元数据必须与楼层属于同一个故事'); END`,
	`CREATE TABLE replay_runs (
		id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id), mode TEXT NOT NULL CHECK (mode IN ('deterministic', 'llm')),
		status TEXT NOT NULL CHECK (status IN ('staging', 'committed', 'failed')), branch_path_hash TEXT NOT NULL,
		start_node_id TEXT NOT NULL REFERENCES nodes(id), end_node_id TEXT NOT NULL REFERENCES nodes(id),
		replay_generation INTEGER NOT NULL CHECK (replay_generation >= 0), failed_node_id TEXT REFERENCES nodes(id),
		error TEXT, created_at TEXT NOT NULL, committed_at TEXT
	) STRICT`,
	"CREATE INDEX replay_runs_story_status_idx ON replay_runs(story_id, status, replay_generation)",
	"CREATE UNIQUE INDEX replay_runs_story_gen_idx ON replay_runs(story_id, replay_generation) WHERE replay_generation > 0",
	`CREATE TRIGGER replay_runs_story_matches_nodes BEFORE INSERT ON replay_runs
	WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.start_node_id), '') <> NEW.story_id OR COALESCE((SELECT story_id FROM nodes WHERE id = NEW.end_node_id), '') <> NEW.story_id OR (NEW.failed_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.failed_node_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '重放记录引用的楼层必须属于同一个故事'); END`,
	"CREATE TABLE replay_stale_branches (story_id TEXT NOT NULL REFERENCES stories(id), branch_head_id TEXT NOT NULL REFERENCES nodes(id), start_node_id TEXT NOT NULL REFERENCES nodes(id), replay_run_id TEXT NOT NULL REFERENCES replay_runs(id), reason TEXT NOT NULL, marked_at TEXT NOT NULL, PRIMARY KEY (story_id, branch_head_id)) STRICT",
	"CREATE INDEX replay_stale_branches_run_idx ON replay_stale_branches(replay_run_id)",
	`CREATE TRIGGER replay_stale_branches_same_story BEFORE INSERT ON replay_stale_branches WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.branch_head_id), '') <> NEW.story_id OR COALESCE((SELECT story_id FROM nodes WHERE id = NEW.start_node_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '过期分支记录必须属于同一个故事'); END`,
	"CREATE TABLE replay_run_nodes (replay_run_id TEXT NOT NULL REFERENCES replay_runs(id), node_id TEXT NOT NULL REFERENCES nodes(id), diffs_replayed INTEGER NOT NULL DEFAULT 0 CHECK (diffs_replayed IN (0, 1)), events_replayed INTEGER NOT NULL DEFAULT 0 CHECK (events_replayed IN (0, 1)), PRIMARY KEY (replay_run_id, node_id)) STRICT",
	"CREATE INDEX replay_run_nodes_node_idx ON replay_run_nodes(node_id)",
	"CREATE TABLE world_axioms (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, title TEXT NOT NULL CHECK (length(trim(title)) > 0), content TEXT NOT NULL CHECK (length(trim(content)) > 0), sort_order INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)), updated_at TEXT NOT NULL) STRICT",
	"CREATE INDEX world_axioms_story_order_idx ON world_axioms(story_id, sort_order, id)",
	`CREATE TABLE entity_profiles (entity_id TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, role_in_story TEXT NOT NULL CHECK (role_in_story IN ('protagonist', 'main', 'supporting', 'background')), summary TEXT NOT NULL DEFAULT '', public_profile TEXT NOT NULL DEFAULT '', deep_profile TEXT NOT NULL DEFAULT '', secrets_json TEXT NOT NULL DEFAULT '[]', habits_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX entity_profiles_story_role_idx ON entity_profiles(story_id, role_in_story, entity_id)",
	`CREATE TRIGGER entity_profiles_story_matches_entity BEFORE INSERT ON entity_profiles WHEN COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '实体档案的 story_id 必须与实体一致'); END`,
	`CREATE TRIGGER entity_profiles_update_matches_entity BEFORE UPDATE ON entity_profiles WHEN NEW.entity_id <> OLD.entity_id OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '实体档案的 entity_id 不可跨实体或跨故事修改'); END`,
	`CREATE TABLE entity_relations (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, source_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE, relation_type TEXT NOT NULL CHECK (length(trim(relation_type)) > 0), target_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE, note TEXT NOT NULL DEFAULT '', anchor_node_id TEXT REFERENCES nodes(id), updated_at TEXT NOT NULL, superseded_at_node_id TEXT REFERENCES nodes(id)) STRICT`,
	"CREATE INDEX entity_relations_story_src_idx ON entity_relations(story_id, source_entity_id)",
	"CREATE INDEX entity_relations_story_tgt_idx ON entity_relations(story_id, target_entity_id)",
	"CREATE INDEX entity_relations_anchor_idx ON entity_relations(anchor_node_id)",
	`CREATE TRIGGER entity_relations_story_matches BEFORE INSERT ON entity_relations
	WHEN COALESCE((SELECT story_id FROM entities WHERE id = NEW.source_entity_id), '') <> NEW.story_id OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.target_entity_id), '') <> NEW.story_id OR (NEW.anchor_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.anchor_node_id), '') <> NEW.story_id) OR (NEW.superseded_at_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.superseded_at_node_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '实体关系边的实体与锚点楼层必须属于同一个故事'); END`,
	`CREATE TRIGGER entity_relations_update_story_matches BEFORE UPDATE ON entity_relations
	WHEN NEW.story_id <> OLD.story_id OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.source_entity_id), '') <> NEW.story_id OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.target_entity_id), '') <> NEW.story_id OR (NEW.anchor_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.anchor_node_id), '') <> NEW.story_id) OR (NEW.superseded_at_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.superseded_at_node_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '实体关系边不可跨故事修改'); END`,
	`CREATE TABLE open_threads (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, title TEXT NOT NULL CHECK (length(trim(title)) > 0), status TEXT NOT NULL CHECK (status IN ('open', 'advancing', 'resolved', 'abandoned')), entity_ids_json TEXT NOT NULL DEFAULT '[]', location_entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL, source_node_id TEXT REFERENCES nodes(id), resolved_node_id TEXT REFERENCES nodes(id), updated_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX open_threads_story_status_idx ON open_threads(story_id, status, updated_at)",
	`CREATE TRIGGER open_threads_story_matches BEFORE INSERT ON open_threads
	WHEN (NEW.location_entity_id IS NOT NULL AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.location_entity_id), '') <> NEW.story_id) OR (NEW.source_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id) OR (NEW.resolved_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.resolved_node_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '开放伏笔引用的地点与楼层必须属于同一个故事'); END`,
	`CREATE TRIGGER open_threads_update_story_matches BEFORE UPDATE ON open_threads
	WHEN NEW.story_id <> OLD.story_id OR (NEW.location_entity_id IS NOT NULL AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.location_entity_id), '') <> NEW.story_id) OR (NEW.source_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id) OR (NEW.resolved_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.resolved_node_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '开放伏笔不可跨故事修改'); END`,
	`CREATE TABLE entity_summary_cache (story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, node_id TEXT NOT NULL REFERENCES nodes(id), entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE, self_reality TEXT NOT NULL DEFAULT '', public_reputation TEXT NOT NULL DEFAULT '', merged_summary TEXT NOT NULL DEFAULT '', source_archive_count INTEGER NOT NULL DEFAULT 0 CHECK (source_archive_count >= 0), updated_at TEXT NOT NULL, PRIMARY KEY (story_id, node_id, entity_id)) STRICT`,
	`CREATE TABLE pending_world_beats (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, source_node_id TEXT NOT NULL REFERENCES nodes(id), entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL, title TEXT NOT NULL CHECK (length(trim(title)) > 0), summary TEXT NOT NULL CHECK (length(trim(summary)) > 0), suggested_hook TEXT NOT NULL DEFAULT '', visibility TEXT NOT NULL CHECK (visibility IN ('offscreen', 'rumor', 'approach')), status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'surfaced', 'dismissed', 'expired')), story_time TEXT, surfaced_node_id TEXT REFERENCES nodes(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX pending_world_beats_story_status_idx ON pending_world_beats(story_id, status, created_at)",
	`CREATE TRIGGER pending_world_beats_story_matches BEFORE INSERT ON pending_world_beats
	WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id OR (NEW.entity_id IS NOT NULL AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id) OR (NEW.surfaced_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.surfaced_node_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '幕后提案引用的楼层与实体必须属于同一个故事'); END`,
	`CREATE TRIGGER pending_world_beats_update_story_matches BEFORE UPDATE ON pending_world_beats
	WHEN NEW.story_id <> OLD.story_id OR COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id OR (NEW.entity_id IS NOT NULL AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id) OR (NEW.surfaced_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.surfaced_node_id), '') <> NEW.story_id)
	BEGIN SELECT RAISE(ABORT, '幕后提案不可跨故事修改'); END`,
	"CREATE TABLE IF NOT EXISTS personas (id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK (length(trim(name)) > 0), description TEXT NOT NULL CHECK (length(trim(description)) > 0), default_role_slot TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, avatar_media_id TEXT, inject_position TEXT, inject_depth INTEGER, inject_role TEXT, default_card_id TEXT) STRICT",
	"CREATE INDEX IF NOT EXISTS idx_personas_updated_at ON personas(updated_at DESC, name ASC)",
	`CREATE TABLE sandbox_storage (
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
	"CREATE INDEX sandbox_storage_story_idx ON sandbox_storage(story_id, scope)",
	`CREATE TRIGGER sandbox_storage_story_matches_node BEFORE INSERT ON sandbox_storage
	WHEN NEW.node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
	BEGIN SELECT RAISE(ABORT, '沙箱存储的 story_id 必须与所在楼层一致'); END`,
	`CREATE TRIGGER sandbox_storage_update_story_matches_node BEFORE UPDATE ON sandbox_storage
	WHEN NEW.node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
	BEGIN SELECT RAISE(ABORT, '沙箱存储的 story_id 必须与所在楼层一致'); END`,
	`CREATE TABLE background_assets (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, scene_key TEXT NOT NULL CHECK (length(trim(scene_key)) > 0), location TEXT NOT NULL DEFAULT '', mood_tag TEXT NOT NULL DEFAULT '', prompt_summary TEXT NOT NULL DEFAULT '', media_path TEXT, source_node_id TEXT REFERENCES nodes(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (story_id, scene_key)) STRICT`,
	"CREATE INDEX background_assets_story_updated_idx ON background_assets(story_id, updated_at DESC, id)",
	"CREATE INDEX background_assets_source_node_idx ON background_assets(source_node_id)",
	`CREATE TRIGGER background_assets_story_matches_node BEFORE INSERT ON background_assets WHEN NEW.source_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id BEGIN SELECT RAISE(ABORT, '舞台背景资产引用的楼层必须属于同一个故事'); END`,
	`CREATE TRIGGER background_assets_update_story_matches BEFORE UPDATE ON background_assets WHEN NEW.story_id <> OLD.story_id OR (NEW.source_node_id IS NOT NULL AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id) BEGIN SELECT RAISE(ABORT, '舞台背景资产不可跨故事修改或引用其他故事楼层'); END`,
	`CREATE TABLE IF NOT EXISTS worldsmith_sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '未命名构思', status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'interrupted', 'error')), model_alias TEXT, thinking TEXT NOT NULL DEFAULT 'low' CHECK (thinking IN ('off', 'low', 'medium', 'high')), draft_json TEXT NOT NULL, messages_json TEXT NOT NULL DEFAULT '[]', finalized_story_id TEXT REFERENCES stories(id) ON DELETE SET NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT`,
	"CREATE INDEX IF NOT EXISTS worldsmith_sessions_updated_idx ON worldsmith_sessions(updated_at DESC)",
	"CREATE TABLE IF NOT EXISTS writing_presets (id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK (length(trim(name)) > 0), raw_json TEXT NOT NULL CHECK (length(trim(raw_json)) > 0), is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT",
	"CREATE INDEX IF NOT EXISTS idx_writing_presets_default_updated ON writing_presets(is_default DESC, updated_at DESC, name ASC)",
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_writing_presets_single_default ON writing_presets(is_default) WHERE is_default = 1",
	`CREATE TABLE IF NOT EXISTS llm_usage_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL,
		role TEXT NOT NULL CHECK (role IN ('writer', 'settler', 'planner', 'assistant', 'other')),
		source TEXT NOT NULL CHECK (length(trim(source)) > 0), mode TEXT CHECK (mode IS NULL OR mode IN ('fast', 'plan', 'deep')),
		model TEXT NOT NULL CHECK (length(trim(model)) > 0), channel TEXT, calls INTEGER NOT NULL DEFAULT 1 CHECK (calls >= 0),
		prompt_tokens INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0), completion_tokens INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
		total_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0), cached_tokens INTEGER CHECK (cached_tokens IS NULL OR cached_tokens >= 0),
		first_token_ms INTEGER CHECK (first_token_ms IS NULL OR first_token_ms >= 0), duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
		estimated INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)), source_ref TEXT, background_job_id INTEGER
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS llm_usage_events_created_at_idx ON llm_usage_events(created_at)",
	"CREATE UNIQUE INDEX IF NOT EXISTS llm_usage_events_source_ref_idx ON llm_usage_events(source_ref) WHERE source_ref IS NOT NULL",
	"CREATE INDEX IF NOT EXISTS llm_usage_events_bg_job_idx ON llm_usage_events(background_job_id) WHERE background_job_id IS NOT NULL",
	"CREATE TABLE IF NOT EXISTS app_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT",
];
