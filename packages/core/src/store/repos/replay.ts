import { randomUUID } from "node:crypto";
import {
	type CommitReplayRunInput,
	type CreateReplayRunInput,
	type FailReplayRunInput,
	type ReplayMode,
	type ReplayRunStatus,
	type ReplayRunSummary,
	type ReplayStaleBranch,
	type ReplayUowPort,
	isReplayMode,
	isReplayRunStatus,
} from "../../domain/replay.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface ReplayRunRow {
	readonly id: string;
	readonly story_id: string;
	readonly mode: string;
	readonly status: string;
	readonly branch_path_hash: string;
	readonly start_node_id: string;
	readonly end_node_id: string;
	readonly replay_generation: number;
	readonly failed_node_id: string | null;
	readonly error: string | null;
	readonly created_at: string;
	readonly committed_at: string | null;
}

interface ReplayStaleBranchRow {
	readonly story_id: string;
	readonly branch_head_id: string;
	readonly start_node_id: string;
	readonly replay_run_id: string;
	readonly reason: string;
	readonly marked_at: string;
}

function rowToReplayRun(row: ReplayRunRow): ReplayRunSummary {
	if (!isReplayMode(row.mode)) {
		throw new Error(`重放记录 ${row.id} 的 mode 不合法：${row.mode}`);
	}
	if (!isReplayRunStatus(row.status)) {
		throw new Error(`重放记录 ${row.id} 的 status 不合法：${row.status}`);
	}
	return {
		id: row.id,
		storyId: row.story_id,
		mode: row.mode,
		status: row.status,
		branchPathHash: row.branch_path_hash,
		startNodeId: row.start_node_id,
		endNodeId: row.end_node_id,
		replayGeneration: row.replay_generation,
		failedNodeId: row.failed_node_id,
		error: row.error,
		createdAt: row.created_at,
		committedAt: row.committed_at,
	};
}

function rowToStaleBranch(row: ReplayStaleBranchRow): ReplayStaleBranch {
	return {
		storyId: row.story_id,
		branchHeadId: row.branch_head_id,
		startNodeId: row.start_node_id,
		replayRunId: row.replay_run_id,
		reason: row.reason,
		markedAt: row.marked_at,
	};
}

/** 后台重放代次、重放记录与过期分支仓储（L1 仅依赖 L0）。 */
export class ReplayRepo extends StoreRepo implements ReplayUowPort {
	allocateNextGeneration(storyId: string): number {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const row = this.db
			.prepare(
				`SELECT MAX(gen) AS max_gen FROM (
					SELECT COALESCE(MAX(replay_generation), 0) AS gen FROM replay_runs WHERE story_id = ?
					UNION ALL
					SELECT COALESCE(MAX(replay_generation), 0) AS gen FROM state_diffs WHERE story_id = ?
					UNION ALL
					SELECT COALESCE(MAX(replay_generation), 0) AS gen FROM memory_events WHERE story_id = ?
				)`,
			)
			.get(storyId, storyId, storyId) as { readonly max_gen: number };
		return row.max_gen + 1;
	}

	createReplayRun(input: CreateReplayRunInput): ReplayRunSummary {
		assertNonEmptyString(input.storyId, "重放记录的 storyId");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		if (!isReplayMode(input.mode)) {
			throw new Error(`重放记录的 mode 不合法：${String(input.mode)}`);
		}
		const status: ReplayRunStatus = input.status ?? "staging";
		if (!isReplayRunStatus(status)) {
			throw new Error(`重放记录的 status 不合法：${String(status)}`);
		}
		assertNonEmptyString(input.branchPathHash, "重放记录的 branchPathHash");
		assertNonEmptyString(input.startNodeId, "重放记录的 startNodeId");
		assertNonEmptyString(input.endNodeId, "重放记录的 endNodeId");
		if (
			!Number.isInteger(input.replayGeneration) ||
			input.replayGeneration < 0
		) {
			throw new Error(
				`重放记录的 replayGeneration 必须是非负整数：${String(input.replayGeneration)}`,
			);
		}
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "重放记录 id");
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "重放记录的创建时间");
		const committedAt = input.committedAt ?? null;
		const failedNodeId = input.failedNodeId ?? null;
		const error = input.error ?? null;
		this.db
			.prepare(
				`INSERT INTO replay_runs
					(id, story_id, mode, status, branch_path_hash, start_node_id, end_node_id, replay_generation, failed_node_id, error, created_at, committed_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				input.storyId,
				input.mode,
				status,
				input.branchPathHash,
				input.startNodeId,
				input.endNodeId,
				input.replayGeneration,
				failedNodeId,
				error,
				createdAt,
				committedAt,
			);
		const created = this.getReplayRun(id);
		if (created === null) {
			throw new Error(`重放记录 ${id} 写入后读取失败`);
		}
		return created;
	}

	getReplayRun(id: string): ReplayRunSummary | null {
		assertNonEmptyString(id, "重放记录 id");
		const row = this.db
			.prepare("SELECT * FROM replay_runs WHERE id = ?")
			.get(id) as ReplayRunRow | undefined;
		return row === undefined ? null : rowToReplayRun(row);
	}

	listReplayRuns(storyId: string, limit = 20): ReplayRunSummary[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
			throw new Error("重放记录条数必须是 1 到 200 之间的整数");
		}
		const rows = this.db
			.prepare(
				`SELECT * FROM replay_runs
				WHERE story_id = ?
				ORDER BY created_at DESC, rowid DESC
				LIMIT ?`,
			)
			.all(storyId, limit) as ReplayRunRow[];
		return rows.map(rowToReplayRun);
	}

	getActiveStagingReplay(storyId: string): ReplayRunSummary | null {
		assertNonEmptyString(storyId, "故事 id");
		const row = this.db
			.prepare(
				`SELECT * FROM replay_runs
				WHERE story_id = ? AND status = 'staging'
				ORDER BY created_at DESC, rowid DESC
				LIMIT 1`,
			)
			.get(storyId) as ReplayRunRow | undefined;
		return row === undefined ? null : rowToReplayRun(row);
	}

	getLatestUnresolvedFailedReplay(storyId: string): ReplayRunSummary | null {
		assertNonEmptyString(storyId, "故事 id");
		const latestFailedRow = this.db
			.prepare(
				`SELECT * FROM replay_runs
				WHERE story_id = ? AND mode = 'llm' AND status = 'failed'
				ORDER BY replay_generation DESC, rowid DESC
				LIMIT 1`,
			)
			.get(storyId) as ReplayRunRow | undefined;
		if (latestFailedRow === undefined) return null;
		const failed = rowToReplayRun(latestFailedRow);
		const resolved =
			failed.failedNodeId === null
				? this.db
						.prepare(
							`SELECT 1 AS found FROM replay_runs
							WHERE story_id = ? AND mode = 'llm' AND status = 'committed'
								AND replay_generation > ?
							LIMIT 1`,
						)
						.get(storyId, failed.replayGeneration)
				: this.db
						.prepare(
							`SELECT 1 AS found FROM replay_runs r
							JOIN replay_run_nodes rn ON rn.replay_run_id = r.id
							WHERE r.story_id = ? AND r.mode = 'llm' AND r.status = 'committed'
								AND r.replay_generation > ?
								AND rn.node_id = ?
							LIMIT 1`,
						)
						.get(storyId, failed.replayGeneration, failed.failedNodeId);
		return resolved !== undefined ? null : failed;
	}

	listCommittedReplayedNodes(storyId: string): Map<string, string> {
		assertNonEmptyString(storyId, "故事 id");
		const rows = this.db
			.prepare(
				`SELECT rn.node_id AS node_id, MAX(r.committed_at) AS committed_at
				FROM replay_run_nodes rn
				JOIN replay_runs r ON r.id = rn.replay_run_id
				WHERE r.story_id = ? AND r.mode = 'llm' AND r.status = 'committed'
					AND r.committed_at IS NOT NULL
				GROUP BY rn.node_id`,
			)
			.all(storyId) as {
			readonly node_id: string;
			readonly committed_at: string;
		}[];
		return new Map(rows.map((row) => [row.node_id, row.committed_at] as const));
	}

	commitReplayRun(input: CommitReplayRunInput): ReplayRunSummary {
		const existing = this.getReplayRun(input.runId);
		if (existing === null) {
			throw new Error(`重放记录不存在：${input.runId}`);
		}
		if (existing.status !== "staging") {
			throw new Error(
				`重放记录 ${input.runId} 状态为 ${existing.status}，只有 staging 可以提交`,
			);
		}
		const committedAt = input.committedAt ?? new Date().toISOString();
		assertNonEmptyString(committedAt, "重放提交时间");
		const insertRunNode = this.db.prepare(
			`INSERT INTO replay_run_nodes (replay_run_id, node_id, diffs_replayed, events_replayed)
			VALUES (?, ?, ?, ?)
			ON CONFLICT (replay_run_id, node_id) DO UPDATE SET
				diffs_replayed = excluded.diffs_replayed,
				events_replayed = excluded.events_replayed`,
		);
		const upsertStale = this.db.prepare(
			`INSERT INTO replay_stale_branches
				(story_id, branch_head_id, start_node_id, replay_run_id, reason, marked_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (story_id, branch_head_id) DO UPDATE SET
				start_node_id = excluded.start_node_id,
				replay_run_id = excluded.replay_run_id,
				reason = excluded.reason,
				marked_at = excluded.marked_at`,
		);
		return this.db.transaction((): ReplayRunSummary => {
			for (const node of input.nodes) {
				insertRunNode.run(
					input.runId,
					node.nodeId,
					node.diffsReplayed ? 1 : 0,
					node.eventsReplayed ? 1 : 0,
				);
			}
			this.db
				.prepare(
					`UPDATE replay_runs
					SET status = 'committed', committed_at = ?, failed_node_id = NULL, error = NULL
					WHERE id = ?`,
				)
				.run(committedAt, input.runId);
			if (existing.mode === "llm" && input.nodes.length > 0) {
				const resolveFloorFailure = this.db.prepare(
					`UPDATE background_jobs
					SET status = 'done', last_error = NULL, finished_at = ?
					WHERE story_id = ? AND node_id = ?
						AND (
							(status = 'failed' AND COALESCE(finished_at, started_at, created_at) <= ?)
							OR (status = 'pending' AND kind IN ('settle', 'events', 'scene_log') AND created_at <= ?)
						)`,
				);
				for (const node of input.nodes) {
					resolveFloorFailure.run(
						committedAt,
						existing.storyId,
						node.nodeId,
						committedAt,
						committedAt,
					);
				}
			}
			if (
				input.clearStaleBranchHeadIds !== undefined &&
				input.clearStaleBranchHeadIds.length > 0
			) {
				this.clearReplayStaleBranches(
					existing.storyId,
					input.clearStaleBranchHeadIds,
				);
			}
			for (const branch of input.staleBranches ?? []) {
				upsertStale.run(
					existing.storyId,
					branch.branchHeadId,
					branch.startNodeId,
					input.runId,
					branch.reason,
					committedAt,
				);
			}
			const updated = this.getReplayRun(input.runId);
			if (updated === null) {
				throw new Error(`重放记录 ${input.runId} 提交后读取失败`);
			}
			return updated;
		})();
	}

	failReplayRun(input: FailReplayRunInput): ReplayRunSummary {
		const existing = this.getReplayRun(input.runId);
		if (existing === null) {
			throw new Error(`重放记录不存在：${input.runId}`);
		}
		assertNonEmptyString(input.error, "重放失败原因");
		this.db
			.prepare(
				`UPDATE replay_runs
				SET status = 'failed', failed_node_id = ?, error = ?
				WHERE id = ?`,
			)
			.run(input.failedNodeId, input.error, input.runId);
		const updated = this.getReplayRun(input.runId);
		if (updated === null) {
			throw new Error(`重放记录 ${input.runId} 标记失败后读取失败`);
		}
		return updated;
	}

	markInterruptedReplayRuns(storyId?: string): number {
		if (storyId !== undefined) assertNonEmptyString(storyId, "故事 id");
		const result = this.db
			.prepare(
				`UPDATE replay_runs
				SET status = 'failed', error = COALESCE(error, '重放过程中服务中断，请重新发起重放')
				WHERE status = 'staging' AND (@storyId IS NULL OR story_id = @storyId)`,
			)
			.run({ storyId: storyId ?? null });
		return result.changes;
	}

	listReplayStaleBranches(storyId: string): ReplayStaleBranch[] {
		assertNonEmptyString(storyId, "故事 id");
		const rows = this.db
			.prepare(
				`SELECT * FROM replay_stale_branches
				WHERE story_id = ?
				ORDER BY marked_at DESC, branch_head_id ASC`,
			)
			.all(storyId) as ReplayStaleBranchRow[];
		return rows.map(rowToStaleBranch);
	}

	clearReplayStaleBranches(
		storyId: string,
		branchHeadIds: readonly string[],
	): number {
		assertNonEmptyString(storyId, "故事 id");
		if (branchHeadIds.length === 0) return 0;
		const remove = this.db.prepare(
			"DELETE FROM replay_stale_branches WHERE story_id = ? AND branch_head_id = ?",
		);
		let changes = 0;
		this.db.transaction(() => {
			for (const headId of branchHeadIds) {
				changes += remove.run(storyId, headId).changes;
			}
		})();
		return changes;
	}

	findSiblingLeafBranches(
		startNodeId: string,
		currentPathIds: ReadonlySet<string>,
	): string[] {
		assertNonEmptyString(startNodeId, "起始楼层 id");
		const rows = this.db
			.prepare(
				`WITH RECURSIVE subtree(id) AS (
					SELECT id FROM nodes WHERE parent_id = ?
					UNION ALL
					SELECT n.id FROM nodes n JOIN subtree s ON n.parent_id = s.id
				)
				SELECT s.id AS id
				FROM subtree s
				WHERE NOT EXISTS (SELECT 1 FROM nodes c WHERE c.parent_id = s.id)
				ORDER BY s.id ASC`,
			)
			.all(startNodeId) as { readonly id: string }[];
		return rows.map((row) => row.id).filter((id) => !currentPathIds.has(id));
	}
}
