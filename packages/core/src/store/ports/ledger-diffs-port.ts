import type Database from "better-sqlite3";
import {
	type PlayerEdit,
	assertLedgerPath,
	collectLockedStatePaths,
	findLockingPrefix,
} from "../../domain/edits.js";
import { assertLedgerConfidence } from "../../domain/ledger.js";
import type {
	LedgerDiffsPort,
	NodesPort,
	PlayerEditsPort,
} from "../../domain/ports.js";
import { isJsonObject } from "../../json.js";
import { applyStateDiffsTo } from "../../state.js";
import type {
	NewStateDiff,
	StateDiff,
	StateDiffOp,
	StateSnapshot,
	StoryTime,
} from "../../timeline.js";
import { serializeJsonValue } from "../json-value.js";
import { assertNonEmptyString, normaliseStoryTime } from "../repos/shared.js";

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
}

function rowToStateDiff(row: StateDiffRow): StateDiff {
	const path: unknown = JSON.parse(row.path);
	assertLedgerPath(path, `状态 diff ${row.id} 的 path`);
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
			`INSERT INTO state_diffs (story_id, node_id, ordinal, path, op, value, reason, source, story_time_start, story_time_end, confidence, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const nextOrdinal = this.#db.prepare(
			"SELECT COALESCE(MAX(ordinal), -1) + 1 AS next_ordinal FROM state_diffs WHERE node_id = ?",
		);
		// 写入新的 diff 后，该楼层及其全部后代的快照都已过期。
		const invalidateSnapshots = this.#db.prepare(
			`WITH RECURSIVE affected(node_id) AS (
				SELECT id FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.id FROM nodes JOIN affected ON nodes.parent_id = affected.node_id
			)
			DELETE FROM state_snapshots WHERE node_id IN (SELECT node_id FROM affected)`,
		);
		const run = this.#db.transaction(
			(diffs: readonly NormalisedStateDiff[]): StateDiff[] => {
				const ordinals = new Map<string, number>();
				const stored: StateDiff[] = [];
				for (const diff of diffs) {
					let ordinal = ordinals.get(diff.nodeId);
					if (ordinal === undefined) {
						const row = nextOrdinal.get(diff.nodeId) as {
							next_ordinal: number;
						};
						ordinal = row.next_ordinal;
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
					});
				}
				for (const nodeId of new Set(diffs.map((diff) => diff.nodeId))) {
					invalidateSnapshots.run(nodeId);
				}
				return stored;
			},
		);
		return run(normalised);
	}

	getStateDiffs(nodeId: string): StateDiff[] {
		if (!this.#nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const rows = this.#db
			.prepare(
				"SELECT * FROM state_diffs WHERE node_id = ? ORDER BY ordinal ASC",
			)
			.all(nodeId) as StateDiffRow[];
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
		if (!this.#nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const rows = this.#db
			.prepare(
				`WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT state_diffs.*
				FROM state_diffs JOIN chain ON state_diffs.node_id = chain.node_id
				ORDER BY chain.depth DESC, state_diffs.ordinal ASC`,
			)
			.all(nodeId) as StateDiffRow[];
		return rows.map(rowToStateDiff);
	}

	countStateDiffsAlongPath(nodeId: string): number {
		if (!this.#nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.#db
			.prepare(
				`WITH RECURSIVE chain(node_id) AS (
					SELECT id FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT COUNT(*) AS count
				FROM state_diffs JOIN chain ON state_diffs.node_id = chain.node_id`,
			)
			.get(nodeId) as { readonly count: number };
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
		const baseState =
			node.parentId === null ? {} : this.getStateSnapshot(node.parentId).state;
		const state = applyStateDiffsTo(baseState, this.getStateDiffs(nodeId));
		const computedAt = new Date().toISOString();
		this.#db
			.prepare(
				`INSERT INTO state_snapshots (node_id, story_id, state, computed_at)
				VALUES (?, ?, ?, ?)`,
			)
			.run(nodeId, node.storyId, JSON.stringify(state), computedAt);
		return {
			nodeId,
			storyId: node.storyId,
			state,
			computedAt,
		};
	}

	getStateSnapshotAtHead(storyId: string): StateSnapshot | null {
		const head = this.#nodes.getHead(storyId);
		return head === null ? null : this.getStateSnapshot(head.id);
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
				const pathIds = new Set(
					this.#nodes.getPathToNode(input.nodeId).map((node) => node.id),
				);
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
		};
	}
}
