export interface Migration {
	readonly version: number;
	readonly description: string;
	readonly statements: readonly string[];
}

/**
 * 演进架构 v2 迁移集合（v87+）：从巨型 migrations.ts 独立拆出以防巨型文件膨胀（G3）。
 * 所有迁移保持幂等、单向、不丢失既有触发器（尤其保留 v1 创建的 nodes_immutable）。
 */
export const ARCHITECTURE_MIGRATIONS: readonly Migration[] = [
	{
		version: 87,
		description:
			"I4 无条件禁止删除楼层 Trigger（nodes_no_delete）、stories.head_revision 乐观锁、node_metadata 独立推理元数据表与 background_jobs 版本锚点/stale 状态",
		statements: [
			`CREATE TRIGGER IF NOT EXISTS nodes_no_delete
			BEFORE DELETE ON nodes
			BEGIN
				SELECT RAISE(ABORT, 'I4 violation: nodes cannot be deleted');
			END`,
			"ALTER TABLE stories ADD COLUMN head_revision INTEGER NOT NULL DEFAULT 0 CHECK (head_revision >= 0)",
			`CREATE TABLE node_metadata (
				node_id TEXT PRIMARY KEY REFERENCES nodes(id),
				story_id TEXT NOT NULL REFERENCES stories(id),
				reasoning_signature TEXT,
				native_content TEXT,
				created_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX node_metadata_story_idx ON node_metadata(story_id)",
			`CREATE TRIGGER node_metadata_same_story
			BEFORE INSERT ON node_metadata
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '楼层元数据必须与楼层属于同一个故事');
			END`,
			`CREATE TABLE background_jobs_v87 (
				id INTEGER PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				node_id TEXT REFERENCES nodes(id),
				kind TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed', 'discarded', 'stale')),
				attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
				last_error TEXT,
				created_at TEXT NOT NULL,
				started_at TEXT,
				finished_at TEXT,
				llm_calls INTEGER NOT NULL DEFAULT 0 CHECK (llm_calls >= 0),
				llm_tokens INTEGER NOT NULL DEFAULT 0 CHECK (llm_tokens >= 0),
				anchor_node_id TEXT,
				story_revision INTEGER,
				UNIQUE (node_id, kind)
			) STRICT`,
			`INSERT INTO background_jobs_v87
				(id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at, llm_calls, llm_tokens, anchor_node_id, story_revision)
			SELECT id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at, llm_calls, llm_tokens, NULL, NULL
			FROM background_jobs`,
			"DROP TABLE background_jobs",
			"ALTER TABLE background_jobs_v87 RENAME TO background_jobs",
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
		version: 88,
		description:
			"清理 Tier A 6 张孤立废弃表（world_wiki_revisions、node_text、entity_candidates、event_pool、story_director_bits、story_director_bit_judgments）及节点 FTS 触发器",
		statements: [
			"DROP TRIGGER IF EXISTS nodes_fts_insert",
			"DROP TRIGGER IF EXISTS nodes_fts_delete",
			"DROP TABLE IF EXISTS node_text",
			"DROP TABLE IF EXISTS world_wiki_revisions",
			"DROP TABLE IF EXISTS entity_candidates",
			"DROP TABLE IF EXISTS event_pool",
			"DROP TABLE IF EXISTS story_director_bit_judgments",
			"DROP TABLE IF EXISTS story_director_bits",
		],
	},
	{
		version: 89,
		description:
			"后台双轨重放：replay_runs、replay_stale_branches、replay_run_nodes 与 memory_events/state_diffs ADD-only replay_generation 列",
		statements: [
			`CREATE TABLE replay_runs (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id),
				mode TEXT NOT NULL CHECK (mode IN ('deterministic', 'llm')),
				status TEXT NOT NULL CHECK (status IN ('staging', 'committed', 'failed')),
				branch_path_hash TEXT NOT NULL,
				start_node_id TEXT NOT NULL REFERENCES nodes(id),
				end_node_id TEXT NOT NULL REFERENCES nodes(id),
				replay_generation INTEGER NOT NULL CHECK (replay_generation >= 0),
				failed_node_id TEXT REFERENCES nodes(id),
				error TEXT,
				created_at TEXT NOT NULL,
				committed_at TEXT
			) STRICT`,
			"CREATE INDEX replay_runs_story_status_idx ON replay_runs(story_id, status, replay_generation)",
			`CREATE UNIQUE INDEX replay_runs_story_gen_idx
			ON replay_runs(story_id, replay_generation) WHERE replay_generation > 0`,
			`CREATE TRIGGER replay_runs_story_matches_nodes
			BEFORE INSERT ON replay_runs
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.start_node_id), '') <> NEW.story_id
				OR COALESCE((SELECT story_id FROM nodes WHERE id = NEW.end_node_id), '') <> NEW.story_id
				OR (
					NEW.failed_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.failed_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '重放记录引用的楼层必须属于同一个故事');
			END`,
			`CREATE TABLE replay_stale_branches (
				story_id TEXT NOT NULL REFERENCES stories(id),
				branch_head_id TEXT NOT NULL REFERENCES nodes(id),
				start_node_id TEXT NOT NULL REFERENCES nodes(id),
				replay_run_id TEXT NOT NULL REFERENCES replay_runs(id),
				reason TEXT NOT NULL,
				marked_at TEXT NOT NULL,
				PRIMARY KEY (story_id, branch_head_id)
			) STRICT`,
			"CREATE INDEX replay_stale_branches_run_idx ON replay_stale_branches(replay_run_id)",
			`CREATE TRIGGER replay_stale_branches_same_story
			BEFORE INSERT ON replay_stale_branches
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.branch_head_id), '') <> NEW.story_id
				OR COALESCE((SELECT story_id FROM nodes WHERE id = NEW.start_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '过期分支记录必须属于同一个故事');
			END`,
			`CREATE TABLE replay_run_nodes (
				replay_run_id TEXT NOT NULL REFERENCES replay_runs(id),
				node_id TEXT NOT NULL REFERENCES nodes(id),
				diffs_replayed INTEGER NOT NULL DEFAULT 0 CHECK (diffs_replayed IN (0, 1)),
				events_replayed INTEGER NOT NULL DEFAULT 0 CHECK (events_replayed IN (0, 1)),
				PRIMARY KEY (replay_run_id, node_id)
			) STRICT`,
			"CREATE INDEX replay_run_nodes_node_idx ON replay_run_nodes(node_id)",
			"ALTER TABLE memory_events ADD COLUMN replay_generation INTEGER NOT NULL DEFAULT 0 CHECK (replay_generation >= 0)",
			"ALTER TABLE state_diffs ADD COLUMN replay_generation INTEGER NOT NULL DEFAULT 0 CHECK (replay_generation >= 0)",
			"CREATE INDEX memory_events_node_gen_idx ON memory_events(source_node_id, replay_generation, ordinal)",
			"CREATE INDEX state_diffs_node_gen_idx ON state_diffs(node_id, replay_generation, ordinal)",
		],
	},
	{
		version: 90,
		description:
			"原生世界图谱（world_axioms、entity_profiles、entity_relations、open_threads）并升表迁入暂存公理",
		statements: [
			`CREATE TABLE world_axioms (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				title TEXT NOT NULL CHECK (length(trim(title)) > 0),
				content TEXT NOT NULL CHECK (length(trim(content)) > 0),
				sort_order INTEGER NOT NULL DEFAULT 0,
				enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX world_axioms_story_order_idx ON world_axioms(story_id, sort_order, id)",
			`CREATE TABLE entity_profiles (
				entity_id TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				role_in_story TEXT NOT NULL CHECK (role_in_story IN ('protagonist', 'main', 'supporting', 'background')),
				summary TEXT NOT NULL DEFAULT '',
				public_profile TEXT NOT NULL DEFAULT '',
				deep_profile TEXT NOT NULL DEFAULT '',
				secrets_json TEXT NOT NULL DEFAULT '[]',
				habits_json TEXT NOT NULL DEFAULT '[]',
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX entity_profiles_story_role_idx ON entity_profiles(story_id, role_in_story, entity_id)",
			`CREATE TRIGGER entity_profiles_story_matches_entity
			BEFORE INSERT ON entity_profiles
			WHEN COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '实体档案的 story_id 必须与实体一致');
			END`,
			`CREATE TRIGGER entity_profiles_update_matches_entity
			BEFORE UPDATE ON entity_profiles
			WHEN NEW.entity_id <> OLD.entity_id
				OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '实体档案的 entity_id 不可跨实体或跨故事修改');
			END`,
			`CREATE TABLE entity_relations (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				source_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
				relation_type TEXT NOT NULL CHECK (length(trim(relation_type)) > 0),
				target_entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
				note TEXT NOT NULL DEFAULT '',
				anchor_node_id TEXT REFERENCES nodes(id),
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX entity_relations_story_src_idx ON entity_relations(story_id, source_entity_id)",
			"CREATE INDEX entity_relations_story_tgt_idx ON entity_relations(story_id, target_entity_id)",
			"CREATE INDEX entity_relations_anchor_idx ON entity_relations(anchor_node_id)",
			`CREATE TRIGGER entity_relations_story_matches
			BEFORE INSERT ON entity_relations
			WHEN COALESCE((SELECT story_id FROM entities WHERE id = NEW.source_entity_id), '') <> NEW.story_id
				OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.target_entity_id), '') <> NEW.story_id
				OR (
					NEW.anchor_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.anchor_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '实体关系边的实体与锚点楼层必须属于同一个故事');
			END`,
			`CREATE TRIGGER entity_relations_update_story_matches
			BEFORE UPDATE ON entity_relations
			WHEN NEW.story_id <> OLD.story_id
				OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.source_entity_id), '') <> NEW.story_id
				OR COALESCE((SELECT story_id FROM entities WHERE id = NEW.target_entity_id), '') <> NEW.story_id
				OR (
					NEW.anchor_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.anchor_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '实体关系边不可跨故事修改');
			END`,
			`CREATE TABLE open_threads (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				title TEXT NOT NULL CHECK (length(trim(title)) > 0),
				status TEXT NOT NULL CHECK (status IN ('open', 'advancing', 'resolved', 'abandoned')),
				entity_ids_json TEXT NOT NULL DEFAULT '[]',
				location_entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
				source_node_id TEXT REFERENCES nodes(id),
				resolved_node_id TEXT REFERENCES nodes(id),
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX open_threads_story_status_idx ON open_threads(story_id, status, updated_at)",
			`CREATE TRIGGER open_threads_story_matches
			BEFORE INSERT ON open_threads
			WHEN (
					NEW.location_entity_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.location_entity_id), '') <> NEW.story_id
				)
				OR (
					NEW.source_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
				)
				OR (
					NEW.resolved_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.resolved_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '开放伏笔引用的地点与楼层必须属于同一个故事');
			END`,
			`CREATE TRIGGER open_threads_update_story_matches
			BEFORE UPDATE ON open_threads
			WHEN NEW.story_id <> OLD.story_id
				OR (
					NEW.location_entity_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.location_entity_id), '') <> NEW.story_id
				)
				OR (
					NEW.source_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
				)
				OR (
					NEW.resolved_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.resolved_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '开放伏笔不可跨故事修改');
			END`,
			`INSERT OR IGNORE INTO world_axioms (id, story_id, title, content, sort_order, enabled, updated_at)
			SELECT
				json_extract(j.value, '$.id'),
				kv.story_id,
				trim(json_extract(j.value, '$.title')),
				trim(json_extract(j.value, '$.content')),
				CAST(j.key AS INTEGER),
				1,
				COALESCE(NULLIF(json_extract(j.value, '$.migratedAt'), ''), kv.updated_at)
			FROM story_kv AS kv, json_each(kv.value) AS j
			WHERE kv.key = 'world_codex.staged_axioms'
				AND json_valid(kv.value)
				AND json_type(kv.value) = 'array'
				AND typeof(json_extract(j.value, '$.id')) = 'text'
				AND length(json_extract(j.value, '$.id')) > 0
				AND typeof(json_extract(j.value, '$.title')) = 'text'
				AND length(trim(json_extract(j.value, '$.title'))) > 0
				AND typeof(json_extract(j.value, '$.content')) = 'text'
				AND length(trim(json_extract(j.value, '$.content'))) > 0`,
			`INSERT INTO story_kv (story_id, key, value, updated_at)
			SELECT
				kv.story_id,
				'context.codex_revision',
				CAST(
					COALESCE(
						(
							SELECT CASE
								WHEN json_valid(r.value) AND json_type(r.value) IN ('integer', 'real')
								THEN CAST(r.value AS INTEGER)
								ELSE 0
							END
							FROM story_kv AS r
							WHERE r.story_id = kv.story_id AND r.key = 'context.codex_revision'
						),
						0
					) + 1 AS TEXT
				),
				kv.updated_at
			FROM story_kv AS kv
			WHERE kv.key = 'world_codex.staged_axioms'
			ON CONFLICT(story_id, key) DO UPDATE
			SET value = excluded.value, updated_at = excluded.updated_at`,
			"DELETE FROM story_kv WHERE key = 'world_codex.staged_axioms'",
		],
	},
	{
		version: 91,
		description:
			"双字中文 FTS5 二元组索引（chunks_fts_bigram）、向量模型漂移元数据（chunk_vector_meta）、场记提示（scene_logs.hints_json）、实体摘要缓存与故事级记忆设置",
		statements: [
			`CREATE VIRTUAL TABLE chunks_fts_bigram USING fts5(
				bigrams,
				node_id UNINDEXED,
				story_id UNINDEXED,
				tokenize = 'unicode61'
			)`,
			`WITH RECURSIVE chars(rowid, text, node_id, story_id, pos, len) AS (
				SELECT rowid, text, node_id, story_id, 1, length(text)
				FROM chunks_fts
				WHERE length(text) >= 2
				UNION ALL
				SELECT rowid, text, node_id, story_id, pos + 1, len
				FROM chars
				WHERE pos + 1 < len
			),
			grams(rowid, node_id, story_id, gram) AS (
				SELECT rowid, node_id, story_id, substr(text, pos, 2)
				FROM chars
				WHERE pos < len
					AND (
						(unicode(substr(text, pos, 1)) BETWEEN 19968 AND 40959)
						OR (unicode(substr(text, pos, 1)) BETWEEN 13312 AND 19903)
						OR (unicode(substr(text, pos, 1)) BETWEEN 63744 AND 64255)
						OR (unicode(substr(text, pos, 1)) >= 131072)
					)
					AND (
						(unicode(substr(text, pos + 1, 1)) BETWEEN 19968 AND 40959)
						OR (unicode(substr(text, pos + 1, 1)) BETWEEN 13312 AND 19903)
						OR (unicode(substr(text, pos + 1, 1)) BETWEEN 63744 AND 64255)
						OR (unicode(substr(text, pos + 1, 1)) >= 131072)
					)
			)
			INSERT INTO chunks_fts_bigram (rowid, bigrams, node_id, story_id)
			SELECT rowid, group_concat(gram, ' '), node_id, story_id
			FROM grams
			GROUP BY rowid, node_id, story_id`,
			`CREATE TABLE chunk_vector_meta (
				chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
				story_id TEXT NOT NULL,
				node_id TEXT NOT NULL,
				embedding_model_id TEXT NOT NULL,
				stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX idx_chunk_vector_meta_story_stale ON chunk_vector_meta(story_id, stale)",
			`INSERT INTO chunk_vector_meta (chunk_id, story_id, node_id, embedding_model_id, stale, updated_at)
			SELECT v.chunk_id, c.story_id, c.node_id, 'legacy-unknown', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
			FROM chunk_vectors AS v
			JOIN chunks AS c ON c.id = v.chunk_id`,
			"ALTER TABLE scene_logs ADD COLUMN hints_json TEXT NOT NULL DEFAULT '[]'",
			"ALTER TABLE story_settings ADD COLUMN excluded_lore_patterns TEXT NOT NULL DEFAULT '[]'",
			"ALTER TABLE story_settings ADD COLUMN batch_max_floors INTEGER NOT NULL DEFAULT 20 CHECK (batch_max_floors >= 1)",
			`CREATE TABLE entity_summary_cache (
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				node_id TEXT NOT NULL REFERENCES nodes(id),
				entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
				self_reality TEXT NOT NULL DEFAULT '',
				public_reputation TEXT NOT NULL DEFAULT '',
				merged_summary TEXT NOT NULL DEFAULT '',
				source_archive_count INTEGER NOT NULL DEFAULT 0 CHECK (source_archive_count >= 0),
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, node_id, entity_id)
			) STRICT`,
		],
	},
	{
		version: 92,
		description:
			"物理 IC/OOC 分离与 I4 段落局部重写来源记录（node_metadata 扩展 ooc_directive、turn_kind、rewrite_source_node_id、rewrite_range_json）",
		statements: [
			"ALTER TABLE node_metadata ADD COLUMN ooc_directive TEXT",
			"ALTER TABLE node_metadata ADD COLUMN turn_kind TEXT NOT NULL DEFAULT 'normal' CHECK (turn_kind IN ('normal', 'director_cue'))",
			"ALTER TABLE node_metadata ADD COLUMN rewrite_source_node_id TEXT",
			"ALTER TABLE node_metadata ADD COLUMN rewrite_range_json TEXT",
		],
	},
	{
		version: 93,
		description:
			"三层活体世界（npc_agendas 确定性时钟字段与 pending_world_beats 待触发幕后提案表）",
		statements: [
			"ALTER TABLE npc_agendas ADD COLUMN due_at_story_time TEXT",
			"ALTER TABLE npc_agendas ADD COLUMN trigger_location TEXT",
			"ALTER TABLE npc_agendas ADD COLUMN trigger_event_tag TEXT",
			"ALTER TABLE npc_agendas ADD COLUMN clock_ticks INTEGER NOT NULL DEFAULT 0 CHECK (clock_ticks >= 0)",
			"ALTER TABLE npc_agendas ADD COLUMN last_tick_node_id TEXT REFERENCES nodes(id)",
			`CREATE TRIGGER npc_agendas_tick_story_matches
			BEFORE UPDATE OF last_tick_node_id ON npc_agendas
			WHEN NEW.last_tick_node_id IS NOT NULL
				AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.last_tick_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, 'NPC 议程时钟锚点楼层必须属于同一个故事');
			END`,
			`CREATE TABLE pending_world_beats (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				source_node_id TEXT NOT NULL REFERENCES nodes(id),
				entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
				title TEXT NOT NULL CHECK (length(trim(title)) > 0),
				summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
				suggested_hook TEXT NOT NULL DEFAULT '',
				visibility TEXT NOT NULL CHECK (visibility IN ('offscreen', 'rumor', 'approach')),
				status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'surfaced', 'dismissed', 'expired')),
				story_time TEXT,
				surfaced_node_id TEXT REFERENCES nodes(id),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX pending_world_beats_story_status_idx ON pending_world_beats(story_id, status, created_at)",
			`CREATE TRIGGER pending_world_beats_story_matches
			BEFORE INSERT ON pending_world_beats
			WHEN COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
				OR (
					NEW.entity_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id
				)
				OR (
					NEW.surfaced_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.surfaced_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '幕后提案引用的楼层与实体必须属于同一个故事');
			END`,
			`CREATE TRIGGER pending_world_beats_update_story_matches
			BEFORE UPDATE ON pending_world_beats
			WHEN NEW.story_id <> OLD.story_id
				OR COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
				OR (
					NEW.entity_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM entities WHERE id = NEW.entity_id), '') <> NEW.story_id
				)
				OR (
					NEW.surfaced_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.surfaced_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '幕后提案不可跨故事修改');
			END`,
		],
	},
	{
		version: 94,
		description: "三开局统一玩家人设库（personas STRICT 表）",
		statements: [
			`CREATE TABLE IF NOT EXISTS personas (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL CHECK (length(trim(name)) > 0),
				description TEXT NOT NULL CHECK (length(trim(description)) > 0),
				default_role_slot TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX IF NOT EXISTS idx_personas_updated_at ON personas(updated_at DESC, name ASC)",
		],
	},
	{
		version: 95,
		description: "沙箱持久化键值存储（sandbox_storage STRICT 表，M5 契约）",
		statements: [
			`CREATE TABLE sandbox_storage (
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				scope TEXT NOT NULL CHECK (scope IN ('local', 'session')),
				key TEXT NOT NULL,
				value TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (story_id, scope, key)
			) STRICT`,
			"CREATE INDEX sandbox_storage_story_idx ON sandbox_storage(story_id, scope)",
		],
	},
	{
		version: 96,
		description: "舞台背景资产表（background_assets STRICT 表，I4 同故事约束）",
		statements: [
			`CREATE TABLE background_assets (
				id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
				scene_key TEXT NOT NULL CHECK (length(trim(scene_key)) > 0),
				location TEXT NOT NULL DEFAULT '',
				mood_tag TEXT NOT NULL DEFAULT '',
				prompt_summary TEXT NOT NULL DEFAULT '',
				media_path TEXT,
				source_node_id TEXT REFERENCES nodes(id),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE (story_id, scene_key)
			) STRICT`,
			"CREATE INDEX background_assets_story_updated_idx ON background_assets(story_id, updated_at DESC, id)",
			"CREATE INDEX background_assets_source_node_idx ON background_assets(source_node_id)",
			`CREATE TRIGGER background_assets_story_matches_node
			BEFORE INSERT ON background_assets
			WHEN NEW.source_node_id IS NOT NULL
				AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
			BEGIN
				SELECT RAISE(ABORT, '舞台背景资产引用的楼层必须属于同一个故事');
			END`,
			`CREATE TRIGGER background_assets_update_story_matches
			BEFORE UPDATE ON background_assets
			WHEN NEW.story_id <> OLD.story_id
				OR (
					NEW.source_node_id IS NOT NULL
					AND COALESCE((SELECT story_id FROM nodes WHERE id = NEW.source_node_id), '') <> NEW.story_id
				)
			BEGIN
				SELECT RAISE(ABORT, '舞台背景资产不可跨故事修改或引用其他故事楼层');
			END`,
		],
	},
	{
		version: 97,
		description:
			"应用层创世工坊会话与草稿持久化表（worldsmith_sessions STRICT 表）",
		statements: [
			`CREATE TABLE IF NOT EXISTS worldsmith_sessions (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL DEFAULT '未命名构思',
				status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'interrupted', 'error')),
				model_alias TEXT,
				thinking TEXT NOT NULL DEFAULT 'low' CHECK (thinking IN ('off', 'low', 'medium', 'high')),
				draft_json TEXT NOT NULL,
				messages_json TEXT NOT NULL DEFAULT '[]',
				finalized_story_id TEXT REFERENCES stories(id) ON DELETE SET NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX IF NOT EXISTS worldsmith_sessions_updated_idx ON worldsmith_sessions(updated_at DESC)",
		],
	},
	{
		version: 98,
		description: "全局写作预设库（writing_presets STRICT 表）",
		statements: [
			`CREATE TABLE IF NOT EXISTS writing_presets (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL CHECK (length(trim(name)) > 0),
				raw_json TEXT NOT NULL CHECK (length(trim(raw_json)) > 0),
				is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			) STRICT`,
			"CREATE INDEX IF NOT EXISTS idx_writing_presets_default_updated ON writing_presets(is_default DESC, updated_at DESC, name ASC)",
			"CREATE UNIQUE INDEX IF NOT EXISTS idx_writing_presets_single_default ON writing_presets(is_default) WHERE is_default = 1",
		],
	},
	{
		version: 99,
		description:
			"统一模型用量事件台账（llm_usage_events STRICT 表，跨故事脱敏聚合唯一权威源）",
		statements: [
			`CREATE TABLE IF NOT EXISTS llm_usage_events (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				created_at TEXT NOT NULL,
				role TEXT NOT NULL CHECK (role IN ('writer', 'settler', 'planner', 'assistant', 'other')),
				source TEXT NOT NULL CHECK (length(trim(source)) > 0),
				mode TEXT CHECK (mode IS NULL OR mode IN ('fast', 'plan', 'deep')),
				model TEXT NOT NULL CHECK (length(trim(model)) > 0),
				channel TEXT,
				calls INTEGER NOT NULL DEFAULT 1 CHECK (calls >= 0),
				prompt_tokens INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
				completion_tokens INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
				total_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
				cached_tokens INTEGER CHECK (cached_tokens IS NULL OR cached_tokens >= 0),
				first_token_ms INTEGER CHECK (first_token_ms IS NULL OR first_token_ms >= 0),
				duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
				estimated INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)),
				source_ref TEXT,
				background_job_id INTEGER
			) STRICT`,
			"CREATE INDEX IF NOT EXISTS llm_usage_events_created_at_idx ON llm_usage_events(created_at)",
			"CREATE UNIQUE INDEX IF NOT EXISTS llm_usage_events_source_ref_idx ON llm_usage_events(source_ref) WHERE source_ref IS NOT NULL",
			"CREATE INDEX IF NOT EXISTS llm_usage_events_bg_job_idx ON llm_usage_events(background_job_id) WHERE background_job_id IS NOT NULL",
		],
	},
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
];
