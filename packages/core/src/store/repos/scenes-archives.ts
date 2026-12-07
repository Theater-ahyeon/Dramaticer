import type Database from "better-sqlite3";
import {
	type NewSceneControl,
	type SceneControl,
	type SceneControlKind,
	assertSceneControlKind,
	assertSceneControlPayload,
} from "../../domain/scene-log.js";
import {
	type NewSceneArchive,
	type SceneArchive,
	type SceneInformed,
	assertNewSceneArchive,
	assertSceneInformedList,
	assertSceneProfileUpdates,
	assertSceneStateChanges,
	isSceneBoundary,
} from "../../domain/scene-records.js";
import { isJsonObject } from "../../json.js";
import { parseJsonUnknown } from "../json-value.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface SceneArchiveRow {
	readonly end_node_id: string;
	readonly story_id: string;
	readonly start_node_id: string;
	readonly floor_count: number;
	readonly boundary: string;
	readonly summary: string;
	readonly present: string;
	readonly profiles: string;
	readonly informed: string;
	readonly state_changes: string;
	readonly clues_opened: string;
	readonly clues_closed: string;
	readonly created_at: string;
}

interface SceneControlRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly kind: string;
	readonly payload: string;
	readonly created_at: string;
}

export function readStringArray(
	value: string,
	label: string,
): readonly string[] {
	const parsed = parseJsonUnknown(value);
	if (!Array.isArray(parsed)) {
		throw new Error(`${label} 必须是数组`);
	}
	return parsed.map((item, index) => {
		if (typeof item !== "string" || item.length === 0) {
			throw new Error(`${label}[${index}] 必须是非空字符串`);
		}
		return item;
	});
}

function rowToSceneArchive(row: SceneArchiveRow): SceneArchive {
	const label = `楼层 ${row.end_node_id} 的场次归档`;
	if (!isSceneBoundary(row.boundary)) {
		throw new Error(`${label}.boundary 不合法：${row.boundary}`);
	}
	return {
		endNodeId: row.end_node_id,
		storyId: row.story_id,
		startNodeId: row.start_node_id,
		floorCount: row.floor_count,
		boundary: row.boundary,
		summary: row.summary,
		present: readStringArray(row.present, `${label}.present`),
		profiles: assertSceneProfileUpdates(
			parseJsonUnknown(row.profiles),
			`${label}.profiles`,
		),
		informed: assertSceneInformedList(
			parseJsonUnknown(row.informed),
			`${label}.informed`,
		),
		stateChanges: assertSceneStateChanges(
			parseJsonUnknown(row.state_changes),
			`${label}.stateChanges`,
		),
		cluesOpened: readStringArray(row.clues_opened, `${label}.cluesOpened`),
		cluesClosed: readStringArray(row.clues_closed, `${label}.cluesClosed`),
		createdAt: row.created_at,
	};
}

/**
 * 知情记录只能引用当前路径上更早的已归档场次；引用同一场或未来场次时
 * 推导出的知情关系不成立，所以在写入前拒绝。
 */
function assertSceneArchiveInformedReferences(
	informed: readonly SceneInformed[],
	getArchive: (endNodeId: string) => SceneArchive | null,
	endPosition: number,
	path: readonly { readonly id: string }[],
): void {
	for (const entry of informed) {
		const factPosition = path.findIndex((node) => node.id === entry.factId);
		if (factPosition === -1 || factPosition >= endPosition) {
			throw new Error(
				`场次归档.informed 的 factId 必须是当前路径上更早的楼层：${entry.factId}`,
			);
		}
		if (getArchive(entry.factId) === null) {
			throw new Error(
				`场次归档.informed 的 factId 还没有归档：${entry.factId}`,
			);
		}
	}
}

function rowToSceneControl(row: SceneControlRow): SceneControl {
	const kind = assertSceneControlKind(
		row.kind,
		`楼层 ${row.node_id} 的场面控制种类`,
	);
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		kind,
		payload: assertSceneControlPayload(
			kind,
			parseJsonUnknown(row.payload),
			`楼层 ${row.node_id} 的场面控制载荷`,
		),
		createdAt: row.created_at,
	};
}

export function saveMemoryEventQuotes(
	db: Database.Database,
	storyId: string,
	items: readonly { eventId: string; quote: string }[],
): void {
	const insert = db.prepare(
		"INSERT OR IGNORE INTO memory_event_quotes (event_id, story_id, quote) VALUES (?, ?, ?)",
	);
	db.transaction(() => {
		for (const item of items) insert.run(item.eventId, storyId, item.quote);
	})();
}

export function getMemoryEventQuotes(
	db: Database.Database,
	storyId: string,
): Map<string, string> {
	const rows = db
		.prepare(
			"SELECT event_id, quote FROM memory_event_quotes WHERE story_id = ?",
		)
		.all(storyId) as { event_id: string; quote: string }[];
	return new Map(rows.map((row) => [row.event_id, row.quote] as const));
}

export function recordMemoryRejection(
	db: Database.Database,
	input: {
		storyId: string;
		nodeId: string | null;
		kind: string;
		text: string;
		reason: string;
	},
): void {
	db.prepare(
		`INSERT INTO memory_rejections (story_id, node_id, kind, text, reason, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`,
	).run(
		input.storyId,
		input.nodeId,
		input.kind,
		input.text,
		input.reason,
		new Date().toISOString(),
	);
}

export function listMemoryRejections(
	db: Database.Database,
	storyId: string,
	limit = 50,
): {
	id: number;
	nodeId: string | null;
	kind: string;
	text: string;
	reason: string;
	createdAt: string;
}[] {
	const rows = db
		.prepare(
			"SELECT * FROM memory_rejections WHERE story_id = ? ORDER BY id DESC LIMIT ?",
		)
		.all(storyId, limit) as {
		id: number;
		node_id: string | null;
		kind: string;
		text: string;
		reason: string;
		created_at: string;
	}[];
	return rows.map((row) => ({
		id: row.id,
		nodeId: row.node_id,
		kind: row.kind,
		text: row.text,
		reason: row.reason,
		createdAt: row.created_at,
	}));
}

export function saveSceneArchive(
	db: Database.Database,
	deps: StoreRepoDeps,
	input: NewSceneArchive,
): SceneArchive {
	const normalised = assertNewSceneArchive(input);
	const end = deps.nodes.getNode(normalised.endNodeId);
	if (!end) {
		throw new Error(`楼层节点不存在：${normalised.endNodeId}`);
	}
	if (end.storyId !== normalised.storyId) {
		throw new Error(
			`场次归档的 storyId 与结束楼层所属故事不一致：${normalised.storyId}`,
		);
	}
	if (end.role !== "assistant") {
		throw new Error(`场次归档只能挂在助手楼层上：${normalised.endNodeId}`);
	}
	const start = deps.nodes.getNode(normalised.startNodeId);
	if (!start) {
		throw new Error(`楼层节点不存在：${normalised.startNodeId}`);
	}
	if (start.storyId !== normalised.storyId) {
		throw new Error(
			`场次归档的起始楼层 ${normalised.startNodeId} 属于另一个故事`,
		);
	}
	if (start.role !== "assistant") {
		throw new Error(
			`场次归档的起始楼层必须是助手楼层：${normalised.startNodeId}`,
		);
	}
	const path = deps.nodes.getPathToNode(normalised.endNodeId);
	const endPosition = path.findIndex(
		(node) => node.id === normalised.endNodeId,
	);
	const startPosition = path.findIndex(
		(node) => node.id === normalised.startNodeId,
	);
	if (startPosition === -1) {
		throw new Error(
			`场次归档的起始楼层 ${normalised.startNodeId} 不在结束楼层 ${normalised.endNodeId} 的路径上`,
		);
	}
	assertSceneArchiveInformedReferences(
		normalised.informed,
		(endNodeId) => getSceneArchive(db, deps, endNodeId),
		endPosition,
		path,
	);
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "场次归档的创建时间");
	const previousSummary = getSceneArchive(
		db,
		deps,
		normalised.endNodeId,
	)?.summary;
	const lockedSummary = deps.playerEdits.getLockedEditValue(
		normalised.storyId,
		"summary",
		normalised.endNodeId,
		normalised.endNodeId,
	);
	const playerSummary =
		isJsonObject(lockedSummary) &&
		typeof lockedSummary.text === "string" &&
		lockedSummary.text.trim().length > 0
			? lockedSummary.text
			: null;
	// 锁定时保留上一份自动摘要：玩家的版本由投影叠加显示，恢复时还能回到自动内容。
	const summary =
		playerSummary === null
			? normalised.summary
			: (previousSummary ?? normalised.summary);
	db.prepare(
		`INSERT INTO scene_archives
			(end_node_id, story_id, start_node_id, floor_count, boundary,
			 summary, present, profiles, informed, state_changes,
			 clues_opened, clues_closed, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (end_node_id) DO UPDATE SET
			start_node_id = excluded.start_node_id,
			floor_count = excluded.floor_count,
			boundary = excluded.boundary,
			summary = excluded.summary,
			present = excluded.present,
			profiles = excluded.profiles,
			informed = excluded.informed,
			state_changes = excluded.state_changes,
			clues_opened = excluded.clues_opened,
			clues_closed = excluded.clues_closed,
			created_at = excluded.created_at`,
	).run(
		normalised.endNodeId,
		normalised.storyId,
		normalised.startNodeId,
		normalised.floorCount,
		normalised.boundary,
		summary,
		JSON.stringify(normalised.present),
		JSON.stringify(normalised.profiles),
		JSON.stringify(normalised.informed),
		JSON.stringify(normalised.stateChanges),
		JSON.stringify(normalised.cluesOpened),
		JSON.stringify(normalised.cluesClosed),
		createdAt,
	);
	if (playerSummary !== null && previousSummary !== normalised.summary) {
		recordMemoryRejection(db, {
			storyId: normalised.storyId,
			nodeId: normalised.endNodeId,
			kind: "summary",
			text: normalised.summary,
			reason: "场次摘要被玩家锁定，后台整理的内容只留作未采用的版本",
		});
	}
	return { ...normalised, summary, createdAt };
}

export function getSceneArchive(
	db: Database.Database,
	deps: StoreRepoDeps,
	endNodeId: string,
): SceneArchive | null {
	if (!deps.nodes.getNode(endNodeId)) {
		throw new Error(`楼层节点不存在：${endNodeId}`);
	}
	const row = db
		.prepare("SELECT * FROM scene_archives WHERE end_node_id = ?")
		.get(endNodeId) as SceneArchiveRow | undefined;
	return row === undefined ? null : rowToSceneArchive(row);
}

export function listSceneArchivesAlongPath(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): SceneArchive[] {
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const rows = db
		.prepare(
			`WITH RECURSIVE chain(node_id, depth) AS (
				SELECT id, 0 FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.parent_id, chain.depth + 1
				FROM nodes JOIN chain ON nodes.id = chain.node_id
				WHERE nodes.parent_id IS NOT NULL
			)
			SELECT scene_archives.*
			FROM scene_archives JOIN chain ON scene_archives.end_node_id = chain.node_id
			ORDER BY chain.depth DESC`,
		)
		.all(nodeId) as SceneArchiveRow[];
	return rows.map(rowToSceneArchive);
}

export function saveSceneControl(
	db: Database.Database,
	deps: StoreRepoDeps,
	input: NewSceneControl,
): SceneControl {
	assertNonEmptyString(input.storyId, "场面控制的故事 id");
	assertNonEmptyString(input.nodeId, "场面控制的楼层 id");
	const node = deps.nodes.getNode(input.nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${input.nodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(
			`场面控制的 storyId 与楼层所属故事不一致：${input.storyId}`,
		);
	}
	const kind = assertSceneControlKind(input.kind);
	const payload = assertSceneControlPayload(
		kind,
		input.payload,
		"场面控制的载荷",
	);
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "场面控制的创建时间");
	db.prepare(
		`INSERT INTO scene_controls (node_id, story_id, kind, payload, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (node_id, kind) DO UPDATE SET
			payload = excluded.payload,
			created_at = excluded.created_at`,
	).run(input.nodeId, input.storyId, kind, JSON.stringify(payload), createdAt);
	return {
		nodeId: input.nodeId,
		storyId: input.storyId,
		kind,
		payload,
		createdAt,
	};
}

export function getSceneControl(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
	kind: SceneControlKind,
): SceneControl | null {
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const row = db
		.prepare("SELECT * FROM scene_controls WHERE node_id = ? AND kind = ?")
		.get(nodeId, assertSceneControlKind(kind)) as SceneControlRow | undefined;
	return row === undefined ? null : rowToSceneControl(row);
}

export function listSceneControlKindsOnPath(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
	kind: SceneControlKind,
): ReadonlySet<string> {
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const rows = db
		.prepare(
			`WITH RECURSIVE chain(node_id) AS (
				SELECT id FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.parent_id
				FROM nodes JOIN chain ON nodes.id = chain.node_id
				WHERE nodes.parent_id IS NOT NULL
			)
			SELECT scene_controls.node_id
			FROM scene_controls JOIN chain ON scene_controls.node_id = chain.node_id
			WHERE scene_controls.kind = ?`,
		)
		.all(nodeId, assertSceneControlKind(kind)) as {
		readonly node_id: string;
	}[];
	return new Set(rows.map((row) => row.node_id));
}
