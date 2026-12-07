import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	type DirectorCandidateAction,
	type DirectorNoteEntry,
	type DirectorNoteRecord,
	type NewDirectorNoteInput,
	type ReplaceDirectorCandidateActionsOptions,
	applyDirectorNoteDiffs,
	assertDirectorNoteDiffs,
	isDirectorCandidateKind,
} from "../../domain/director-notes.js";
import {
	type NewPlotNoteInput,
	type PlotNote,
	isPlotNoteStatus,
} from "../../domain/memory.js";
import { parseJsonUnknown } from "../json-value.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface DirectorNoteRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly diffs: string;
	readonly created_at: string;
}

interface PlotNoteRow {
	readonly id: string;
	readonly story_id: string;
	readonly source_node_id: string;
	readonly text: string;
	readonly status: string;
	readonly created_at: string;
	readonly fulfilled_at: string | null;
}

interface DirectorCandidateActionRow {
	readonly id: string;
	readonly story_id: string;
	readonly node_id: string;
	readonly ordinal: number;
	readonly kind: string;
	readonly text: string;
	readonly created_at: string;
}

interface NormalisedPlotNote {
	readonly id: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly text: string;
	readonly createdAt: string;
}

function rowToDirectorNote(row: DirectorNoteRow): DirectorNoteRecord {
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		diffs: assertDirectorNoteDiffs(
			parseJsonUnknown(row.diffs),
			`楼层 ${row.node_id} 的导演手记`,
		),
		createdAt: row.created_at,
	};
}

function rowToPlotNote(row: PlotNoteRow): PlotNote {
	if (!isPlotNoteStatus(row.status)) {
		throw new Error(`剧情笔记 ${row.id} 的状态不合法：${row.status}`);
	}
	return {
		id: row.id,
		storyId: row.story_id,
		sourceNodeId: row.source_node_id,
		text: row.text,
		status: row.status,
		createdAt: row.created_at,
		fulfilledAt: row.fulfilled_at,
	};
}

function rowToDirectorCandidateAction(
	row: DirectorCandidateActionRow,
): DirectorCandidateAction {
	if (!isDirectorCandidateKind(row.kind)) {
		throw new Error(`候选行动 ${row.id} 的 kind 不合法：${row.kind}`);
	}
	return {
		id: row.id,
		storyId: row.story_id,
		nodeId: row.node_id,
		ordinal: row.ordinal,
		kind: row.kind,
		text: row.text,
		createdAt: row.created_at,
	};
}

function normalisePlotNote(
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: NewPlotNoteInput,
	index: number,
): NormalisedPlotNote {
	const label = `剧情笔记[${index}]`;
	if (input === null || typeof input !== "object" || Array.isArray(input)) {
		throw new Error(`${label} 必须是对象`);
	}
	assertNonEmptyString(input.storyId, `${label} 的 storyId`);
	if (!storyExists(input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	assertNonEmptyString(input.sourceNodeId, `${label} 的 sourceNodeId`);
	const node = deps.nodes.getNode(input.sourceNodeId);
	if (!node) {
		throw new Error(`${label} 指向的楼层节点不存在：${input.sourceNodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(
			`${label} 的 storyId 与楼层节点所属故事不一致：${input.storyId}`,
		);
	}
	if (typeof input.text !== "string") {
		throw new Error(`${label} 的 text 必须是字符串`);
	}
	const text = input.text.trim();
	if (text.length === 0) {
		throw new Error(`${label} 的 text 不能是空字符串`);
	}
	const id = input.id ?? randomUUID();
	assertNonEmptyString(id, `${label} 的 id`);
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, `${label} 的 createdAt`);
	return {
		id,
		storyId: input.storyId,
		sourceNodeId: input.sourceNodeId,
		text,
		createdAt,
	};
}

export function saveDirectorNotes(
	db: Database.Database,
	deps: StoreRepoDeps,
	input: NewDirectorNoteInput,
): DirectorNoteRecord {
	assertNonEmptyString(input.nodeId, "导演手记的楼层 id");
	assertNonEmptyString(input.storyId, "导演手记的故事 id");
	const node = deps.nodes.getNode(input.nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${input.nodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(
			`导演手记的 storyId 与楼层所属故事不一致：${input.storyId}`,
		);
	}
	const diffs = assertDirectorNoteDiffs(input.diffs, "导演手记的 diffs");
	if (diffs.length === 0) {
		throw new Error("导演手记的 diffs 至少要有一条");
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "导演手记的创建时间");
	db.prepare(
		`INSERT INTO director_notes (node_id, story_id, diffs, created_at)
		VALUES (?, ?, ?, ?)`,
	).run(input.nodeId, input.storyId, JSON.stringify(diffs), createdAt);
	return { nodeId: input.nodeId, storyId: input.storyId, diffs, createdAt };
}

export function getDirectorNotes(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): DirectorNoteRecord | null {
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const row = db
		.prepare("SELECT * FROM director_notes WHERE node_id = ?")
		.get(nodeId) as DirectorNoteRow | undefined;
	return row === undefined ? null : rowToDirectorNote(row);
}

export function readDirectorNoteEntries(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): DirectorNoteEntry[] {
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
			SELECT director_notes.*
			FROM director_notes JOIN chain ON director_notes.node_id = chain.node_id
			ORDER BY chain.depth DESC`,
		)
		.all(nodeId) as DirectorNoteRow[];
	let entries: DirectorNoteEntry[] = [];
	for (const row of rows) {
		entries = applyDirectorNoteDiffs(entries, rowToDirectorNote(row).diffs);
	}
	return entries;
}

export function insertPlotNotes(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	inputs: readonly NewPlotNoteInput[],
): PlotNote[] {
	if (!Array.isArray(inputs)) {
		throw new Error("剧情笔记必须是数组");
	}
	if (inputs.length === 0) return [];
	const normalised = inputs.map((input, index) =>
		normalisePlotNote(deps, storyExists, input, index),
	);
	const insert = db.prepare(
		`INSERT INTO plot_notes
			(id, story_id, source_node_id, text, status, created_at, fulfilled_at)
		VALUES (?, ?, ?, ?, 'open', ?, NULL)`,
	);
	const created: PlotNote[] = [];
	db.transaction(() => {
		for (const note of normalised) {
			insert.run(
				note.id,
				note.storyId,
				note.sourceNodeId,
				note.text,
				note.createdAt,
			);
			created.push({
				id: note.id,
				storyId: note.storyId,
				sourceNodeId: note.sourceNodeId,
				text: note.text,
				status: "open",
				createdAt: note.createdAt,
				fulfilledAt: null,
			});
		}
	})();
	return created;
}

export function getOpenPlotNotes(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
): PlotNote[] {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const rows = db
		.prepare(
			`SELECT * FROM plot_notes
			WHERE story_id = ? AND status = 'open'
			ORDER BY row_id ASC`,
		)
		.all(storyId) as PlotNoteRow[];
	return rows.map(rowToPlotNote);
}

export function fulfillPlotNote(
	db: Database.Database,
	noteId: string,
	at: string,
): PlotNote {
	assertNonEmptyString(noteId, "剧情笔记 id");
	assertNonEmptyString(at, "兑现时间");
	const row = db.prepare("SELECT * FROM plot_notes WHERE id = ?").get(noteId) as
		| PlotNoteRow
		| undefined;
	if (!row) {
		throw new Error(`剧情笔记不存在：${noteId}`);
	}
	const note = rowToPlotNote(row);
	if (note.status !== "open") {
		throw new Error(`剧情笔记已经兑现：${noteId}`);
	}
	db.prepare(
		"UPDATE plot_notes SET status = 'fulfilled', fulfilled_at = ? WHERE id = ?",
	).run(at, noteId);
	return { ...note, status: "fulfilled", fulfilledAt: at };
}

export function countPlotNotesForNode(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): number {
	assertNonEmptyString(nodeId, "楼层节点 id");
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const row = db
		.prepare(
			"SELECT COUNT(*) AS count FROM plot_notes WHERE source_node_id = ?",
		)
		.get(nodeId) as { readonly count: number };
	return row.count;
}

export function replaceDirectorCandidateActions(
	db: Database.Database,
	deps: StoreRepoDeps,
	input: ReplaceDirectorCandidateActionsOptions,
): DirectorCandidateAction[] {
	assertNonEmptyString(input.storyId, "候选行动的故事 id");
	assertNonEmptyString(input.nodeId, "候选行动的楼层 id");
	const node = deps.nodes.getNode(input.nodeId);
	if (node === null) {
		throw new Error(`楼层节点不存在：${input.nodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(
			`候选行动的 storyId 与楼层所属故事不一致：${input.storyId}`,
		);
	}
	if (!Array.isArray(input.actions) || input.actions.length === 0) {
		throw new Error("候选行动至少需要一条");
	}
	for (const action of input.actions) {
		if (!isDirectorCandidateKind(action.kind)) {
			throw new Error(`候选行动的 kind 不合法：${String(action.kind)}`);
		}
		if (typeof action.text !== "string" || action.text.trim().length === 0) {
			throw new Error("候选行动的正文必须是非空字符串");
		}
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "候选行动的创建时间");
	const insert = db.prepare(
		`INSERT INTO director_candidate_actions
			(id, story_id, node_id, ordinal, kind, text, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
	);
	return db.transaction((): DirectorCandidateAction[] => {
		db.prepare("DELETE FROM director_candidate_actions WHERE node_id = ?").run(
			input.nodeId,
		);
		input.actions.forEach((action, ordinal) => {
			insert.run(
				randomUUID(),
				input.storyId,
				input.nodeId,
				ordinal,
				action.kind,
				action.text.trim(),
				createdAt,
			);
		});
		return listDirectorCandidateActions(db, deps, input.nodeId);
	})();
}

export function listDirectorCandidateActions(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): DirectorCandidateAction[] {
	assertNonEmptyString(nodeId, "楼层节点 id");
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const rows = db
		.prepare(
			"SELECT * FROM director_candidate_actions WHERE node_id = ? ORDER BY ordinal ASC",
		)
		.all(nodeId) as DirectorCandidateActionRow[];
	return rows.map(rowToDirectorCandidateAction);
}
