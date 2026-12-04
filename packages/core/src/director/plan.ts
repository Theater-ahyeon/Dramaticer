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

export {
	type DirectorBeatResolver,
	type DirectorPlanReader,
	readDirectorPlan,
	resolveCurrentBeat,
} from "../domain/director-plan-resolve.js";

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
