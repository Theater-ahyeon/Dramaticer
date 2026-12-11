// StoryStore 的领域仓储：记忆事件、分块、向量与检索（refactor/05）。
// 公开方法由 StoryStore 原样委托过来，签名不变；跨领域调用经窄依赖注入。
import { randomUUID } from "node:crypto";
import {
	DEFAULT_MEMORY_EVENT_LIMIT,
	DEFAULT_MEMORY_EVENT_SOURCE,
	type GetEventsForPathOptions,
	MAX_MEMORY_EVENT_LIMIT,
	type MemoryEvent,
	type NewMemoryEventInput,
} from "../../domain/memory.js";
import { StoreRepo } from "./base.js";
import {
	type EntitySummaryCacheEntry,
	type NewNotebookVersion,
	type NotebookVersion,
	type SaveEntitySummaryCacheInput,
	appendNotebookVersion,
	listEntitySummaryCache,
	listNotebookVersions,
	saveEntitySummaryCache,
} from "./memory-notebook.js";
import {
	type ChunkSearchMatch,
	type ChunkVectorForNode,
	type ChunkVectorInput,
	type ChunkWithoutVector,
	type SearchChunksOptions,
	type SearchVectorsOptions,
	type StaleVectorStats,
	type VectorSearchMatch,
	countChunkParentsForNode,
	countChunkVectorsForNode,
	countChunksForNode,
	getStaleVectorStats,
	insertChunkVectors,
	listChunkVectorsForNode,
	listChunksMissingVectors,
	listNodeIdsWithStaleVectors,
	markStaleVectorsIfModelChanged,
	requeueStaleEmbeddingsJobs,
	searchChunks,
	searchVectors,
	searchVectorsAsync,
} from "./memory-vectors.js";
import {
	assertNonEmptyString,
	hasCommittedReplayForStory,
	optionalTrimmedString,
	parseStoredNameArray,
} from "./shared.js";

export {
	NOTEBOOK_SECTIONS,
	type EntitySummaryCacheEntry,
	type NewNotebookVersion,
	type NotebookPastEntry,
	type NotebookSection,
	type NotebookVersion,
	type SaveEntitySummaryCacheInput,
} from "./memory-notebook.js";
export type {
	ChunkSearchMatch,
	ChunkVectorForNode,
	ChunkVectorInput,
	ChunkWithoutVector,
	SearchChunksOptions,
	SearchVectorsOptions,
	StaleVectorStats,
	VectorSearchMatch,
} from "./memory-vectors.js";

interface MemoryEventRow {
	readonly id: string;
	readonly story_id: string;
	readonly source_node_id: string;
	readonly ordinal: number;
	readonly story_time: string | null;
	readonly location: string | null;
	readonly participants: string;
	readonly importance: number;
	readonly knowers: string;
	readonly text: string;
	readonly source: string;
	readonly created_at: string;
	readonly replay_generation?: number;
	readonly is_flashback?: number;
}

interface NormalisedMemoryEvent {
	readonly id: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly ordinal: number;
	readonly storyTime: string | null;
	readonly location: string | null;
	readonly participants: readonly string[];
	readonly importance: number;
	readonly knowers: readonly string[];
	readonly text: string;
	readonly source: string;
	readonly createdAt: string;
	readonly explicitGeneration: number | undefined;
	readonly isFlashback: boolean;
}

export interface RecordEventExtractionsInput {
	readonly storyId: string;
	/** 本次窗口内的助手楼层；没有事件的楼层也要传。 */
	readonly nodeIds: readonly string[];
	readonly events: readonly NewMemoryEventInput[];
	readonly createdAt?: string;
	readonly replayGeneration?: number;
}

function effectiveEventsGenSql(nodeIdExpr: string): string {
	return `MAX(
		COALESCE((
			SELECT MAX(me2.replay_generation) FROM memory_events me2
			JOIN replay_runs r ON r.story_id = me2.story_id AND r.replay_generation = me2.replay_generation AND r.status = 'committed'
			WHERE me2.source_node_id = ${nodeIdExpr} AND me2.replay_generation > 0
		), 0),
		COALESCE((
			SELECT MAX(r.replay_generation) FROM replay_run_nodes rn
			JOIN replay_runs r ON r.id = rn.replay_run_id
			WHERE rn.node_id = ${nodeIdExpr} AND rn.events_replayed = 1 AND r.status = 'committed' AND r.replay_generation > 0
		), 0)
	)`;
}

function normaliseNameArray(value: unknown, label: string): string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是字符串数组`);
	}
	return value.map((item, index) => {
		if (typeof item !== "string") {
			throw new Error(`${label}[${index}] 必须是字符串`);
		}
		const trimmed = item.trim();
		if (trimmed.length === 0) {
			throw new Error(`${label}[${index}] 不能是空字符串`);
		}
		return trimmed;
	});
}

function rowToMemoryEvent(row: MemoryEventRow): MemoryEvent {
	const generation = row.replay_generation ?? 0;
	return {
		id: row.id,
		storyId: row.story_id,
		sourceNodeId: row.source_node_id,
		ordinal: row.ordinal,
		storyTime: row.story_time,
		location: row.location,
		participants: parseStoredNameArray(
			row.participants,
			`事件 ${row.id} 的参与者`,
		),
		importance: row.importance,
		knowers: parseStoredNameArray(row.knowers, `事件 ${row.id} 的知情者`),
		text: row.text,
		source: row.source,
		createdAt: row.created_at,
		...(generation > 0 ? { replayGeneration: generation } : {}),
		...(row.is_flashback === 1 ? { isFlashback: true } : {}),
	};
}

export class MemoryRepo extends StoreRepo {
	/** 追加一个记事页版本；版本只追加，回滚也是追加。 */
	appendNotebookVersion(input: NewNotebookVersion): NotebookVersion {
		return appendNotebookVersion(this.db, input);
	}

	/** 按创建顺序列出故事的记事页版本；给了实体时只列这一页。 */
	listNotebookVersions(storyId: string, entityId?: string): NotebookVersion[] {
		return listNotebookVersions(this.db, storyId, entityId);
	}

	/**
	 * 在一个事务里写入某个楼层抽取出的全部事件。任一条非法时整批回滚。
	 */
	insertMemoryEvents(inputs: readonly NewMemoryEventInput[]): MemoryEvent[] {
		if (!Array.isArray(inputs)) {
			throw new Error("事件记忆必须是数组");
		}
		if (inputs.length === 0) return [];
		const normalised = inputs.map((input, index) =>
			this.#normaliseMemoryEvent(input, index),
		);
		const insert = this.db.prepare(
			`INSERT INTO memory_events
				(id, story_id, source_node_id, ordinal, story_time, location,
				 participants, importance, knowers, text, source, created_at, replay_generation, is_flashback)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const nextOrdinalStmt = this.db.prepare(
			"SELECT COALESCE(MAX(ordinal), -1) + 1 AS next_ordinal FROM memory_events WHERE source_node_id = ?",
		);
		const effectiveGenStmt = this.db.prepare(
			`SELECT ${effectiveEventsGenSql("@nodeId")} AS gen`,
		);
		const created: MemoryEvent[] = [];
		this.db.transaction(() => {
			const nextOrdinals = new Map<string, number>();
			const effectiveGens = new Map<string, number>();
			const storyHasReplay = new Map<string, boolean>();
			for (const event of normalised) {
				let generation = event.explicitGeneration;
				if (generation === undefined) {
					generation = effectiveGens.get(event.sourceNodeId);
					if (generation === undefined) {
						let hasReplay = storyHasReplay.get(event.storyId);
						if (hasReplay === undefined) {
							hasReplay = hasCommittedReplayForStory(this.db, event.storyId);
							storyHasReplay.set(event.storyId, hasReplay);
						}
						generation = !hasReplay
							? 0
							: (
									effectiveGenStmt.get({ nodeId: event.sourceNodeId }) as {
										readonly gen: number;
									}
								).gen;
						effectiveGens.set(event.sourceNodeId, generation);
					}
				}
				let ordinal = event.ordinal;
				if (generation > 0) {
					let nextOrd = nextOrdinals.get(event.sourceNodeId);
					if (nextOrd === undefined) {
						nextOrd = (
							nextOrdinalStmt.get(event.sourceNodeId) as {
								readonly next_ordinal: number;
							}
						).next_ordinal;
					}
					ordinal = Math.max(ordinal, nextOrd);
					nextOrdinals.set(event.sourceNodeId, ordinal + 1);
				}
				insert.run(
					event.id,
					event.storyId,
					event.sourceNodeId,
					ordinal,
					event.storyTime,
					event.location,
					JSON.stringify(event.participants),
					event.importance,
					JSON.stringify(event.knowers),
					event.text,
					event.source,
					event.createdAt,
					generation,
					event.isFlashback ? 1 : 0,
				);
				created.push({
					id: event.id,
					storyId: event.storyId,
					sourceNodeId: event.sourceNodeId,
					ordinal,
					storyTime: event.storyTime,
					location: event.location,
					participants: [...event.participants],
					importance: event.importance,
					knowers: [...event.knowers],
					text: event.text,
					source: event.source,
					createdAt: event.createdAt,
					...(generation > 0 ? { replayGeneration: generation } : {}),
					...(event.isFlashback ? { isFlashback: true } : {}),
				});
			}
		})();
		return created;
	}

	/**
	 * 列出已经抽取过事件的楼层：已经写入事件或存在抽取记录。
	 * 抽取记录包含没有抽到事件的楼层，用来避免重复抽取。
	 */
	listExtractedEventNodeIds(storyId: string): string[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const hasReplay = hasCommittedReplayForStory(this.db, storyId);
		const sql = hasReplay
			? `SELECT source_node_id AS id FROM memory_events
				WHERE story_id = ? AND source = ?
					AND (
						replay_generation = 0
						OR EXISTS (
							SELECT 1 FROM replay_runs r
							WHERE r.story_id = memory_events.story_id
								AND r.replay_generation = memory_events.replay_generation
								AND r.status = 'committed'
						)
					)
				UNION
				SELECT node_id AS id FROM event_extractions WHERE story_id = ?`
			: `SELECT source_node_id AS id FROM memory_events
				WHERE story_id = ? AND source = ? AND replay_generation = 0
				UNION
				SELECT node_id AS id FROM event_extractions WHERE story_id = ?`;
		const rows = this.db
			.prepare(sql)
			.all(storyId, DEFAULT_MEMORY_EVENT_SOURCE, storyId) as {
			readonly id: string;
		}[];
		return rows.map((row) => row.id);
	}

	/**
	 * 在一个事务里写入窗口内的全部事件，并把窗口内每个楼层记为已抽取。
	 * 没有事件的楼层同样写入记录，重跑不会再次抽取。
	 */
	recordEventExtractions(input: RecordEventExtractionsInput): void {
		assertNonEmptyString(input.storyId, "故事 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		if (!Array.isArray(input.nodeIds) || input.nodeIds.length === 0) {
			throw new Error("事件抽取窗口的楼层不能为空");
		}
		if (!Array.isArray(input.events)) {
			throw new Error("事件记忆必须是数组");
		}
		const nodeIds = input.nodeIds.map((nodeId, index) => {
			assertNonEmptyString(nodeId, `事件抽取窗口[${index}] 的楼层 id`);
			return nodeId;
		});
		const unique = new Set(nodeIds);
		if (unique.size !== nodeIds.length) {
			throw new Error("事件抽取窗口的楼层重复");
		}
		for (const nodeId of nodeIds) {
			const node = this.deps.nodes.getNode(nodeId);
			if (!node) {
				throw new Error(`事件抽取窗口指向的楼层节点不存在：${nodeId}`);
			}
			if (node.storyId !== input.storyId) {
				throw new Error(
					`事件抽取窗口的 storyId 与楼层节点所属故事不一致：${input.storyId}`,
				);
			}
			if (node.role !== "assistant") {
				throw new Error(`事件抽取窗口只接受助手楼层：${nodeId}`);
			}
		}
		const normalised = input.events.map((event, index) =>
			this.#normaliseMemoryEvent(event, index),
		);
		const counts = new Map<string, number>(nodeIds.map((id) => [id, 0]));
		for (const event of normalised) {
			if (!unique.has(event.sourceNodeId)) {
				throw new Error(`事件 ${event.sourceNodeId} 的来源楼层不在本次窗口内`);
			}
			counts.set(event.sourceNodeId, (counts.get(event.sourceNodeId) ?? 0) + 1);
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "事件抽取记录的创建时间");
		const generation = input.replayGeneration;
		if (
			generation !== undefined &&
			(!Number.isInteger(generation) || generation < 0)
		) {
			throw new Error(
				`事件抽取记录的 replayGeneration 必须是非负整数：${String(generation)}`,
			);
		}
		this.db.transaction(() => {
			if (normalised.length > 0) {
				this.insertMemoryEvents(
					normalised.map((event) => ({
						id: event.id,
						storyId: event.storyId,
						sourceNodeId: event.sourceNodeId,
						ordinal: event.ordinal,
						storyTime: event.storyTime,
						location: event.location,
						participants: event.participants,
						importance: event.importance,
						knowers: event.knowers,
						text: event.text,
						source: event.source,
						createdAt: event.createdAt,
						...(event.isFlashback ? { isFlashback: true } : {}),
						...(generation !== undefined
							? { replayGeneration: generation }
							: event.explicitGeneration !== undefined
								? { replayGeneration: event.explicitGeneration }
								: {}),
					})),
				);
			}
			if (generation === undefined || generation === 0) {
				for (const nodeId of nodeIds) {
					this.upsertEventExtraction({
						nodeId,
						storyId: input.storyId,
						eventCount: counts.get(nodeId) ?? 0,
						createdAt,
					});
				}
			}
		})();
	}

	/** 写入或更新单个楼层的事件抽取记录（只用于正常写入与重放原子转正）。 */
	upsertEventExtraction(input: {
		readonly nodeId: string;
		readonly storyId: string;
		readonly eventCount: number;
		readonly createdAt?: string;
	}): void {
		const createdAt = input.createdAt ?? new Date().toISOString();
		this.db
			.prepare(
				`INSERT INTO event_extractions (node_id, story_id, event_count, created_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT (node_id) DO UPDATE SET event_count = excluded.event_count`,
			)
			.run(input.nodeId, input.storyId, input.eventCount, createdAt);
	}

	/** 按路径顺序（根在前、楼层内按 ordinal）读取事件，支持分页。 */
	getEventsForPath(
		nodeId: string,
		options: GetEventsForPathOptions = {},
	): MemoryEvent[] {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const node = this.deps.nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const limit = options.limit ?? DEFAULT_MEMORY_EVENT_LIMIT;
		if (
			!Number.isInteger(limit) ||
			limit < 1 ||
			limit > MAX_MEMORY_EVENT_LIMIT
		) {
			throw new Error(
				`事件条数必须是 1 到 ${MAX_MEMORY_EVENT_LIMIT} 之间的整数`,
			);
		}
		const offset = options.offset ?? 0;
		if (!Number.isInteger(offset) || offset < 0) {
			throw new Error("事件分页偏移量必须是不小于 0 的整数");
		}
		const sql = hasCommittedReplayForStory(this.db, node.storyId)
			? `WITH RECURSIVE path(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, path.depth + 1
					FROM path JOIN nodes ON nodes.id = path.node_id
					WHERE nodes.parent_id IS NOT NULL
				),
				effective_gen(node_id, gen) AS (
					SELECT path.node_id, ${effectiveEventsGenSql("path.node_id")}
					FROM path
				)
				SELECT events.*
				FROM memory_events AS events
				JOIN path ON events.source_node_id = path.node_id
				JOIN effective_gen ON effective_gen.node_id = events.source_node_id
					AND effective_gen.gen = events.replay_generation
				ORDER BY path.depth DESC, events.ordinal ASC
				LIMIT ? OFFSET ?`
			: `WITH RECURSIVE path(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, path.depth + 1
					FROM path JOIN nodes ON nodes.id = path.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT events.*
				FROM memory_events AS events
				JOIN path ON events.source_node_id = path.node_id
				WHERE events.replay_generation = 0
				ORDER BY path.depth DESC, events.ordinal ASC
				LIMIT ? OFFSET ?`;
		const rows = this.db
			.prepare(sql)
			.all(nodeId, limit, offset) as MemoryEventRow[];
		return rows.map(rowToMemoryEvent);
	}

	/** 读取某个楼层产生的全部事件，按 ordinal 排列。 */
	getEventsForNode(nodeId: string): MemoryEvent[] {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const node = this.deps.nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const genClause = hasCommittedReplayForStory(this.db, node.storyId)
			? `replay_generation = ${effectiveEventsGenSql("memory_events.source_node_id")}`
			: "replay_generation = 0";
		const rows = this.db
			.prepare(
				`SELECT * FROM memory_events
				WHERE source_node_id = ?
					AND ${genClause}
				ORDER BY ordinal ASC`,
			)
			.all(nodeId) as MemoryEventRow[];
		return rows.map(rowToMemoryEvent);
	}

	/** 统计某个楼层已经写入的事件数；可按来源过滤，重复执行前用它判断是否已经处理过。 */
	countEventsForNode(nodeId: string, source?: string): number {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const node = this.deps.nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (source !== undefined) {
			assertNonEmptyString(source, "事件来源");
		}
		const genClause = hasCommittedReplayForStory(this.db, node.storyId)
			? `replay_generation = ${effectiveEventsGenSql("memory_events.source_node_id")}`
			: "replay_generation = 0";
		const statement =
			source === undefined
				? `SELECT COUNT(*) AS count FROM memory_events WHERE source_node_id = ? AND ${genClause}`
				: `SELECT COUNT(*) AS count FROM memory_events WHERE source_node_id = ? AND source = ? AND ${genClause}`;
		const params = source === undefined ? [nodeId] : [nodeId, source];
		const row = this.db.prepare(statement).get(...params) as {
			readonly count: number;
		};
		return row.count;
	}

	/** 统计某个楼层写入的检索块数。 */
	countChunksForNode(nodeId: string): number {
		return countChunksForNode(this.db, this.deps, nodeId);
	}

	/** 统计某个楼层的父段数；旧分块没有父段时返回 0。 */
	countChunkParentsForNode(nodeId: string): number {
		return countChunkParentsForNode(this.db, this.deps, nodeId);
	}

	/** 统计某个楼层已经写入的向量数。 */
	countChunkVectorsForNode(nodeId: string): number {
		return countChunkVectorsForNode(this.db, this.deps, nodeId);
	}

	/** 返回某个楼层里还没有向量的块，按序号排序。 */
	listChunksMissingVectors(nodeId: string): ChunkWithoutVector[] {
		return listChunksMissingVectors(this.db, this.deps, nodeId);
	}

	/** 返回某个楼层已写入的块向量，按块序号排序。 */
	listChunkVectorsForNode(nodeId: string): ChunkVectorForNode[] {
		return listChunkVectorsForNode(this.db, this.deps, nodeId);
	}

	/**
	 * 在同一个事务里写入块向量。向量维度必须与数据库一致；
	 * 块不存在、向量非法或同一块重复写入都直接抛错。
	 */
	insertChunkVectors(inputs: readonly ChunkVectorInput[]): void {
		insertChunkVectors(this.db, this.deps, inputs);
	}

	markStaleVectorsIfModelChanged(
		currentModelId: string,
		storyId?: string,
	): number {
		return markStaleVectorsIfModelChanged(this.db, currentModelId, storyId);
	}

	getStaleVectorStats(storyId: string): StaleVectorStats {
		return getStaleVectorStats(this.db, (id) => this.storyExists(id), storyId);
	}

	listNodeIdsWithStaleVectors(
		storyId: string,
		limit: number,
	): readonly string[] {
		return listNodeIdsWithStaleVectors(this.db, storyId, limit);
	}

	requeueStaleEmbeddingsJobs(storyId: string, limit: number): number {
		return requeueStaleEmbeddingsJobs(this.db, storyId, limit);
	}

	saveEntitySummaryCache(
		input: SaveEntitySummaryCacheInput,
	): EntitySummaryCacheEntry {
		return saveEntitySummaryCache(this.db, input);
	}

	listEntitySummaryCache(
		storyId: string,
		nodeId?: string,
	): EntitySummaryCacheEntry[] {
		return listEntitySummaryCache(this.db, storyId, nodeId);
	}

	/**
	 * 按距离检索块向量。给 beforeNodeId 时只搜索它的祖先路径；
	 * 返回顺序是距离从小到大。
	 */
	searchVectors(
		vector: readonly number[],
		options: SearchVectorsOptions,
	): VectorSearchMatch[] {
		return searchVectors(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			vector,
			options,
		);
	}

	async searchVectorsAsync(
		vector: readonly number[],
		options: SearchVectorsOptions & {
			readonly batchSize?: number;
			readonly maxScanRows?: number;
		},
	): Promise<VectorSearchMatch[]> {
		return await searchVectorsAsync(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			vector,
			options,
		);
	}

	/**
	 * 在块索引里检索。给 beforeNodeId 时只搜索它的祖先路径，结果是同一楼层
	 * 多个块里分数最好的那一块，因此每个楼层只占一个位次。
	 */
	searchChunks(
		query: string,
		options: SearchChunksOptions,
	): ChunkSearchMatch[] {
		return searchChunks(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			query,
			options,
		);
	}

	#normaliseMemoryEvent(
		input: NewMemoryEventInput,
		index: number,
	): NormalisedMemoryEvent {
		const label = `事件记忆[${index}]`;
		if (input === null || typeof input !== "object" || Array.isArray(input)) {
			throw new Error(`${label} 必须是对象`);
		}
		assertNonEmptyString(input.storyId, `${label} 的 storyId`);
		assertNonEmptyString(input.sourceNodeId, `${label} 的 sourceNodeId`);
		const node = this.deps.nodes.getNode(input.sourceNodeId);
		if (!node) {
			throw new Error(`${label} 指向的楼层节点不存在：${input.sourceNodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`${label} 的 storyId 与楼层节点所属故事不一致：${input.storyId}`,
			);
		}
		if (
			typeof input.ordinal !== "number" ||
			!Number.isInteger(input.ordinal) ||
			input.ordinal < 0
		) {
			throw new Error(`${label} 的 ordinal 必须是不小于 0 的整数`);
		}
		if (typeof input.text !== "string" || input.text.trim().length === 0) {
			throw new Error(`${label} 的 text 必须是非空字符串`);
		}
		if (
			typeof input.importance !== "number" ||
			!Number.isFinite(input.importance) ||
			input.importance < 0 ||
			input.importance > 1
		) {
			throw new Error(`${label} 的 importance 必须在 0 到 1 之间`);
		}
		const storyTime = optionalTrimmedString(
			input.storyTime,
			`${label} 的 storyTime`,
		);
		const location = optionalTrimmedString(
			input.location,
			`${label} 的 location`,
		);
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, `${label} 的 id`);
		const source = input.source ?? DEFAULT_MEMORY_EVENT_SOURCE;
		assertNonEmptyString(source, `${label} 的 source`);
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, `${label} 的 createdAt`);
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
			id,
			storyId: input.storyId,
			sourceNodeId: input.sourceNodeId,
			ordinal: input.ordinal,
			storyTime,
			location,
			participants: normaliseNameArray(
				input.participants,
				`${label} 的 participants`,
			),
			importance: input.importance,
			knowers: normaliseNameArray(input.knowers, `${label} 的 knowers`),
			text: input.text,
			source,
			createdAt,
			explicitGeneration,
			isFlashback: input.isFlashback === true,
		};
	}
}
