import {
	BACKGROUND_BUDGET_CATEGORIES,
	BACKGROUND_JOB_ENQUEUE_CONDITIONS,
	BACKGROUND_JOB_TIERS,
	type BackgroundBudgetCategory,
	type BackgroundJob,
	type BackgroundJobCounts,
	BackgroundJobDeferredError,
	type BackgroundJobEnqueueCondition,
	type BackgroundJobStatus,
	type BackgroundJobTier,
	isBackgroundBudgetCategory,
	isBackgroundJobEnqueueCondition,
	isBackgroundJobTier,
	requireJobNodeId,
} from "../domain/background.js";
import type { LlmClient } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";

export {
	BACKGROUND_BUDGET_CATEGORIES,
	BACKGROUND_JOB_ENQUEUE_CONDITIONS,
	BACKGROUND_JOB_TIERS,
	type BackgroundBudgetCategory,
	type BackgroundJob,
	type BackgroundJobCounts,
	BackgroundJobDeferredError,
	type BackgroundJobEnqueueCondition,
	type BackgroundJobStatus,
	type BackgroundJobTier,
	isBackgroundBudgetCategory,
	isBackgroundJobEnqueueCondition,
	isBackgroundJobTier,
	requireJobNodeId,
};

export interface BackgroundJobContext {
	readonly store: StoryStore;
	readonly client: LlmClient;
	readonly job: BackgroundJob;
	/** 调用方取消本轮执行时通知处理器；处理器要把它传给模型请求。 */
	readonly signal?: AbortSignal;
	/** 写回前检查该任务是否已因分支切换或版本推进而过期。 */
	readonly isStale?: () => boolean;
}

export type BackgroundJobHandler = (
	context: BackgroundJobContext,
) => Promise<void> | void;

/** 一种后台任务类型：处理器加上它的入队条件、档位与可选预算口径/优先级。 */
export interface BackgroundJobType {
	readonly handler: BackgroundJobHandler;
	readonly enqueue: BackgroundJobEnqueueCondition;
	readonly tier: BackgroundJobTier;
	/** I11 预算口径；缺省按任务类型名自动归类（常规 2N 配额或三类显式豁免）。 */
	readonly budgetCategory?: BackgroundBudgetCategory;
	/** 预算紧张时的调度优先级（数值越大越优先）；缺省按内置优先级表。 */
	readonly priority?: number;
	/** 可选任务专用客户端；提供时由 drain 包装预算计数代理后传给处理器。 */
	readonly client?: LlmClient;
	/**
	 * 入队条件为 story 时，判断当前故事现在是否需要这个任务。
	 * 只有返回 true 才补建任务；其余入队条件不允许提供它。
	 */
	readonly needsRun?: (store: StoryStore, storyId: string) => boolean;
}

/** 任务类型到任务定义的映射；drain 按这里的类型补齐任务。 */
export type BackgroundJobRegistry = ReadonlyMap<string, BackgroundJobType>;
