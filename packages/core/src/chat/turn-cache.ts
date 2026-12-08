import { createPromptViewNodeTokenEstimator } from "../blocks/prompt-view-cache.js";
import {
	type AssembledContext,
	type ContextSlotProviders,
	assembleContext,
} from "../context/assembler.js";
import { contextPackFingerprint } from "../context/pack-format.js";
import { loadReusableContextPack, saveContextPack } from "../context/pack.js";
import {
	clearQueuedContextReinjects,
	readQueuedContextReinjects,
} from "../context/reinject.js";
import type { ContextTemplate } from "../context/template.js";
import type { DirectorPush } from "../direction/lines.js";
import type { HeadCasGuard } from "../domain/cas.js";
import type { CompiledCacheMeta } from "../domain/compiled-turn.js";
import type { LlmAssistantNative } from "../domain/llm.js";
import type {
	LedgerDiffsPort,
	NodesPort,
	PreferencesUowPort,
	TurnsUowPort,
} from "../domain/ports.js";
import type { LlmUsage } from "../llm/types.js";
import { reconcileRollingArchiveForNode } from "../memory/rolling-archive.js";
import {
	type RerollReason,
	applyRerollReasonWill,
	assertRerollReason,
} from "../preferences/reroll.js";
import type { FeatureSwitchOverrides } from "../settings/features.js";
import {
	readCodexRevision,
	readLoreRevision,
	readPluginsScopeRevision,
	readRollingRevision,
	readWritingRevision,
} from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";
import type {
	AcceptedStateUpdate,
	StructuredOutputCollection,
	StructuredOutputMode,
} from "../structured/types.js";
import type { NewStateDiff, TimelineNode } from "../timeline.js";
import { type TurnTraceCache, cacheTraceFromUsage } from "../trace.js";
import type { ChatProfile } from "./profile.js";

export interface TurnContextReuseInput {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly userNodeId: string;
	readonly template: ContextTemplate;
	readonly budgetTokens: number;
	readonly profile: ChatProfile;
	readonly providers: ContextSlotProviders | undefined;
	readonly featureOverrides?: FeatureSwitchOverrides | null;
	readonly directorPush?: DirectorPush | null;
}

export { clearQueuedContextReinjects };

export interface TurnContextReuseResult {
	readonly fingerprint: string;
	readonly cached: AssembledContext | null;
	readonly forceIncludeSegmentIds: readonly string[];
}

/**
 * 先对账双水位滚动归档（85%–90% 原子切换或 95% 硬顶截断会递增 `rolling_revision`），
 * 再计算包含 `rollingRevision` 的上下文包指纹，确保新档案立即使旧 `context_packs` 失效。
 */
export function prepareTurnContextReuse(
	input: TurnContextReuseInput,
): TurnContextReuseResult {
	reconcileRollingArchiveForNode(input.store, input.storyId, input.userNodeId, {
		budgetTokens: input.budgetTokens,
		estimateNodeTokens: createPromptViewNodeTokenEstimator(
			input.store,
			input.storyId,
		),
	});
	const fingerprint = contextPackFingerprint({
		template: input.template,
		budgetTokens: input.budgetTokens,
		profile: input.profile,
		providers: input.providers,
		featureOverrides: input.featureOverrides ?? null,
		directorPush: input.directorPush ?? null,
		loreRevision: readLoreRevision(input.store, input.storyId),
		writingRevision: readWritingRevision(input.store, input.storyId),
		rollingRevision: readRollingRevision(input.store, input.storyId),
		codexRevision: readCodexRevision(input.store, input.storyId),
		pluginsScopeRevision: readPluginsScopeRevision(input.store, input.storyId),
	});
	const forceIncludeSegmentIds = readQueuedContextReinjects(
		input.store,
		input.storyId,
	)
		.map((item) => item.segmentId)
		.filter((id): id is string => typeof id === "string" && id.length > 0);
	const cached =
		forceIncludeSegmentIds.length > 0
			? null
			: loadReusableContextPack(
					input.store,
					input.storyId,
					input.userNodeId,
					fingerprint,
				);
	return { fingerprint, cached, forceIncludeSegmentIds };
}

/** 复用或重新组装本轮基础上下文，并按需写回上下文包缓存（单轮共享只读作用域缓存）。 */
export async function resolveTurnAssembledContext(
	input: TurnContextReuseInput & { readonly hookBudgetMs?: number },
): Promise<AssembledContext> {
	return input.store.withReadScope(async () => {
		const { fingerprint, cached, forceIncludeSegmentIds } =
			prepareTurnContextReuse(input);
		const assembled =
			cached ??
			(await assembleContext({
				template: input.template,
				budgetTokens: input.budgetTokens,
				storyId: input.storyId,
				nodeId: input.userNodeId,
				providers: input.providers,
				hookBudgetMs: input.hookBudgetMs,
				...(input.featureOverrides
					? { featureOverrides: input.featureOverrides }
					: {}),
				directorPush: input.directorPush ?? null,
				...(forceIncludeSegmentIds.length === 0
					? {}
					: { forceIncludeSegmentIds }),
			}));
		maybeSaveTurnContextPack({
			store: input.store,
			storyId: input.storyId,
			userNodeId: input.userNodeId,
			fingerprint,
			assembled,
			cached,
			forceIncludeSegmentIds,
		});
		return assembled;
	});
}

/** 未命中复用且无超时时持久化上下文包；包含一次性重注时标 `reinjected: true` 供详情视图使用且不参与后续复用。 */
export function maybeSaveTurnContextPack(input: {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly userNodeId: string;
	readonly fingerprint: string;
	readonly assembled: AssembledContext;
	readonly cached: AssembledContext | null;
	readonly forceIncludeSegmentIds: readonly string[];
}): void {
	const slotsSkipped = (input.assembled.hooks ?? []).some(
		(hook) => hook.outcome === "timeout",
	);
	if (input.cached === null && !slotsSkipped) {
		saveContextPack(input.store, {
			storyId: input.storyId,
			nodeId: input.userNodeId,
			fingerprint: input.fingerprint,
			assembled: input.assembled,
			...(input.forceIncludeSegmentIds.length > 0 ? { reinjected: true } : {}),
		});
	}
}

/**
 * 沿当前分支路径向祖先回溯，寻找最近的已有助手楼层 Trace 缓存记录，
 * 以便精确比较同分支前后两轮的前缀字节稳定率。
 */
export type TurnCacheReadPorts = {
	readonly nodes: Pick<NodesPort, "getPathToNode">;
	readonly turns: Pick<TurnsUowPort, "getTurnTrace">;
};

export type AppendAssistantNodePorts = {
	readonly nodes: Pick<NodesPort, "appendNode">;
	readonly preferences: Pick<PreferencesUowPort, "recordPreference">;
	readonly ledgerDiffs: LedgerDiffsPort;
};

export function findPreviousAssistantCacheTrace(
	store: TurnCacheReadPorts,
	userNode: TimelineNode,
): TurnTraceCache | null {
	const path = store.nodes.getPathToNode(userNode.id);
	for (let i = path.length - 2; i >= 0; i -= 1) {
		const candidate = path[i];
		if (candidate === undefined || candidate.role !== "assistant") continue;
		const trace = store.turns.getTurnTrace(candidate.id);
		if (trace?.cache !== undefined) {
			return trace.cache;
		}
	}
	return null;
}

/** 结合同分支上一助手轮次与本轮编译元信息，构造完整的双口径缓存 Trace。 */
export function buildTurnCacheTrace(
	store: TurnCacheReadPorts,
	userNode: TimelineNode,
	usage: LlmUsage,
	compiled?: CompiledCacheMeta | null,
): TurnTraceCache {
	const previous = findPreviousAssistantCacheTrace(store, userNode);
	return cacheTraceFromUsage(usage, compiled, previous);
}

export function emptyLlmUsage(): LlmUsage {
	return {
		promptTokens: null,
		completionTokens: null,
		totalTokens: null,
		reasoningTokens: null,
		cachedTokens: null,
	};
}

export function describeTurnRunError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}

export function emptyStructuredCollection(
	mode: StructuredOutputMode,
): StructuredOutputCollection {
	return { mode, stateUpdates: [], notes: [], issues: [] };
}

export function withProposedStateUpdates(
	structured: StructuredOutputCollection,
	proposed: readonly AcceptedStateUpdate[],
): StructuredOutputCollection {
	if (proposed.length === 0) return structured;
	return {
		...structured,
		stateUpdates: [...structured.stateUpdates, ...proposed],
	};
}

export function toTurnStateDiffs(
	storyId: string,
	nodeId: string,
	updates: readonly AcceptedStateUpdate[],
): NewStateDiff[] {
	return updates.map((update) => {
		const common = {
			storyId,
			nodeId,
			path: update.path,
			reason: update.reason,
			source: "model",
			storyTime: update.storyTime ?? null,
			confidence: update.confidence ?? null,
		};
		return update.op === "set"
			? { ...common, op: "set", value: update.value }
			: { ...common, op: "delete" };
	});
}

/** 写入助手楼层（含可选 CAS 与推理签名）并按需记录 swipe 偏好与长期意志。 */
export function appendAssistantNodeWithSwipe(
	options: {
		readonly store: AppendAssistantNodePorts;
		readonly storyId: string;
		readonly swipeFromNodeId?: string | null;
		readonly rerollReason?: RerollReason | null;
		readonly cas?: HeadCasGuard;
	},
	userNode: TimelineNode,
	raw: string,
	writesLedger: boolean,
	reasoningNative?: LlmAssistantNative,
): TimelineNode {
	const { store, storyId, swipeFromNodeId, rerollReason, cas } = options;
	const node = store.nodes.appendNode({
		storyId,
		parentId: userNode.id,
		role: "assistant",
		raw,
		...(reasoningNative === undefined ? {} : { reasoningNative }),
		...(cas === undefined ? {} : { cas }),
	});
	const reason = rerollReason ? assertRerollReason(rerollReason) : null;
	if (swipeFromNodeId) {
		store.preferences.recordPreference({
			storyId,
			nodeId: node.id,
			kind: "swipe",
			payload: {
				abandonedNodeId: swipeFromNodeId,
				acceptedNodeId: node.id,
				...(reason === null ? {} : { reason }),
			},
			createdAt: node.createdAt,
		});
	}
	if (writesLedger && reason !== null) {
		applyRerollReasonWill({
			store: store.ledgerDiffs,
			storyId,
			nodeId: node.id,
			sourceNodeId: userNode.id,
			reason,
			createdAt: node.createdAt,
		});
	}
	return node;
}
