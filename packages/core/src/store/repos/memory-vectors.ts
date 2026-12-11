import type Database from "better-sqlite3";
import { buildRetrievalQuery } from "../../domain/retrieval.js";
import { isVec0VirtualTable } from "../sqlite-driver.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface ChunkRow {
	readonly chunk_id: number;
	readonly story_id: string;
	readonly node_id: string;
	readonly parent_ordinal: number | null;
	readonly parent_text: string | null;
	readonly score: number;
}

interface ChunkTextRow {
	readonly chunk_id: number;
	readonly text: string;
}

interface ChunkIdentityRow {
	readonly story_id: string;
	readonly node_id: string;
}

interface ChunkVectorRow {
	readonly chunk_id: number;
	readonly story_id: string;
	readonly node_id: string;
	readonly parent_ordinal: number | null;
	readonly parent_text: string | null;
	readonly distance: number;
}

interface NodeChunkVectorRow {
	readonly chunk_id: number;
	readonly ordinal: number;
	readonly embedding: Buffer;
}

export interface SearchChunksOptions {
	readonly storyId: string;
	/** 只搜索该节点祖先路径上的楼层，排除该节点自身与其他分支。 */
	readonly beforeNodeId?: string;
	readonly limit?: number;
}

export interface ChunkSearchMatch {
	readonly storyId: string;
	readonly nodeId: string;
	readonly chunkId: number;
	/** 父段在楼层内的序号；旧分块没有父段。 */
	readonly parentOrdinal: number | null;
	/** 命中后应注入的父段文本；旧分块为 null。 */
	readonly parentText: string | null;
	/** FTS5 的 bm25 原始分数，越小越相关。 */
	readonly score: number;
}

export interface ChunkWithoutVector {
	readonly chunkId: number;
	readonly text: string;
}

export interface ChunkVectorInput {
	readonly chunkId: number;
	readonly embedding: readonly number[];
	readonly embeddingModelId?: string;
}

export interface StaleVectorStats {
	readonly staleCount: number;
	readonly driftedModel: string | null;
}

export interface ChunkVectorForNode {
	readonly chunkId: number;
	readonly ordinal: number;
	readonly vector: readonly number[];
}

export interface SearchVectorsOptions {
	readonly storyId: string;
	/** 只搜索该节点祖先路径上的楼层，排除该节点自身与其他分支。 */
	readonly beforeNodeId?: string;
	readonly limit?: number;
}

export interface VectorSearchMatch {
	readonly storyId: string;
	readonly nodeId: string;
	readonly chunkId: number;
	/** 父段在楼层内的序号；旧分块没有父段。 */
	readonly parentOrdinal: number | null;
	/** 命中后应注入的父段文本；旧分块为 null。 */
	readonly parentText: string | null;
	/** 向量的 L2 距离，越小越接近。 */
	readonly distance: number;
}

const DEFAULTS = {
	searchLimit: 20,
	maxSearchLimit: 1000,
} as const;

/** vec0 以 float32 小端二进制返回向量。 */
function decodeEmbedding(value: unknown, label: string): number[] {
	if (!Buffer.isBuffer(value)) {
		throw new Error(`${label} 的向量不是二进制数据`);
	}
	if (value.byteLength % 4 !== 0) {
		throw new Error(`${label} 的向量字节数不是 4 的倍数：${value.byteLength}`);
	}
	const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
	const vector = new Array<number>(value.byteLength / 4);
	for (let index = 0; index < vector.length; index += 1) {
		vector[index] = view.getFloat32(index * 4, true);
	}
	return vector;
}

function normaliseEmbedding(
	embeddingDimensions: number,
	value: unknown,
	label: string,
): Buffer {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数字数组`);
	}
	if (value.length !== embeddingDimensions) {
		throw new Error(
			`${label} 的维度必须是 ${embeddingDimensions}，实际为 ${value.length}`,
		);
	}
	const numbers = value.map((item, index) => {
		if (typeof item !== "number" || !Number.isFinite(item)) {
			throw new Error(`${label}[${index}] 必须是有限数字`);
		}
		return item;
	});
	return Buffer.from(new Float32Array(numbers).buffer);
}

export function countChunksForNode(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): number {
	assertNonEmptyString(nodeId, "楼层节点 id");
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const row = db
		.prepare("SELECT COUNT(*) AS count FROM chunks WHERE node_id = ?")
		.get(nodeId) as { readonly count: number };
	return row.count;
}

export function countChunkParentsForNode(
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
			`SELECT COUNT(DISTINCT parent_ordinal) AS count
			FROM chunks
			WHERE node_id = ? AND parent_ordinal IS NOT NULL`,
		)
		.get(nodeId) as { readonly count: number };
	return row.count;
}

export function countChunkVectorsForNode(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): number {
	assertNonEmptyString(nodeId, "楼层节点 id");
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const row = db
		.prepare("SELECT COUNT(*) AS count FROM chunk_vectors WHERE node_id = ?")
		.get(nodeId) as { readonly count: number };
	return row.count;
}

export function listChunksMissingVectors(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): ChunkWithoutVector[] {
	assertNonEmptyString(nodeId, "楼层节点 id");
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const rows = db
		.prepare(
			`SELECT c.id AS chunk_id, c.text
			FROM chunks AS c
			WHERE c.node_id = ?
				AND (
					NOT EXISTS (
						SELECT 1 FROM chunk_vectors AS v WHERE v.chunk_id = c.id
					)
					OR EXISTS (
						SELECT 1 FROM chunk_vector_meta AS m WHERE m.chunk_id = c.id AND m.stale = 1
					)
				)
			ORDER BY c.ordinal ASC`,
		)
		.all(nodeId) as ChunkTextRow[];
	return rows.map((row) => ({ chunkId: row.chunk_id, text: row.text }));
}

export function listChunkVectorsForNode(
	db: Database.Database,
	deps: StoreRepoDeps,
	nodeId: string,
): ChunkVectorForNode[] {
	assertNonEmptyString(nodeId, "楼层节点 id");
	if (!deps.nodes.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const rows = db
		.prepare(
			`SELECT c.id AS chunk_id, c.ordinal, v.embedding
			FROM chunks AS c
			JOIN chunk_vectors AS v ON v.chunk_id = c.id
			WHERE c.node_id = ?
			ORDER BY c.ordinal ASC`,
		)
		.all(nodeId) as NodeChunkVectorRow[];
	return rows.map((row) => ({
		chunkId: row.chunk_id,
		ordinal: row.ordinal,
		vector: decodeEmbedding(
			row.embedding,
			`楼层 ${nodeId} 的块 ${row.chunk_id}`,
		),
	}));
}

export function insertChunkVectors(
	db: Database.Database,
	deps: StoreRepoDeps,
	inputs: readonly ChunkVectorInput[],
): void {
	if (!Array.isArray(inputs)) {
		throw new Error("块向量必须是数组");
	}
	if (inputs.length === 0) return;
	const seen = new Set<number>();
	const nowIso = new Date().toISOString();
	const rows = inputs.map((input, index) => {
		const label = `块向量[${index}]`;
		if (input === null || typeof input !== "object" || Array.isArray(input)) {
			throw new Error(`${label} 必须是对象`);
		}
		const { chunkId, embedding, embeddingModelId } = input;
		if (!Number.isInteger(chunkId) || chunkId < 1) {
			throw new Error(`${label}.chunkId 必须是正整数`);
		}
		if (seen.has(chunkId)) {
			throw new Error(`${label} 重复写入块 ${chunkId}`);
		}
		seen.add(chunkId);
		const chunk = db
			.prepare("SELECT story_id, node_id FROM chunks WHERE id = ?")
			.get(chunkId) as ChunkIdentityRow | undefined;
		if (!chunk) {
			throw new Error(`${label} 引用了不存在的块 ${chunkId}`);
		}
		const modelId =
			typeof embeddingModelId === "string" && embeddingModelId.trim().length > 0
				? embeddingModelId.trim()
				: "default";
		return {
			chunkId,
			storyId: chunk.story_id,
			nodeId: chunk.node_id,
			embeddingModelId: modelId,
			embedding: normaliseEmbedding(
				deps.embeddingDimensions,
				embedding,
				`${label}.embedding`,
			),
		};
	});
	const removeOld = db.prepare("DELETE FROM chunk_vectors WHERE chunk_id = ?");
	const insert = db.prepare(
		`INSERT INTO chunk_vectors (chunk_id, story_id, node_id, embedding)
		VALUES (?, ?, ?, ?)`,
	);
	const upsertMeta = db.prepare(
		`INSERT INTO chunk_vector_meta (chunk_id, story_id, node_id, embedding_model_id, stale, updated_at)
		VALUES (?, ?, ?, ?, 0, ?)
		ON CONFLICT (chunk_id) DO UPDATE SET
			embedding_model_id = excluded.embedding_model_id,
			stale = 0,
			updated_at = excluded.updated_at`,
	);
	db.transaction(() => {
		for (const row of rows) {
			removeOld.run(BigInt(row.chunkId));
			insert.run(BigInt(row.chunkId), row.storyId, row.nodeId, row.embedding);
			upsertMeta.run(
				row.chunkId,
				row.storyId,
				row.nodeId,
				row.embeddingModelId,
				nowIso,
			);
		}
	})();
}

export function markStaleVectorsIfModelChanged(
	db: Database.Database,
	currentModelId: string,
	storyId?: string,
): number {
	assertNonEmptyString(currentModelId, "嵌入模型 id");
	const trimmedModel = currentModelId.trim();
	const nowIso = new Date().toISOString();
	if (storyId !== undefined) {
		assertNonEmptyString(storyId, "故事 id");
		const result = db
			.prepare(
				`UPDATE chunk_vector_meta
				SET stale = 1, updated_at = ?
				WHERE story_id = ? AND embedding_model_id <> ? AND stale = 0`,
			)
			.run(nowIso, storyId, trimmedModel);
		return result.changes;
	}
	const result = db
		.prepare(
			`UPDATE chunk_vector_meta
			SET stale = 1, updated_at = ?
			WHERE embedding_model_id <> ? AND stale = 0`,
		)
		.run(nowIso, trimmedModel);
	return result.changes;
}

export function getStaleVectorStats(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	storyId: string,
): StaleVectorStats {
	assertNonEmptyString(storyId, "故事 id");
	if (!storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const row = db
		.prepare<
			[string],
			{
				readonly stale_count: number;
				readonly drifted_model: string | null;
			}
		>(
			`SELECT COUNT(*) AS stale_count, MIN(embedding_model_id) AS drifted_model
			FROM chunk_vector_meta
			WHERE story_id = ? AND stale = 1`,
		)
		.get(storyId);
	const staleCount = row?.stale_count ?? 0;
	return {
		staleCount,
		driftedModel: staleCount > 0 ? (row?.drifted_model ?? null) : null,
	};
}

export function listNodeIdsWithStaleVectors(
	db: Database.Database,
	storyId: string,
	limit: number,
): readonly string[] {
	assertNonEmptyString(storyId, "故事 id");
	if (!Number.isInteger(limit) || limit < 1) {
		throw new Error("批量上限必须是正整数");
	}
	const rows = db
		.prepare<[string, number], { readonly node_id: string }>(
			`SELECT m.node_id
			FROM chunk_vector_meta AS m
			JOIN chunks AS c ON c.id = m.chunk_id
			WHERE m.story_id = ? AND m.stale = 1
				AND NOT EXISTS (
					SELECT 1
					FROM background_jobs AS j
					WHERE j.node_id = m.node_id
						AND j.kind = 'embeddings'
						AND j.status IN ('pending', 'running')
				)
			GROUP BY m.node_id
			ORDER BY MIN(c.id) ASC
			LIMIT ?`,
		)
		.all(storyId, limit);
	return rows.map((row) => row.node_id);
}

export function requeueStaleEmbeddingsJobs(
	db: Database.Database,
	storyId: string,
	limit: number,
): number {
	const nodeIds = listNodeIdsWithStaleVectors(db, storyId, limit);
	if (nodeIds.length === 0) return 0;
	const createdAt = new Date().toISOString();
	const headRow = db
		.prepare<
			[string],
			{ readonly head_node_id: string | null; readonly head_revision: number }
		>("SELECT head_node_id, head_revision FROM stories WHERE id = ?")
		.get(storyId);
	const anchorNodeId = headRow?.head_node_id ?? null;
	const storyRevision = headRow?.head_revision ?? 0;
	const upsert = db.prepare(
		`INSERT INTO background_jobs
			(story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at, anchor_node_id, story_revision)
		VALUES (?, ?, 'embeddings', 'pending', 0, NULL, ?, NULL, NULL, ?, ?)
		ON CONFLICT (node_id, kind) DO UPDATE SET
			status = 'pending',
			attempts = 0,
			last_error = NULL,
			started_at = NULL,
			finished_at = NULL,
			anchor_node_id = excluded.anchor_node_id,
			story_revision = excluded.story_revision
		WHERE background_jobs.status IN ('done', 'failed', 'discarded', 'stale')`,
	);
	let changed = 0;
	db.transaction(() => {
		for (const nodeId of nodeIds) {
			const res = upsert.run(
				storyId,
				nodeId,
				createdAt,
				anchorNodeId,
				storyRevision,
			);
			changed += res.changes;
		}
	})();
	return changed;
}

export function searchVectors(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	vector: readonly number[],
	options: SearchVectorsOptions,
): VectorSearchMatch[] {
	assertNonEmptyString(options.storyId, "故事 id");
	if (!storyExists(options.storyId)) {
		throw new Error(`故事不存在：${options.storyId}`);
	}
	const query = normaliseEmbedding(
		deps.embeddingDimensions,
		vector,
		"查询向量",
	);
	const limit = options.limit ?? DEFAULTS.searchLimit;
	if (
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > DEFAULTS.maxSearchLimit
	) {
		throw new Error(
			`检索条数必须是 1 到 ${DEFAULTS.maxSearchLimit} 之间的整数`,
		);
	}
	const beforeNodeId = options.beforeNodeId ?? null;
	if (beforeNodeId !== null) {
		assertNonEmptyString(beforeNodeId, "楼层节点 id");
		const node = deps.nodes.getNode(beforeNodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${beforeNodeId}`);
		}
		if (node.storyId !== options.storyId) {
			throw new Error(
				`楼层节点 ${beforeNodeId} 属于另一个故事 ${node.storyId}`,
			);
		}
	}
	if (!isVec0VirtualTable(db)) {
		return searchVectorsInMemoryFallback(db, query, {
			storyId: options.storyId,
			beforeNodeId,
			limit,
		});
	}
	const fetchLimit = Math.min(limit * 2, DEFAULTS.maxSearchLimit);
	const rows = db
		.prepare(
			`WITH RECURSIVE ancestors(node_id) AS (
				SELECT parent_id FROM nodes WHERE id = @beforeNodeId
				UNION ALL
				SELECT nodes.parent_id
				FROM nodes JOIN ancestors ON nodes.id = ancestors.node_id
				WHERE nodes.parent_id IS NOT NULL
			),
			candidates AS (
				SELECT chunk_id, story_id, node_id, distance
				FROM chunk_vectors
				WHERE embedding MATCH @vector AND k = @fetchLimit
					AND story_id = @storyId
					AND (@beforeNodeId IS NULL
						OR node_id IN (SELECT node_id FROM ancestors))
				ORDER BY distance ASC
			)
			SELECT candidates.chunk_id, candidates.story_id, candidates.node_id,
				candidates.distance, chunks.parent_ordinal, chunks.parent_text
			FROM candidates
			JOIN chunks ON chunks.id = candidates.chunk_id
			LEFT JOIN chunk_vector_meta AS m ON m.chunk_id = candidates.chunk_id
			WHERE COALESCE(m.stale, 0) = 0
			ORDER BY candidates.distance ASC
			LIMIT @limit`,
		)
		.all({
			vector: query,
			fetchLimit,
			limit,
			storyId: options.storyId,
			beforeNodeId,
		}) as ChunkVectorRow[];
	return rows.map((row) => ({
		storyId: row.story_id,
		nodeId: row.node_id,
		chunkId: row.chunk_id,
		parentOrdinal: row.parent_ordinal,
		parentText: row.parent_text,
		distance: row.distance,
	}));
}

interface RawFallbackVectorRow {
	readonly chunk_id: number;
	readonly story_id: string;
	readonly node_id: string;
	readonly embedding: Buffer;
	readonly parent_ordinal: number | null;
	readonly parent_text: string | null;
}

function computeFloat32L2Distance(a: Buffer, b: Buffer): number {
	const len = Math.min(a.byteLength, b.byteLength) >> 2;
	const av = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const bv = new DataView(b.buffer, b.byteOffset, b.byteLength);
	let sum = 0;
	for (let i = 0; i < len; i += 1) {
		const diff = av.getFloat32(i * 4, true) - bv.getFloat32(i * 4, true);
		sum += diff * diff;
	}
	return Math.sqrt(sum);
}

const FALLBACK_DEFAULT_BATCH_SIZE = 256;

function compareVectorMatch(
	a: VectorSearchMatch,
	b: VectorSearchMatch,
): number {
	return a.distance - b.distance || a.chunkId - b.chunkId;
}

function pushTopKMatch(
	topK: VectorSearchMatch[],
	candidate: VectorSearchMatch,
	limit: number,
): void {
	if (limit <= 0) return;
	if (
		topK.length >= limit &&
		compareVectorMatch(candidate, topK[topK.length - 1] as VectorSearchMatch) >=
			0
	) {
		return;
	}
	let insertAt = topK.length;
	while (
		insertAt > 0 &&
		compareVectorMatch(candidate, topK[insertAt - 1] as VectorSearchMatch) < 0
	) {
		insertAt -= 1;
	}
	topK.splice(insertAt, 0, candidate);
	if (topK.length > limit) {
		topK.pop();
	}
}

function prepareFallbackBatchStatement(
	db: Database.Database,
): Database.Statement {
	return db.prepare(
		`WITH RECURSIVE ancestors(node_id) AS (
			SELECT parent_id FROM nodes WHERE id = @beforeNodeId
			UNION ALL
			SELECT nodes.parent_id
			FROM nodes JOIN ancestors ON nodes.id = ancestors.node_id
			WHERE nodes.parent_id IS NOT NULL
		)
		SELECT v.chunk_id, v.story_id, v.node_id, v.embedding,
			chunks.parent_ordinal, chunks.parent_text
		FROM chunk_vectors AS v
		JOIN chunks ON chunks.id = v.chunk_id
		LEFT JOIN chunk_vector_meta AS m ON m.chunk_id = v.chunk_id
		WHERE v.story_id = @storyId
			AND v.chunk_id > @lastChunkId
			AND COALESCE(m.stale, 0) = 0
			AND (@beforeNodeId IS NULL
				OR v.node_id IN (SELECT node_id FROM ancestors))
		ORDER BY v.chunk_id ASC
		LIMIT @batchSize`,
	);
}

function yieldToEventLoop(): Promise<void> {
	return new Promise<void>((resolve) => {
		setImmediate(resolve);
	});
}

function coerceQueryBuffer(query: Buffer | readonly number[]): Buffer {
	if (Buffer.isBuffer(query)) return query;
	if (query.length === 0) {
		throw new Error("查询向量不能为空");
	}
	for (let i = 0; i < query.length; i += 1) {
		const item = query[i];
		if (typeof item !== "number" || !Number.isFinite(item)) {
			throw new Error(`查询向量[${i}] 必须是有限数字`);
		}
	}
	return Buffer.from(new Float32Array(query).buffer);
}

export interface FallbackVectorScanOptions {
	readonly storyId: string;
	readonly beforeNodeId?: string | null;
	readonly limit: number;
	readonly batchSize?: number;
	readonly maxScanRows?: number;
}

/** 当底层 SQLite 未加载 vec0 扩展（如 Android 内置 node:sqlite）时，执行精确 Float32 L2 距离检索（分页游标 + 有界 Top-K）。 */
function searchVectorsInMemoryFallback(
	db: Database.Database,
	query: Buffer,
	options: FallbackVectorScanOptions,
): VectorSearchMatch[] {
	const batchSize = options.batchSize ?? FALLBACK_DEFAULT_BATCH_SIZE;
	const maxScanRows = options.maxScanRows ?? Number.POSITIVE_INFINITY;
	const stmt = prepareFallbackBatchStatement(db);
	const topK: VectorSearchMatch[] = [];
	let lastChunkId = 0;
	let scanned = 0;

	while (scanned < maxScanRows) {
		const take = Number.isFinite(maxScanRows)
			? Math.min(batchSize, maxScanRows - scanned)
			: batchSize;
		const rows = stmt.all({
			storyId: options.storyId,
			beforeNodeId: options.beforeNodeId ?? null,
			lastChunkId,
			batchSize: take,
		}) as RawFallbackVectorRow[];
		if (rows.length === 0) break;
		for (const row of rows) {
			scanned += 1;
			lastChunkId = row.chunk_id;
			pushTopKMatch(
				topK,
				{
					storyId: row.story_id,
					nodeId: row.node_id,
					chunkId: row.chunk_id,
					parentOrdinal: row.parent_ordinal,
					parentText: row.parent_text,
					distance: computeFloat32L2Distance(query, row.embedding),
				},
				options.limit,
			);
		}
		if (rows.length < take) break;
	}
	return topK;
}

/** 分批异步让出事件循环（`setImmediate`）的非阻塞向量回退检索，避免大库扫描卡死 Node 主线程。 */
export async function searchVectorsInMemoryFallbackAsync(
	db: Database.Database,
	query: Buffer | readonly number[],
	options: FallbackVectorScanOptions,
): Promise<VectorSearchMatch[]> {
	const queryBuf = coerceQueryBuffer(query);
	const batchSize =
		options.batchSize !== undefined &&
		Number.isInteger(options.batchSize) &&
		options.batchSize >= 1
			? options.batchSize
			: FALLBACK_DEFAULT_BATCH_SIZE;
	const maxScanRows =
		options.maxScanRows !== undefined &&
		Number.isInteger(options.maxScanRows) &&
		options.maxScanRows >= 1
			? options.maxScanRows
			: Number.POSITIVE_INFINITY;
	const stmt = prepareFallbackBatchStatement(db);
	const topK: VectorSearchMatch[] = [];
	let lastChunkId = 0;
	let scanned = 0;

	while (scanned < maxScanRows) {
		const take = Number.isFinite(maxScanRows)
			? Math.min(batchSize, maxScanRows - scanned)
			: batchSize;
		const rows = stmt.all({
			storyId: options.storyId,
			beforeNodeId: options.beforeNodeId ?? null,
			lastChunkId,
			batchSize: take,
		}) as RawFallbackVectorRow[];
		if (rows.length === 0) break;
		for (const row of rows) {
			scanned += 1;
			lastChunkId = row.chunk_id;
			pushTopKMatch(
				topK,
				{
					storyId: row.story_id,
					nodeId: row.node_id,
					chunkId: row.chunk_id,
					parentOrdinal: row.parent_ordinal,
					parentText: row.parent_text,
					distance: computeFloat32L2Distance(queryBuf, row.embedding),
				},
				options.limit,
			);
		}
		if (rows.length < take || scanned >= maxScanRows) break;
		await yieldToEventLoop();
	}
	return topK;
}

/** 异步向量检索入口：有 vec0 走同步索引查询，无 vec0 时走分批让出事件循环的回退扫描。 */
export async function searchVectorsAsync(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	vector: readonly number[],
	options: SearchVectorsOptions & {
		readonly batchSize?: number;
		readonly maxScanRows?: number;
	},
): Promise<VectorSearchMatch[]> {
	if (isVec0VirtualTable(db)) {
		return searchVectors(db, deps, storyExists, vector, options);
	}
	assertNonEmptyString(options.storyId, "故事 id");
	if (!storyExists(options.storyId)) {
		throw new Error(`故事不存在：${options.storyId}`);
	}
	const query = normaliseEmbedding(
		deps.embeddingDimensions,
		vector,
		"查询向量",
	);
	const limit = options.limit ?? DEFAULTS.searchLimit;
	if (
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > DEFAULTS.maxSearchLimit
	) {
		throw new Error(
			`检索条数必须是 1 到 ${DEFAULTS.maxSearchLimit} 之间的整数`,
		);
	}
	const beforeNodeId = options.beforeNodeId ?? null;
	if (beforeNodeId !== null) {
		assertNonEmptyString(beforeNodeId, "楼层节点 id");
		const node = deps.nodes.getNode(beforeNodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${beforeNodeId}`);
		}
		if (node.storyId !== options.storyId) {
			throw new Error(
				`楼层节点 ${beforeNodeId} 属于另一个故事 ${node.storyId}`,
			);
		}
	}
	return searchVectorsInMemoryFallbackAsync(db, query, {
		storyId: options.storyId,
		beforeNodeId,
		limit,
		batchSize: options.batchSize,
		maxScanRows: options.maxScanRows,
	});
}

export function searchChunks(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	query: string,
	options: SearchChunksOptions,
): ChunkSearchMatch[] {
	if (typeof query !== "string") {
		throw new Error("检索语句必须是字符串");
	}
	assertNonEmptyString(options.storyId, "故事 id");
	if (!storyExists(options.storyId)) {
		throw new Error(`故事不存在：${options.storyId}`);
	}
	const plan = buildRetrievalQuery(query);
	if (plan === null) return [];
	const limit = options.limit ?? DEFAULTS.searchLimit;
	if (
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > DEFAULTS.maxSearchLimit
	) {
		throw new Error(
			`检索条数必须是 1 到 ${DEFAULTS.maxSearchLimit} 之间的整数`,
		);
	}
	const beforeNodeId = options.beforeNodeId ?? null;
	if (beforeNodeId !== null) {
		assertNonEmptyString(beforeNodeId, "楼层节点 id");
		const node = deps.nodes.getNode(beforeNodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${beforeNodeId}`);
		}
		if (node.storyId !== options.storyId) {
			throw new Error(
				`楼层节点 ${beforeNodeId} 属于另一个故事 ${node.storyId}`,
			);
		}
	}
	const matchBranches: string[] = [];
	const params: Record<string, string | number | null> = {
		storyId: options.storyId,
		beforeNodeId,
		limit,
	};
	if (plan.trigramQuery !== null) {
		params.trigramQuery = plan.trigramQuery;
		matchBranches.push(`SELECT c.id AS chunk_id, c.node_id, c.story_id,
				c.parent_ordinal, c.parent_text,
				chunks_fts.rank AS score
			FROM chunks_fts
			JOIN chunks AS c ON c.id = chunks_fts.rowid
			WHERE chunks_fts MATCH @trigramQuery
				AND c.story_id = @storyId
				AND (@beforeNodeId IS NULL
					OR c.node_id IN (SELECT node_id FROM ancestors))`);
	}
	if (plan.bigramQuery !== null) {
		params.bigramQuery = plan.bigramQuery;
		matchBranches.push(`SELECT c.id AS chunk_id, c.node_id, c.story_id,
				c.parent_ordinal, c.parent_text,
				chunks_fts_bigram.rank AS score
			FROM chunks_fts_bigram
			JOIN chunks AS c ON c.id = chunks_fts_bigram.rowid
			WHERE chunks_fts_bigram MATCH @bigramQuery
				AND c.story_id = @storyId
				AND (@beforeNodeId IS NULL
					OR c.node_id IN (SELECT node_id FROM ancestors))`);
	}
	const rows = db
		.prepare(
			`WITH RECURSIVE ancestors(node_id) AS (
				SELECT parent_id FROM nodes WHERE id = @beforeNodeId
				UNION ALL
				SELECT nodes.parent_id
				FROM nodes JOIN ancestors ON nodes.id = ancestors.node_id
				WHERE nodes.parent_id IS NOT NULL
			),
			matches AS (
				${matchBranches.join("\n\t\t\tUNION ALL\n\t\t\t")}
			),
			ranked AS (
				SELECT chunk_id, node_id, story_id, parent_ordinal, parent_text,
					score,
					ROW_NUMBER() OVER (
						PARTITION BY node_id,
							CASE WHEN parent_ordinal IS NULL THEN 0 ELSE parent_ordinal END
						ORDER BY score ASC, chunk_id ASC
					) AS position
				FROM matches
			)
			SELECT chunk_id, node_id, story_id, parent_ordinal, parent_text, score
			FROM ranked
			WHERE position = 1
			ORDER BY score ASC, chunk_id ASC
			LIMIT @limit`,
		)
		.all(params) as ChunkRow[];
	return rows.map((row) => ({
		storyId: row.story_id,
		nodeId: row.node_id,
		chunkId: row.chunk_id,
		parentOrdinal: row.parent_ordinal,
		parentText: row.parent_text,
		score: row.score,
	}));
}
