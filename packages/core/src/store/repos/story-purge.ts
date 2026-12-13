import { existsSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type Database from "better-sqlite3";
import { CasConflictError, type HeadCasGuard } from "../../domain/cas.js";
import { ReplayConflictError } from "../../domain/replay.js";
import { mediaBlobFilePath } from "../media-blobs.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString } from "./shared.js";
import { StoryNotFoundError } from "./story-archive.js";

export interface PurgeStoryOptions {
	readonly imagesMediaDir?: string;
	readonly mediaDir?: string;
}

export interface PurgeStoryResult {
	readonly storyId: string;
	readonly purgedNodes: number;
	readonly removedMediaFiles: number;
	readonly garbageCollectedBlobs: number;
}

export interface RetractNodeBranchResult {
	readonly storyId: string;
	readonly retractedNodeId: string;
	readonly headNodeId: string | null;
	readonly headRevision: number;
	readonly editRevision: number;
}

type StoryMediaFileRow = { readonly file_name: string };
type UnreferencedBlobRow = { readonly id: string; readonly sha256: string };

interface StoryHeadRow {
	readonly id: string;
	readonly head_node_id: string | null;
	readonly head_revision: number;
	readonly edit_revision: number;
	readonly archived_at: string | null;
}

const EXPLICITLY_ORDERED_STORY_TABLES: ReadonlySet<string> = new Set(
	"stories,nodes,story_purge_guard,sync_oplog,ledger_change_cards,chunks,chunk_vector_meta,chunk_vectors,chunks_fts,chunks_fts_bigram,node_text".split(
		",",
	),
);

const UNREFERENCED_BLOB_PREDICATE = `id NOT IN (SELECT media_id FROM node_attachments WHERE media_id IS NOT NULL)
	AND id NOT IN (SELECT source_blob_id FROM character_profiles WHERE source_blob_id IS NOT NULL)
	AND id NOT IN (SELECT avatar_media_id FROM character_profiles WHERE avatar_media_id IS NOT NULL)
	AND id NOT IN (SELECT avatar_media_id FROM personas WHERE avatar_media_id IS NOT NULL)`;

const quoteIdent = (ident: string): string =>
	`"${ident.replaceAll('"', '""')}"`;

function collectExistingTables(db: Database.Database): ReadonlySet<string> {
	const rows = db
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
		.all() as { readonly name: string }[];
	return new Set(rows.map((row) => row.name));
}

function collectStoryScopedTables(
	db: Database.Database,
	tables: ReadonlySet<string>,
): string[] {
	const result: string[] = [];
	for (const table of tables) {
		if (
			table.startsWith("sqlite_") ||
			EXPLICITLY_ORDERED_STORY_TABLES.has(table)
		) {
			continue;
		}
		const cols = db
			.prepare(`PRAGMA table_info(${quoteIdent(table)})`)
			.all() as { readonly name: string }[];
		if (cols.some((col) => col.name === "story_id")) result.push(table);
	}
	return result;
}

function isInsideRoot(rootDir: string, target: string): boolean {
	const rel = relative(resolve(rootDir), resolve(target));
	return (
		rel !== "" &&
		!rel.startsWith("..") &&
		!isAbsolute(rel) &&
		!rel.includes(`..${sep}`)
	);
}

function cleanupStoryMediaFiles(
	imagesMediaDir: string | undefined,
	fileNames: readonly string[],
): number {
	if (!imagesMediaDir || imagesMediaDir.trim().length === 0) return 0;
	const root = resolve(imagesMediaDir);
	let removed = 0;
	const candidateDirs = new Set<string>();
	for (const fileName of fileNames) {
		const target = resolve(root, ...fileName.split("/"));
		if (!isInsideRoot(root, target)) continue;
		if (existsSync(target)) {
			rmSync(target, { force: true });
			removed += 1;
		}
		candidateDirs.add(dirname(target));
	}
	for (const dir of candidateDirs) {
		if (!isInsideRoot(root, dir)) continue;
		try {
			if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
		} catch {
			// 目录清理属尽最大努力的附属动作，不影响已提交事务
		}
	}
	return removed;
}

export function garbageCollectMediaBlobs(
	db: Database.Database,
	mediaDir?: string,
	candidateMediaIds?: readonly string[],
): number {
	const ids =
		candidateMediaIds === undefined ? null : [...new Set(candidateMediaIds)];
	if (ids !== null && ids.length === 0) return 0;
	const orphanRows = db.transaction((): readonly UnreferencedBlobRow[] => {
		const queryOrphans = (wherePrefix: string, params: readonly string[]) =>
			db
				.prepare(
					`SELECT id, sha256 FROM media_blobs WHERE ${wherePrefix}${UNREFERENCED_BLOB_PREDICATE}`,
				)
				.all(...params) as UnreferencedBlobRow[];
		const rows: UnreferencedBlobRow[] = [];
		if (ids === null) {
			rows.push(...queryOrphans("", []));
		} else {
			for (let i = 0; i < ids.length; i += 500) {
				const batch = ids.slice(i, i + 500);
				const ph = batch.map(() => "?").join(",");
				rows.push(...queryOrphans(`id IN (${ph}) AND `, batch));
			}
		}
		if (rows.length === 0) return rows;
		const deleteStmt = db.prepare("DELETE FROM media_blobs WHERE id = ?");
		for (const row of rows) deleteStmt.run(row.id);
		return rows;
	})();

	if (mediaDir && mediaDir.trim().length > 0) {
		for (const row of orphanRows) {
			rmSync(mediaBlobFilePath(mediaDir, row.sha256), { force: true });
		}
	}
	return orphanRows.length;
}

export class StoryPurgeRepo {
	constructor(
		private readonly db: Database.Database,
		private readonly deps: StoreRepoDeps,
		private readonly mediaDir?: string,
	) {}

	#assertNoActiveReplay(
		storyId: string,
		action: string,
		tables?: ReadonlySet<string>,
	): void {
		if (
			(tables === undefined || tables.has("replay_runs")) &&
			this.deps.cross.getActiveStagingReplay(storyId) !== null
		) {
			throw new ReplayConflictError(
				`当前故事正在进行后台重放，请先停止重放后再${action}`,
			);
		}
	}

	purgeStoryPermanently(
		storyId: string,
		options: PurgeStoryOptions = {},
	): PurgeStoryResult {
		assertNonEmptyString(storyId, "故事 id");
		const storyStmt = this.db.prepare("SELECT id FROM stories WHERE id = ?");
		if (storyStmt.get(storyId) === undefined)
			throw new StoryNotFoundError(storyId);
		this.#assertNoActiveReplay(
			storyId,
			"永久删除",
			collectExistingTables(this.db),
		);
		this.deps.onBeforeDestructiveOp?.("purge");

		const txResult = this.db
			.transaction(() => {
				if (storyStmt.get(storyId) === undefined) {
					throw new StoryNotFoundError(storyId);
				}
				const tables = collectExistingTables(this.db);
				this.#assertNoActiveReplay(storyId, "永久删除", tables);
				const mediaRows = tables.has("story_media")
					? (this.db
							.prepare("SELECT file_name FROM story_media WHERE story_id = ?")
							.all(storyId) as StoryMediaFileRow[])
					: [];
				const candSql =
					"SELECT DISTINCT media_id FROM node_attachments WHERE story_id = ? AND media_id IS NOT NULL";
				const candidateMediaIds = tables.has("node_attachments")
					? (
							this.db.prepare(candSql).all(storyId) as {
								readonly media_id: string;
							}[]
						).map((row) => row.media_id)
					: [];

				this.db.exec("PRAGMA defer_foreign_keys = ON");
				this.db
					.prepare(
						"INSERT OR IGNORE INTO story_purge_guard (story_id) VALUES (?)",
					)
					.run(storyId);
				this.db
					.prepare("UPDATE stories SET head_node_id = NULL WHERE id = ?")
					.run(storyId);
				const delWhere = (t: string, w: string, ...args: string[]): void => {
					if (tables.has(t))
						this.db.prepare(`DELETE FROM ${t} WHERE ${w}`).run(...args);
				};
				if (tables.has("worldsmith_sessions")) {
					this.db
						.prepare(
							"UPDATE worldsmith_sessions SET finalized_story_id = NULL WHERE finalized_story_id = ?",
						)
						.run(storyId);
				}
				if (tables.has("turn_runs")) {
					delWhere(
						"turn_run_events",
						"run_id IN (SELECT run_id FROM turn_runs WHERE story_id = ?)",
						storyId,
					);
				}
				if (tables.has("replay_runs")) {
					delWhere(
						"replay_run_nodes",
						"replay_run_id IN (SELECT id FROM replay_runs WHERE story_id = ?)",
						storyId,
					);
				}
				// 在删除 assistant_conversations 之前先清除 ledger_change_cards，防止 <= v45 增量库触发 ON DELETE SET NULL 不可变触发器
				delWhere("ledger_change_cards", "story_id = ?", storyId);
				if (tables.has("assistant_conversations")) {
					const convIn =
						"conversation_id IN (SELECT id FROM assistant_conversations WHERE story_id = ?)";
					for (const t of "assistant_events,assistant_compactions,assistant_messages".split(
						",",
					)) {
						delWhere(t, convIn, storyId);
					}
					delWhere(
						"assistant_actions",
						`story_id = ? OR ${convIn}`,
						storyId,
						storyId,
					);
				}
				for (const t of "chunk_vector_meta,chunk_vectors,chunks_fts,chunks_fts_bigram,chunks,node_text".split(
					",",
				)) {
					delWhere(t, "story_id = ?", storyId);
				}
				for (const table of collectStoryScopedTables(this.db, tables)) {
					this.db
						.prepare(`DELETE FROM ${quoteIdent(table)} WHERE story_id = ?`)
						.run(storyId);
				}
				if (tables.has("sync_oplog")) {
					const syncSql = `DELETE FROM sync_oplog
						WHERE (entity_table = 'stories' AND entity_id = ?)
							OR (json_valid(payload_json) AND (json_extract(payload_json, '$.story_id') = ? OR json_extract(payload_json, '$.storyId') = ?))
							OR ((entity_table = 'lore_library_links' OR entity_table = 'story_cast_members') AND substr(entity_id, 1, length(?) + 2) = ? || '::')`;
					this.db
						.prepare(syncSql)
						.run(storyId, storyId, storyId, storyId, storyId);
				}

				const nodeResult = this.db
					.prepare("DELETE FROM nodes WHERE story_id = ?")
					.run(storyId);
				this.db.prepare("DELETE FROM stories WHERE id = ?").run(storyId);
				this.db
					.prepare("DELETE FROM story_purge_guard WHERE story_id = ?")
					.run(storyId);

				return {
					purgedNodes: nodeResult.changes,
					mediaFiles: mediaRows.map((row) => row.file_name),
					candidateMediaIds,
				};
			})
			.immediate();

		const removedMediaFiles = cleanupStoryMediaFiles(
			options.imagesMediaDir,
			txResult.mediaFiles,
		);
		const garbageCollectedBlobs = garbageCollectMediaBlobs(
			this.db,
			options.mediaDir ?? this.mediaDir,
			txResult.candidateMediaIds,
		);
		return {
			storyId,
			purgedNodes: txResult.purgedNodes,
			removedMediaFiles,
			garbageCollectedBlobs,
		};
	}

	retractNodeBranch(
		storyId: string,
		nodeId: string,
		cas?: HeadCasGuard,
	): RetractNodeBranchResult {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(nodeId, "楼层节点 id");

		return this.db
			.transaction((): RetractNodeBranchResult => {
				const storyRow = this.db
					.prepare(
						"SELECT id, head_node_id, head_revision, edit_revision, archived_at FROM stories WHERE id = ?",
					)
					.get(storyId) as StoryHeadRow | undefined;
				if (storyRow === undefined || storyRow.archived_at !== null) {
					throw new StoryNotFoundError(storyId);
				}
				this.#assertNoActiveReplay(storyId, "撤回楼层");
				const throwCas = (): never => {
					throw new CasConflictError({
						code: "CAS_CONFLICT",
						storyId,
						expectedHeadId: cas?.expectedHeadId,
						actualHeadId: storyRow.head_node_id,
						expectedRevision: cas?.expectedRevision ?? storyRow.head_revision,
						actualRevision: storyRow.head_revision,
					});
				};
				if (cas !== undefined) {
					const headMismatch =
						cas.expectedHeadId !== undefined &&
						storyRow.head_node_id !== cas.expectedHeadId;
					const revMismatch =
						cas.expectedRevision !== undefined &&
						storyRow.head_revision !== cas.expectedRevision;
					if (headMismatch || revMismatch) throwCas();
				}

				const targetNode = this.deps.nodes.getNode(nodeId);
				if (targetNode === null || targetNode.storyId !== storyId) {
					throw new Error(`楼层节点不存在或不属于当前故事：${nodeId}`);
				}

				const retractedIds: string[] = [];
				let cursorId = storyRow.head_node_id;
				let reachedTarget = false;
				while (cursorId !== null) {
					retractedIds.push(cursorId);
					if (cursorId === nodeId) {
						reachedTarget = true;
						break;
					}
					const cursorNode = this.deps.nodes.getNode(cursorId);
					cursorId = cursorNode?.parentId ?? null;
				}
				if (!reachedTarget) {
					throw new Error("只能撤回当前主线路径上的楼层");
				}

				const nextHeadId = targetNode.parentId;
				const updateRes = this.db
					.prepare(
						`UPDATE stories
						SET head_node_id = ?, head_revision = head_revision + 1, edit_revision = edit_revision + 1
						WHERE id = ? AND head_revision = ?`,
					)
					.run(nextHeadId, storyId, storyRow.head_revision);
				if (updateRes.changes === 0) throwCas();

				const now = new Date().toISOString();
				const upsertFlags = this.db.prepare(
					`INSERT INTO node_flags (story_id, node_id, hidden_from_prompt, branch_archived, updated_at)
					VALUES (?, ?, 1, 1, ?)
					ON CONFLICT(story_id, node_id) DO UPDATE SET
						hidden_from_prompt = 1,
						branch_archived = 1,
						updated_at = excluded.updated_at`,
				);
				for (const id of retractedIds) {
					upsertFlags.run(storyId, id, now);
				}
				this.deps.cross.clearContextPacks(storyId);

				return {
					storyId,
					retractedNodeId: nodeId,
					headNodeId: nextHeadId,
					headRevision: storyRow.head_revision + 1,
					editRevision: storyRow.edit_revision + 1,
				};
			})
			.immediate();
	}
}
