import type Database from "better-sqlite3";
import {
	type PlayerEdit,
	assertLedgerPath,
	collectLockedStatePaths,
	findLockingPrefix,
} from "../../domain/edits.js";
import {
	LEDGER_NUMERIC_BOUNDS_KV_KEY,
	type LedgerNumericBoundsMap,
	parseLedgerNumericBounds,
} from "../../domain/ledger-bounds.js";
import { assertLedgerConfidence } from "../../domain/ledger.js";
import type {
	LedgerDiffsPort,
	NodesPort,
	PlayerEditsPort,
} from "../../domain/ports.js";
import { normalizeTextAnchor } from "../../domain/quote.js";
import { type JsonObject, isJsonObject } from "../../json.js";
import { applyStateDiffsTo } from "../../state.js";
import type {
	NewStateDiff,
	StateDiff,
	StateDiffOp,
	StateSnapshot,
	StoryTime,
	TextAnchorSpan,
} from "../../timeline.js";
import { serializeJsonValue } from "../json-value.js";
import {
	assertNonEmptyString,
	hasCommittedReplayForStory,
	normaliseStoryTime,
} from "../repos/shared.js";

interface StateDiffRow {
	readonly id: number;
	readonly story_id: string;
	readonly node_id: string;
	readonly ordinal: number;
	readonly path: string;
	readonly op: string;
	readonly value: string | null;
	readonly reason: string | null;
	readonly source: string;
	readonly story_time_start: string | null;
	readonly story_time_end: string | null;
	readonly confidence: number | null;
	readonly created_at: string;
	readonly replay_generation?: number;
	readonly anchor_start?: number | null;
	readonly anchor_end?: number | null;
}

interface StateSnapshotRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly state: string;
	readonly computed_at: string;
}

interface NormalisedStateDiff {
	readonly storyId: string;
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	readonly valueJson: string | null;
	readonly reason: string | null;
	readonly source: string;
	readonly storyTime: StoryTime | null;
	readonly confidence: number | null;
	readonly explicitGeneration: number | undefined;
	readonly anchor: TextAnchorSpan;
}

function effectiveDiffGenSql(nodeIdExpr: string): string {
	return `MAX(
		COALESCE((
			SELECT MAX(sd2.replay_generation)
			FROM state_diffs sd2
			JOIN replay_runs r
				ON r.story_id = sd2.story_id
				AND r.replay_generation = sd2.replay_generation
				AND r.status = 'committed'
			WHERE sd2.node_id = ${nodeIdExpr}
				AND sd2.replay_generation > 0
		), 0),
		COALESCE((
			SELECT MAX(r.replay_generation)
			FROM replay_run_nodes rn
			JOIN replay_runs r ON r.id = rn.replay_run_id
			WHERE rn.node_id = ${nodeIdExpr}
				AND rn.diffs_replayed = 1
				AND r.status = 'committed'
				AND r.replay_generation > 0
		), 0)
	)`;
}

function rowToStateDiff(row: StateDiffRow): StateDiff {
	const path: unknown = JSON.parse(row.path);
	assertLedgerPath(path, `状态 diff ${row.id} 的 path`);
	const generation = row.replay_generation ?? 0;
	const anchor =
		typeof row.anchor_start === "number" && typeof row.anchor_end === "number"
			? { start: row.anchor_start, end: row.anchor_end }
			: undefined;
	return {
		id: row.id,
		storyId: row.story_id,
		nodeId: row.node_id,
		ordinal: row.ordinal,
		path,
		op: row.op as StateDiffOp,
		value: row.value === null ? null : JSON.parse(row.value),
		reason: row.reason,
		source: row.source,
		storyTime:
			row.story_time_start === null && row.story_time_end === null
				? null
				: { start: row.story_time_start, end: row.story_time_end },
		confidence: row.confidence,
		createdAt: row.created_at,
		...(generation > 0 ? { replayGeneration: generation } : {}),
		...(anchor !== undefined ? { anchor } : {}),
	};
}

function rowToStateSnapshot(row: StateSnapshotRow): StateSnapshot {
	const parsed: unknown = JSON.parse(row.state);
	if (!isJsonObject(parsed)) {
		throw new Error(`楼层 ${row.node_id} 的状态快照不是 JSON 对象`);
	}
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		state: parsed,
		computedAt: row.computed_at,
	};
}

/** `state_diffs` 与惰性缓存 `state_snapshots` 的规范 SQLite 窄端口实现（零 L2/L3 反向依赖）。 */
export class SqliteLedgerDiffsPort implements LedgerDiffsPort {
	readonly #db: Database.Database;
	readonly #nodes: NodesPort;
	readonly #playerEdits: PlayerEditsPort;

	constructor(
		db: Database.Database,
		nodes: NodesPort,
		playerEdits: PlayerEditsPort,
	) {
		this.#db = db;
		this.#nodes = nodes;
		this.#playerEdits = playerEdits;
	}

	appendStateDiff(input: NewStateDiff): StateDiff {
		const [stored] = this.appendStateDiffs([input]);
		if (!stored) {
			throw new Error("状态 diff 写入失败");
		}
		return stored;
	}

	appendStateDiffs(rawInputs: readonly NewStateDiff[]): StateDiff[] {
		if (!Array.isArray(rawInputs)) {
			throw new Error("状态 diff 必须是数组");
		}
		const inputs = this.#dropLockedStateDiffs(rawInputs);
		if (inputs.length === 0) {
			return [];
		}
		const normalised = inputs.map((input, index) =>
			this.#normaliseStateDiff(input, index),
		);
		const createdAt = new Date().toISOString();
		const insert = this.#db.prepare(
			`INSERT INTO state_diffs (story_id, node_id, ordinal, path, op, value, reason, source, story_time_start, story_time_end, confidence, created_at, replay_generation, anchor_start, anchor_end)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const nextOrdinal = this.#db.prepare(
			"SELECT COALESCE(MAX(ordinal), -1) + 1 AS next_ordinal FROM state_diffs WHERE node_id = ?",
		);
		const readEffectiveGen = this.#db.prepare(
			`SELECT ${effectiveDiffGenSql("@nodeId")} AS gen`,
		);
		const run = this.#db.transaction(
			(diffs: readonly NormalisedStateDiff[]): StateDiff[] => {
				const ordinals = new Map<string, number>();
				const effectiveGens = new Map<string, number>();
				const storyHasReplay = new Map<string, boolean>();
				const invalidateNodes = new Set<string>();
				const stored: StateDiff[] = [];
				for (const diff of diffs) {
					let ordinal = ordinals.get(diff.nodeId);
					if (ordinal === undefined) {
						const row = nextOrdinal.get(diff.nodeId) as {
							next_ordinal: number;
						};
						ordinal = row.next_ordinal;
					}
					let generation = diff.explicitGeneration;
					if (generation === undefined) {
						generation = effectiveGens.get(diff.nodeId);
						if (generation === undefined) {
							let hasReplay = storyHasReplay.get(diff.storyId);
							if (hasReplay === undefined) {
								hasReplay = this.hasCommittedReplay(diff.storyId);
								storyHasReplay.set(diff.storyId, hasReplay);
							}
							if (!hasReplay) {
								generation = 0;
							} else {
								const row = readEffectiveGen.get({ nodeId: diff.nodeId }) as {
									readonly gen: number;
								};
								generation = row.gen;
							}
							effectiveGens.set(diff.nodeId, generation);
						}
						invalidateNodes.add(diff.nodeId);
					} else if (generation === 0) {
						invalidateNodes.add(diff.nodeId);
					}
					const info = insert.run(
						diff.storyId,
						diff.nodeId,
						ordinal,
						JSON.stringify(diff.path),
						diff.op,
						diff.valueJson,
						diff.reason,
						diff.source,
						diff.storyTime?.start ?? null,
						diff.storyTime?.end ?? null,
						diff.confidence,
						createdAt,
						generation,
						diff.anchor?.start ?? null,
						diff.anchor?.end ?? null,
					);
					ordinals.set(diff.nodeId, ordinal + 1);
					stored.push({
						id: Number(info.lastInsertRowid),
						storyId: diff.storyId,
						nodeId: diff.nodeId,
						ordinal,
						path: diff.path,
						op: diff.op,
						value: diff.valueJson === null ? null : JSON.parse(diff.valueJson),
						reason: diff.reason,
						source: diff.source,
						storyTime: diff.storyTime,
						confidence: diff.confidence,
						createdAt,
						...(generation > 0 ? { replayGeneration: generation } : {}),
						...(diff.anchor !== null ? { anchor: diff.anchor } : {}),
					});
				}
				if (invalidateNodes.size > 0) {
					this.invalidateStateSnapshots([...invalidateNodes]);
				}
				return stored;
			},
		);
		return run(normalised);
	}

	/** O(1) 检查故事是否曾提交过重放；为 false 时全部查询直走 replay_generation = 0。 */
	hasCommittedReplay(storyId: string): boolean {
		assertNonEmptyString(storyId, "故事 id");
		return hasCommittedReplayForStory(this.#db, storyId);
	}

	getStateDiffs(nodeId: string): StateDiff[] {
		const node = this.#nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (!this.hasCommittedReplay(node.storyId)) {
			const rows = this.#db
				.prepare(
					`SELECT * FROM state_diffs
					WHERE node_id = ? AND replay_generation = 0
					ORDER BY ordinal ASC`,
				)
				.all(nodeId) as StateDiffRow[];
			return rows.map(rowToStateDiff);
		}
		const rows = this.#db
			.prepare(
				`SELECT * FROM state_diffs
				WHERE node_id = ?
					AND replay_generation = ${effectiveDiffGenSql("state_diffs.node_id")}
				ORDER BY ordinal ASC`,
			)
			.all(nodeId) as StateDiffRow[];
		return rows.map(rowToStateDiff);
	}

	/** 按节点集合批量读取生效状态 diff（单次 IN 查询 + 无重放故事 O(1) 短路）。 */
	listStateDiffsForNodes(
		storyId: string,
		nodeIds: readonly string[],
	): ReadonlyMap<string, StateDiff[]> {
		assertNonEmptyString(storyId, "故事 id");
		const uniqueIds = [...new Set(nodeIds)];
		const result = new Map<string, StateDiff[]>();
		if (uniqueIds.length === 0) return result;
		const hasReplay = this.hasCommittedReplay(storyId);
		for (let i = 0; i < uniqueIds.length; i += 400) {
			const chunk = uniqueIds.slice(i, i + 400);
			const placeholders = chunk.map(() => "?").join(", ");
			const sql = hasReplay
				? `SELECT * FROM state_diffs
					WHERE story_id = ? AND node_id IN (${placeholders})
						AND replay_generation = ${effectiveDiffGenSql("state_diffs.node_id")}
					ORDER BY node_id ASC, ordinal ASC`
				: `SELECT * FROM state_diffs
					WHERE story_id = ? AND node_id IN (${placeholders})
						AND replay_generation = 0
					ORDER BY node_id ASC, ordinal ASC`;
			const rows = this.#db
				.prepare(sql)
				.all(storyId, ...chunk) as StateDiffRow[];
			for (const row of rows) {
				const diff = rowToStateDiff(row);
				const list = result.get(diff.nodeId);
				if (list === undefined) result.set(diff.nodeId, [diff]);
				else list.push(diff);
			}
		}
		return result;
	}

	getStateDiffsAtGeneration(
		nodeId: string,
		replayGeneration: number,
	): StateDiff[] {
		if (!this.#nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (!Number.isInteger(replayGeneration) || replayGeneration < 0) {
			throw new Error(
				`replayGeneration 必须是非负整数：${String(replayGeneration)}`,
			);
		}
		const rows = this.#db
			.prepare(
				`SELECT * FROM state_diffs
				WHERE node_id = ? AND replay_generation = ?
				ORDER BY ordinal ASC`,
			)
			.all(nodeId, replayGeneration) as StateDiffRow[];
		return rows.map(rowToStateDiff);
	}

	deleteStateDiffs(nodeId: string, ids: readonly number[]): number {
		if (!this.#nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (!Array.isArray(ids)) {
			throw new Error("要删除的状态 diff id 必须是数组");
		}
		if (ids.length === 0) return 0;
		for (const id of ids) {
			if (!Number.isInteger(id) || id < 1) {
				throw new Error(`状态 diff id 必须是正整数：${String(id)}`);
			}
		}
		const remove = this.#db.prepare(
			"DELETE FROM state_diffs WHERE id = ? AND node_id = ?",
		);
		const invalidateSnapshots = this.#db.prepare(
			`WITH RECURSIVE affected(node_id) AS (
				SELECT id FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.id FROM nodes JOIN affected ON nodes.parent_id = affected.node_id
			)
			DELETE FROM state_snapshots WHERE node_id IN (SELECT node_id FROM affected)`,
		);
		return this.#db.transaction((): number => {
			for (const id of ids) {
				const info = remove.run(id, nodeId);
				if (info.changes !== 1) {
					throw new Error(`楼层 ${nodeId} 没有 id 为 ${id} 的状态 diff`);
				}
			}
			invalidateSnapshots.run(nodeId);
			return ids.length;
		})();
	}

	getStateDiffsAlongPath(nodeId: string): StateDiff[] {
		const node = this.#nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const sql = this.hasCommittedReplay(node.storyId)
			? `WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				),
				effective_gen(node_id, gen) AS (
					SELECT chain.node_id, ${effectiveDiffGenSql("chain.node_id")}
					FROM chain
				)
				SELECT state_diffs.*
				FROM state_diffs
				JOIN chain ON state_diffs.node_id = chain.node_id
				JOIN effective_gen ON effective_gen.node_id = state_diffs.node_id
					AND effective_gen.gen = state_diffs.replay_generation
				ORDER BY chain.depth DESC, state_diffs.ordinal ASC`
			: `WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT state_diffs.*
				FROM state_diffs
				JOIN chain ON state_diffs.node_id = chain.node_id
				WHERE state_diffs.replay_generation = 0
				ORDER BY chain.depth DESC, state_diffs.ordinal ASC`;
		const rows = this.#db.prepare(sql).all(nodeId) as StateDiffRow[];
		return rows.map(rowToStateDiff);
	}

	countStateDiffsAlongPath(nodeId: string): number {
		const node = this.#nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const sql = this.hasCommittedReplay(node.storyId)
			? `WITH RECURSIVE chain(node_id) AS (
					SELECT id FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				),
				effective_gen(node_id, gen) AS (
					SELECT chain.node_id, ${effectiveDiffGenSql("chain.node_id")}
					FROM chain
				)
				SELECT COUNT(*) AS count
				FROM state_diffs
				JOIN chain ON state_diffs.node_id = chain.node_id
				JOIN effective_gen ON effective_gen.node_id = state_diffs.node_id
					AND effective_gen.gen = state_diffs.replay_generation`
			: `WITH RECURSIVE chain(node_id) AS (
					SELECT id FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT COUNT(*) AS count
				FROM state_diffs
				JOIN chain ON state_diffs.node_id = chain.node_id
				WHERE state_diffs.replay_generation = 0`;
		const row = this.#db.prepare(sql).get(nodeId) as { readonly count: number };
		return row.count;
	}

	getStateSnapshot(nodeId: string): StateSnapshot {
		const node = this.#nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const cached = this.#db
			.prepare(
				`SELECT node_id, story_id, state, computed_at
				FROM state_snapshots WHERE node_id = ?`,
			)
			.get(nodeId) as StateSnapshotRow | undefined;
		if (cached !== undefined) {
			const snapshot = rowToStateSnapshot(cached);
			if (snapshot.storyId !== node.storyId) {
				throw new Error(
					`楼层 ${nodeId} 的状态快照与楼层所属故事不一致：${snapshot.storyId}`,
				);
			}
			return snapshot;
		}
		interface WalkRow {
			readonly id: string;
			readonly story_id: string;
			readonly parent_id: string | null;
			readonly depth: number;
			readonly snap_node_id: string | null;
			readonly snap_story_id: string | null;
			readonly snap_state: string | null;
			readonly snap_computed_at: string | null;
		}
		const chain = this.#db
			.prepare(
				`WITH RECURSIVE walk(id, story_id, parent_id, depth, snap_node_id, snap_story_id, snap_state, snap_computed_at) AS (
					SELECT n.id, n.story_id, n.parent_id, 0, s.node_id, s.story_id, s.state, s.computed_at
					FROM nodes n
					LEFT JOIN state_snapshots s ON s.node_id = n.id
					WHERE n.id = ?
					UNION ALL
					SELECT p.id, p.story_id, p.parent_id, walk.depth + 1, ps.node_id, ps.story_id, ps.state, ps.computed_at
					FROM nodes p
					JOIN walk ON p.id = walk.parent_id
					LEFT JOIN state_snapshots ps ON ps.node_id = p.id
					WHERE walk.snap_node_id IS NULL
				)
				SELECT id, story_id, parent_id, depth, snap_node_id, snap_story_id, snap_state, snap_computed_at
				FROM walk
				ORDER BY depth DESC`,
			)
			.all(nodeId) as WalkRow[];
		if (chain.length === 0) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const anchor = chain[0] as WalkRow;
		let baseState: JsonObject = {};
		let startIdx = 0;
		if (anchor.snap_node_id !== null && anchor.snap_state !== null) {
			const anchorSnap = rowToStateSnapshot({
				node_id: anchor.snap_node_id,
				story_id: anchor.snap_story_id ?? anchor.story_id,
				state: anchor.snap_state,
				computed_at: anchor.snap_computed_at ?? "",
			});
			if (anchorSnap.storyId !== anchor.story_id) {
				throw new Error(
					`楼层 ${anchor.id} 的状态快照与楼层所属故事不一致：${anchorSnap.storyId}`,
				);
			}
			baseState = anchorSnap.state;
			startIdx = 1;
		} else if (anchor.parent_id !== null) {
			throw new Error(`楼层树断裂：${anchor.id} 的父节点缺失`);
		}
		const uncached = chain.slice(startIdx);
		const diffsByNode = new Map<string, StateDiff[]>();
		if (uncached.length > 0) {
			const maxUncachedDepth = uncached[0]?.depth ?? 0;
			const diffSql = this.hasCommittedReplay(node.storyId)
				? `WITH RECURSIVE suffix(node_id, parent_id, depth) AS (
						SELECT id, parent_id, 0 FROM nodes WHERE id = ?
						UNION ALL
						SELECT n.id, n.parent_id, suffix.depth + 1
						FROM nodes n
						JOIN suffix ON n.id = suffix.parent_id
						WHERE suffix.depth < ?
					),
					effective_gen(node_id, gen) AS (
						SELECT suffix.node_id, ${effectiveDiffGenSql("suffix.node_id")}
						FROM suffix
					)
					SELECT state_diffs.*
					FROM state_diffs
					JOIN suffix ON state_diffs.node_id = suffix.node_id
					JOIN effective_gen ON effective_gen.node_id = state_diffs.node_id
						AND effective_gen.gen = state_diffs.replay_generation
					ORDER BY suffix.depth DESC, state_diffs.ordinal ASC`
				: `WITH RECURSIVE suffix(node_id, parent_id, depth) AS (
						SELECT id, parent_id, 0 FROM nodes WHERE id = ?
						UNION ALL
						SELECT n.id, n.parent_id, suffix.depth + 1
						FROM nodes n
						JOIN suffix ON n.id = suffix.parent_id
						WHERE suffix.depth < ?
					)
					SELECT state_diffs.*
					FROM state_diffs
					JOIN suffix ON state_diffs.node_id = suffix.node_id
					WHERE state_diffs.replay_generation = 0
					ORDER BY suffix.depth DESC, state_diffs.ordinal ASC`;
			const diffRows = this.#db
				.prepare(diffSql)
				.all(nodeId, maxUncachedDepth) as StateDiffRow[];
			for (const row of diffRows) {
				const diff = rowToStateDiff(row);
				const list = diffsByNode.get(diff.nodeId);
				if (list === undefined) diffsByNode.set(diff.nodeId, [diff]);
				else list.push(diff);
			}
		}
		const computedAt = new Date().toISOString();
		const insertSnap = this.#db.prepare(
			`INSERT OR IGNORE INTO state_snapshots (node_id, story_id, state, computed_at)
			VALUES (?, ?, ?, ?)`,
		);
		let currentState: JsonObject = baseState;
		const toPersist: { id: string; storyId: string; stateJson: string }[] = [];
		for (const step of uncached) {
			const nodeDiffs = diffsByNode.get(step.id) ?? [];
			currentState = applyStateDiffsTo(currentState, nodeDiffs);
			toPersist.push({
				id: step.id,
				storyId: step.story_id,
				stateJson: JSON.stringify(currentState),
			});
		}
		if (toPersist.length > 0 && !this.#db.readonly) {
			this.#db.transaction(() => {
				for (const row of toPersist) {
					insertSnap.run(row.id, row.storyId, row.stateJson, computedAt);
				}
			})();
		}
		return {
			nodeId,
			storyId: node.storyId,
			state: currentState,
			computedAt,
		};
	}

	getStateSnapshotAtHead(storyId: string): StateSnapshot | null {
		const head = this.#nodes.getHead(storyId);
		return head === null ? null : this.getStateSnapshot(head.id);
	}

	getPreviousStateSnapshot(nodeId: string): StateSnapshot | null {
		const node = this.#nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (node.parentId === null) return null;
		return this.getStateSnapshot(node.parentId);
	}

	getLedgerNumericBounds(storyId: string): LedgerNumericBoundsMap {
		const row = this.#db
			.prepare("SELECT value FROM story_kv WHERE story_id = ? AND key = ?")
			.get(storyId, LEDGER_NUMERIC_BOUNDS_KV_KEY) as
			| { readonly value: string }
			| undefined;
		if (row === undefined) return {};
		try {
			return parseLedgerNumericBounds(JSON.parse(row.value));
		} catch {
			return {};
		}
	}

	invalidateStateSnapshots(nodeIds: readonly string[]): void {
		const unique = [...new Set(nodeIds)];
		if (unique.length === 0) return;
		const invalidate = this.#db.prepare(
			`WITH RECURSIVE affected(node_id) AS (
				SELECT id FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.id FROM nodes JOIN affected ON nodes.parent_id = affected.node_id
			)
			DELETE FROM state_snapshots WHERE node_id IN (SELECT node_id FROM affected)`,
		);
		this.#db.transaction(() => {
			for (const nodeId of unique) {
				invalidate.run(nodeId);
			}
		})();
	}

	saveStateSnapshot(
		nodeId: string,
		storyId: string,
		state: JsonObject,
		computedAt?: string,
	): StateSnapshot {
		const node = this.#nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (node.storyId !== storyId) {
			throw new Error(`楼层 ${nodeId} 与故事 ${storyId} 不一致`);
		}
		if (!isJsonObject(state)) {
			throw new Error(`楼层 ${nodeId} 的状态快照必须是 JSON 对象`);
		}
		const at = computedAt ?? new Date().toISOString();
		this.#db
			.prepare(
				`INSERT INTO state_snapshots (node_id, story_id, state, computed_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT (node_id) DO UPDATE SET
					state = excluded.state,
					computed_at = excluded.computed_at`,
			)
			.run(nodeId, storyId, JSON.stringify(state), at);
		return { nodeId, storyId, state, computedAt: at };
	}

	#dropLockedStateDiffs(inputs: readonly NewStateDiff[]): NewStateDiff[] {
		if (
			inputs.length === 0 ||
			inputs.every((item) => item.source === "player")
		) {
			return [...inputs];
		}
		const editsByStory = new Map<string, readonly PlayerEdit[]>();
		const lockedByNode = new Map<string, readonly (readonly string[])[]>();
		const kept: NewStateDiff[] = [];
		const insertRejection = this.#db.prepare(
			`INSERT INTO memory_rejections (story_id, node_id, kind, text, reason, created_at)
			VALUES (?, ?, ?, ?, ?, ?)`,
		);
		for (const input of inputs) {
			if (input.source === "player") {
				kept.push(input);
				continue;
			}
			let storyEdits = editsByStory.get(input.storyId);
			if (storyEdits === undefined) {
				storyEdits = this.#playerEdits.listPlayerEdits(input.storyId, {
					kind: "state",
				});
				editsByStory.set(input.storyId, storyEdits);
			}
			if (storyEdits.length === 0) {
				kept.push(input);
				continue;
			}
			const cacheKey = `${input.storyId}\0${input.nodeId}`;
			let lockedPaths = lockedByNode.get(cacheKey);
			if (lockedPaths === undefined) {
				const pathRows = this.#db
					.prepare(
						`WITH RECURSIVE chain(id, parent_id) AS (
							SELECT id, parent_id FROM nodes WHERE id = ?
							UNION ALL
							SELECT n.id, n.parent_id FROM nodes n JOIN chain ON n.id = chain.parent_id
						)
						SELECT id FROM chain`,
					)
					.all(input.nodeId) as { readonly id: string }[];
				const pathIds = new Set(pathRows.map((row) => row.id));
				lockedPaths = collectLockedStatePaths(storyEdits, pathIds);
				lockedByNode.set(cacheKey, lockedPaths);
			}
			const matched = findLockingPrefix(input.path, lockedPaths);
			if (matched === null) {
				kept.push(input);
				continue;
			}
			insertRejection.run(
				input.storyId,
				input.nodeId,
				"state",
				`${input.path.join(".")} ← ${input.op === "set" ? JSON.stringify(input.value) : "删除"}`,
				`与玩家锁定的事实冲突，${input.source} 的写入没有生效`,
				new Date().toISOString(),
			);
		}
		return kept;
	}

	#normaliseStateDiff(input: NewStateDiff, index: number): NormalisedStateDiff {
		const label = `状态 diff[${index}]`;
		if (input === null || typeof input !== "object") {
			throw new Error(`${label} 必须是对象`);
		}
		assertNonEmptyString(input.storyId, `${label} 的 storyId`);
		assertNonEmptyString(input.nodeId, `${label} 的 nodeId`);
		assertNonEmptyString(input.source, `${label} 的 source`);
		const op = input.op as string;
		if (op !== "set" && op !== "delete") {
			throw new Error(`${label} 的 op 不合法：${op}`);
		}
		assertLedgerPath(input.path, `${label} 的 path`);
		const node = this.#nodes.getNode(input.nodeId);
		if (!node) {
			throw new Error(`${label} 指向的楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`${label} 的 storyId 与楼层节点所属故事不一致：${input.storyId}`,
			);
		}
		const reason = input.reason ?? null;
		if (reason !== null && typeof reason !== "string") {
			throw new Error(`${label} 的 reason 必须是字符串或 null`);
		}
		let valueJson: string | null = null;
		if (input.op === "set") {
			valueJson = serializeJsonValue(input.value, `${label} 的 value`);
		} else if ("value" in input && input.value !== undefined) {
			throw new Error(`${label} 的 op 为 delete 时不能携带 value`);
		}
		let explicitGeneration: number | undefined;
		if (input.replayGeneration !== undefined) {
			if (
				typeof input.replayGeneration !== "number" ||
				!Number.isInteger(input.replayGeneration) ||
				input.replayGeneration < 0
			) {
				throw new Error(`${label} 的 replayGeneration 必须是不小于 0 的整数`);
			}
			explicitGeneration = input.replayGeneration;
		}
		return {
			storyId: input.storyId,
			nodeId: input.nodeId,
			path: input.path,
			op,
			valueJson,
			reason,
			source: input.source,
			storyTime: normaliseStoryTime(input.storyTime, label),
			confidence: assertLedgerConfidence(
				input.confidence,
				`${label} 的 confidence`,
			),
			explicitGeneration,
			anchor: normalizeTextAnchor(input.anchor, `${label} 的 anchor`),
		};
	}
}
