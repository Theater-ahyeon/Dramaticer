import type { BackgroundJob } from "../background/types.js";
import type { JsonValue } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";
import {
	type GroupChatDerivedHistoryEntry,
	type GroupChatSpeakerContext,
	type GroupChatVisibleSecret,
	type ResolvedCastMember,
	buildEntityIdentityIndex,
	buildGroupChatPromptCacheKey,
	buildGroupChatSpeakerContext,
	recordGroupChatSpeakerMetadata,
	resolveCastMembers,
} from "./group-chat-epistemic.js";

export {
	type GroupChatDerivedHistoryEntry,
	type GroupChatSpeakerContext,
	type GroupChatVisibleSecret,
	type ResolvedCastMember,
	buildGroupChatPromptCacheKey,
	buildGroupChatSpeakerContext,
	recordGroupChatSpeakerMetadata,
};

/** 群聊发言人选择策略。 */
export const GROUP_CHAT_STRATEGIES = [
	"natural",
	"round_robin",
	"random_pool",
	"manual_call",
] as const;

export type GroupChatStrategy = (typeof GROUP_CHAT_STRATEGIES)[number];

export const GROUP_CHAT_LAST_BURST_KV_KEY = "group_chat.last_burst";
export const GROUP_CHAT_BURST_SCENE_LOG_KIND = "scene_log_burst";
export const GROUP_CHAT_BURST_DIRECTOR_KIND = "director_plan";

export function isGroupChatStrategy(
	value: unknown,
): value is GroupChatStrategy {
	return (
		typeof value === "string" &&
		(GROUP_CHAT_STRATEGIES as readonly string[]).includes(value)
	);
}

export interface SelectGroupChatSpeakerOptions {
	readonly strategy?: GroupChatStrategy;
	/** `manual_call` 策略指定的角色档案 ID。 */
	readonly profileId?: string | null;
	/** `manual_call` 策略也可按实体 ID 点名。 */
	readonly entityId?: string | null;
	/** 最近输入或楼层文本，供 `natural` 策略匹配触发词与角色名/别名。 */
	readonly recentText?: string | null;
	/** 若存在多个未静音成员，尽量避开刚发言的角色。 */
	readonly excludeLastSpeaker?: boolean;
	/** 确定性测试可注入 [0, 1) 随机数源。 */
	readonly rng?: () => number;
}

export interface SelectedGroupChatSpeaker extends ResolvedCastMember {
	readonly strategy: GroupChatStrategy;
	readonly promptCacheKey: string;
	readonly reason: string;
}

export interface GroupChatBurstTurnInput {
	readonly speakerProfileId?: string;
	readonly strategy?: GroupChatStrategy;
	readonly recentText?: string;
	readonly generateReply: (
		context: GroupChatSpeakerContext,
		selected: SelectedGroupChatSpeaker,
	) => Promise<string> | string;
}

export interface RunGroupChatBurstOptions {
	readonly parentNodeId?: string | null;
	readonly turns: readonly GroupChatBurstTurnInput[];
	/** 是否在接力结束时落盘合并后台任务（默认 true，最多入队 1 条 scene_log_burst + 1 条 director_plan）。 */
	readonly burstFinal?: boolean;
	readonly createdAt?: string;
	readonly rng?: () => number;
}

export interface GroupChatBurstTurnResult {
	readonly node: TimelineNode;
	readonly speaker: SelectedGroupChatSpeaker;
	readonly context: GroupChatSpeakerContext;
}

export interface RunGroupChatBurstResult {
	readonly storyId: string;
	readonly turns: readonly GroupChatBurstTurnResult[];
	readonly finalNodeId: string | null;
	readonly coalescedJobs: readonly BackgroundJob[];
}

function findLastSpeakerProfileId(
	store: StoryStore,
	storyId: string,
): string | null {
	const head = store.getHead(storyId);
	if (head === null) return null;
	const path = store.getPathToNode(head.id);
	if (path.length === 0) return null;
	const metaByNode = store.listNodeMetadataForNodes(path.map((n) => n.id));
	for (let i = path.length - 1; i >= 0; i -= 1) {
		const node = path[i];
		if (node === undefined || node.role !== "assistant") continue;
		const speakerId = metaByNode.get(node.id)?.speakerProfileId ?? null;
		if (speakerId !== null) return speakerId;
	}
	return null;
}

function pickWeightedMember(
	candidates: readonly ResolvedCastMember[],
	rng: () => number,
): ResolvedCastMember {
	const weights = candidates.map((c) => Math.max(0.05, c.member.talkativeness));
	const total = weights.reduce((acc, w) => acc + w, 0);
	const raw = rng();
	const clamped = Number.isFinite(raw)
		? Math.min(0.999999, Math.max(0, raw))
		: 0;
	let threshold = clamped * total;
	for (let i = 0; i < candidates.length; i += 1) {
		threshold -= weights[i] ?? 0;
		if (threshold <= 0) {
			return candidates[i] as ResolvedCastMember;
		}
	}
	return candidates[candidates.length - 1] as ResolvedCastMember;
}

/** 按指定策略从 `story_cast_members` 中选出下一位群聊发言角色。 */
export function selectNextGroupChatSpeaker(
	store: StoryStore,
	storyId: string,
	options: SelectGroupChatSpeakerOptions = {},
): SelectedGroupChatSpeaker {
	const strategy: GroupChatStrategy = options.strategy ?? "natural";
	if (!isGroupChatStrategy(strategy)) {
		throw new Error(`群聊发言策略不合法：${String(strategy)}`);
	}
	const index = buildEntityIdentityIndex(store, storyId);
	const allCast = resolveCastMembers(store, storyId, index);
	if (allCast.length === 0) {
		throw new Error(`故事 ${storyId} 尚未配置任何群聊演职员`);
	}

	if (strategy === "manual_call") {
		const target = allCast.find(
			(item) =>
				(options.profileId != null &&
					item.member.profileId === options.profileId) ||
				(options.entityId != null && item.entityId === options.entityId),
		);
		if (!target) {
			throw new Error("手动点名的角色不在当前故事演职员表中");
		}
		return {
			...target,
			strategy,
			promptCacheKey: buildGroupChatPromptCacheKey(
				storyId,
				target.member.profileId,
			),
			reason: "玩家手动点名",
		};
	}

	const activeCast = allCast.filter((item) => !item.member.muted);
	if (activeCast.length === 0) {
		throw new Error(`故事 ${storyId} 的群聊演职员均处于静音状态`);
	}

	const lastSpeakerId = findLastSpeakerProfileId(store, storyId);
	const rng = options.rng ?? Math.random;

	if (strategy === "round_robin") {
		if (lastSpeakerId === null) {
			const first = activeCast[0] as ResolvedCastMember;
			return {
				...first,
				strategy,
				promptCacheKey: buildGroupChatPromptCacheKey(
					storyId,
					first.member.profileId,
				),
				reason: "轮询首位发言",
			};
		}
		const lastIdx = activeCast.findIndex(
			(item) => item.member.profileId === lastSpeakerId,
		);
		const next = activeCast[
			(lastIdx + 1) % activeCast.length
		] as ResolvedCastMember;
		return {
			...next,
			strategy,
			promptCacheKey: buildGroupChatPromptCacheKey(
				storyId,
				next.member.profileId,
			),
			reason: "按序轮询接力",
		};
	}

	const pool =
		options.excludeLastSpeaker !== false &&
		lastSpeakerId !== null &&
		activeCast.length > 1
			? activeCast.filter((item) => item.member.profileId !== lastSpeakerId)
			: activeCast;

	if (strategy === "random_pool") {
		const chosen = pickWeightedMember(pool, rng);
		return {
			...chosen,
			strategy,
			promptCacheKey: buildGroupChatPromptCacheKey(
				storyId,
				chosen.member.profileId,
			),
			reason: "按发言倾向权重随机抽取",
		};
	}

	const recentText = (
		options.recentText ??
		store.getHead(storyId)?.raw ??
		""
	).trim();
	if (recentText.length > 0) {
		const lowerRecent = recentText.toLowerCase();
		let best: { candidate: ResolvedCastMember; score: number } | null = null;
		for (const candidate of pool) {
			let score = 0;
			for (const kw of candidate.member.triggerKeywords) {
				const cleanKw = kw.trim().toLowerCase();
				if (cleanKw.length > 0 && lowerRecent.includes(cleanKw)) score += 4;
			}
			const namesToCheck = [
				candidate.displayName,
				...(candidate.entity?.aliases ?? []),
			];
			for (const name of namesToCheck) {
				const clean = name.trim().toLowerCase();
				if (clean.length > 0 && lowerRecent.includes(clean)) score += 2;
			}
			if (score > 0) {
				const weighted = score + candidate.member.talkativeness;
				if (best === null || weighted > best.score) {
					best = { candidate, score: weighted };
				}
			}
		}
		if (best !== null) {
			return {
				...best.candidate,
				strategy,
				promptCacheKey: buildGroupChatPromptCacheKey(
					storyId,
					best.candidate.member.profileId,
				),
				reason: "最近正文提及该角色或其触发词",
			};
		}
	}

	const fallback = pickWeightedMember(pool, rng);
	return {
		...fallback,
		strategy,
		promptCacheKey: buildGroupChatPromptCacheKey(
			storyId,
			fallback.member.profileId,
		),
		reason: "按发言倾向自然接力",
	};
}

/**
 * 执行一次多角色群聊接力（burst）：
 * - 逐轮按策略/指定角色生成发言并不可变落楼（I4），将 `speakerProfileId` 写入 `node_metadata`；
 * - 接力完成（`burstFinal !== false`）时合并入队最多 2 条后台任务（1 条 `scene_log_burst` + 1 条 `director_plan`），
 *   避免 N 人接力产生 N×2 次后台调用（严守 I11）。
 */
export async function runGroupChatBurst(
	store: StoryStore,
	storyId: string,
	options: RunGroupChatBurstOptions,
): Promise<RunGroupChatBurstResult> {
	if (options.turns.length === 0) {
		return { storyId, turns: [], finalNodeId: null, coalescedJobs: [] };
	}

	let parentId =
		options.parentNodeId !== undefined
			? options.parentNodeId
			: (store.getHead(storyId)?.id ?? null);
	const completedTurns: GroupChatBurstTurnResult[] = [];

	for (const turn of options.turns) {
		const selected = selectNextGroupChatSpeaker(store, storyId, {
			strategy:
				turn.speakerProfileId !== undefined
					? "manual_call"
					: (turn.strategy ?? "natural"),
			profileId: turn.speakerProfileId ?? null,
			recentText: turn.recentText ?? null,
			rng: options.rng,
		});
		const context = buildGroupChatSpeakerContext(
			store,
			storyId,
			selected.member.profileId,
			{ anchorNodeId: parentId },
		);
		const rawReply = await turn.generateReply(context, selected);
		const createdAt = options.createdAt ?? new Date().toISOString();
		const node = store.appendNode({
			storyId,
			parentId,
			role: "assistant",
			raw: rawReply,
			createdAt,
		});
		recordGroupChatSpeakerMetadata(
			store,
			storyId,
			node.id,
			selected.member.profileId,
			createdAt,
		);
		store.setHead(storyId, node.id);
		parentId = node.id;
		completedTurns.push({ node, speaker: selected, context });
	}

	const finalNodeId =
		completedTurns[completedTurns.length - 1]?.node.id ?? null;
	let coalescedJobs: BackgroundJob[] = [];
	if (options.burstFinal !== false && finalNodeId !== null) {
		const burstPayload: JsonValue = {
			finalNodeId,
			nodeIds: completedTurns.map((t) => t.node.id),
			speakerProfileIds: completedTurns.map((t) => t.speaker.member.profileId),
			createdAt: options.createdAt ?? new Date().toISOString(),
		};
		store.setStoryValue(storyId, GROUP_CHAT_LAST_BURST_KV_KEY, burstPayload);
		coalescedJobs = store.enqueueNodeBackgroundJobs({
			storyId,
			nodeId: finalNodeId,
			kinds: [GROUP_CHAT_BURST_SCENE_LOG_KIND, GROUP_CHAT_BURST_DIRECTOR_KIND],
			createdAt: options.createdAt,
		});
	}

	return { storyId, turns: completedTurns, finalNodeId, coalescedJobs };
}
