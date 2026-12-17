import { parseBlocks } from "../blocks/parser.js";
import { createPromptViewNodeTokenEstimator } from "../blocks/prompt-view-cache.js";
import { renderContextView } from "../blocks/view.js";
import type {
	ContextItemSource,
	ContextSlotContent,
	ContextSlotProvider,
	ContextTraceItem,
	RetrievalInjectionTrace,
} from "../context/assembler.js";
import { readLedger } from "../ledger/read.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { RerankClient } from "../llm/rerank.js";
import { MAX_MEMORY_EVENT_LIMIT } from "../memory/event.js";
import { reconcileRollingArchiveForNode } from "../memory/rolling-archive.js";
import { renderSituationCard } from "../memory/situation.js";
import { formatRelativeStoryTime } from "../memory/time-format.js";
import { recallCodexL2Fallback } from "../memory/world-codex-retrieval.js";
import { renderCodexSceneL1 } from "../memory/world-codex.js";
import { retrieveMemory } from "../retrieval/hybrid.js";
import { readStoryFeatureState } from "../settings/features.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import type { TurnAssemblyCache } from "./turn-types.js";

import { DEFAULT_HISTORY_LIMIT } from "./history-provider.js";
export {
	DEFAULT_HISTORY_LIMIT,
	type HistorySlotProviderOptions,
	type RawHistorySlotProviderOptions,
	createHistorySlotProvider,
	createRawHistorySlotProvider,
} from "./history-provider.js";
export {
	DEFAULT_PROFILE_KNOWLEDGE_SCENES,
	type ProfileSlotProviderOptions,
	type ReunionSlotProvider,
	type ReunionSlotProviderOptions,
	type StateSlotProviderOptions,
	createProfileSlotProvider,
	createReunionSlotProvider,
	createStateSlotProvider,
	createStaticSlotProvider,
	createUserWillSlotProvider,
	isReunionSlotProvider,
} from "./ledger-providers.js";
export {
	DEFAULT_LORE_TOKEN_LIMIT,
	type LoreInjectionRole,
	type LoreSlotProviderOptions,
	createLoreConstantSlotProvider,
	createLoreDynamicSlotProvider,
	createLoreSlotProvider,
	resolveLoreInjectionRole,
} from "./lore-providers.js";
export {
	DEFAULT_COMPRESSION_TOKEN_LIMIT,
	DEFAULT_SUMMARY_TOKEN_LIMIT,
	type SummarySlotProviderOptions,
	createSummarySlotProvider,
} from "./summary-provider.js";
export {
	type PagesSlotProviderOptions,
	type WorldIndexSlotProviderOptions,
	createBlueprintSlotProvider,
	createCodexCharacterSlotProvider,
	createCodexConstantSlotProvider,
	createCodexDynamicSlotProvider,
	createPagesSlotProvider,
	createSceneCardSlotProvider,
	createSceneSlotProvider,
	createWorldIndexSlotProvider,
} from "./world-providers.js";

function contextItem(
	label: string,
	tokens: number,
	source: ContextItemSource,
): ContextTraceItem {
	return { label, tokens, source };
}

/**
 * 此刻局面卡（v5 §3.1）：时间地点、在场者、关键物品、当前冲突、已死之人与
 * 知情边界，程序拼成不超过 500 token 的自然语言。功能页「此刻局面」关掉时不注入。
 */
export function createSituationSlotProvider(
	store: StoryStore,
	options: {
		readonly skipCodexDuplicates?: boolean;
		readonly cardVariablesOnly?: boolean;
	} = {},
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	const skipCodexDuplicates = options.skipCodexDuplicates === true;
	return {
		packKey: options.cardVariablesOnly
			? "situation:card"
			: skipCodexDuplicates
				? "situation:codex"
				: "situation",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const on =
				readStoryFeatureState(store, request.storyId, request.featureOverrides)
					.values.situation !== false;
			if (!on) return null;
			const card = renderSituationCard(store, request.storyId, request.nodeId, {
				estimator,
				cardVariablesOnly: options.cardVariablesOnly === true,
				skipCodexDuplicates,
			});
			if (card === null) return null;
			return {
				messages: [{ role: "system", content: card.text }],
				source: `situation:${card.lines.length} 行${card.cardStateful ? "，卡自带状态，只留卡没覆盖的部分" : ""}`,
				items: card.lines.map((line) =>
					contextItem(
						line.text.split("：")[0] ?? "",
						estimator(line.text),
						line.source,
					),
				),
			};
		},
	};
}

export interface MemorySlotProviderOptions {
	/** 最多注入多少条检索结果，默认 6。 */
	readonly limit?: number;
	/** 有 embedding 客户端时启用向量路；没有时只走其余各路。 */
	readonly embedder?: EmbeddingClient | null;
	/** 融合后的可选重排序客户端。 */
	readonly reranker?: RerankClient | null;
	/** 判断整个故事是否还放得下上下文时使用；默认按字符估算。 */
	readonly tokenEstimator?: TokenEstimator;
	/** 启用 `native.world-codex` 时开启非在场深层档案与开放伏笔 L2 兜底召回。 */
	readonly codexFallback?: boolean;
	/** 同一次 assemble 共享的派生计算缓存。 */
	readonly turnCache?: TurnAssemblyCache;
}

export const DEFAULT_MEMORY_SLOT_LIMIT = 6;

/**
 * 以当前楼层之前的路径为范围做多路记忆检索，把命中结果渲染成一条系统消息。
 * 当前楼层的原文作为检索语句，同一楼层只出现一次。
 */
export function createMemorySlotProvider(
	store: StoryStore,
	options: MemorySlotProviderOptions = {},
): ContextSlotProvider {
	const codexFallback = options.codexFallback === true;
	const limit =
		options.limit ?? (codexFallback ? 2 : DEFAULT_MEMORY_SLOT_LIMIT);
	if (!Number.isInteger(limit) || limit < 1) {
		throw new Error("记忆槽位的检索条数必须是正整数");
	}
	const embedder = options.embedder ?? null;
	const reranker = options.reranker ?? null;
	const estimator = options.tokenEstimator ?? createTokenEstimator();
	return {
		packKey: JSON.stringify({
			limit,
			embedder: embedder !== null,
			reranker: reranker !== null,
			codexFallback,
		}),
		async provide(request): Promise<ContextSlotContent | null> {
			if (request.nodeId === null) return null;
			if (
				readStoryFeatureState(store, request.storyId, request.featureOverrides)
					.values.search !== true
			)
				return null;
			const current = store.getNode(request.nodeId);
			if (!current) {
				throw new Error(`楼层节点不存在：${request.nodeId}`);
			}
			if (current.storyId !== request.storyId) {
				throw new Error(
					`楼层节点 ${request.nodeId} 属于另一个故事 ${current.storyId}`,
				);
			}
			const pathBefore = store.getPathToNode(request.nodeId).slice(0, -1);
			const recentQuery = [
				...pathBefore.slice(-2).map((node) => node.raw),
				current.raw,
			]
				.filter((text) => text.trim().length > 0)
				.join("\n");
			let codexResult: ReturnType<typeof recallCodexL2Fallback> = null;
			if (codexFallback) {
				const l1Cache = options.turnCache?.codexSceneL1ByNodeId;
				let l1Rendered = l1Cache?.get(request.nodeId);
				if (l1Rendered === undefined) {
					l1Rendered = renderCodexSceneL1(
						store,
						request.storyId,
						request.nodeId,
						estimator,
					);
					l1Cache?.set(request.nodeId, l1Rendered);
				}
				codexResult = recallCodexL2Fallback(
					store,
					request.storyId,
					request.nodeId,
					recentQuery,
					{
						maxTokens: 180,
						estimator,
						precomputedL1: l1Rendered,
					},
				);
			}
			if (pathBefore.length === 0) {
				if (codexResult === null) return null;
				return {
					messages: [{ role: "system", content: codexResult.text }],
					source: codexResult.source,
					items: codexResult.items,
				};
			}
			const lastBefore = pathBefore[pathBefore.length - 1];
			if (lastBefore === undefined) return null;
			// 计算已进入 historyBlocks 的楼层集合；若祖先 100% 在历史窗口内则 0ms 短路，避免重复检索与重复注入。
			// 注意：独立调用（无 turnCache）不做历史窗口推断短路，确保检索单元行为可单独测到。
			let historyNodeIds =
				options.turnCache?.renderedHistoryNodeIdsByNodeId.get(request.nodeId) ??
				options.turnCache?.historyWindowNodeIdsByNodeId.get(request.nodeId);
			const canInferHistoryWindow = options.turnCache !== undefined;
			if (historyNodeIds === undefined) {
				if (canInferHistoryWindow) {
					const cacheKey = `${request.nodeId}:${request.budgetTokens ?? ""}`;
					let reconciled = options.turnCache?.reconciledByKey.get(cacheKey);
					if (reconciled === undefined) {
						reconciled = reconcileRollingArchiveForNode(
							store,
							request.storyId,
							request.nodeId,
							{
								budgetTokens: request.budgetTokens,
								estimator,
								estimateNodeTokens: createPromptViewNodeTokenEstimator(
									store,
									request.storyId,
									{ estimator },
								),
							},
						);
						options.turnCache?.reconciledByKey.set(cacheKey, reconciled);
					}
					const windowNodes = reconciled.window.config.enabled
						? reconciled.window.windowNodes
						: reconciled.window.windowNodes.slice(-DEFAULT_HISTORY_LIMIT);
					historyNodeIds = new Set(windowNodes.map((node) => node.id));
				} else {
					historyNodeIds = new Set<string>();
				}
			}
			const ancestorMeta = store.listNodeMetadataForNodes(
				pathBefore.map((node) => node.id),
			);
			const nonCueAncestors = pathBefore.filter(
				(node) =>
					node.raw.trim().length > 0 &&
					ancestorMeta.get(node.id)?.turnKind !== "director_cue",
			);
			const allAncestorsInHistory =
				canInferHistoryWindow &&
				nonCueAncestors.every((node) => historyNodeIds.has(node.id));
			const fitsBudgetShortCircuit =
				request.budgetTokens !== undefined &&
				pathBefore.length <= DEFAULT_HISTORY_LIMIT &&
				pathBefore.reduce((total, node) => total + estimator(node.raw), 0) <=
					Math.floor(request.budgetTokens * 0.72);
			if (allAncestorsInHistory || fitsBudgetShortCircuit) {
				if (codexResult === null) return null;
				return {
					messages: [{ role: "system", content: codexResult.text }],
					source: codexResult.source,
					items: codexResult.items,
				};
			}
			const eventsByNode = new Map<string, { id: string; text: string }[]>();
			const eventTimes = new Map<string, string | null>();
			for (const event of store.getEventsForPath(lastBefore.id, {
				limit: MAX_MEMORY_EVENT_LIMIT,
			})) {
				const events = eventsByNode.get(event.sourceNodeId);
				if (events === undefined) {
					eventsByNode.set(event.sourceNodeId, [
						{ id: event.id, text: event.text },
					]);
				} else {
					events.push({ id: event.id, text: event.text });
				}
				if (!eventTimes.has(event.sourceNodeId)) {
					eventTimes.set(event.sourceNodeId, event.storyTime);
				}
			}
			const timeCurrentByNode = new Map<string, string>();
			const diffStoryTimeByNode = new Map<string, string>();
			for (const diff of store.getStateDiffsAlongPath(lastBefore.id)) {
				if (
					diff.path.length === 2 &&
					diff.path[0] === "time" &&
					diff.path[1] === "current" &&
					diff.op === "set" &&
					typeof diff.value === "string"
				) {
					timeCurrentByNode.set(diff.nodeId, diff.value);
				}
				if (diff.storyTime?.start && !diffStoryTimeByNode.has(diff.nodeId)) {
					diffStoryTimeByNode.set(diff.nodeId, diff.storyTime.start);
				}
			}
			const runningTimeByNode = new Map<string, string>();
			let runningStoryTime: string | null = null;
			for (const pNode of pathBefore) {
				const explicitTime = timeCurrentByNode.get(pNode.id);
				if (explicitTime !== undefined) runningStoryTime = explicitTime;
				if (runningStoryTime !== null) {
					runningTimeByNode.set(pNode.id, runningStoryTime);
				}
			}
			const ledgerHeadTime = readLedger(store, request.nodeId, [
				"time",
				"current",
			]);
			const headStoryTime =
				typeof ledgerHeadTime === "string" ? ledgerHeadTime : runningStoryTime;
			const presentNames: string[] = [];
			const sceneLog = store.getLatestSceneLogOnPath(request.nodeId);
			if (sceneLog !== null) {
				presentNames.push(...sceneLog.present);
			} else {
				const archives = store.listSceneArchivesAlongPath(request.nodeId);
				const latest = archives[archives.length - 1];
				if (latest !== undefined) presentNames.push(...latest.present);
			}

			const result = await retrieveMemory({
				store,
				embedder,
				reranker,
				storyId: request.storyId,
				query: current.raw,
				beforeNodeId: request.nodeId,
				limit,
				entityNames: presentNames,
				externalTimeoutMs: 400,
				excludeNodeIds: new Set(historyNodeIds),
			});

			const positions = new Map(
				pathBefore.map((node, index) => [node.id, index] as const),
			);
			const seen = new Set<string>();
			const injectedNodeIds: string[] = [];
			const injected: RetrievalInjectionTrace[] = [];
			const lines: string[] = [];
			const orderedHits = [...result.hits].sort((left, right) => {
				const leftTime = eventTimes.get(left.nodeId)?.trim() ?? "";
				const rightTime = eventTimes.get(right.nodeId)?.trim() ?? "";
				if (leftTime !== rightTime) {
					if (leftTime.length === 0) return 1;
					if (rightTime.length === 0) return -1;
					return leftTime < rightTime ? -1 : 1;
				}
				const leftPosition = positions.get(left.nodeId) ?? -1;
				const rightPosition = positions.get(right.nodeId) ?? -1;
				return leftPosition - rightPosition;
			});
			// 父文档回溯（v5 §3.3）：事件是孤立的一句话，带上它所在场的摘要；
			// 还没归档的场带前一楼原文，让模型知道这句话发生在什么情境里。
			const archives = store.listSceneArchivesAlongPath(request.nodeId);
			const sceneOf = (nodeId: string): string | null => {
				const at = positions.get(nodeId);
				if (at === undefined) return null;
				for (const archive of archives) {
					const start = positions.get(archive.startNodeId);
					const end = positions.get(archive.endNodeId);
					if (start === undefined || end === undefined) continue;
					if (at >= start && at <= end) return archive.summary;
				}
				const previous = pathBefore[at - 1];
				if (previous === undefined) return null;
				const raw = previous.raw.trim();
				return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
			};
			const items: ContextTraceItem[] = [];
			for (const hit of orderedHits) {
				if (historyNodeIds.has(hit.nodeId) || seen.has(hit.nodeId)) continue;
				seen.add(hit.nodeId);
				const sourceNode = store.getNode(hit.nodeId);
				if (!sourceNode) {
					throw new Error(`检索结果引用了不存在的楼层：${hit.nodeId}`);
				}
				let text: string;
				if (hit.kind === "event") {
					const events = eventsByNode.get(hit.nodeId);
					if (events === undefined) {
						throw new Error(
							`检索结果把楼层 ${hit.nodeId} 标为事件，但该楼层没有事件正文`,
						);
					}
					text = events.map((event) => event.text).join("；");
					const context = sceneOf(hit.nodeId);
					if (context !== null && context.length > 0) {
						text = `${text}（当时：${context}）`;
					}
				} else if (hit.parentText !== null) {
					text = hit.parentText;
				} else {
					const index = positions.get(hit.nodeId);
					if (index === undefined) {
						throw new Error(`检索结果里的楼层 ${hit.nodeId} 不在当前路径上`);
					}
					text = renderContextView(parseBlocks(sourceNode.raw), {
						depth: pathBefore.length - 1 - index,
					});
				}
				text = text.trim();
				if (text.length === 0) continue;
				injectedNodeIds.push(hit.nodeId);
				const scope =
					hit.kind === "chunk" &&
					hit.parentText !== null &&
					store.countChunkParentsForNode(hit.nodeId) > 1
						? "segment"
						: "floor";
				injected.push({
					nodeId: hit.nodeId,
					kind: hit.kind,
					scope,
					parentOrdinal: hit.parentOrdinal,
				});
				const kind = hit.kind === "event" ? "事件" : "原文块";
				const floorNo = (positions.get(hit.nodeId) ?? -1) + 1;
				const headNode = pathBefore[pathBefore.length - 1];
				const targetStoryTime =
					eventTimes.get(hit.nodeId) ??
					diffStoryTimeByNode.get(hit.nodeId) ??
					runningTimeByNode.get(hit.nodeId) ??
					null;
				const relTime = formatRelativeStoryTime({
					floorNo,
					targetTime: targetStoryTime,
					nowTime: headStoryTime,
					fallbackTargetTime: sourceNode.createdAt,
					fallbackNowTime: headNode?.createdAt ?? null,
				});
				const line = `- ${relTime}（${kind}）：${text}`;
				lines.push(line);
				if (hit.kind === "event") {
					const events = eventsByNode.get(hit.nodeId) ?? [];
					items.push(
						contextItem(`第 ${floorNo} 楼 · 事件`, estimator(text), {
							kind: "record",
							ids: events.map((event) => event.id),
							nodeId: hit.nodeId,
							floorNo,
						}),
					);
				} else {
					items.push(
						contextItem(`第 ${floorNo} 楼 · 原文`, estimator(text), {
							kind: "floor",
							nodeId: hit.nodeId,
							floorNo,
						}),
					);
				}
			}
			if (lines.length === 0) {
				if (codexResult === null) return null;
				return {
					messages: [{ role: "system", content: codexResult.text }],
					source: codexResult.source,
					items: codexResult.items,
				};
			}
			const combinedContent =
				codexResult === null
					? `相关记忆（按故事时间排序）：\n${lines.join("\n")}`
					: `相关记忆（按故事时间排序）：\n${lines.join("\n")}\n\n${codexResult.text}`;
			const combinedItems =
				codexResult === null ? items : [...items, ...codexResult.items];
			const combinedSource =
				codexResult === null
					? `memory:${lines.length}`
					: `memory:${lines.length} + ${codexResult.source}`;
			return {
				messages: [
					{
						role: "system",
						content: combinedContent,
					},
				],
				source: combinedSource,
				retrieval: {
					routes: result.routes,
					hits: result.hits,
					injectedNodeIds,
					injected,
				},
				items: combinedItems,
			};
		},
	};
}

/** 角色槽位使用导入时保存的卡提示词；来源只记录长度，不重复正文。 */
export function createCharacterSlotProvider(
	characterPrompt: string,
): ContextSlotProvider {
	if (
		typeof characterPrompt !== "string" ||
		characterPrompt.trim().length === 0
	) {
		throw new Error("角色提示词必须是非空字符串");
	}
	const estimator = createTokenEstimator();
	return {
		packKey: `character:${characterPrompt}`,
		provide(): ContextSlotContent {
			return {
				messages: [{ role: "system", content: characterPrompt }],
				source: `character:${characterPrompt.length} 字符`,
				items: [
					contextItem("角色卡", estimator(characterPrompt), {
						kind: "card",
						id: "character",
					}),
				],
			};
		},
	};
}

/** persona 槽位使用故事设置里的玩家人设；来源只记录长度，不重复正文。 */
export function createPersonaSlotProvider(
	persona: string,
	_store?: StoryStore,
): ContextSlotProvider {
	if (typeof persona !== "string" || persona.trim().length === 0) {
		throw new Error("persona 必须是非空字符串");
	}
	const trimmed = persona.trim();
	const content = trimmed.startsWith("【玩家扮演角色】")
		? trimmed
		: `【玩家扮演角色】\n${trimmed}`;
	const estimator = createTokenEstimator();
	return {
		packKey: `persona:${content}`,
		provide(): ContextSlotContent {
			return {
				messages: [{ role: "system", content }],
				source: `persona:${content.length} 字符`,
				items: [
					contextItem("玩家人设", estimator(content), {
						kind: "card",
						id: "persona",
					}),
				],
			};
		},
	};
}
