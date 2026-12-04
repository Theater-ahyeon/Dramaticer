import type { JsonValue } from "../json.js";

/** 后台预算延后与限流记录在 `story_kv` 中的键名（供 Trace / 排障 / 检视器读取）。 */
export const BACKGROUND_BUDGET_EVENTS_KV_KEY = "background.budget_events";

export const BACKGROUND_BUDGET_CATEGORIES = [
	"regular",
	"exempt_import",
	"exempt_illustration",
	"exempt_replay",
] as const;

export type BackgroundBudgetCategory =
	(typeof BACKGROUND_BUDGET_CATEGORIES)[number];

export function isBackgroundBudgetCategory(
	value: unknown,
): value is BackgroundBudgetCategory {
	return (
		typeof value === "string" &&
		(BACKGROUND_BUDGET_CATEGORIES as readonly string[]).includes(value)
	);
}

export type BackgroundBudgetEventCode =
	| "budget_exhausted"
	| "retry_cap_exceeded";

export interface BackgroundBudgetEvent {
	readonly kind: string;
	readonly nodeId: string | null;
	readonly category: BackgroundBudgetCategory;
	readonly code: BackgroundBudgetEventCode;
	readonly reason: string;
	readonly regularUsed: number;
	readonly regularLimit: number;
	readonly at: string;
}

/** 从 `story_kv` 原始值解析合法的后台预算延后与限流记录。 */
export function parseStoredBackgroundBudgetEvents(
	raw: JsonValue | null,
): readonly BackgroundBudgetEvent[] {
	if (!Array.isArray(raw)) return [];
	const result: BackgroundBudgetEvent[] = [];
	for (const item of raw) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			continue;
		}
		const rec = item as Record<string, unknown>;
		if (
			typeof rec.kind !== "string" ||
			(rec.nodeId !== null && typeof rec.nodeId !== "string") ||
			!isBackgroundBudgetCategory(rec.category) ||
			(rec.code !== "budget_exhausted" && rec.code !== "retry_cap_exceeded") ||
			typeof rec.reason !== "string" ||
			typeof rec.regularUsed !== "number" ||
			typeof rec.regularLimit !== "number" ||
			typeof rec.at !== "string"
		) {
			continue;
		}
		result.push({
			kind: rec.kind,
			nodeId: rec.nodeId,
			category: rec.category,
			code: rec.code,
			reason: rec.reason,
			regularUsed: rec.regularUsed,
			regularLimit: rec.regularLimit,
			at: rec.at,
		});
	}
	return result;
}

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

/**
 * 处理器抛出它表示依赖的任务还没完成：任务退回 pending，并且不消耗执行次数。
 */
export class BackgroundJobDeferredError extends Error {
	constructor(message = "后台任务的依赖还没有完成，下一轮再试") {
		super(message);
		this.name = "BackgroundJobDeferredError";
	}
}

/** 楼层级处理器读取任务楼层；故事级任务误用它时直接失败。 */
export function requireJobNodeId(job: BackgroundJob): string {
	if (job.nodeId === null) {
		throw new Error(`后台任务 ${job.kind} 需要楼层，但它没有绑定楼层`);
	}
	return job.nodeId;
}
