import type { ContextTraceItem } from "../domain/context-trace.js";
import { normalizeRetrievalText } from "../domain/retrieval.js";
import {
	CODEX_ROLE_LABELS,
	OPEN_THREAD_STATUS_LABELS,
	type OpenThread,
	type WorldAxiom,
} from "../domain/world-codex.js";
import { type PlayerEdit, readEffectiveEdits } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import {
	formatKnowerOnlySecretLine,
	sanitizePositiveEpistemicText,
} from "./epistemic.js";
import {
	type CodexIndexDoc,
	type CodexRetrievalRoute,
	type CodexRrfScoreEntry,
	type CodexVectorLike,
	codexCosineSimilarity,
	fuseCodexRrfRankings,
	makeCodexIndexDoc,
	queryCodexFtsRoutes,
	rankCodexDocIdsByVector,
	syncCodexFtsIndex,
} from "./world-codex-fts.js";
import {
	CODEX_L2_MAX_PROFILES,
	CODEX_L2_MAX_THREADS,
	CODEX_L2_MAX_TOKENS,
	type CodexSlotRenderResult,
	type ResolvedCodexEntity,
	clipText,
	collectBranchRelations,
	renderCodexSceneL1,
	resolveCodexEntities,
} from "./world-codex.js";

export {
	type CodexRetrievalRoute,
	type CodexRrfScoreEntry,
	type CodexVectorLike,
	codexCosineSimilarity,
	fuseCodexRrfRankings,
};

export interface RecallCodexL2Options {
	readonly excludedEntityIds?: ReadonlySet<string>;
	readonly precomputedL1?: CodexSlotRenderResult | null;
	readonly maxTokens?: number;
	readonly estimator?: TokenEstimator;
	readonly queryVector?: CodexVectorLike | null;
	readonly documentVectors?: ReadonlyMap<string, CodexVectorLike>;
}

/** L2（非在场深层设定与开放伏笔真实 FTS5 trigram + CJK bigram + 向量 RRF 混合召回）：严格排除 L1 覆盖实体。 */
export function recallCodexL2Fallback(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	query: string,
	options: RecallCodexL2Options = {},
): CodexSlotRenderResult | null {
	const estimator = options.estimator ?? createTokenEstimator();
	const maxTokens = options.maxTokens ?? CODEX_L2_MAX_TOKENS;
	const hasQuery = normalizeRetrievalText(query).length >= 2;
	const hasVector =
		options.queryVector != null &&
		options.documentVectors !== undefined &&
		options.documentVectors.size > 0;
	if (!hasQuery && !hasVector) return null;

	const resolved = resolveCodexEntities(store, storyId, nodeId);
	const deepCandidates = resolved.filter(
		(item) => item.deepProfile.trim().length > 0,
	);
	const openThreads = store
		.listOpenThreads(storyId)
		.filter((t) => t.status === "open" || t.status === "advancing");
	if (deepCandidates.length === 0 && openThreads.length === 0) return null;

	const excluded =
		deepCandidates.length > 0
			? (options.excludedEntityIds ??
				new Set(
					(options.precomputedL1 !== undefined
						? options.precomputedL1
						: renderCodexSceneL1(store, storyId, nodeId, estimator)
					)?.coveredEntityIds ?? [],
				))
			: new Set<string>();

	const eligibleEntities = deepCandidates.filter(
		(item) => !excluded.has(item.entity.id),
	);
	const indexDocs: CodexIndexDoc[] = [
		...eligibleEntities.map((item) =>
			makeCodexIndexDoc(
				item.entity.id,
				"entity",
				`${item.entity.name} ${item.entity.aliases.join(" ")} ${item.summary} ${item.deepProfile}`,
			),
		),
		...openThreads.map((t) => makeCodexIndexDoc(t.id, "thread", t.title)),
	];
	if (indexDocs.length === 0) return null;

	syncCodexFtsIndex(store, storyId, `l2:${nodeId}`, indexDocs);

	const entityById = new Map(
		eligibleEntities.map((item) => [item.entity.id, item] as const),
	);
	const threadById = new Map(openThreads.map((t) => [t.id, t] as const));

	const entityFts = hasQuery
		? queryCodexFtsRoutes(store, storyId, "entity", query)
		: { trigramIds: [], bigramIds: [] };
	const entityMatches = fuseCodexRrfRankings({
		fts5_trigram: entityFts.trigramIds,
		fts5_bigram: entityFts.bigramIds,
		vector: rankCodexDocIdsByVector(
			eligibleEntities.map((item) => item.entity.id),
			options.queryVector,
			options.documentVectors,
		),
	})
		.map((entry) => {
			const item = entityById.get(entry.docId);
			return item === undefined ? null : { item, score: entry.score };
		})
		.filter(
			(
				x,
			): x is { readonly item: ResolvedCodexEntity; readonly score: number } =>
				x !== null,
		);

	const threadFts = hasQuery
		? queryCodexFtsRoutes(store, storyId, "thread", query)
		: { trigramIds: [], bigramIds: [] };
	const threadMatches = fuseCodexRrfRankings({
		fts5_trigram: threadFts.trigramIds,
		fts5_bigram: threadFts.bigramIds,
		vector: rankCodexDocIdsByVector(
			openThreads.map((t) => t.id),
			options.queryVector,
			options.documentVectors,
		),
	})
		.map((entry) => {
			const thread = threadById.get(entry.docId);
			return thread === undefined ? null : { thread, score: entry.score };
		})
		.filter(
			(x): x is { readonly thread: OpenThread; readonly score: number } =>
				x !== null,
		);

	const lines: string[] = [];
	const traceItems: ContextTraceItem[] = [];
	let usedTokens = estimator("远距图谱召回：\n");

	for (const { item } of entityMatches.slice(0, CODEX_L2_MAX_PROFILES)) {
		const line = `- 【深层设定·${item.entity.name}】${clipText(item.deepProfile, 220)}`;
		const cost = estimator(line);
		if (lines.length > 0 && usedTokens + cost > maxTokens) break;
		lines.push(line);
		usedTokens += cost;
		traceItems.push({
			label: item.entity.name,
			tokens: cost,
			source: {
				kind: "codex",
				section: "profile",
				id: item.entity.id,
				name: item.entity.name,
			},
		});
	}

	for (const { thread } of threadMatches.slice(0, CODEX_L2_MAX_THREADS)) {
		const line = `- 【开放伏笔·${OPEN_THREAD_STATUS_LABELS[thread.status]}】${thread.title}`;
		const cost = estimator(line);
		if (lines.length > 0 && usedTokens + cost > maxTokens) break;
		lines.push(line);
		usedTokens += cost;
		traceItems.push({
			label: thread.title,
			tokens: cost,
			source: {
				kind: "codex",
				section: "thread",
				id: thread.id,
				name: thread.title,
			},
		});
	}

	if (lines.length === 0) return null;
	return {
		text: `远距图谱召回：\n${lines.join("\n")}`,
		source: `world_codex:L2 混合召回 ${lines.length} 项`,
		items: traceItems,
		coveredEntityIds: [],
	};
}

/** 异步 L2 混合召回：自动调用可选 `EmbeddingClient` 生成向量路，与真实 FTS5（trigram + CJK bigram）做 RRF 融合。 */
export async function recallCodexL2Hybrid(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	query: string,
	options: RecallCodexL2Options & {
		readonly embedder?: EmbeddingClient | null;
		readonly signal?: AbortSignal;
	} = {},
): Promise<CodexSlotRenderResult | null> {
	let queryVector = options.queryVector ?? null;
	let documentVectors = options.documentVectors;
	const embedder = options.embedder ?? null;
	if (
		embedder !== null &&
		queryVector === null &&
		normalizeRetrievalText(query).length >= 2
	) {
		const resolved = resolveCodexEntities(store, storyId, nodeId);
		const excluded = options.excludedEntityIds ?? new Set<string>();
		const deepEntities = resolved.filter(
			(item) =>
				!excluded.has(item.entity.id) && item.deepProfile.trim().length > 0,
		);
		const threads = store
			.listOpenThreads(storyId)
			.filter((t) => t.status === "open" || t.status === "advancing");
		const candidates = [
			...deepEntities.map((item) => ({
				id: item.entity.id,
				text: `${item.entity.name} ${item.summary} ${item.deepProfile}`,
			})),
			...threads.map((t) => ({ id: t.id, text: t.title })),
		];
		if (candidates.length > 0) {
			try {
				const vectors = await embedder.embed(
					[query, ...candidates.map((c) => c.text)],
					options.signal ? { signal: options.signal } : undefined,
				);
				if (vectors.length === candidates.length + 1) {
					queryVector = vectors[0] ?? null;
					const map = new Map<string, CodexVectorLike>();
					for (let i = 0; i < candidates.length; i += 1) {
						const c = candidates[i];
						const v = vectors[i + 1];
						if (c !== undefined && v !== undefined) map.set(c.id, v);
					}
					documentVectors = map;
				}
			} catch {
				// 向量通道不可用时优雅退回 FTS5 trigram + CJK bigram RRF
			}
		}
	}
	return recallCodexL2Fallback(store, storyId, nodeId, query, {
		...options,
		queryVector,
		documentVectors,
	});
}

function renderMatchedEntityBlock(
	item: ResolvedCodexEntity,
	byId: ReadonlyMap<string, ResolvedCodexEntity>,
	secretEdits: ReadonlyMap<string, PlayerEdit>,
	allActorNames: readonly string[],
	viewpointNorm: string | null,
): string {
	const parts = [
		`- ${item.entity.name}（${CODEX_ROLE_LABELS[item.roleInStory]}）`,
	];
	if (item.summary.length > 0) parts.push(`  简述：${item.summary}`);
	if (item.publicProfile.length > 0)
		parts.push(`  公开设定：${item.publicProfile}`);
	if (item.deepProfile.length > 0)
		parts.push(`  深层设定：${item.deepProfile}`);
	if (item.habits.length > 0)
		parts.push(`  生活习惯：${item.habits.join("；")}`);

	for (const secret of item.secrets) {
		const edit = secretEdits.get(secret.id);
		if (edit?.disabled === true) continue;
		const val = isJsonObject(edit?.value) ? edit.value : null;
		const fact =
			val !== null && typeof val.text === "string" && val.text.trim().length > 0
				? val.text.trim()
				: secret.fact;
		const knownBy =
			val !== null && Array.isArray(val.knownBy)
				? val.knownBy.filter((k): k is string => typeof k === "string")
				: val !== null && Array.isArray(val.knowers)
					? val.knowers.filter((k): k is string => typeof k === "string")
					: secret.knownBy;
		const mistakenBeliefs: Record<string, string> = {
			...(secret.mistakenBeliefs ?? {}),
		};
		if (val !== null && isJsonObject(val.mistakenBeliefs)) {
			for (const [k, v] of Object.entries(val.mistakenBeliefs)) {
				if (typeof v === "string" && v.trim().length > 0) {
					mistakenBeliefs[k] = v.trim();
				}
			}
		}
		const knowerNames = knownBy.map((k) => byId.get(k)?.entity.name ?? k);
		const isKnowerView =
			viewpointNorm === null ||
			knowerNames.some((n) => normalizeEntityName(n) === viewpointNorm);
		const hasBelief =
			viewpointNorm === null ||
			Object.keys(mistakenBeliefs).some(
				(actor) =>
					normalizeEntityName(byId.get(actor)?.entity.name ?? actor) ===
					viewpointNorm,
			);
		if (!isKnowerView && !hasBelief) continue;
		if (isKnowerView) {
			parts.push(
				`  ${formatKnowerOnlySecretLine(
					{ text: fact, knowers: knowerNames, mistakenBeliefs },
					{ allActors: allActorNames },
				)}`,
			);
		}
		for (const [actor, belief] of Object.entries(mistakenBeliefs)) {
			const actorName = byId.get(actor)?.entity.name ?? actor;
			if (
				viewpointNorm !== null &&
				normalizeEntityName(actorName) !== viewpointNorm
			) {
				continue;
			}
			const cleanBelief = sanitizePositiveEpistemicText(belief);
			if (cleanBelief.length > 0) {
				parts.push(`  局部认知（${actorName}误以为）：${cleanBelief}`);
			}
		}
	}
	return parts.join("\n");
}

/** L3 按需只读工具 `codex_lookup` 的查询实现（同样走真实 FTS5 trigram + CJK bigram RRF）。 */
export function lookupCodexEntries(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	input: {
		readonly query: string;
		readonly entityId?: string;
		readonly includeRelations?: boolean;
		readonly includeThreads?: boolean;
		readonly limit?: number;
		readonly viewpoint?: string | null;
	},
): string {
	const limit = input.limit ?? 5;
	const resolved = resolveCodexEntities(store, storyId, nodeId);
	const byId = new Map(resolved.map((item) => [item.entity.id, item] as const));
	const allAxioms = store.listWorldAxioms(storyId, { enabledOnly: true });
	const allRelations =
		input.includeRelations !== false
			? nodeId !== null
				? collectBranchRelations(store, storyId, nodeId)
				: store.listEntityRelations(storyId)
			: [];
	const allThreads =
		input.includeThreads !== false ? store.listOpenThreads(storyId) : [];

	const docs: CodexIndexDoc[] = [
		...resolved.map((item) =>
			makeCodexIndexDoc(
				item.entity.id,
				"entity",
				`${item.entity.name} ${item.entity.aliases.join(" ")} ${item.summary} ${item.publicProfile} ${item.deepProfile}`,
			),
		),
		...allAxioms.map((a) =>
			makeCodexIndexDoc(a.id, "axiom", `${a.title} ${a.content}`),
		),
		...allRelations.map((rel) => {
			const src =
				byId.get(rel.sourceEntityId)?.entity.name ?? rel.sourceEntityId;
			const tgt =
				byId.get(rel.targetEntityId)?.entity.name ?? rel.targetEntityId;
			return makeCodexIndexDoc(
				rel.id,
				"relation",
				`${src} ${rel.relationType} ${tgt} ${rel.note}`,
			);
		}),
		...allThreads.map((t) => makeCodexIndexDoc(t.id, "thread", t.title)),
	];
	if (docs.length > 0) {
		syncCodexFtsIndex(store, storyId, `l3:${nodeId ?? "head"}`, docs);
	}

	const rankKind = (kind: CodexIndexDoc["kind"]) => {
		const fts = queryCodexFtsRoutes(store, storyId, kind, input.query);
		return fuseCodexRrfRankings({
			fts5_trigram: fts.trigramIds,
			fts5_bigram: fts.bigramIds,
		});
	};

	const queryNorm = normalizeRetrievalText(input.query);
	let matchedEntities: ResolvedCodexEntity[] = [];
	if (input.entityId !== undefined) {
		const exact = byId.get(input.entityId);
		if (exact !== undefined) matchedEntities = [exact];
	} else if ([...queryNorm].length === 1) {
		matchedEntities = resolved
			.filter(
				(item) =>
					normalizeRetrievalText(item.entity.name) === queryNorm ||
					item.entity.aliases.some(
						(alias) => normalizeRetrievalText(alias) === queryNorm,
					),
			)
			.slice(0, limit);
	} else {
		matchedEntities = rankKind("entity")
			.slice(0, limit)
			.map((entry) => byId.get(entry.docId))
			.filter((item): item is ResolvedCodexEntity => item !== undefined);
	}

	const axiomById = new Map(allAxioms.map((a) => [a.id, a] as const));
	const axioms =
		input.entityId !== undefined
			? []
			: rankKind("axiom")
					.slice(0, limit)
					.map((entry) => axiomById.get(entry.docId))
					.filter((item): item is WorldAxiom => item !== undefined);

	const sections: string[] = [];
	if (axioms.length > 0) {
		sections.push(
			`世界公理：\n${axioms.map((a) => `- 【${a.title}】${a.content}`).join("\n")}`,
		);
	}
	if (matchedEntities.length > 0) {
		const viewpointNorm =
			input.viewpoint && input.viewpoint.trim().length > 0
				? normalizeEntityName(input.viewpoint)
				: null;
		const secretNodeId = nodeId ?? store.getHead(storyId)?.id ?? null;
		const secretEdits: ReadonlyMap<string, PlayerEdit> =
			secretNodeId !== null
				? readEffectiveEdits(store, storyId, secretNodeId, "secret")
				: new Map();
		const allActorNames = resolved.map((r) => r.entity.name);
		const entityBlocks = matchedEntities.map((item) =>
			renderMatchedEntityBlock(
				item,
				byId,
				secretEdits,
				allActorNames,
				viewpointNorm,
			),
		);
		sections.push(`实体档案：\n${entityBlocks.join("\n")}`);
	}

	const matchedIds = new Set(matchedEntities.map((item) => item.entity.id));
	if (input.includeRelations !== false && allRelations.length > 0) {
		const relMatchedIds = new Set(rankKind("relation").map((e) => e.docId));
		const relevantRels = allRelations
			.filter(
				(rel) =>
					matchedIds.has(rel.sourceEntityId) ||
					matchedIds.has(rel.targetEntityId) ||
					relMatchedIds.has(rel.id),
			)
			.slice(0, limit);
		if (relevantRels.length > 0) {
			sections.push(
				`关联边：\n${relevantRels
					.map((rel) => {
						const src =
							byId.get(rel.sourceEntityId)?.entity.name ?? rel.sourceEntityId;
						const tgt =
							byId.get(rel.targetEntityId)?.entity.name ?? rel.targetEntityId;
						return `- ${src} —(${rel.relationType})→ ${tgt}${rel.note ? `：${rel.note}` : ""}`;
					})
					.join("\n")}`,
			);
		}
	}

	if (input.includeThreads !== false && allThreads.length > 0) {
		const threadMatchedIds = new Set(rankKind("thread").map((e) => e.docId));
		const threads = allThreads
			.filter(
				(thread) =>
					thread.entityIds.some((id) => matchedIds.has(id)) ||
					threadMatchedIds.has(thread.id),
			)
			.slice(0, limit);
		if (threads.length > 0) {
			sections.push(
				`开放伏笔：\n${threads
					.map(
						(thread) =>
							`- [${OPEN_THREAD_STATUS_LABELS[thread.status]}] ${thread.title}`,
					)
					.join("\n")}`,
			);
		}
	}

	if (sections.length === 0) {
		return `世界图谱中没有匹配条目（查询：${input.query}）。`;
	}
	return `世界图谱查询（${input.query}）：\n${sections.join("\n\n")}`;
}

export type { WorldAxiom };
