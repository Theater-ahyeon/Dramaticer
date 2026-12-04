import type Database from "better-sqlite3";
import {
	type DirectorBeatState,
	type DirectorPlan,
	type DirectorPlanEntries,
	type DirectorPlanMergeResult,
	type DirectorPlanMergeSource,
	type DirectorPlanSource,
	type NewDirectorBeatStateInput,
	type StoredDirectorArc,
	type StoredDirectorBeat,
	type StoredDirectorSequence,
	isDirectorPlanSource,
	parseDirectorPlan,
} from "../../domain/director-plan.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface StoryArcRow {
	readonly story_id: string;
	readonly arc_id: string;
	readonly title: string;
	readonly through_line: string;
	readonly difficulty: number;
	readonly red_lines: string;
	readonly source: string;
	readonly ordinal: number;
	readonly created_at: string;
	readonly updated_at: string;
}

interface StorySequenceRow {
	readonly story_id: string;
	readonly sequence_id: string;
	readonly arc_id: string;
	readonly ordinal: number;
	readonly title: string;
	readonly source: string;
	readonly created_at: string;
	readonly updated_at: string;
}

interface StoryBeatRow {
	readonly story_id: string;
	readonly beat_id: string;
	readonly sequence_id: string;
	readonly ordinal: number;
	readonly goal: string;
	readonly entry_signs: string;
	readonly fit_points: string;
	readonly source: string;
	readonly created_at: string;
	readonly updated_at: string;
}

interface DirectorBeatStateRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly beat_id: string;
	readonly completed: number;
	readonly created_at: string;
}

function parseStoredStringArray(value: string, label: string): string[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) {
		throw new Error(`${label} 不是字符串数组`);
	}
	return parsed.map((item, index) => {
		if (typeof item !== "string") {
			throw new Error(`${label}[${index}] 必须是字符串`);
		}
		return item;
	});
}

function rowToStoredDirectorArc(row: StoryArcRow): StoredDirectorArc {
	if (!isDirectorPlanSource(row.source)) {
		throw new Error(`弧线 ${row.arc_id} 的来源不合法：${row.source}`);
	}
	return {
		id: row.arc_id,
		title: row.title,
		throughLine: row.through_line,
		difficulty: row.difficulty,
		redLines: parseStoredStringArray(
			row.red_lines,
			`弧线 ${row.arc_id} 的 redLines`,
		),
		source: row.source,
		ordinal: row.ordinal,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function rowToStoredDirectorSequence(
	row: StorySequenceRow,
): StoredDirectorSequence {
	if (!isDirectorPlanSource(row.source)) {
		throw new Error(`序列 ${row.sequence_id} 的来源不合法：${row.source}`);
	}
	return {
		id: row.sequence_id,
		arcId: row.arc_id,
		title: row.title,
		source: row.source,
		ordinal: row.ordinal,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function rowToStoredDirectorBeat(row: StoryBeatRow): StoredDirectorBeat {
	if (!isDirectorPlanSource(row.source)) {
		throw new Error(`节拍 ${row.beat_id} 的来源不合法：${row.source}`);
	}
	return {
		id: row.beat_id,
		sequenceId: row.sequence_id,
		goal: row.goal,
		entrySigns: parseStoredStringArray(
			row.entry_signs,
			`节拍 ${row.beat_id} 的 entrySigns`,
		),
		fitPoints: parseStoredStringArray(
			row.fit_points,
			`节拍 ${row.beat_id} 的 fitPoints`,
		),
		source: row.source,
		ordinal: row.ordinal,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function rowToDirectorBeatState(row: DirectorBeatStateRow): DirectorBeatState {
	if (row.completed !== 0 && row.completed !== 1) {
		throw new Error(`楼层 ${row.node_id} 的拍状态 completed 不是 0 或 1`);
	}
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		beatId: row.beat_id,
		completed: row.completed === 1,
		createdAt: row.created_at,
	};
}

export function listDirectorPlanEntries(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
): DirectorPlanEntries {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const arcRows = db
		.prepare(
			"SELECT * FROM story_arcs WHERE story_id = ? ORDER BY ordinal ASC, arc_id ASC",
		)
		.all(storyId) as StoryArcRow[];
	const sequenceRows = db
		.prepare(
			"SELECT * FROM story_sequences WHERE story_id = ? ORDER BY ordinal ASC, sequence_id ASC",
		)
		.all(storyId) as StorySequenceRow[];
	const beatRows = db
		.prepare(
			"SELECT * FROM story_beats WHERE story_id = ? ORDER BY ordinal ASC, beat_id ASC",
		)
		.all(storyId) as StoryBeatRow[];
	return {
		arcs: arcRows.map(rowToStoredDirectorArc),
		sequences: sequenceRows.map(rowToStoredDirectorSequence),
		beats: beatRows.map(rowToStoredDirectorBeat),
	};
}

export function replaceDirectorPlan(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
	plan: DirectorPlan,
	source: DirectorPlanSource = "player",
): void {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	if (!isDirectorPlanSource(source)) {
		throw new Error(`导演计划的来源不合法：${String(source)}`);
	}
	const normalized = parseDirectorPlan(plan);
	const now = new Date().toISOString();
	const insertArc = db.prepare(
		`INSERT INTO story_arcs
			(story_id, arc_id, title, through_line, difficulty, red_lines, source, ordinal, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const insertSequence = db.prepare(
		`INSERT INTO story_sequences
			(story_id, sequence_id, arc_id, ordinal, title, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const insertBeat = db.prepare(
		`INSERT INTO story_beats
			(story_id, beat_id, sequence_id, ordinal, goal, entry_signs, fit_points, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	db.transaction(() => {
		db.prepare("DELETE FROM story_beats WHERE story_id = ?").run(storyId);
		db.prepare("DELETE FROM story_sequences WHERE story_id = ?").run(storyId);
		db.prepare("DELETE FROM story_arcs WHERE story_id = ?").run(storyId);
		normalized.arcs.forEach((arc, arcIndex) => {
			insertArc.run(
				storyId,
				arc.id,
				arc.title,
				arc.throughLine,
				arc.difficulty,
				JSON.stringify(arc.redLines),
				source,
				arcIndex,
				now,
				now,
			);
			arc.sequences.forEach((sequence, sequenceIndex) => {
				insertSequence.run(
					storyId,
					sequence.id,
					arc.id,
					sequenceIndex,
					sequence.title,
					source,
					now,
					now,
				);
				sequence.beats.forEach((beat, beatIndex) => {
					insertBeat.run(
						storyId,
						beat.id,
						sequence.id,
						beatIndex,
						beat.goal,
						JSON.stringify(beat.entrySigns),
						JSON.stringify(beat.fitPoints),
						source,
						now,
						now,
					);
				});
			});
		});
	})();
}

export function mergeDirectorPlan(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
	plan: DirectorPlan,
	source: DirectorPlanMergeSource,
): DirectorPlanMergeResult {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	if (source !== "model" && source !== "import") {
		throw new Error(
			`合并导演计划的来源只能是 model 或 import，实际为 ${String(source)}`,
		);
	}
	const normalized = parseDirectorPlan(plan);
	const now = new Date().toISOString();
	const insertArc = db.prepare(
		`INSERT INTO story_arcs
			(story_id, arc_id, title, through_line, difficulty, red_lines, source, ordinal, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const updateArc = db.prepare(
		`UPDATE story_arcs
		SET title = ?, through_line = ?, difficulty = ?, red_lines = ?,
			source = ?, updated_at = ?
		WHERE story_id = ? AND arc_id = ?`,
	);
	const insertSequence = db.prepare(
		`INSERT INTO story_sequences
			(story_id, sequence_id, arc_id, ordinal, title, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const updateSequence = db.prepare(
		`UPDATE story_sequences SET title = ?, source = ?, updated_at = ?
		WHERE story_id = ? AND sequence_id = ?`,
	);
	const insertBeat = db.prepare(
		`INSERT INTO story_beats
			(story_id, beat_id, sequence_id, ordinal, goal, entry_signs, fit_points, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const updateBeat = db.prepare(
		`UPDATE story_beats
		SET goal = ?, entry_signs = ?, fit_points = ?, source = ?, updated_at = ?
		WHERE story_id = ? AND beat_id = ?`,
	);
	return db.transaction((): DirectorPlanMergeResult => {
		const arcRows = new Map<string, StoryArcRow>();
		for (const row of db
			.prepare("SELECT * FROM story_arcs WHERE story_id = ?")
			.all(storyId) as StoryArcRow[]) {
			arcRows.set(row.arc_id, row);
		}
		const sequenceRows = new Map<string, StorySequenceRow>();
		const nextSequenceOrdinal = new Map<string, number>();
		for (const row of db
			.prepare("SELECT * FROM story_sequences WHERE story_id = ?")
			.all(storyId) as StorySequenceRow[]) {
			sequenceRows.set(row.sequence_id, row);
			nextSequenceOrdinal.set(
				row.arc_id,
				Math.max(nextSequenceOrdinal.get(row.arc_id) ?? 0, row.ordinal + 1),
			);
		}
		const beatRows = new Map<string, StoryBeatRow>();
		const nextBeatOrdinal = new Map<string, number>();
		for (const row of db
			.prepare("SELECT * FROM story_beats WHERE story_id = ?")
			.all(storyId) as StoryBeatRow[]) {
			beatRows.set(row.beat_id, row);
			nextBeatOrdinal.set(
				row.sequence_id,
				Math.max(nextBeatOrdinal.get(row.sequence_id) ?? 0, row.ordinal + 1),
			);
		}
		let nextArcOrdinal = 0;
		for (const row of arcRows.values()) {
			nextArcOrdinal = Math.max(nextArcOrdinal, row.ordinal + 1);
		}
		let inserted = 0;
		let updated = 0;
		let skipped = 0;
		for (const arc of normalized.arcs) {
			const existingArc = arcRows.get(arc.id);
			if (existingArc === undefined) {
				insertArc.run(
					storyId,
					arc.id,
					arc.title,
					arc.throughLine,
					arc.difficulty,
					JSON.stringify(arc.redLines),
					source,
					nextArcOrdinal,
					now,
					now,
				);
				nextArcOrdinal += 1;
				inserted += 1;
				nextSequenceOrdinal.set(arc.id, 0);
			} else if (existingArc.source === "player") {
				skipped += 1;
			} else {
				updateArc.run(
					arc.title,
					arc.throughLine,
					arc.difficulty,
					JSON.stringify(arc.redLines),
					source,
					now,
					storyId,
					arc.id,
				);
				updated += 1;
			}
			for (const sequence of arc.sequences) {
				const existingSequence = sequenceRows.get(sequence.id);
				if (existingSequence === undefined) {
					const ordinal = nextSequenceOrdinal.get(arc.id) ?? 0;
					insertSequence.run(
						storyId,
						sequence.id,
						arc.id,
						ordinal,
						sequence.title,
						source,
						now,
						now,
					);
					nextSequenceOrdinal.set(arc.id, ordinal + 1);
					inserted += 1;
					nextBeatOrdinal.set(sequence.id, 0);
				} else {
					if (existingSequence.arc_id !== arc.id) {
						throw new Error(
							`序列 ${sequence.id} 已属于弧线 ${existingSequence.arc_id}，不能改挂到 ${arc.id}`,
						);
					}
					if (existingSequence.source === "player") {
						skipped += 1;
					} else {
						updateSequence.run(
							sequence.title,
							source,
							now,
							storyId,
							sequence.id,
						);
						updated += 1;
					}
				}
				for (const beat of sequence.beats) {
					const existingBeat = beatRows.get(beat.id);
					if (existingBeat === undefined) {
						const ordinal = nextBeatOrdinal.get(sequence.id) ?? 0;
						insertBeat.run(
							storyId,
							beat.id,
							sequence.id,
							ordinal,
							beat.goal,
							JSON.stringify(beat.entrySigns),
							JSON.stringify(beat.fitPoints),
							source,
							now,
							now,
						);
						nextBeatOrdinal.set(sequence.id, ordinal + 1);
						inserted += 1;
					} else {
						if (existingBeat.sequence_id !== sequence.id) {
							throw new Error(
								`节拍 ${beat.id} 已属于序列 ${existingBeat.sequence_id}，不能改挂到 ${sequence.id}`,
							);
						}
						if (existingBeat.source === "player") {
							skipped += 1;
						} else {
							updateBeat.run(
								beat.goal,
								JSON.stringify(beat.entrySigns),
								JSON.stringify(beat.fitPoints),
								source,
								now,
								storyId,
								beat.id,
							);
							updated += 1;
						}
					}
				}
			}
		}
		return { inserted, updated, skipped };
	})();
}

export function getDirectorBeatState(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): DirectorBeatState | null {
	assertNonEmptyString(nodeId, "楼层节点 id");
	const node = deps.nodes.getNode(nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const row = db
		.prepare("SELECT * FROM director_beat_states WHERE node_id = ?")
		.get(nodeId) as DirectorBeatStateRow | undefined;
	if (row === undefined) return null;
	if (row.story_id !== node.storyId) {
		throw new Error(`楼层 ${nodeId} 的拍状态与楼层所属故事不一致`);
	}
	return rowToDirectorBeatState(row);
}

export function saveDirectorBeatState(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: NewDirectorBeatStateInput,
): DirectorBeatState {
	if (input === null || typeof input !== "object" || Array.isArray(input)) {
		throw new Error("拍状态必须是对象");
	}
	assertNonEmptyString(input.nodeId, "拍状态的 nodeId");
	assertNonEmptyString(input.storyId, "拍状态的 storyId");
	if (!storyExists(input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	const node = deps.nodes.getNode(input.nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${input.nodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(
			`拍状态的 storyId 与楼层节点所属故事不一致：${input.storyId}`,
		);
	}
	assertNonEmptyString(input.beatId, "拍状态的 beatId");
	if (typeof input.completed !== "boolean") {
		throw new Error("拍状态的 completed 必须是布尔值");
	}
	const beat = db
		.prepare(
			"SELECT 1 AS found FROM story_beats WHERE story_id = ? AND beat_id = ?",
		)
		.get(input.storyId, input.beatId) as { readonly found: number } | undefined;
	if (beat === undefined) {
		throw new Error(`节拍不存在：${input.beatId}`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "拍状态的 createdAt");
	db.prepare(
		`INSERT INTO director_beat_states
			(node_id, story_id, beat_id, completed, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(node_id) DO UPDATE SET
			beat_id = excluded.beat_id,
			completed = excluded.completed,
			created_at = excluded.created_at`,
	).run(
		input.nodeId,
		input.storyId,
		input.beatId,
		input.completed ? 1 : 0,
		createdAt,
	);
	return {
		nodeId: input.nodeId,
		storyId: input.storyId,
		beatId: input.beatId,
		completed: input.completed,
		createdAt,
	};
}

export function listDirectorBeatStatesAlongPath(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): DirectorBeatState[] {
	assertNonEmptyString(nodeId, "楼层节点 id");
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const rows = db
		.prepare(
			`WITH RECURSIVE path(node_id, depth) AS (
				SELECT id, 0 FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.parent_id, path.depth + 1
				FROM path JOIN nodes ON nodes.id = path.node_id
				WHERE nodes.parent_id IS NOT NULL
			)
			SELECT s.*
			FROM director_beat_states AS s
			JOIN path ON path.node_id = s.node_id
			ORDER BY path.depth ASC`,
		)
		.all(nodeId) as DirectorBeatStateRow[];
	return rows.map(rowToDirectorBeatState);
}
