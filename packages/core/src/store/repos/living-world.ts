import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	type NewPendingWorldBeatInput,
	PENDING_WORLD_BEAT_STATUSES,
	PENDING_WORLD_BEAT_VISIBILITIES,
	type PendingWorldBeat,
	type PendingWorldBeatStatus,
	type PendingWorldBeatVisibility,
} from "../../domain/living-world.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString, optionalTrimmedString } from "./shared.js";

interface PendingWorldBeatRow {
	readonly id: string;
	readonly story_id: string;
	readonly source_node_id: string;
	readonly entity_id: string | null;
	readonly title: string;
	readonly summary: string;
	readonly suggested_hook: string;
	readonly visibility: string;
	readonly status: string;
	readonly story_time: string | null;
	readonly surfaced_node_id: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToBeat(row: PendingWorldBeatRow): PendingWorldBeat {
	return {
		id: row.id,
		storyId: row.story_id,
		sourceNodeId: row.source_node_id,
		entityId: row.entity_id,
		title: row.title,
		summary: row.summary,
		suggestedHook: row.suggested_hook,
		visibility: row.visibility as PendingWorldBeatVisibility,
		status: row.status as PendingWorldBeatStatus,
		storyTime: row.story_time,
		surfacedNodeId: row.surfaced_node_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function assertVisibility(
	value: unknown,
	label: string,
): PendingWorldBeatVisibility {
	if (
		typeof value !== "string" ||
		!(PENDING_WORLD_BEAT_VISIBILITIES as readonly string[]).includes(value)
	) {
		throw new Error(`${label} 取值非法：${String(value)}`);
	}
	return value as PendingWorldBeatVisibility;
}

function assertStatus(value: unknown, label: string): PendingWorldBeatStatus {
	if (
		typeof value !== "string" ||
		!(PENDING_WORLD_BEAT_STATUSES as readonly string[]).includes(value)
	) {
		throw new Error(`${label} 取值非法：${String(value)}`);
	}
	return value as PendingWorldBeatStatus;
}

export function insertPendingWorldBeats(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	inputs: readonly NewPendingWorldBeatInput[],
): PendingWorldBeat[] {
	if (!Array.isArray(inputs)) {
		throw new Error("待触发幕后提案必须是数组");
	}
	if (inputs.length === 0) return [];
	const prepared = inputs.map((input, index) => {
		const label = `幕后提案[${index}]`;
		assertNonEmptyString(input.storyId, `${label}.storyId`);
		if (!storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		assertNonEmptyString(input.sourceNodeId, `${label}.sourceNodeId`);
		const sourceNode = deps.nodes.getNode(input.sourceNodeId);
		if (!sourceNode || sourceNode.storyId !== input.storyId) {
			throw new Error(`${label}.sourceNodeId 不属于故事 ${input.storyId}`);
		}
		const entityId =
			input.entityId === undefined || input.entityId === null
				? null
				: input.entityId.trim();
		if (entityId !== null) {
			const entity = deps.cross.getEntity(entityId);
			if (!entity || entity.storyId !== input.storyId) {
				throw new Error(`${label}.entityId 不属于故事 ${input.storyId}`);
			}
		}
		assertNonEmptyString(input.title, `${label}.title`);
		assertNonEmptyString(input.summary, `${label}.summary`);
		const visibility = assertVisibility(
			input.visibility,
			`${label}.visibility`,
		);
		const createdAt = input.createdAt ?? new Date().toISOString();
		return {
			id: input.id ?? randomUUID(),
			storyId: input.storyId,
			sourceNodeId: input.sourceNodeId,
			entityId,
			title: input.title.trim(),
			summary: input.summary.trim(),
			suggestedHook: (input.suggestedHook ?? "").trim(),
			visibility,
			storyTime:
				input.storyTime === undefined || input.storyTime === null
					? null
					: input.storyTime.trim() || null,
			createdAt,
		};
	});
	const stmt = db.prepare(
		`INSERT INTO pending_world_beats
			(id, story_id, source_node_id, entity_id, title, summary, suggested_hook, visibility, status, story_time, surfaced_node_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`,
	);
	const select = db.prepare("SELECT * FROM pending_world_beats WHERE id = ?");
	const out: PendingWorldBeat[] = [];
	db.transaction(() => {
		for (const item of prepared) {
			stmt.run(
				item.id,
				item.storyId,
				item.sourceNodeId,
				item.entityId,
				item.title,
				item.summary,
				item.suggestedHook,
				item.visibility,
				item.storyTime,
				item.createdAt,
				item.createdAt,
			);
			const row = select.get(item.id) as PendingWorldBeatRow;
			out.push(rowToBeat(row));
		}
	})();
	return out;
}

export function listPendingWorldBeats(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
	options: {
		readonly status?: PendingWorldBeatStatus | "all";
		readonly anchorNodeId?: string | null;
		readonly nodeId?: string | null;
	} = {},
): PendingWorldBeat[] {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const status = options.status ?? "all";
	if (status !== "all") {
		assertStatus(status, "幕后提案状态");
	}
	const branchNodeId = optionalTrimmedString(
		options.anchorNodeId ?? options.nodeId,
		"锚点楼层 id",
	);
	const rows = db
		.prepare(
			`WITH RECURSIVE ancestors(id) AS (
				SELECT id FROM nodes WHERE id = @branchNodeId AND story_id = @storyId
				UNION ALL
				SELECT n.parent_id
				FROM nodes AS n
				JOIN ancestors AS a ON n.id = a.id
				WHERE n.parent_id IS NOT NULL AND n.story_id = @storyId
			)
			SELECT * FROM pending_world_beats
			WHERE story_id = @storyId
				AND (@status IS NULL OR status = @status)
				AND (
					@branchNodeId IS NULL
					OR (
						source_node_id IN (SELECT id FROM ancestors)
						AND (surfaced_node_id IS NULL OR surfaced_node_id IN (SELECT id FROM ancestors))
					)
				)
			ORDER BY created_at ASC, rowid ASC`,
		)
		.all({
			storyId,
			status: status === "all" ? null : status,
			branchNodeId,
		}) as PendingWorldBeatRow[];
	return rows.map(rowToBeat);
}

export function updatePendingWorldBeatStatus(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyId: string,
	beatId: string,
	status: PendingWorldBeatStatus,
	surfacedNodeId?: string | null,
): PendingWorldBeat {
	assertNonEmptyString(storyId, "故事 id");
	assertNonEmptyString(beatId, "幕后提案 id");
	const validStatus = assertStatus(status, "幕后提案状态");
	const existing = db
		.prepare("SELECT * FROM pending_world_beats WHERE id = ? AND story_id = ?")
		.get(beatId, storyId) as PendingWorldBeatRow | undefined;
	if (!existing) {
		throw new Error(`幕后提案不存在：${beatId}`);
	}
	const resolvedSurfaced =
		surfacedNodeId === undefined ? existing.surfaced_node_id : surfacedNodeId;
	if (resolvedSurfaced !== null) {
		const node = deps.nodes.getNode(resolvedSurfaced);
		if (!node || node.storyId !== storyId) {
			throw new Error(`幕后提案触发楼层不属于故事 ${storyId}`);
		}
	}
	const updatedAt = new Date().toISOString();
	db.prepare(
		`UPDATE pending_world_beats
		SET status = ?, surfaced_node_id = ?, updated_at = ?
		WHERE id = ? AND story_id = ?`,
	).run(validStatus, resolvedSurfaced, updatedAt, beatId, storyId);
	const updated = db
		.prepare("SELECT * FROM pending_world_beats WHERE id = ?")
		.get(beatId) as PendingWorldBeatRow;
	return rowToBeat(updated);
}
