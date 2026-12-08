import type { JsonValue } from "../json.js";
import type { LlmClient } from "./llm.js";
import type { ReplayRunSummary, ReplayStaleBranch } from "./replay.js";

export type BackgroundHealthLight = "green" | "yellow" | "red";

export interface BackgroundHealth {
	readonly light: BackgroundHealthLight;
	readonly paused: boolean;
	/** 最近连续失败的任务条数。 */
	readonly failures: number;
	/** 最近失败或重放失败的楼层 id；没有时为 null。 */
	readonly failedNodeId: string | null;
	/** 对应在当前路径上的 1-based 楼层号；不在当前路径或无失败时为 null。 */
	readonly failedFloorNo: number | null;
	/** 最近一次失败的任务类型；没有失败时为 null。 */
	readonly kind: string | null;
	/** 出错的模型 id 与第一个出错的渠道；从错误信息里读，读不到时为 null。 */
	readonly model: string | null;
	readonly channel: string | null;
	/** 错误摘要：截短，并把像密钥的长串换成省略号。 */
	readonly error: string | null;
	readonly at: string | null;
	readonly pendingCount: number;
	readonly runningCount: number;
	readonly staleBranches: readonly ReplayStaleBranch[];
	readonly activeReplay: ReplayRunSummary | null;
}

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
	| "retry_cap_exceeded"
	| "prefilter_skipped";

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
			(rec.code !== "budget_exhausted" &&
				rec.code !== "retry_cap_exceeded" &&
				rec.code !== "prefilter_skipped") ||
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

export interface DomainBackgroundJobContext<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
> {
	readonly store: TStore;
	readonly client: TClient;
	readonly job: BackgroundJob;
	/** 调用方取消本轮执行时通知处理器；处理器要把它传给模型请求。 */
	readonly signal?: AbortSignal;
	/** 写回前检查该任务是否已因分支切换或版本推进而过期。 */
	readonly isStale?: () => boolean;
}

export type DomainBackgroundJobHandler<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
> = (
	context: DomainBackgroundJobContext<TStore, TClient>,
) => Promise<void> | void;

/** 一种后台任务类型：处理器加上它的入队条件、档位与可选预算口径/优先级。 */
export interface GenericBackgroundJobType<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
> {
	readonly handler: DomainBackgroundJobHandler<TStore, TClient>;
	readonly enqueue: BackgroundJobEnqueueCondition;
	readonly tier: BackgroundJobTier;
	/** I11 预算口径；缺省按任务类型名自动归类（常规 2N 配额或三类显式豁免）。 */
	readonly budgetCategory?: BackgroundBudgetCategory;
	/** 预算紧张时的调度优先级（数值越大越优先）；缺省按内置优先级表。 */
	readonly priority?: number;
	/** 是否可能调用 LLM（false 表示纯本地/非对话 LLM 任务，不受常规 2N LLM 配额阻挡）。 */
	readonly usesLlm?: boolean;
	/** 可选任务专用客户端；提供时由 drain 包装预算计数代理后传给处理器。 */
	readonly client?: TClient;
	/**
	 * 入队条件为 story 时，判断当前故事现在是否需要这个任务。
	 * 只有返回 true 才补建任务；其余入队条件不允许提供它。
	 */
	readonly needsRun?: (store: TStore, storyId: string) => boolean;
}

/** 任务类型到任务定义的映射；drain 按这里的类型补齐任务。 */
export type GenericBackgroundJobRegistry<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
> = ReadonlyMap<string, GenericBackgroundJobType<TStore, TClient>>;

/** 任务定义；入队条件缺省为 confirmed，档位缺省为 gap。 */
export interface GenericBackgroundJobDefinition<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
> {
	readonly handler: DomainBackgroundJobHandler<TStore, TClient>;
	readonly enqueue?: BackgroundJobEnqueueCondition;
	readonly tier?: BackgroundJobTier;
	readonly budgetCategory?: BackgroundBudgetCategory;
	readonly priority?: number;
	readonly usesLlm?: boolean;
	/** 可选任务专用客户端；提供时由 drain 包装预算计数代理后传给处理器。 */
	readonly client?: TClient;
	/** 入队条件为 story 时必须提供；判断当前故事是否需要这个任务。 */
	readonly needsRun?: (store: TStore, storyId: string) => boolean;
}

/** 处理器可以只写函数，也可以附带入队条件与档位。 */
export type GenericBackgroundJobEntry<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
> =
	| DomainBackgroundJobHandler<TStore, TClient>
	| GenericBackgroundJobDefinition<TStore, TClient>;

export function createGenericBackgroundJobRegistry<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
>(
	handlers: Readonly<
		Record<string, GenericBackgroundJobEntry<TStore, TClient>>
	>,
): GenericBackgroundJobRegistry<TStore, TClient> {
	const registry = new Map<string, GenericBackgroundJobType<TStore, TClient>>();
	for (const [kind, entry] of Object.entries(handlers)) {
		if (kind.length === 0 || kind !== kind.trim()) {
			throw new Error(`后台任务类型必须是去掉首尾空白后的非空字符串：${kind}`);
		}
		registry.set(kind, normaliseGenericEntry(kind, entry));
	}
	return registry;
}

function normaliseGenericEntry<
	TStore = unknown,
	TClient extends LlmClient = LlmClient,
>(
	kind: string,
	entry: GenericBackgroundJobEntry<TStore, TClient>,
): GenericBackgroundJobType<TStore, TClient> {
	if (typeof entry === "function") {
		return { handler: entry, enqueue: "confirmed", tier: "gap" };
	}
	if (entry === null || typeof entry !== "object") {
		throw new Error(`后台任务类型 ${kind} 的定义必须是函数或对象`);
	}
	if (typeof entry.handler !== "function") {
		throw new Error(`后台任务类型 ${kind} 的处理器必须是函数`);
	}
	const enqueue = entry.enqueue ?? "confirmed";
	if (!isBackgroundJobEnqueueCondition(enqueue)) {
		throw new Error(
			`后台任务类型 ${kind} 的入队条件不合法：${String(enqueue)}`,
		);
	}
	const resolvedTier = entry.tier ?? "gap";
	if (!isBackgroundJobTier(resolvedTier)) {
		throw new Error(`后台任务类型 ${kind} 的档位不合法：${String(entry.tier)}`);
	}
	const needsRun = entry.needsRun;
	if (needsRun !== undefined) {
		if (typeof needsRun !== "function") {
			throw new Error(`后台任务类型 ${kind} 的 needsRun 必须是函数`);
		}
		if (enqueue !== "story") {
			throw new Error(
				`后台任务类型 ${kind} 只有在入队条件为 story 时才能提供 needsRun`,
			);
		}
	}
	if (enqueue === "story" && needsRun === undefined) {
		throw new Error(
			`后台任务类型 ${kind} 的入队条件是 story，必须提供 needsRun`,
		);
	}
	if (
		entry.budgetCategory !== undefined &&
		!isBackgroundBudgetCategory(entry.budgetCategory)
	) {
		throw new Error(
			`后台任务类型 ${kind} 的 budgetCategory 不合法：${String(entry.budgetCategory)}`,
		);
	}
	if (
		entry.priority !== undefined &&
		(typeof entry.priority !== "number" || !Number.isFinite(entry.priority))
	) {
		throw new Error(`后台任务类型 ${kind} 的 priority 必须是有限数字`);
	}
	if (
		entry.client !== undefined &&
		(entry.client === null || typeof entry.client.complete !== "function")
	) {
		throw new Error(`后台任务类型 ${kind} 的 client 必须实现 complete`);
	}
	return {
		handler: entry.handler,
		enqueue,
		tier: resolvedTier,
		...(entry.budgetCategory === undefined
			? {}
			: { budgetCategory: entry.budgetCategory }),
		...(entry.priority === undefined ? {} : { priority: entry.priority }),
		...(entry.usesLlm === undefined ? {} : { usesLlm: entry.usesLlm }),
		...(entry.client === undefined ? {} : { client: entry.client }),
		...(needsRun === undefined ? {} : { needsRun }),
	};
}
