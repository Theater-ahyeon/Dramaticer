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
];
