import type Database from "better-sqlite3";
import { assertNonEmptyString } from "./shared.js";

/** 记事页的一个版本：整页快照，挂在产生它的楼层上（v5 §3.1、§3.6）。 */
export interface NotebookVersion {
	readonly id: number;
	readonly storyId: string;
	readonly entityId: string;
	/** 初版建在当前路径的末端；null 表示对所有分支都可见。 */
	readonly nodeId: string | null;
	readonly base: string;
	readonly now: string;
	readonly past: readonly NotebookPastEntry[];
	readonly locked: readonly NotebookSection[];
	readonly source: "init" | "compile" | "player" | "rollback";
	readonly note: string | null;
	readonly createdAt: string;
}

export const NOTEBOOK_SECTIONS = ["base", "now", "past"] as const;
export type NotebookSection = (typeof NOTEBOOK_SECTIONS)[number];

/** 「经历」里的一条：压缩后的事件，带楼层锚点。 */
export interface NotebookPastEntry {
	readonly text: string;
	readonly fromFloor: number | null;
	readonly toFloor: number | null;
	/** 产生它的场末楼层；同一场重编译时按它替换，不重复追加。 */
	readonly nodeId: string | null;
}

export type NewNotebookVersion = Omit<NotebookVersion, "id" | "createdAt"> & {
	readonly createdAt?: string;
};

interface NotebookVersionRow {
	readonly id: number;
	readonly story_id: string;
	readonly entity_id: string;
	readonly node_id: string | null;
	readonly base: string;
	readonly now: string;
	readonly past: string;
	readonly locked: string;
	readonly source: NotebookVersion["source"];
	readonly note: string | null;
	readonly created_at: string;
}

function rowToNotebookVersion(row: NotebookVersionRow): NotebookVersion {
	return {
		id: row.id,
		storyId: row.story_id,
		entityId: row.entity_id,
		nodeId: row.node_id,
		base: row.base,
		now: row.now,
		past: JSON.parse(row.past) as NotebookPastEntry[],
		locked: JSON.parse(row.locked) as NotebookSection[],
		source: row.source,
		note: row.note,
		createdAt: row.created_at,
	};
}

export function appendNotebookVersion(
	db: Database.Database,
	input: NewNotebookVersion,
): NotebookVersion {
	assertNonEmptyString(input.storyId, "故事 id");
	assertNonEmptyString(input.entityId, "实体 id");
	const createdAt = input.createdAt ?? new Date().toISOString();
	const result = db
		.prepare(
			`INSERT INTO notebook_versions
				(story_id, entity_id, node_id, base, now, past, locked, source, note, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			input.storyId,
			input.entityId,
			input.nodeId,
			input.base,
			input.now,
			JSON.stringify(input.past),
			JSON.stringify(input.locked),
			input.source,
			input.note,
			createdAt,
		);
	const row = db
		.prepare("SELECT * FROM notebook_versions WHERE id = ?")
		.get(Number(result.lastInsertRowid)) as NotebookVersionRow;
	return rowToNotebookVersion(row);
}

export function listNotebookVersions(
	db: Database.Database,
	storyId: string,
	entityId?: string,
): NotebookVersion[] {
	assertNonEmptyString(storyId, "故事 id");
	const rows = (
		entityId === undefined
			? thisDbQuery(db, storyId)
			: db
					.prepare(
						"SELECT * FROM notebook_versions WHERE story_id = ? AND entity_id = ? ORDER BY id",
					)
					.all(storyId, entityId)
	) as NotebookVersionRow[];
	return rows.map(rowToNotebookVersion);
}

function thisDbQuery(db: Database.Database, storyId: string): unknown[] {
	return db
		.prepare("SELECT * FROM notebook_versions WHERE story_id = ? ORDER BY id")
		.all(storyId);
}

export interface EntitySummaryCacheEntry {
	readonly storyId: string;
	readonly nodeId: string;
	readonly entityId: string;
	readonly selfReality: string;
	readonly publicReputation: string;
	readonly mergedSummary: string;
	readonly sourceArchiveCount: number;
	readonly updatedAt: string;
}

export interface SaveEntitySummaryCacheInput {
	readonly storyId: string;
	readonly nodeId: string;
	readonly entityId: string;
	readonly selfReality: string;
	readonly publicReputation: string;
	readonly mergedSummary: string;
	readonly sourceArchiveCount: number;
	readonly updatedAt?: string;
}

interface EntitySummaryCacheRow {
	readonly story_id: string;
	readonly node_id: string;
	readonly entity_id: string;
	readonly self_reality: string;
	readonly public_reputation: string;
	readonly merged_summary: string;
	readonly source_archive_count: number;
	readonly updated_at: string;
}

export function saveEntitySummaryCache(
	db: Database.Database,
	input: SaveEntitySummaryCacheInput,
): EntitySummaryCacheEntry {
	assertNonEmptyString(input.storyId, "故事 id");
	assertNonEmptyString(input.nodeId, "楼层 id");
	assertNonEmptyString(input.entityId, "实体 id");
	const updatedAt = input.updatedAt ?? new Date().toISOString();
	db.prepare(
		`INSERT INTO entity_summary_cache
			(story_id, node_id, entity_id, self_reality, public_reputation, merged_summary, source_archive_count, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (story_id, node_id, entity_id) DO UPDATE SET
			self_reality = excluded.self_reality,
			public_reputation = excluded.public_reputation,
			merged_summary = excluded.merged_summary,
			source_archive_count = excluded.source_archive_count,
			updated_at = excluded.updated_at`,
	).run(
		input.storyId,
		input.nodeId,
		input.entityId,
		input.selfReality,
		input.publicReputation,
		input.mergedSummary,
		input.sourceArchiveCount,
		updatedAt,
	);
	return {
		storyId: input.storyId,
		nodeId: input.nodeId,
		entityId: input.entityId,
		selfReality: input.selfReality,
		publicReputation: input.publicReputation,
		mergedSummary: input.mergedSummary,
		sourceArchiveCount: input.sourceArchiveCount,
		updatedAt,
	};
}

export function listEntitySummaryCache(
	db: Database.Database,
	storyId: string,
	nodeId?: string,
): EntitySummaryCacheEntry[] {
	assertNonEmptyString(storyId, "故事 id");
	const rows =
		nodeId === undefined
			? db
					.prepare<[string], EntitySummaryCacheRow>(
						"SELECT * FROM entity_summary_cache WHERE story_id = ? ORDER BY updated_at DESC",
					)
					.all(storyId)
			: db
					.prepare<[string, string], EntitySummaryCacheRow>(
						"SELECT * FROM entity_summary_cache WHERE story_id = ? AND node_id = ? ORDER BY entity_id ASC",
					)
					.all(storyId, nodeId);
	return rows.map((row) => ({
		storyId: row.story_id,
		nodeId: row.node_id,
		entityId: row.entity_id,
		selfReality: row.self_reality,
		publicReputation: row.public_reputation,
		mergedSummary: row.merged_summary,
		sourceArchiveCount: row.source_archive_count,
		updatedAt: row.updated_at,
	}));
}
