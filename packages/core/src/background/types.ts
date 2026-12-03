import {
	BACKGROUND_BUDGET_CATEGORIES,
	type BackgroundBudgetCategory,
	isBackgroundBudgetCategory,
} from "../domain/background.js";
import type { LlmClient } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";

export type BackgroundJobStatus =
	| "pending"
	| "running"
	| "done"
	| "failed"
	/** 任务所在楼层已经不在当前 head 路径上，执行前被丢弃。 */
	| "discarded"
	/** 在途后台任务因分支切换或版本过期在写回前被自动标为过期丢弃。 */
	| "stale";

/** 每个状态的任务条数。 */
export interface BackgroundJobCounts {
	readonly pending: number;
	readonly running: number;
	readonly done: number;
	readonly failed: number;
	readonly discarded: number;
	/** 仅在存在 stale 记录时出现，保持既有五键视图兼容。 */
	readonly stale?: number;
}

/**
 * 任务档位：gap 是下一轮开始前要用的工作，deferred 可以等到长间隙或
 * 会话结束后再执行。
 */
export const BACKGROUND_JOB_TIERS = ["gap", "deferred"] as const;
export type BackgroundJobTier = (typeof BACKGROUND_JOB_TIERS)[number];

export function isBackgroundJobTier(
	value: unknown,
): value is BackgroundJobTier {
	return (
		typeof value === "string" &&
		(BACKGROUND_JOB_TIERS as readonly string[]).includes(value)
	);
}

/**
 * 入队条件：confirmed 要求楼层已有子节点（旧行为），settled 只要求助手楼层
 * 的正文已经生成完成，不要求玩家已经确认，story 是故事级任务（不属于任何
 * 楼层，例如开局包），由任务定义自己的 needsRun 决定当前故事是否需要它。
 */
export const BACKGROUND_JOB_ENQUEUE_CONDITIONS = [
	"confirmed",
	"settled",
	"story",
] as const;
export type BackgroundJobEnqueueCondition =
	(typeof BACKGROUND_JOB_ENQUEUE_CONDITIONS)[number];

export function isBackgroundJobEnqueueCondition(
	value: unknown,
): value is BackgroundJobEnqueueCondition {
	return (
		typeof value === "string" &&
		(BACKGROUND_JOB_ENQUEUE_CONDITIONS as readonly string[]).includes(value)
	);
}

export interface BackgroundJob {
	readonly id: number;
	readonly storyId: string;
	/** 故事级任务（入队条件 story）没有楼层，这里为 null。 */
	readonly nodeId: string | null;
	readonly kind: string;
	readonly status: BackgroundJobStatus;
	/** 已开始执行的次数；每次执行前加一。 */
	readonly attempts: number;
	/** 最近一次失败的错误信息；重试成功后清空。 */
	readonly lastError: string | null;
	readonly createdAt: string;
	readonly startedAt: string | null;
	readonly finishedAt: string | null;
	/** 累计实际发出的模型调用次数（含失败的执行）；旧数据为 0。 */
	readonly llmCalls?: number;
	/** 累计的 token（输入加输出）。 */
	readonly llmTokens?: number;
	/** 入队时故事的 head 锚点楼层（用于检测分支切换过期）。 */
	readonly anchorNodeId?: string | null;
	/** 入队时故事的 head_revision 版本号。 */
	readonly storyRevision?: number | null;
}

export interface BackgroundJobContext {
	readonly store: StoryStore;
	readonly client: LlmClient;
	readonly job: BackgroundJob;
	/** 调用方取消本轮执行时通知处理器；处理器要把它传给模型请求。 */
	readonly signal?: AbortSignal;
	/** 写回前检查该任务是否已因分支切换或版本推进而过期。 */
	readonly isStale?: () => boolean;
}

/**
 * 处理器抛出它表示依赖的任务还没完成：任务退回 pending，并且不消耗执行次数。
 */
export class BackgroundJobDeferredError extends Error {
	constructor(message = "后台任务的依赖还没有完成，下一轮再试") {
		super(message);
		this.name = "BackgroundJobDeferredError";
	}
}

export type BackgroundJobHandler = (
	context: BackgroundJobContext,
) => Promise<void> | void;

export {
	BACKGROUND_BUDGET_CATEGORIES,
	type BackgroundBudgetCategory,
	isBackgroundBudgetCategory,
} from "../domain/background.js";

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

/** 楼层级处理器读取任务楼层；故事级任务误用它时直接失败。 */
export function requireJobNodeId(job: BackgroundJob): string {
	if (job.nodeId === null) {
		throw new Error(`后台任务 ${job.kind} 需要楼层，但它没有绑定楼层`);
	}
	return job.nodeId;
}

/** 任务类型到任务定义的映射；drain 按这里的类型补齐任务。 */
export type BackgroundJobRegistry = ReadonlyMap<string, BackgroundJobType>;
