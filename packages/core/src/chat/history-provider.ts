import {
	DEFAULT_HISTORY_BLOCK_POLICY,
	DEFAULT_RECENT_RAW_FLOORS,
	type HistoryBlockPolicy,
	type HistoryViewOmission,
} from "../blocks/history.js";
import {
	type PromptViewCache,
	createPromptViewNodeTokenEstimator,
	readStoryCustomStripTags,
	renderCachedNodePromptView,
} from "../blocks/prompt-view-cache.js";
import type {
	ContextSlotContent,
	ContextSlotProvider,
	ContextTraceItem,
} from "../context/assembler.js";
import type { ContextMessage } from "../context/template.js";
import {
	type CompiledAttachmentRef,
	type CompiledHistoryBlock,
	type SceneAnchorBlock,
	computeSceneAnchorHash,
	hashDeterministicHex,
} from "../domain/compiled-turn.js";
import { SCENE_BOUNDARY_LABELS, readSceneSegments } from "../ledger/scenes.js";
import { reconcileRollingArchiveForNode } from "../memory/rolling-archive.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";

import type { TurnAssemblyCache } from "./turn-types.js";

export interface HistorySlotProviderOptions {
	/** 可选故事 id；用于精确限定隐藏楼层指纹作用域。 */
	readonly storyId?: string;
	/** 最多带最近多少楼，默认 20。 */
	readonly limit?: number;
	/** 块的 prompt 视图策略，默认省略更早楼层的显示类块。 */
	readonly policy?: HistoryBlockPolicy;
	/** `default` 策略下不套用显示类省略的楼数，默认 1。 */
	readonly recentRawFloors?: number;
	/** 统计省略量用的 token 估算器，默认与上下文组装相同。 */
	readonly estimator?: TokenEstimator;
	/** 可选自定义剥离标签；缺省从 story_kv 读取故事级配置。 */
	readonly customStripTags?: readonly string[];
	/** 启用的 prompt 正则指纹；纳入节点视图缓存键。 */
	readonly regexFingerprint?: string;
	/** 可选外部缓存实例（测试或按会话隔离时注入）。 */
	readonly viewCache?: PromptViewCache;
	/** 同一次 assemble 共享的派生计算缓存，避免重复对账。 */
	readonly turnCache?: TurnAssemblyCache;
}

export const DEFAULT_HISTORY_LIMIT = 20;

export interface RawHistorySlotProviderOptions {
	/** 可选故事 id；用于精确限定隐藏楼层指纹作用域。 */
	readonly storyId?: string;
	/** 最多带最近多少楼原文，默认 20。 */
	readonly limit?: number;
}

function hiddenNodesFingerprint(store: StoryStore, storyId?: string): string {
	const ids =
		storyId !== undefined
			? store.listHiddenNodeIdsForStory(storyId)
			: store.listAllHiddenNodeIds();
	if (ids.length === 0) return "";
	return hashDeterministicHex(ids.join("\u0000"), 16);
}

function loadCompiledAttachmentsForNodes(
	store: StoryStore,
	nodeIds: readonly string[],
): ReadonlyMap<string, readonly CompiledAttachmentRef[]> {
	const byNode = store.listNodeAttachmentsForNodes(nodeIds);
	if (byNode.size === 0) return new Map();
	const mediaIds = new Set<string>();
	for (const list of byNode.values()) {
		for (const att of list) mediaIds.add(att.mediaId);
	}
	const blobsById = new Map(
		store.listMediaBlobsByIds([...mediaIds]).map((b) => [b.id, b] as const),
	);
	const out = new Map<string, readonly CompiledAttachmentRef[]>();
	for (const [nodeId, list] of byNode) {
		const refs: CompiledAttachmentRef[] = [];
		for (const att of list) {
			const blob = blobsById.get(att.mediaId);
			if (blob === undefined) continue;
			refs.push({
				mediaId: att.mediaId,
				sha256: blob.sha256,
				mimeType: att.mimeType,
				filename: att.filename,
			});
		}
		if (refs.length > 0) out.set(nodeId, refs);
	}
	return out;
}

/** 把路径上的最近若干楼经节点级视图缓存渲染成 prompt 视图，交给历史槽位。 */
export function createHistorySlotProvider(
	store: StoryStore,
	options: HistorySlotProviderOptions = {},
): ContextSlotProvider {
	const explicitLimit = options.limit;
	if (
		explicitLimit !== undefined &&
		(!Number.isInteger(explicitLimit) || explicitLimit < 1)
	) {
		throw new Error("历史槽位的楼数上限必须是正整数");
	}
	const estimator = options.estimator ?? createTokenEstimator();
	const policy = options.policy ?? DEFAULT_HISTORY_BLOCK_POLICY;
	const recentRawFloors = options.recentRawFloors ?? DEFAULT_RECENT_RAW_FLOORS;
	const basePackKeyFields = {
		limit: explicitLimit ?? null,
		policy: options.policy ?? null,
		recentRawFloors: options.recentRawFloors ?? null,
		customStripTags: options.customStripTags ?? null,
		regexFingerprint: options.regexFingerprint ?? "",
	};
	return {
		get packKey(): string {
			const hiddenFingerprint = hiddenNodesFingerprint(store, options.storyId);
			return JSON.stringify(
				hiddenFingerprint.length === 0
					? basePackKeyFields
					: { ...basePackKeyFields, hiddenFingerprint },
			);
		},
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const hiddenNodeIds = new Set(
				store.listHiddenNodeIdsForStory(request.storyId),
			);
			const customStripTags =
				options.customStripTags ??
				readStoryCustomStripTags(store, request.storyId);
			const rawTokenEstimator = createPromptViewNodeTokenEstimator(
				store,
				request.storyId,
				{
					policy,
					recentRawFloors,
					customStripTags,
					regexFingerprint: options.regexFingerprint,
					estimator,
					cache: options.viewCache,
				},
			);
			const estimateNodeTokens =
				hiddenNodeIds.size === 0
					? rawTokenEstimator
					: (...args: Parameters<typeof rawTokenEstimator>) =>
							hiddenNodeIds.has(args[0].id) ? 0 : rawTokenEstimator(...args);
			const cacheKey = `${request.nodeId}:${request.budgetTokens ?? ""}`;
			const cachedReconciled = options.turnCache?.reconciledByKey.get(cacheKey);
			const reconciled =
				cachedReconciled ??
				reconcileRollingArchiveForNode(store, request.storyId, request.nodeId, {
					budgetTokens: request.budgetTokens,
					estimator,
					estimateNodeTokens,
				});
			if (cachedReconciled === undefined) {
				options.turnCache?.reconciledByKey.set(cacheKey, reconciled);
			}
			const path = reconciled.window.path;
			const positions = new Map(
				path.map((node, index) => [node.id, index + 1] as const),
			);
			const windowNodes = reconciled.window.windowNodes;
			const nodes =
				explicitLimit !== undefined
					? windowNodes.slice(-explicitLimit)
					: reconciled.window.config.enabled
						? windowNodes
						: windowNodes.slice(-DEFAULT_HISTORY_LIMIT);
			options.turnCache?.historyWindowNodeIdsByNodeId.set(
				request.nodeId,
				new Set(nodes.map((node) => node.id)),
			);
			const messages: ContextMessage[] = [];
			const historyBlocks: CompiledHistoryBlock[] = [];
			const items: ContextTraceItem[] = [];
			const omittedMap = new Map<
				string,
				{ characters: number; tokens: number }
			>();

			const renderedNodes: {
				readonly node: (typeof nodes)[number];
				readonly text: string;
				readonly viewCacheKey: string;
			}[] = [];
			const metadataByNodeId = store.listNodeMetadataForNodes(
				nodes.map((node) => node.id),
			);

			nodes.forEach((node, index) => {
				if (hiddenNodeIds.has(node.id)) {
					return;
				}
				if (metadataByNodeId.get(node.id)?.turnKind === "director_cue") {
					return;
				}
				const depth = nodes.length - 1 - index;
				const rendered = renderCachedNodePromptView({
					nodeId: node.id,
					raw: node.raw,
					depth,
					policy,
					recentRawFloors,
					customStripTags,
					regexFingerprint: options.regexFingerprint,
					estimator,
					cache: options.viewCache,
				});
				for (const item of rendered.omitted) {
					const cur = omittedMap.get(item.blockType) ?? {
						characters: 0,
						tokens: 0,
					};
					cur.characters += item.characters;
					cur.tokens += item.tokens;
					omittedMap.set(item.blockType, cur);
				}
				const text = rendered.text;
				if (text.trim().length === 0) return;
				renderedNodes.push({
					node,
					text,
					viewCacheKey: rendered.viewCacheKey,
				});
			});
			if (renderedNodes.length === 0) return null;
			// 安全阀：避免超长单楼或显式大 hMaxTokens 导致整个 history 槽位在组装阶段被整体 budget-dropped（至少保留最新一楼）
			if (
				request.budgetTokens !== undefined &&
				request.budgetTokens > 0 &&
				renderedNodes.length > 1
			) {
				const maxHistoryTokens = Math.max(
					1,
					Math.floor(request.budgetTokens * 0.72),
				);
				let totalTokens = 0;
				const nodeTokenList = renderedNodes.map((entry) => {
					const t = estimator(entry.text);
					totalTokens += t;
					return t;
				});
				let dropCount = 0;
				while (
					totalTokens > maxHistoryTokens &&
					dropCount < renderedNodes.length - 1
				) {
					totalTokens -= nodeTokenList[dropCount] ?? 0;
					dropCount += 1;
				}
				if (dropCount > 0) {
					renderedNodes.splice(0, dropCount);
				}
			}

			const pathIndexById = new Map(
				path.map((node, index) => [node.id, index] as const),
			);
			const windowIds = new Set(nodes.map((node) => node.id));
			const renderedIds = new Set(renderedNodes.map((entry) => entry.node.id));
			options.turnCache?.renderedHistoryNodeIdsByNodeId.set(
				request.nodeId,
				renderedIds,
			);
			const anchorByTargetId = new Map<
				string,
				{ readonly sceneNumber: number; readonly block: SceneAnchorBlock }
			>();
			const segments = readSceneSegments(store, request.nodeId);
			for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
				const seg = segments[segIdx];
				if (
					seg === undefined ||
					seg.endNodeId === null ||
					seg.boundary === null
				) {
					continue;
				}
				const endIdx = pathIndexById.get(seg.endNodeId);
				if (endIdx === undefined) continue;
				for (let j = endIdx + 1; j < path.length; j += 1) {
					const candidate = path[j];
					if (candidate === undefined) continue;
					if (windowIds.has(candidate.id)) {
						if (!renderedIds.has(candidate.id)) continue;
					} else if (candidate.raw.trim().length === 0) {
						continue;
					}
					if (renderedIds.has(candidate.id)) {
						const sceneNumber = segIdx + 2;
						const anchorHash = computeSceneAnchorHash({
							sceneNumber,
							previousEndNodeId: seg.endNodeId,
							sceneStartNodeId: candidate.id,
							boundary: seg.boundary,
						});
						const content = `【第 ${sceneNumber} 场开始 · 上场${SCENE_BOUNDARY_LABELS[seg.boundary]}】`;
						anchorByTargetId.set(candidate.id, {
							sceneNumber,
							block: {
								kind: "scene-anchor",
								nodeId: `scene-anchor:${candidate.id}`,
								sceneStartNodeId: candidate.id,
								anchorHash,
								role: "system",
								content,
							},
						});
					}
					break;
				}
			}

			const attachmentsByNodeId = loadCompiledAttachmentsForNodes(
				store,
				renderedNodes.map((entry) => entry.node.id),
			);
			for (const entry of renderedNodes) {
				const anchor = anchorByTargetId.get(entry.node.id);
				if (anchor !== undefined) {
					messages.push({
						role: anchor.block.role,
						content: anchor.block.content,
					});
					historyBlocks.push(anchor.block);
					items.push({
						label: `第 ${anchor.sceneNumber} 场锚点`,
						tokens: estimator(anchor.block.content),
						source: { kind: "scene", nodeId: entry.node.id },
					});
				}
				const attachments = attachmentsByNodeId.get(entry.node.id);
				messages.push({ role: entry.node.role, content: entry.text });
				historyBlocks.push({
					nodeId: entry.node.id,
					role: entry.node.role,
					content: entry.text,
					...(attachments === undefined ? {} : { attachments }),
					viewCacheKey: entry.viewCacheKey,
				});
				const floorNo = positions.get(entry.node.id) ?? 0;
				items.push({
					label: `第 ${floorNo} 楼`,
					tokens: estimator(entry.text),
					source: { kind: "floor", nodeId: entry.node.id, floorNo },
				});
			}
			const omitted: HistoryViewOmission[] = [...omittedMap.entries()]
				.map(([blockType, stat]) => ({ blockType, ...stat }))
				.sort(
					(left, right) =>
						right.characters - left.characters ||
						left.blockType.localeCompare(right.blockType),
				);
			return {
				messages,
				historyBlocks,
				source: `history:最近 ${messages.length} 楼`,
				history: {
					policy: policy.mode,
					recentRawFloors,
					omitted,
				},
				items,
			};
		},
	};
}

/** 把路径上最近若干楼的原文直接交给历史槽位；不做块视图，只跳过空楼层。 */
export function createRawHistorySlotProvider(
	store: StoryStore,
	options: RawHistorySlotProviderOptions = {},
): ContextSlotProvider {
	const limit = options.limit ?? DEFAULT_HISTORY_LIMIT;
	if (!Number.isInteger(limit) || limit < 1) {
		throw new Error("历史槽位的楼数上限必须是正整数");
	}
	const estimator = createTokenEstimator();
	return {
		get packKey(): string {
			const hiddenFingerprint = hiddenNodesFingerprint(store, options.storyId);
			return hiddenFingerprint.length === 0
				? `raw-history:${limit}`
				: `raw-history:${limit}:h=${hiddenFingerprint}`;
		},
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const hiddenNodeIds = new Set(
				store.listHiddenNodeIdsForStory(request.storyId),
			);
			const path = store.getPathToNode(request.nodeId);
			const positions = new Map(
				path.map((node, index) => [node.id, index + 1] as const),
			);
			const messages: ContextMessage[] = [];
			const historyBlocks: CompiledHistoryBlock[] = [];
			const items: ContextTraceItem[] = [];
			const windowNodes = path.slice(-limit);
			const metadataByNodeId = store.listNodeMetadataForNodes(
				windowNodes.map((node) => node.id),
			);
			const attachmentsByNodeId = loadCompiledAttachmentsForNodes(
				store,
				windowNodes.map((node) => node.id),
			);
			for (const node of windowNodes) {
				if (hiddenNodeIds.has(node.id)) continue;
				if (metadataByNodeId.get(node.id)?.turnKind === "director_cue") {
					continue;
				}
				if (node.raw.trim().length === 0) continue;
				const attachments = attachmentsByNodeId.get(node.id);
				messages.push({ role: node.role, content: node.raw });
				historyBlocks.push({
					nodeId: node.id,
					role: node.role,
					content: node.raw,
					...(attachments === undefined ? {} : { attachments }),
					viewCacheKey: "raw",
				});
				const floorNo = positions.get(node.id) ?? 0;
				items.push({
					label: `第 ${floorNo} 楼`,
					tokens: estimator(node.raw),
					source: { kind: "floor", nodeId: node.id, floorNo },
				});
			}
			if (messages.length === 0) return null;
			return {
				messages,
				historyBlocks,
				source: `history:最近 ${messages.length} 楼原文`,
				items,
			};
		},
	};
}
