import type Database from "better-sqlite3";
import type {
	AdvanceNpcAgendasInput,
	NewNpcAgendaInput,
	NpcAgenda,
	NpcAgendaUpsertResult,
} from "../../domain/director.js";
import {
	type MemoryEvent,
	NPC_AGENDA_EVENT_SOURCE,
} from "../../domain/memory.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface NpcAgendaRow {
	readonly story_id: string;
	readonly entity_id: string;
	readonly goal: string;
	readonly every_chapters: number;
	readonly importance: number;
	readonly progress: string;
	readonly last_advanced_node_id: string | null;
	readonly due_at_story_time: string | null;
	readonly trigger_location: string | null;
	readonly trigger_event_tag: string | null;
	readonly clock_ticks: number;
	readonly last_tick_node_id: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

interface NormalisedNpcAgenda {
	readonly storyId: string;
	readonly entityId: string;
	readonly goal: string;
	readonly everyChapters: number;
	readonly importance: number;
	readonly dueAtStoryTime: string | null;
	readonly triggerLocation: string | null;
	readonly triggerEventTag: string | null;
	readonly createdAt: string;
}

function rowToNpcAgenda(row: NpcAgendaRow): NpcAgenda {
	return {
		storyId: row.story_id,
		entityId: row.entity_id,
		goal: row.goal,
		everyChapters: row.every_chapters,
		importance: row.importance,
		progress: row.progress,
		lastAdvancedNodeId: row.last_advanced_node_id,
		dueAtStoryTime: row.due_at_story_time,
		triggerLocation: row.trigger_location,
		triggerEventTag: row.trigger_event_tag,
		clockTicks: row.clock_ticks,
		lastTickNodeId: row.last_tick_node_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function normaliseOptionalTrigger(
	value: unknown,
	label: string,
): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串或 null`);
	}
	const trimmed = value.trim();
	return trimmed.length === 0 ? null : trimmed;
}

function normaliseNpcAgenda(
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: NewNpcAgendaInput,
	index: number,
): NormalisedNpcAgenda {
	const label = `NPC 议程[${index}]`;
	if (input === null || typeof input !== "object" || Array.isArray(input)) {
		throw new Error(`${label} 必须是对象`);
	}
	assertNonEmptyString(input.storyId, `${label} 的 storyId`);
	if (!storyExists(input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	assertNonEmptyString(input.entityId, `${label} 的 entityId`);
	const entity = deps.cross.getEntity(input.entityId);
	if (!entity) {
		throw new Error(`${label} 指向的实体不存在：${input.entityId}`);
	}
	if (entity.storyId !== input.storyId) {
		throw new Error(
			`${label} 的 storyId 与实体所属故事不一致：${input.storyId}`,
		);
	}
	if (typeof input.goal !== "string") {
		throw new Error(`${label} 的 goal 必须是字符串`);
	}
	const goal = input.goal.trim();
	if (goal.length === 0) {
		throw new Error(`${label} 的 goal 不能是空字符串`);
	}
	const everyChapters = input.everyChapters ?? 1;
	if (
		typeof everyChapters !== "number" ||
		!Number.isInteger(everyChapters) ||
		everyChapters < 1
	) {
		throw new Error(`${label} 的 everyChapters 必须是正整数`);
	}
	const importance = input.importance ?? 0.5;
	if (
		typeof importance !== "number" ||
		!Number.isFinite(importance) ||
		importance < 0 ||
		importance > 1
	) {
		throw new Error(`${label} 的 importance 必须是 0 到 1 之间的数字`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, `${label} 的 createdAt`);
	const dueAtStoryTime = normaliseOptionalTrigger(
		input.dueAtStoryTime,
		`${label} 的 dueAtStoryTime`,
	);
	const triggerLocation = normaliseOptionalTrigger(
		input.triggerLocation,
		`${label} 的 triggerLocation`,
	);
	const triggerEventTag = normaliseOptionalTrigger(
		input.triggerEventTag,
		`${label} 的 triggerEventTag`,
	);
	return {
		storyId: input.storyId,
		entityId: entity.id,
		goal,
		everyChapters,
		importance,
		dueAtStoryTime,
		triggerLocation,
		triggerEventTag,
		createdAt,
	};
}

export function upsertNpcAgendas(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	inputs: readonly NewNpcAgendaInput[],
): NpcAgendaUpsertResult {
	if (!Array.isArray(inputs)) {
		throw new Error("NPC 议程必须是数组");
	}
	if (inputs.length === 0) return { inserted: 0, updated: 0 };
	const normalised = inputs.map((input, index) =>
		normaliseNpcAgenda(deps, storyExists, input, index),
	);
	const seen = new Set<string>();
	for (const agenda of normalised) {
		const key = `${agenda.storyId}\u0000${agenda.entityId}`;
		if (seen.has(key)) {
			throw new Error(`同一次写入里 NPC 议程的实体重复：${agenda.entityId}`);
		}
		seen.add(key);
	}
	const exists = db.prepare(
		"SELECT 1 AS present FROM npc_agendas WHERE story_id = ? AND entity_id = ?",
	);
	const upsert = db.prepare(
		`INSERT INTO npc_agendas
			(story_id, entity_id, goal, every_chapters, importance, progress, last_advanced_node_id, due_at_story_time, trigger_location, trigger_event_tag, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?, ?)
		ON CONFLICT (story_id, entity_id) DO UPDATE SET
			goal = excluded.goal,
			every_chapters = excluded.every_chapters,
			importance = excluded.importance,
			due_at_story_time = excluded.due_at_story_time,
			trigger_location = excluded.trigger_location,
			trigger_event_tag = excluded.trigger_event_tag,
			updated_at = excluded.updated_at`,
	);
	const result: { inserted: number; updated: number } = {
		inserted: 0,
		updated: 0,
	};
	const now = new Date().toISOString();
	db.transaction(() => {
		for (const agenda of normalised) {
			const existing =
				exists.get(agenda.storyId, agenda.entityId) !== undefined;
			upsert.run(
				agenda.storyId,
				agenda.entityId,
				agenda.goal,
				agenda.everyChapters,
				agenda.importance,
				agenda.dueAtStoryTime,
				agenda.triggerLocation,
				agenda.triggerEventTag,
				agenda.createdAt,
				now,
			);
			if (existing) {
				result.updated += 1;
			} else {
				result.inserted += 1;
			}
		}
	})();
	return result;
}

export function listNpcAgendas(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
): NpcAgenda[] {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const rows = db
		.prepare(
			`SELECT * FROM npc_agendas
			WHERE story_id = ?
			ORDER BY rowid ASC`,
		)
		.all(storyId) as NpcAgendaRow[];
	return rows.map(rowToNpcAgenda);
}

export function advanceNpcAgendas(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: AdvanceNpcAgendasInput,
): MemoryEvent[] {
	assertNonEmptyString(input.storyId, "故事 id");
	if (!storyExists(input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	assertNonEmptyString(input.nodeId, "楼层节点 id");
	const node = deps.nodes.getNode(input.nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${input.nodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(`楼层节点属于另一个故事：${input.nodeId}`);
	}
	if (!Array.isArray(input.advances)) {
		throw new Error("NPC 议程推进必须是数组");
	}
	if (input.advances.length === 0) return [];
	const selectAgenda = db.prepare(
		"SELECT * FROM npc_agendas WHERE story_id = ? AND entity_id = ?",
	);
	const seen = new Set<string>();
	const prepared: {
		readonly entityId: string;
		readonly name: string;
		readonly progress: string;
		readonly importance: number;
	}[] = [];
	input.advances.forEach((advance, index) => {
		const label = `NPC 议程推进[${index}]`;
		if (
			advance === null ||
			typeof advance !== "object" ||
			Array.isArray(advance)
		) {
			throw new Error(`${label} 必须是对象`);
		}
		assertNonEmptyString(advance.entityId, `${label} 的 entityId`);
		if (seen.has(advance.entityId)) {
			throw new Error(`${label} 的实体重复：${advance.entityId}`);
		}
		seen.add(advance.entityId);
		if (
			typeof advance.progress !== "string" ||
			advance.progress.trim().length === 0
		) {
			throw new Error(`${label} 的 progress 必须是非空字符串`);
		}
		const row = selectAgenda.get(input.storyId, advance.entityId) as
			| NpcAgendaRow
			| undefined;
		if (row === undefined) {
			throw new Error(`${label} 找不到 NPC 议程：${advance.entityId}`);
		}
		const entity = deps.cross.getEntity(advance.entityId);
		if (entity === null) {
			throw new Error(`${label} 对应的实体不存在：${advance.entityId}`);
		}
		prepared.push({
			entityId: advance.entityId,
			name: entity.name,
			progress: advance.progress.trim(),
			importance: row.importance,
		});
	});
	const countRow = db
		.prepare(
			"SELECT COUNT(*) AS count FROM memory_events WHERE source_node_id = ?",
		)
		.get(input.nodeId) as { readonly count: number };
	const ordinalBase = countRow.count;
	const update = db.prepare(
		`UPDATE npc_agendas
		SET progress = ?, last_advanced_node_id = ?, updated_at = ?
		WHERE story_id = ? AND entity_id = ?`,
	);
	const now = new Date().toISOString();
	let created: MemoryEvent[] = [];
	db.transaction(() => {
		for (const item of prepared) {
			const result = update.run(
				item.progress,
				input.nodeId,
				now,
				input.storyId,
				item.entityId,
			);
			if (result.changes !== 1) {
				throw new Error(`NPC 议程更新失败：${item.entityId}`);
			}
		}
		created = deps.cross.insertMemoryEvents(
			prepared.map((item, index) => ({
				storyId: input.storyId,
				sourceNodeId: input.nodeId,
				ordinal: ordinalBase + index,
				participants: [item.name],
				knowers: [item.name],
				importance: item.importance,
				text: `与此同时：${item.progress}`,
				source: NPC_AGENDA_EVENT_SOURCE,
			})),
		);
	})();
	return created;
}

/**
 * 第一层 0-LLM 时钟拍数累加：同一 `nodeId` 对同一条议程最多计 1 拍（幂等）。
 * 若 `entityIds` 为空，则只推进尚未在此 `nodeId` 记过拍的该故事全部议程。
 */
export function recordAgendaClockTick(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	storyId: string,
	nodeId: string,
	entityIds?: readonly string[],
): number {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	assertNonEmptyString(nodeId, "楼层节点 id");
	const node = deps.nodes.getNode(nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	if (node.storyId !== storyId) {
		throw new Error(`楼层节点属于另一个故事：${nodeId}`);
	}
	const now = new Date().toISOString();
	if (entityIds !== undefined && entityIds.length === 0) return 0;
	if (entityIds === undefined) {
		const info = db
			.prepare(
				`UPDATE npc_agendas
				SET clock_ticks = clock_ticks + 1,
					last_tick_node_id = ?,
					updated_at = ?
				WHERE story_id = ?
					AND (last_tick_node_id IS NULL OR last_tick_node_id <> ?)`,
			)
			.run(nodeId, now, storyId, nodeId);
		return info.changes;
	}
	const uniqueIds = [...new Set(entityIds)];
	const stmt = db.prepare(
		`UPDATE npc_agendas
		SET clock_ticks = clock_ticks + 1,
			last_tick_node_id = ?,
			updated_at = ?
		WHERE story_id = ? AND entity_id = ?
			AND (last_tick_node_id IS NULL OR last_tick_node_id <> ?)`,
	);
	let changed = 0;
	db.transaction(() => {
		for (const entityId of uniqueIds) {
			const info = stmt.run(nodeId, now, storyId, entityId, nodeId);
			changed += info.changes;
		}
	})();
	return changed;
}
