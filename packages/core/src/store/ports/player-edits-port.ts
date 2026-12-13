import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	type NewPlayerEdit,
	type PlayerEdit,
	type PlayerEditKind,
	type PlayerEditSource,
	collectLockedStatePaths,
	isPlayerEditKind,
	resolveEffectivePlayerEdits,
} from "../../domain/edits.js";
import type {
	NodesPort,
	PlayerEditFilter,
	PlayerEditsPort,
} from "../../domain/ports.js";
import type { JsonValue } from "../../json.js";
import { assertNonEmptyString, storyExists } from "../repos/shared.js";
import { LORE_REVISION_KV_KEY, bumpStoryRevisionByDb } from "../revisions.js";
import { sortPlayerEditsForLww } from "../sync-lww.js";

interface PlayerEditRow {
	readonly id: number;
	readonly sync_uid: string | null;
	readonly story_id: string;
	readonly node_id: string | null;
	readonly kind: string;
	readonly target: string;
	readonly value: string | null;
	readonly locked: number;
	readonly disabled: number;
	readonly source: string;
	readonly note: string | null;
	readonly created_at: string;
}

function rowToPlayerEdit(row: PlayerEditRow): PlayerEdit {
	return {
		id: row.id,
		...(row.sync_uid === null ? {} : { syncUid: row.sync_uid }),
		storyId: row.story_id,
		nodeId: row.node_id,
		kind: row.kind as PlayerEditKind,
		target: row.target,
		value: row.value === null ? null : (JSON.parse(row.value) as JsonValue),
		locked: row.locked === 1,
		disabled: row.disabled === 1,
		source: row.source as PlayerEditSource,
		note: row.note,
		createdAt: row.created_at,
	};
}

/** `player_edits` 核心表的规范 SQLite 窄端口实现（零 L2/L3 反向依赖）。 */
export class SqlitePlayerEditsPort implements PlayerEditsPort {
	readonly #db: Database.Database;
	readonly #nodes: NodesPort;

	constructor(db: Database.Database, nodes: NodesPort) {
		this.#db = db;
		this.#nodes = nodes;
	}

	savePlayerEdit(input: NewPlayerEdit): PlayerEdit {
		assertNonEmptyString(input.storyId, "修改的故事 id");
		assertNonEmptyString(input.target, "修改的对象");
		if (!isPlayerEditKind(input.kind)) {
			throw new Error(`修改的种类不合法：${String(input.kind)}`);
		}
		if (!storyExists(this.#db, input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		const nodeId = input.nodeId ?? null;
		if (
			nodeId !== null &&
			this.#nodes.getNode(nodeId)?.storyId !== input.storyId
		) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const value = input.value ?? null;
		if (input.syncUid !== undefined) {
			assertNonEmptyString(input.syncUid, "修改的同步标识");
		}
		const syncUid = input.syncUid ?? randomUUID();
		const createdAt = new Date().toISOString();
		const source = input.source ?? "player";
		const result = this.#db
			.prepare(
				`INSERT INTO player_edits (sync_uid, story_id, node_id, kind, target, value, locked, disabled, source, note, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				syncUid,
				input.storyId,
				nodeId,
				input.kind,
				input.target,
				value === null ? null : JSON.stringify(value),
				input.locked === true ? 1 : 0,
				input.disabled === true ? 1 : 0,
				source,
				input.note ?? null,
				createdAt,
			);
		if (source !== "rejected") {
			this.#db
				.prepare(
					"UPDATE stories SET edit_revision = edit_revision + 1 WHERE id = ?",
				)
				.run(input.storyId);
		}
		if (input.kind === "lore") {
			bumpStoryRevisionByDb(
				this.#db,
				input.storyId,
				LORE_REVISION_KV_KEY,
				createdAt,
			);
		}
		return {
			id: Number(result.lastInsertRowid),
			syncUid,
			storyId: input.storyId,
			nodeId,
			kind: input.kind,
			target: input.target,
			value,
			locked: input.locked === true,
			disabled: input.disabled === true,
			source,
			note: input.note ?? null,
			createdAt,
		};
	}

	listPlayerEdits(
		storyId: string,
		filter: PlayerEditFilter = {},
	): PlayerEdit[] {
		const where = ["story_id = ?"];
		const args: string[] = [storyId];
		if (filter.kind !== undefined) {
			where.push("kind = ?");
			args.push(filter.kind);
		}
		if (filter.target !== undefined) {
			where.push("target = ?");
			args.push(filter.target);
		}
		const rows = this.#db
			.prepare(
				`SELECT * FROM player_edits WHERE ${where.join(" AND ")} ORDER BY id`,
			)
			.all(...args) as PlayerEditRow[];
		return rows.map(rowToPlayerEdit);
	}

	getLockedEditValue(
		storyId: string,
		kind: PlayerEditKind,
		target: string,
		nodeId: string,
	): JsonValue | null {
		const edits = this.listPlayerEdits(storyId, { kind, target });
		if (edits.length === 0) return null;
		const pathIds = new Set(
			this.#nodes.getPathToNode(nodeId).map((node) => node.id),
		);
		const ordered = sortPlayerEditsForLww(this.#db, edits);
		const effective = resolveEffectivePlayerEdits(ordered, pathIds).get(target);
		return effective?.locked === true ? effective.value : null;
	}

	listLockedStatePaths(
		storyId: string,
		nodeId: string,
	): readonly (readonly string[])[] {
		const edits = this.listPlayerEdits(storyId, { kind: "state" });
		if (edits.length === 0) return [];
		const pathIds = new Set(
			this.#nodes.getPathToNode(nodeId).map((node) => node.id),
		);
		const ordered = sortPlayerEditsForLww(this.#db, edits);
		return collectLockedStatePaths(ordered, pathIds);
	}
}
