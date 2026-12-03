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
import type { CompiledHistoryBlock } from "../domain/compiled-turn.js";
import { reconcileRollingArchiveForNode } from "../memory/rolling-archive.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";

export interface HistorySlotProviderOptions {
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
}

export const DEFAULT_HISTORY_LIMIT = 20;

export interface RawHistorySlotProviderOptions {
	/** 最多带最近多少楼原文，默认 20。 */
	readonly limit?: number;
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
	return {
		packKey: JSON.stringify({
			limit: explicitLimit ?? null,
			policy: options.policy ?? null,
			recentRawFloors: options.recentRawFloors ?? null,
			customStripTags: options.customStripTags ?? null,
			regexFingerprint: options.regexFingerprint ?? "",
		}),
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const customStripTags =
				options.customStripTags ??
				readStoryCustomStripTags(store, request.storyId);
			const reconciled = reconcileRollingArchiveForNode(
				store,
				request.storyId,
				request.nodeId,
				{
					estimator,
					estimateNodeTokens: createPromptViewNodeTokenEstimator(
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
					),
				},
			);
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
			const messages: ContextMessage[] = [];
			const historyBlocks: CompiledHistoryBlock[] = [];
			const items: ContextTraceItem[] = [];
			const omittedMap = new Map<
				string,
				{ characters: number; tokens: number }
			>();

			nodes.forEach((node, index) => {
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
				messages.push({ role: node.role, content: text });
				historyBlocks.push({
					nodeId: node.id,
					role: node.role,
					content: text,
					viewCacheKey: rendered.viewCacheKey,
				});
				const floorNo = positions.get(node.id) ?? 0;
				items.push({
					label: `第 ${floorNo} 楼`,
					tokens: estimator(text),
					source: { kind: "floor", nodeId: node.id, floorNo },
				});
			});
			if (messages.length === 0) return null;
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
		packKey: `raw-history:${limit}`,
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const path = store.getPathToNode(request.nodeId);
			const positions = new Map(
				path.map((node, index) => [node.id, index + 1] as const),
			);
			const messages: ContextMessage[] = [];
			const historyBlocks: CompiledHistoryBlock[] = [];
			const items: ContextTraceItem[] = [];
			for (const node of path.slice(-limit)) {
				if (node.raw.trim().length === 0) continue;
				messages.push({ role: node.role, content: node.raw });
				historyBlocks.push({
					nodeId: node.id,
					role: node.role,
					content: node.raw,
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
