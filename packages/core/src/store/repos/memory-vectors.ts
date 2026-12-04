import type Database from "better-sqlite3";
import { buildTrigramQuery } from "../../domain/retrieval.js";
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
				AND NOT EXISTS (
					SELECT 1 FROM chunk_vectors AS v WHERE v.chunk_id = c.id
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
	const rows = inputs.map((input, index) => {
		const label = `块向量[${index}]`;
		if (input === null || typeof input !== "object" || Array.isArray(input)) {
			throw new Error(`${label} 必须是对象`);
		}
		const { chunkId, embedding } = input;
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
		return {
			chunkId,
			storyId: chunk.story_id,
			nodeId: chunk.node_id,
			embedding: normaliseEmbedding(
				deps.embeddingDimensions,
				embedding,
				`${label}.embedding`,
			),
		};
	});
	const insert = db.prepare(
		`INSERT INTO chunk_vectors (chunk_id, story_id, node_id, embedding)
		VALUES (?, ?, ?, ?)`,
	);
	db.transaction(() => {
		for (const row of rows) {
			insert.run(BigInt(row.chunkId), row.storyId, row.nodeId, row.embedding);
		}
	})();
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
				WHERE embedding MATCH @vector AND k = @limit
					AND story_id = @storyId
					AND (@beforeNodeId IS NULL
						OR node_id IN (SELECT node_id FROM ancestors))
				ORDER BY distance ASC
			)
			SELECT candidates.chunk_id, candidates.story_id, candidates.node_id,
				candidates.distance, chunks.parent_ordinal, chunks.parent_text
			FROM candidates
			JOIN chunks ON chunks.id = candidates.chunk_id
			ORDER BY candidates.distance ASC`,
		)
		.all({
			vector: query,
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
	const ftsQuery = buildTrigramQuery(query);
	if (ftsQuery === null) return [];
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
				SELECT c.id AS chunk_id, c.node_id, c.story_id,
					c.parent_ordinal, c.parent_text,
					bm25(chunks_fts) AS score
				FROM chunks_fts
				JOIN chunks AS c ON c.id = chunks_fts.rowid
				WHERE chunks_fts MATCH @query
					AND c.story_id = @storyId
					AND (@beforeNodeId IS NULL
						OR c.node_id IN (SELECT node_id FROM ancestors))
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
		.all({
			query: ftsQuery,
			storyId: options.storyId,
			beforeNodeId,
			limit,
		}) as ChunkRow[];
	return rows.map((row) => ({
		storyId: row.story_id,
		nodeId: row.node_id,
		chunkId: row.chunk_id,
		parentOrdinal: row.parent_ordinal,
		parentText: row.parent_text,
		score: row.score,
	}));
}
