import {
	buildTrigramQuery,
	extractCjkBigrams,
	normalizeRetrievalText,
} from "../domain/retrieval.js";
import { readCodexRevision } from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";

const CODEX_RRF_K = 60;
const MAX_CODEX_BIGRAM_TERMS = 48;
const CODEX_ROUTE_WEIGHTS = {
	fts5_trigram: 2,
	fts5_bigram: 2,
	vector: 1.5,
} as const;

export type CodexRetrievalRoute = keyof typeof CODEX_ROUTE_WEIGHTS;

export type CodexVectorLike = readonly number[] | Float32Array;

export interface CodexRrfScoreEntry {
	readonly docId: string;
	readonly score: number;
	readonly routes: readonly {
		readonly route: CodexRetrievalRoute;
		readonly rank: number;
	}[];
}

export interface CodexIndexDoc {
	readonly docId: string;
	readonly kind: "entity" | "thread" | "axiom" | "relation";
	readonly normalizedText: string;
	readonly bigrams: string;
}

const ftsSchemaInitialized = new WeakSet<object>();
const indexedSignatures = new WeakMap<object, Map<string, string>>();

function ensureCodexFtsTables(store: StoryStore): void {
	const ext = store.extensionDb;
	if (ftsSchemaInitialized.has(ext)) return;
	ext.exec(
		`CREATE VIRTUAL TABLE IF NOT EXISTS temp.codex_l2_fts USING fts5(
			doc_id UNINDEXED,
			kind UNINDEXED,
			story_id UNINDEXED,
			text,
			tokenize = 'trigram'
		)`,
	);
	ext.exec(
		`CREATE VIRTUAL TABLE IF NOT EXISTS temp.codex_l2_fts_bigram USING fts5(
			doc_id UNINDEXED,
			kind UNINDEXED,
			story_id UNINDEXED,
			bigrams,
			tokenize = 'unicode61'
		)`,
	);
	ftsSchemaInitialized.add(ext);
}

function buildCodexFtsQueries(query: string): {
	readonly trigramQuery: string | null;
	readonly bigramQuery: string | null;
} | null {
	const normalized = normalizeRetrievalText(query);
	if ([...normalized].length < 2) return null;
	const trigramQuery = buildTrigramQuery(normalized);
	const bigrams = extractCjkBigrams(normalized).slice(
		0,
		MAX_CODEX_BIGRAM_TERMS,
	);
	const bigramQuery =
		bigrams.length > 0
			? bigrams.map((gram) => `"${gram.replaceAll('"', '""')}"`).join(" OR ")
			: null;
	if (trigramQuery === null && bigramQuery === null) return null;
	return { trigramQuery, bigramQuery };
}

export function makeCodexIndexDoc(
	docId: string,
	kind: CodexIndexDoc["kind"],
	rawText: string,
): CodexIndexDoc {
	return {
		docId,
		kind,
		normalizedText: normalizeRetrievalText(rawText),
		bigrams: extractCjkBigrams(rawText).join(" "),
	};
}

export function syncCodexFtsIndex(
	store: StoryStore,
	storyId: string,
	scopeKey: string,
	docs: readonly CodexIndexDoc[],
): void {
	ensureCodexFtsTables(store);
	const ext = store.extensionDb;
	const signature = `${readCodexRevision(store, storyId)}:${scopeKey}:${docs
		.map((d) => `${d.kind}:${d.docId}:${d.normalizedText.length}`)
		.join("|")}`;
	let storyMap = indexedSignatures.get(ext);
	if (storyMap === undefined) {
		storyMap = new Map();
		indexedSignatures.set(ext, storyMap);
	}
	if (storyMap.get(storyId) === signature) return;

	const writeTx = ext.transaction(() => {
		ext
			.prepare("DELETE FROM temp.codex_l2_fts WHERE story_id = ?")
			.run(storyId);
		ext
			.prepare("DELETE FROM temp.codex_l2_fts_bigram WHERE story_id = ?")
			.run(storyId);
		const insertTri = ext.prepare(
			"INSERT INTO temp.codex_l2_fts (doc_id, kind, story_id, text) VALUES (?, ?, ?, ?)",
		);
		const insertBi = ext.prepare(
			"INSERT INTO temp.codex_l2_fts_bigram (doc_id, kind, story_id, bigrams) VALUES (?, ?, ?, ?)",
		);
		for (const doc of docs) {
			if (doc.normalizedText.length > 0) {
				insertTri.run(doc.docId, doc.kind, storyId, doc.normalizedText);
			}
			if (doc.bigrams.length > 0) {
				insertBi.run(doc.docId, doc.kind, storyId, doc.bigrams);
			}
		}
	});
	writeTx();
	storyMap.set(storyId, signature);
}

interface FtsRow {
	readonly doc_id: string;
	readonly rank: number;
}

export function queryCodexFtsRoutes(
	store: StoryStore,
	storyId: string,
	kind: CodexIndexDoc["kind"],
	query: string,
	limit = 64,
): {
	readonly trigramIds: readonly string[];
	readonly bigramIds: readonly string[];
} {
	const plan = buildCodexFtsQueries(query);
	if (plan === null) return { trigramIds: [], bigramIds: [] };
	const ext = store.extensionDb;
	const trigramIds =
		plan.trigramQuery !== null
			? (
					ext
						.prepare(
							`SELECT doc_id, rank FROM temp.codex_l2_fts
							 WHERE codex_l2_fts MATCH ? AND story_id = ? AND kind = ?
							 ORDER BY rank ASC LIMIT ?`,
						)
						.all(plan.trigramQuery, storyId, kind, limit) as FtsRow[]
				).map((row) => row.doc_id)
			: [];
	const bigramIds =
		plan.bigramQuery !== null
			? (
					ext
						.prepare(
							`SELECT doc_id, rank FROM temp.codex_l2_fts_bigram
							 WHERE codex_l2_fts_bigram MATCH ? AND story_id = ? AND kind = ?
							 ORDER BY rank ASC LIMIT ?`,
						)
						.all(plan.bigramQuery, storyId, kind, limit) as FtsRow[]
				).map((row) => row.doc_id)
			: [];
	return { trigramIds, bigramIds };
}

export function codexCosineSimilarity(
	left: CodexVectorLike,
	right: CodexVectorLike,
): number {
	const len = Math.min(left.length, right.length);
	if (len === 0) return 0;
	let dot = 0;
	let normL = 0;
	let normR = 0;
	for (let i = 0; i < len; i += 1) {
		const a = left[i] ?? 0;
		const b = right[i] ?? 0;
		dot += a * b;
		normL += a * a;
		normR += b * b;
	}
	if (normL <= 0 || normR <= 0) return 0;
	return dot / (Math.sqrt(normL) * Math.sqrt(normR));
}

export function fuseCodexRrfRankings(
	rankings: Readonly<Partial<Record<CodexRetrievalRoute, readonly string[]>>>,
): CodexRrfScoreEntry[] {
	const acc = new Map<
		string,
		{ score: number; routes: { route: CodexRetrievalRoute; rank: number }[] }
	>();
	for (const route of ["fts5_trigram", "fts5_bigram", "vector"] as const) {
		const ids = rankings[route];
		if (ids === undefined || ids.length === 0) continue;
		const weight = CODEX_ROUTE_WEIGHTS[route];
		const seen = new Set<string>();
		let rank = 0;
		for (const docId of ids) {
			if (seen.has(docId)) continue;
			seen.add(docId);
			rank += 1;
			const contribution = weight / (CODEX_RRF_K + rank);
			const entry = acc.get(docId);
			if (entry === undefined) {
				acc.set(docId, { score: contribution, routes: [{ route, rank }] });
			} else {
				entry.score += contribution;
				entry.routes.push({ route, rank });
			}
		}
	}
	return [...acc.entries()]
		.map(([docId, value]) => ({
			docId,
			score: value.score,
			routes: value.routes,
		}))
		.sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId));
}

export function rankCodexDocIdsByVector(
	candidateIds: readonly string[],
	queryVector: CodexVectorLike | null | undefined,
	documentVectors: ReadonlyMap<string, CodexVectorLike> | undefined,
	minSimilarity = 0.05,
): string[] {
	if (
		queryVector === undefined ||
		queryVector === null ||
		documentVectors === undefined ||
		documentVectors.size === 0
	) {
		return [];
	}
	const scored: { readonly id: string; readonly sim: number }[] = [];
	for (const id of candidateIds) {
		const vec = documentVectors.get(id);
		if (vec === undefined) continue;
		const sim = codexCosineSimilarity(queryVector, vec);
		if (sim >= minSimilarity) scored.push({ id, sim });
	}
	scored.sort((a, b) => b.sim - a.sim || a.id.localeCompare(b.id));
	return scored.map((entry) => entry.id);
}
