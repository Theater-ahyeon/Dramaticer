import {
	DIRECTOR_PLAN_SOURCES,
	type DirectorArc,
	type DirectorBeat,
	type DirectorBeatState,
	type DirectorPlan,
	type DirectorPlanEntries,
	type DirectorPlanEntryBase,
	type DirectorPlanMergeResult,
	type DirectorPlanMergeSource,
	type DirectorPlanSource,
	type DirectorSequence,
	type NewDirectorBeatStateInput,
	type ResolvedDirectorBeat,
	type StoredDirectorArc,
	type StoredDirectorBeat,
	type StoredDirectorSequence,
	isDirectorPlanSource,
	parseDirectorPlan,
} from "../domain/director-plan.js";
import type { StoryStore } from "../store/story-store.js";

export {
	DIRECTOR_PLAN_SOURCES,
	type DirectorArc,
	type DirectorBeat,
	type DirectorBeatState,
	type DirectorPlan,
	type DirectorPlanEntries,
	type DirectorPlanEntryBase,
	type DirectorPlanMergeResult,
	type DirectorPlanMergeSource,
	type DirectorPlanSource,
	type DirectorSequence,
	type NewDirectorBeatStateInput,
	type ResolvedDirectorBeat,
	type StoredDirectorArc,
	type StoredDirectorBeat,
	type StoredDirectorSequence,
	isDirectorPlanSource,
	parseDirectorPlan,
};

/** 只读还原计划需要的存储方法；排障与结算各自只拿得到一部分。 */
export type DirectorPlanReader = Pick<StoryStore, "listDirectorPlanEntries">;

/** 解析当前拍需要的存储方法。 */
export type DirectorBeatResolver = DirectorPlanReader &
	Pick<StoryStore, "getNode" | "listDirectorBeatStatesAlongPath">;

/** 按弧线、序列、节拍各自的 `ordinal` 还原嵌套结构。 */
export function readDirectorPlan(
	store: DirectorPlanReader,
	storyId: string,
): DirectorPlan {
	const entries = store.listDirectorPlanEntries(storyId);
	const sequencesByArc = new Map<string, StoredDirectorSequence[]>();
	for (const sequence of entries.sequences) {
		const list = sequencesByArc.get(sequence.arcId);
		if (list === undefined) {
			sequencesByArc.set(sequence.arcId, [sequence]);
		} else {
			list.push(sequence);
		}
	}
	const beatsBySequence = new Map<string, StoredDirectorBeat[]>();
	for (const beat of entries.beats) {
		const list = beatsBySequence.get(beat.sequenceId);
		if (list === undefined) {
			beatsBySequence.set(beat.sequenceId, [beat]);
		} else {
			list.push(beat);
		}
	}
	return {
		arcs: entries.arcs.map((arc) => ({
			id: arc.id,
			title: arc.title,
			throughLine: arc.throughLine,
			difficulty: arc.difficulty,
			redLines: [...arc.redLines],
			sequences: (sequencesByArc.get(arc.id) ?? []).map((sequence) => ({
				id: sequence.id,
				title: sequence.title,
				beats: (beatsBySequence.get(sequence.id) ?? []).map((beat) => ({
					id: beat.id,
					goal: beat.goal,
					entrySigns: [...beat.entrySigns],
					fitPoints: [...beat.fitPoints],
				})),
			})),
		})),
	};
}

/** 玩家整份替换计划；所有行标为 `player`。 */
export function replaceDirectorPlan(
	store: StoryStore,
	storyId: string,
	plan: DirectorPlan,
): void {
	store.replaceDirectorPlan(storyId, parseDirectorPlan(plan), "player");
}

/**
 * 后台规划器与卡导入的写入入口：按 id 更新或追加，不删除任何行，
 * 也不覆盖来源为 `player` 的行。
 */
export function mergePlannedArcs(
	store: StoryStore,
	storyId: string,
	plan: DirectorPlan,
	source: DirectorPlanMergeSource,
): DirectorPlanMergeResult {
	if (source !== "model" && source !== "import") {
		throw new Error(
			`合并导演计划的来源只能是 model 或 import，实际为 ${source}`,
		);
	}
	return store.mergeDirectorPlan(storyId, parseDirectorPlan(plan), source);
}

/**
 * 从给定楼层沿当前路径向前找最近一条拍状态：完成时前进到下一拍，
 * 没有状态时从第一拍开始，计划耗尽返回 null。其他分支的状态不参与。
 */
export function resolveCurrentBeat(
	store: DirectorBeatResolver,
	storyId: string,
	nodeId: string,
): ResolvedDirectorBeat | null {
	const node = store.getNode(nodeId);
	if (node === null) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	if (node.storyId !== storyId) {
		throw new Error(`楼层节点 ${nodeId} 属于另一个故事 ${node.storyId}`);
	}
	const plan = readDirectorPlan(store, storyId);
	const flat: ResolvedDirectorBeat[] = [];
	for (const arc of plan.arcs) {
		for (const sequence of arc.sequences) {
			for (const beat of sequence.beats) {
				flat.push({ arc, sequence, beat });
			}
		}
	}
	if (flat.length === 0) return null;
	const states = store.listDirectorBeatStatesAlongPath(nodeId);
	for (const state of states) {
		const index = flat.findIndex((entry) => entry.beat.id === state.beatId);
		if (index === -1) continue;
		if (!state.completed) return flat[index] ?? null;
		return flat[index + 1] ?? null;
	}
	return flat[0] ?? null;
}
