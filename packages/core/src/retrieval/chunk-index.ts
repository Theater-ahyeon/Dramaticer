import type Database from "better-sqlite3";
import {
	buildRetrievalQuery,
	buildTrigramQuery,
	extractCjkBigrams,
	normalizeRetrievalText,
} from "../domain/retrieval.js";
import { openSqliteDatabase } from "../store/sqlite-driver.js";

export { buildRetrievalQuery, buildTrigramQuery, normalizeRetrievalText };

export interface ChunkInput {
	readonly storyId: string;
	readonly nodeId: string;
	readonly text: string;
}

export interface ChunkSearchOptions {
	readonly storyId?: string;
	readonly nodeIds?: readonly string[];
	readonly limit?: number;
}

export interface ChunkMatch {
	readonly storyId: string;
	readonly nodeId: string;
	/** FTS5 的 bm25 原始分数，越小越相关。 */
	readonly score: number;
}

interface ChunkRow {
	readonly story_id: string;
	readonly node_id: string;
	readonly score: number;
}

const DEFAULTS = {
	searchLimit: 20,
	maxSearchLimit: 1000,
} as const;

/**
 * 只存文本块的 FTS5 索引，充当记忆引擎的 BM25 基线。
 * 表格按 trigram 分词，因此中文不需要预先分词；写入和查询都先经过 normalizeRetrievalText。
 * 规范化后没有可检索字符的块不写入索引。
 */
export class ChunkIndex {
	readonly #db: Database.Database;
	private constructor(db: Database.Database) {
		this.#db = db;
	}

	static open(path = ":memory:"): ChunkIndex {
		if (typeof path !== "string" || path.length === 0) {
			throw new Error("索引路径必须是非空字符串");
		}
		const db = openSqliteDatabase(path);
		try {
			db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS chunk_text USING fts5(
				text,
				node_id UNINDEXED,
				story_id UNINDEXED,
				tokenize = 'trigram'
			)`);
			db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS chunk_text_bigram USING fts5(
				bigrams,
				node_id UNINDEXED,
				story_id UNINDEXED,
				tokenize = 'unicode61'
			)`);
		} catch (error) {
			db.close();
			throw error;
		}
		return new ChunkIndex(db);
	}

	add(chunks: readonly ChunkInput[]): void {
		if (!Array.isArray(chunks)) {
			throw new Error("待写入的文本块必须是数组");
		}
		if (chunks.length === 0) return;
		const insert = this.#db.prepare(
			"INSERT INTO chunk_text (text, node_id, story_id) VALUES (?, ?, ?)",
		);
		const insertBigram = this.#db.prepare(
			"INSERT INTO chunk_text_bigram (rowid, bigrams, node_id, story_id) VALUES (?, ?, ?, ?)",
		);
		const run = this.#db.transaction((items: readonly ChunkInput[]) => {
			for (const [index, item] of items.entries()) {
				const label = `文本块[${index}]`;
				assertNonEmptyString(item.storyId, `${label} 的 storyId`);
				assertNonEmptyString(item.nodeId, `${label} 的 nodeId`);
				assertNonEmptyString(item.text, `${label} 的 text`);
				const normalized = normalizeRetrievalText(item.text);
				if (normalized === "") continue;
				const info = insert.run(normalized, item.nodeId, item.storyId);
				const bigrams = extractCjkBigrams(normalized);
				if (bigrams.length > 0) {
					insertBigram.run(
						info.lastInsertRowid,
						bigrams.join(" "),
						item.nodeId,
						item.storyId,
					);
				}
			}
		});
		run(chunks);
	}

	count(): number {
		const row = this.#db
			.prepare("SELECT count(*) AS count FROM chunk_text")
			.get() as { count: number };
		return row.count;
	}

	search(query: string, options: ChunkSearchOptions = {}): ChunkMatch[] {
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
		const { storyId, nodeIds } = options;
		if (storyId !== undefined) {
			assertNonEmptyString(storyId, "故事 id");
		}
		if (nodeIds !== undefined) {
			if (!Array.isArray(nodeIds)) {
				throw new Error("楼层过滤条件必须是数组");
			}
			for (const nodeId of nodeIds) {
				assertNonEmptyString(nodeId, "楼层过滤条件里的节点 id");
			}
			if (nodeIds.length === 0) return [];
		}
		const branches: string[] = [];
		const params: Record<string, string | number | null> = {
			storyId: storyId ?? null,
			nodeIds: nodeIds === undefined ? null : JSON.stringify(nodeIds),
			limit,
		};
		if (plan.trigramQuery !== null) {
			params.trigramQuery = plan.trigramQuery;
			branches.push(`SELECT rowid, story_id, node_id, chunk_text.rank AS score
				FROM chunk_text
				WHERE chunk_text MATCH @trigramQuery
					AND (@storyId IS NULL OR story_id = @storyId)
					AND (@nodeIds IS NULL OR node_id IN (SELECT value FROM json_each(@nodeIds)))`);
		}
		if (plan.bigramQuery !== null) {
			params.bigramQuery = plan.bigramQuery;
			branches.push(`SELECT rowid, story_id, node_id, chunk_text_bigram.rank AS score
				FROM chunk_text_bigram
				WHERE chunk_text_bigram MATCH @bigramQuery
					AND (@storyId IS NULL OR story_id = @storyId)
					AND (@nodeIds IS NULL OR node_id IN (SELECT value FROM json_each(@nodeIds)))`);
		}
		const rows = this.#db
			.prepare(
				`WITH combined AS (
					${branches.join("\n\t\t\t\t\tUNION ALL\n\t\t\t\t\t")}
				),
				dedup AS (
					SELECT rowid, story_id, node_id, MIN(score) AS score
					FROM combined
					GROUP BY rowid, story_id, node_id
				)
				SELECT story_id, node_id, score
				FROM dedup
				ORDER BY score ASC, rowid ASC
				LIMIT @limit`,
			)
			.all(params) as ChunkRow[];
		return rows.map((row) => ({
			storyId: row.story_id,
			nodeId: row.node_id,
			score: row.score,
		}));
	}

	close(): void {
		this.#db.close();
	}
}

function assertNonEmptyString(
	value: unknown,
	label: string,
): asserts value is string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
}
