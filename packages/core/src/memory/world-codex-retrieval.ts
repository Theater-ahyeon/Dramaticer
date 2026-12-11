import type { ContextTraceItem } from "../domain/context-trace.js";
import {
	CODEX_ROLE_LABELS,
	OPEN_THREAD_STATUS_LABELS,
	type OpenThread,
	type WorldAxiom,
} from "../domain/world-codex.js";
import { type PlayerEdit, readEffectiveEdits } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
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

function scoreTextMatch(
	haystack: string,
	queryTokens: readonly string[],
): number {
	const norm = normalizeEntityName(haystack);
	if (norm.length === 0) return 0;
	let score = 0;
	for (const token of queryTokens) {
		if (token.length > 0 && norm.includes(token)) {
			score += token.length;
		}
	}
	return score;
}

function extractQueryTokens(query: string): string[] {
	const trimmed = query.trim();
	if (trimmed.length === 0) return [];
	const parts = trimmed
		.split(/[\s，。！？、,.;:!?/\\()[\]{}"'“”‘’]+/)
		.map((part) => normalizeEntityName(part))
		.filter((part) => part.length >= 2);
	const whole = normalizeEntityName(trimmed);
	const out = new Set<string>(parts);
	if (whole.length >= 2 && whole.length <= 24) out.add(whole);
	// 为中文连续短句提取 2 字滑窗以提高无空格文本命中率
	if (parts.length <= 1 && whole.length >= 4) {
		for (let i = 0; i <= Math.min(whole.length - 2, 40); i += 1) {
			out.add(whole.slice(i, i + 2));
		}
	}
	return [...out];
}

/** L2（非在场深层设定与开放伏笔语义兜底）：严格排除已在 L1 覆盖的实体，受 token 上限约束。 */
export function recallCodexL2Fallback(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	query: string,
	options: {
		readonly excludedEntityIds?: ReadonlySet<string>;
		readonly precomputedL1?: CodexSlotRenderResult | null;
		readonly maxTokens?: number;
		readonly estimator?: TokenEstimator;
	} = {},
): CodexSlotRenderResult | null {
	const estimator = options.estimator ?? createTokenEstimator();
	const maxTokens = options.maxTokens ?? CODEX_L2_MAX_TOKENS;
	const tokens = extractQueryTokens(query);
	if (tokens.length === 0) return null;

	const resolved = resolveCodexEntities(store, storyId, nodeId);
	const hasDeepCandidates = resolved.some(
		(item) => item.deepProfile.trim().length > 0,
	);
	const openThreads = store
		.listOpenThreads(storyId)
		.filter(
			(thread) => thread.status === "open" || thread.status === "advancing",
		);
	const threadMatches: {
		readonly thread: OpenThread;
		readonly score: number;
	}[] = [];
	for (const thread of openThreads) {
		const score = scoreTextMatch(thread.title, tokens);
		if (score > 0) threadMatches.push({ thread, score });
	}
	threadMatches.sort((a, b) => b.score - a.score);

	if (!hasDeepCandidates && threadMatches.length === 0) {
		return null;
	}

	const excluded = hasDeepCandidates
		? (options.excludedEntityIds ??
			new Set(
				(options.precomputedL1 !== undefined
					? options.precomputedL1
					: renderCodexSceneL1(store, storyId, nodeId, estimator)
				)?.coveredEntityIds ?? [],
			))
		: new Set<string>();

	const entityMatches: {
		readonly item: ResolvedCodexEntity;
		readonly score: number;
	}[] = [];
	if (hasDeepCandidates) {
		for (const item of resolved) {
			if (excluded.has(item.entity.id)) continue;
			const deep = item.deepProfile.trim();
			if (deep.length === 0) continue;
			const nameScore = item.entity.aliases.reduce((best, alias) => {
				const normAlias = normalizeEntityName(alias);
				if (
					normAlias.length >= 2 &&
					normalizeEntityName(query).includes(normAlias)
				) {
					return Math.max(best, normAlias.length * 4);
				}
				return best;
			}, 0);
			const textScore = scoreTextMatch(
				`${item.entity.name} ${item.summary} ${deep}`,
				tokens,
			);
			const totalScore = nameScore + textScore;
			if (totalScore > 0) {
				entityMatches.push({ item, score: totalScore });
			}
		}
		entityMatches.sort((a, b) => b.score - a.score);
	}

	const lines: string[] = [];
	const traceItems: ContextTraceItem[] = [];
	let usedTokens = estimator("远距图谱召回：\n");

	for (const { item } of entityMatches.slice(0, CODEX_L2_MAX_PROFILES)) {
		const body = clipText(item.deepProfile, 220);
		const line = `- 【深层设定·${item.entity.name}】${body}`;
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
		source: `world_codex:L2 召回 ${lines.length} 项`,
		items: traceItems,
		coveredEntityIds: [],
	};
}

/** L3 按需只读工具 `codex_lookup` 的查询实现。 */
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
	const queryNorm = normalizeEntityName(input.query);
	const queryTokens = extractQueryTokens(input.query);

	let matchedEntities: ResolvedCodexEntity[] = [];
	if (input.entityId !== undefined) {
		const exact = byId.get(input.entityId);
		if (exact !== undefined) matchedEntities = [exact];
	} else {
		const scored: { item: ResolvedCodexEntity; score: number }[] = [];
		for (const item of resolved) {
			let score = 0;
			for (const alias of item.entity.aliases) {
				const normAlias = normalizeEntityName(alias);
				if (normAlias.length > 0 && queryNorm.includes(normAlias)) {
					score += normAlias.length * 5;
				}
			}
			score += scoreTextMatch(
				`${item.entity.name} ${item.summary} ${item.publicProfile} ${item.deepProfile}`,
				queryTokens,
			);
			if (score > 0) scored.push({ item, score });
		}
		scored.sort((a, b) => b.score - a.score);
		matchedEntities = scored.slice(0, limit).map((entry) => entry.item);
	}

	const axioms = store
		.listWorldAxioms(storyId, { enabledOnly: true })
		.filter((axiom) => {
			if (input.entityId !== undefined) return false;
			return (
				scoreTextMatch(`${axiom.title} ${axiom.content}`, queryTokens) > 0 ||
				normalizeEntityName(axiom.title).includes(queryNorm)
			);
		})
		.slice(0, limit);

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
		const entityBlocks = matchedEntities.map((item) => {
			const parts = [
				`- ${item.entity.name}（${CODEX_ROLE_LABELS[item.roleInStory]}）`,
			];
			if (item.summary.length > 0) parts.push(`  简述：${item.summary}`);
			if (item.publicProfile.length > 0) {
				parts.push(`  公开设定：${item.publicProfile}`);
			}
			if (item.deepProfile.length > 0) {
				parts.push(`  深层设定：${item.deepProfile}`);
			}
			if (item.habits.length > 0) {
				parts.push(`  生活习惯：${item.habits.join("；")}`);
			}
			const secretNodeId = nodeId ?? store.getHead(storyId)?.id ?? null;
			const secretEdits: ReadonlyMap<string, PlayerEdit> =
				secretNodeId !== null
					? readEffectiveEdits(store, storyId, secretNodeId, "secret")
					: new Map();
			const effectiveSecrets = item.secrets.flatMap((secret) => {
				const edit = secretEdits.get(secret.id);
				if (edit?.disabled === true) return [];
				const val = isJsonObject(edit?.value) ? edit.value : null;
				const fact =
					val !== null &&
					typeof val.text === "string" &&
					val.text.trim().length > 0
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
				return [{ ...secret, fact, knownBy, mistakenBeliefs }];
			});
			const visibleSecrets = effectiveSecrets.filter((secret) => {
				if (viewpointNorm === null) return true;
				const isKnower = secret.knownBy.some(
					(knower) =>
						normalizeEntityName(byId.get(knower)?.entity.name ?? knower) ===
						viewpointNorm,
				);
				const hasBelief = Object.keys(secret.mistakenBeliefs ?? {}).some(
					(actor) =>
						normalizeEntityName(byId.get(actor)?.entity.name ?? actor) ===
						viewpointNorm,
				);
				return isKnower || hasBelief;
			});
			for (const secret of visibleSecrets) {
				const isKnowerView =
					viewpointNorm === null ||
					secret.knownBy.some(
						(knower) =>
							normalizeEntityName(byId.get(knower)?.entity.name ?? knower) ===
							viewpointNorm,
					);
				if (isKnowerView) {
					const knowerNames = secret.knownBy.map(
						(k) => byId.get(k)?.entity.name ?? k,
					);
					parts.push(
						`  私密事实（仅知情者：${knowerNames.join("、") || "暂无"}）：${secret.fact}`,
					);
				}
				const beliefs = Object.entries(secret.mistakenBeliefs ?? {});
				for (const [actor, belief] of beliefs) {
					const actorName = byId.get(actor)?.entity.name ?? actor;
					if (
						viewpointNorm !== null &&
						normalizeEntityName(actorName) !== viewpointNorm
					) {
						continue;
					}
					parts.push(`  局部认知（${actorName}误以为）：${belief}`);
				}
			}
			return parts.join("\n");
		});
		sections.push(`实体档案：\n${entityBlocks.join("\n")}`);
	}

	if (input.includeRelations !== false) {
		const relations =
			nodeId !== null
				? collectBranchRelations(store, storyId, nodeId)
				: store.listEntityRelations(storyId);
		const matchedIds = new Set(matchedEntities.map((item) => item.entity.id));
		const relevantRels = relations
			.filter(
				(rel) =>
					matchedIds.has(rel.sourceEntityId) ||
					matchedIds.has(rel.targetEntityId) ||
					scoreTextMatch(`${rel.relationType} ${rel.note}`, queryTokens) > 0,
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

	if (input.includeThreads !== false) {
		const matchedIds = new Set(matchedEntities.map((item) => item.entity.id));
		const threads = store
			.listOpenThreads(storyId)
			.filter(
				(thread) =>
					thread.entityIds.some((id) => matchedIds.has(id)) ||
					scoreTextMatch(thread.title, queryTokens) > 0,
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
