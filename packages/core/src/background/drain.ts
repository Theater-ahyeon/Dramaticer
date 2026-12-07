import { isCasConflictError } from "../domain/cas.js";
import {
	type LlmUsageEventInput,
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	resolveBackgroundJobRole,
	resolveLlmUsageTokens,
} from "../domain/usage-stats.js";
import { createEventStream } from "../llm/event-stream.js";
import {
	LlmAllChannelsFailedError,
	type LlmCallOptions,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
} from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";
import {
	type BackgroundBudgetEvent,
	BackgroundBudgetExceededError,
	type BackgroundBudgetSnapshot,
	MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR,
	appendBackgroundBudgetEvents,
	readBackgroundBudgetSnapshot,
	resolveBackgroundBudgetCategory,
	saveFloorAutoRetries,
	sortPendingJobsByPriority,
} from "./budget.js";
import {
	type BackgroundJob,
	BackgroundJobDeferredError,
	type BackgroundJobEnqueueCondition,
	type BackgroundJobRegistry,
	type BackgroundJobStatus,
} from "./types.js";

/** I11 默认最大尝试次数：首轮 1 次 + 单楼自动重试硬上限 1 次 = 2 次。 */
export const MAX_BACKGROUND_JOB_ATTEMPTS = 2;
export const DEFAULT_BACKGROUND_JOB_LIMIT = 20;
export const MAX_BACKGROUND_JOB_LIMIT = 1_000;

export interface EnqueueMissingJobsOptions {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly kinds: readonly string[];
	/** 每种任务类型的入队条件；缺省为 confirmed。 */
	readonly conditions?: Readonly<Record<string, BackgroundJobEnqueueCondition>>;
	readonly now?: () => number;
}

/** 按任务类型的入队条件补建任务；重复调用不产生重复行。 */
export function enqueueMissingJobs(
	options: EnqueueMissingJobsOptions,
): BackgroundJob[] {
	const now = options.now ?? Date.now;
	return options.store.enqueueMissingBackgroundJobs({
		storyId: options.storyId,
		kinds: options.kinds,
		conditions: options.conditions,
		createdAt: new Date(now()).toISOString(),
	});
}

export interface DrainBackgroundJobsOptions {
	readonly store: StoryStore;
	readonly registry: BackgroundJobRegistry;
	readonly client: LlmClient;
	readonly storyId: string;
	/** 只处理这些类型；不设置时使用注册表里的全部类型。 */
	readonly kinds?: readonly string[];
	readonly limit?: number;
	/** 豁免任务的最大执行次数上限；常规任务仍受 I11 单楼最多 1 次自动重试（共 2 次）约束。 */
	readonly maxAttempts?: number;
	/** 本轮离上一次回复落定的秒数；不传时按 0 算。 */
	readonly gapSeconds?: number;
	/** 会话已经结束：不看间隙长短，可延后档同样执行。 */
	readonly sessionEnded?: boolean;
	/** 取消本轮执行；正在跑的任务退回 pending，不消耗执行次数。 */
	readonly signal?: AbortSignal;
	readonly now?: () => number;
}

export interface BackgroundJobRun {
	readonly jobId: number;
	readonly nodeId: string | null;
	readonly kind: string;
	readonly status: BackgroundJobStatus;
	readonly attempts: number;
	readonly error: string | null;
}

export interface BackgroundDrainResult {
	/** 本轮补建的任务数。 */
	readonly enqueued: number;
	/** 本轮因为楼层不在当前路径上而丢弃的任务数。 */
	readonly discarded: number;
	readonly runs: readonly BackgroundJobRun[];
	/** 本轮执行后的 I11 预算快照与因预算/重试上限被延后的记录。 */
	readonly budget?: BackgroundBudgetSnapshot;
}

/**
 * 补齐缺失任务后按 I11 优先级降序、创建时间升序执行一轮。每个任务本轮最多执行一次；
 * 失败的任务退回 pending，累计执行次数达到上限后标为 failed（常规任务单楼自动重试上限 1 次）。
 * 可延后档只在长间隙或会话结束后执行；楼层已经不在当前路径上的任务直接丢弃。
 */
export async function drainBackgroundJobs(
	options: DrainBackgroundJobsOptions,
): Promise<BackgroundDrainResult> {
	const { store, registry, storyId } = options;
	if (!store.getStory(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const kinds = resolveKinds(registry, options.kinds);
	const limit = options.limit ?? DEFAULT_BACKGROUND_JOB_LIMIT;
	if (
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > MAX_BACKGROUND_JOB_LIMIT
	) {
		throw new Error(
			`后台任务条数必须是 1 到 ${MAX_BACKGROUND_JOB_LIMIT} 之间的整数`,
		);
	}
	const maxAttempts = options.maxAttempts ?? MAX_BACKGROUND_JOB_ATTEMPTS;
	if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
		throw new Error("后台任务的最大执行次数必须是正整数");
	}
	const gapSeconds = options.gapSeconds ?? 0;
	if (
		typeof gapSeconds !== "number" ||
		!Number.isFinite(gapSeconds) ||
		gapSeconds < 0
	) {
		throw new Error("本轮间隙秒数必须是非负数字");
	}
	const now = options.now ?? Date.now;
	const gapPlanSeconds = store.getStorySettings(storyId).gapPlanSeconds;
	const runDeferred =
		options.sessionEnded === true || gapSeconds >= gapPlanSeconds;
	const executableKinds = runDeferred
		? kinds
		: kinds.filter((kind) => registry.get(kind)?.tier === "gap");

	const storyKinds = kinds.filter(
		(kind) => registry.get(kind)?.enqueue === "story",
	);
	const neededStoryKinds = storyKinds.filter((kind) => {
		const type = registry.get(kind);
		if (type?.needsRun === undefined) {
			throw new Error(`故事级后台任务 ${kind} 没有提供 needsRun`);
		}
		return type.needsRun(store, storyId);
	});
	const nodeKinds = kinds.filter(
		(kind) => registry.get(kind)?.enqueue !== "story",
	);
	const enqueued = enqueueMissingJobs({
		store,
		storyId,
		kinds: [...nodeKinds, ...neededStoryKinds],
		conditions: Object.fromEntries(
			[...nodeKinds, ...neededStoryKinds].map((kind) => [
				kind,
				registry.get(kind)?.enqueue ?? "confirmed",
			]),
		),
		now,
	});
	const headPath = store.getPathToHead(storyId);
	const activeNodeIds =
		headPath.length === 0 ? null : new Set(headPath.map((node) => node.id));
	const allPending = store.listBackgroundJobs({
		storyId,
		status: "pending",
		kinds: executableKinds,
	});
	const pending = sortPendingJobsByPriority(allPending, registry);
	const initialBudget = readBackgroundBudgetSnapshot(store, storyId, registry);
	const liveBudget = {
		regularUsed: initialBudget.regularUsed,
		regularLimit: initialBudget.regularLimit,
	};
	const floorAutoRetries = new Map<string, number>(
		Object.entries(initialBudget.floorAutoRetries),
	);
	const budgetEvents: BackgroundBudgetEvent[] = [];
	const runs: BackgroundJobRun[] = [];
	let discarded = 0;
	let processed = 0;
	for (const job of pending) {
		if (options.signal?.aborted) break;
		if (processed >= limit) break;
		const type = registry.get(job.kind);
		if (type === undefined) {
			throw new Error(`没有注册后台任务类型 ${job.kind}`);
		}
		if (
			job.nodeId !== null &&
			activeNodeIds !== null &&
			!activeNodeIds.has(job.nodeId)
		) {
			const dropped = store.discardBackgroundJob(
				job.id,
				new Date(now()).toISOString(),
			);
			discarded += 1;
			processed += 1;
			runs.push({
				jobId: dropped.id,
				nodeId: dropped.nodeId,
				kind: dropped.kind,
				status: dropped.status,
				attempts: dropped.attempts,
				error: dropped.lastError,
			});
			continue;
		}
		const category = resolveBackgroundBudgetCategory(job.kind, type);
		const isRegular = category === "regular";
		const floorKey = job.nodeId ?? job.anchorNodeId ?? "__story__";
		const nowIso = new Date(now()).toISOString();
		if (isRegular) {
			// 单楼自动重试硬上限 = 1（仅限制常规任务自动重试，且计入 2N 配额）。
			if (
				job.attempts >= 1 &&
				(floorAutoRetries.get(floorKey) ?? 0) >=
					MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR
			) {
				const reason = `单楼自动重试已达 I11 硬上限（${MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR} 次）`;
				const capped = store.failBackgroundJob(job.id, {
					error: reason,
					maxAttempts: Math.max(1, job.attempts),
					finishedAt: nowIso,
					fromPending: true,
				});
				budgetEvents.push({
					kind: job.kind,
					nodeId: job.nodeId,
					category,
					code: "retry_cap_exceeded",
					reason,
					regularUsed: liveBudget.regularUsed,
					regularLimit: liveBudget.regularLimit,
					at: nowIso,
				});
				processed += 1;
				runs.push({
					jobId: capped.id,
					nodeId: capped.nodeId,
					kind: capped.kind,
					status: capped.status,
					attempts: capped.attempts,
					error: capped.lastError,
				});
				continue;
			}
			// 常规 2N 预算已耗尽时（含 regularLimit === 0），按优先级延后低优常规任务（保留 pending 并记 Trace）。
			if (liveBudget.regularUsed >= liveBudget.regularLimit) {
				const reason = `I11 后台预算已达上限（已用 ${liveBudget.regularUsed} / 上限 ${liveBudget.regularLimit}），已延后 ${job.kind}`;
				budgetEvents.push({
					kind: job.kind,
					nodeId: job.nodeId,
					category,
					code: "budget_exhausted",
					reason,
					regularUsed: liveBudget.regularUsed,
					regularLimit: liveBudget.regularLimit,
					at: nowIso,
				});
				continue;
			}
		}
		const running = store.startBackgroundJob(job.id, nowIso);
		processed += 1;
		const consumeRetryIfNeeded = (): void => {
			if (!isRegular || running.attempts < 2) return;
			floorAutoRetries.set(floorKey, (floorAutoRetries.get(floorKey) ?? 0) + 1);
			saveFloorAutoRetries(store, storyId, floorAutoRetries);
		};
		const checkStale = (): boolean => isBackgroundJobStale(store, running);
		const usage = { calls: 0, tokens: 0 };
		const usageEvents: LlmUsageEventInput[] = [];
		try {
			await type.handler({
				store,
				client: countingClient(
					type.client ?? options.client,
					usage,
					isRegular ? liveBudget : null,
					{
						usageEvents,
						jobId: job.id,
						jobKind: job.kind,
						now,
					},
				),
				job: running,
				isStale: checkStale,
				...(options.signal === undefined ? {} : { signal: options.signal }),
			});
		} catch (error) {
			store.addBackgroundJobUsage(job.id, usage);
			for (const event of usageEvents) {
				store.recordLlmUsage(event);
			}
			if (error instanceof BackgroundBudgetExceededError) {
				const executedCalls = usage.calls > 0;
				if (executedCalls) {
					consumeRetryIfNeeded();
				}
				const deferred = store.deferBackgroundJob(
					job.id,
					executedCalls ? { keepAttempt: true } : undefined,
				);
				budgetEvents.push({
					kind: job.kind,
					nodeId: job.nodeId,
					category,
					code: "budget_exhausted",
					reason: error.message,
					regularUsed: liveBudget.regularUsed,
					regularLimit: liveBudget.regularLimit,
					at: new Date(now()).toISOString(),
				});
				runs.push({
					jobId: deferred.id,
					nodeId: deferred.nodeId,
					kind: deferred.kind,
					status: deferred.status,
					attempts: deferred.attempts,
					error: error.message,
				});
				continue;
			}
			if (isCasConflictError(error)) {
				const stale = store.markBackgroundJobStale(
					job.id,
					error.message,
					new Date(now()).toISOString(),
				);
				discarded += 1;
				runs.push({
					jobId: stale.id,
					nodeId: stale.nodeId,
					kind: stale.kind,
					status: stale.status,
					attempts: stale.attempts,
					error: stale.lastError,
				});
				continue;
			}
			if (error instanceof BackgroundJobDeferredError) {
				const executedCalls = usage.calls > 0;
				if (executedCalls) {
					consumeRetryIfNeeded();
				}
				const deferred = store.deferBackgroundJob(
					job.id,
					executedCalls ? { keepAttempt: true } : undefined,
				);
				runs.push({
					jobId: deferred.id,
					nodeId: deferred.nodeId,
					kind: deferred.kind,
					status: deferred.status,
					attempts: deferred.attempts,
					error: deferred.lastError,
				});
				continue;
			}
			if (options.signal?.aborted) {
				const deferred = store.deferBackgroundJob(job.id);
				runs.push({
					jobId: deferred.id,
					nodeId: deferred.nodeId,
					kind: deferred.kind,
					status: deferred.status,
					attempts: deferred.attempts,
					error: "本轮执行被取消，任务退回待办",
				});
				break;
			}
			consumeRetryIfNeeded();
			const message = error instanceof Error ? error.message : String(error);
			const retryCapReached =
				isRegular &&
				(floorAutoRetries.get(floorKey) ?? 0) >=
					MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR;
			const effectiveMaxAttempts = retryCapReached
				? Math.min(maxAttempts, running.attempts)
				: maxAttempts;
			const finishedAt = new Date(now()).toISOString();
			const failed = store.failBackgroundJob(job.id, {
				error: message.length > 0 ? message : "后台任务执行失败",
				maxAttempts: effectiveMaxAttempts,
				finishedAt,
			});
			if (retryCapReached && failed.status === "failed") {
				budgetEvents.push({
					kind: job.kind,
					nodeId: job.nodeId,
					category,
					code: "retry_cap_exceeded",
					reason: `单楼自动重试已达 I11 硬上限（${MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR} 次）`,
					regularUsed: liveBudget.regularUsed,
					regularLimit: liveBudget.regularLimit,
					at: finishedAt,
				});
			}
			runs.push({
				jobId: failed.id,
				nodeId: failed.nodeId,
				kind: failed.kind,
				status: failed.status,
				attempts: failed.attempts,
				error: failed.lastError,
			});
			continue;
		}
		store.addBackgroundJobUsage(job.id, usage);
		for (const event of usageEvents) {
			store.recordLlmUsage(event);
		}
		if (checkStale()) {
			const stale = store.markBackgroundJobStale(
				job.id,
				"后台任务在途期间分支或版本已变更，已标为 stale 丢弃",
				new Date(now()).toISOString(),
			);
			discarded += 1;
			runs.push({
				jobId: stale.id,
				nodeId: stale.nodeId,
				kind: stale.kind,
				status: stale.status,
				attempts: stale.attempts,
				error: stale.lastError,
			});
			continue;
		}
		consumeRetryIfNeeded();
		const done = store.finishBackgroundJob(
			job.id,
			new Date(now()).toISOString(),
		);
		runs.push({
			jobId: done.id,
			nodeId: done.nodeId,
			kind: done.kind,
			status: done.status,
			attempts: done.attempts,
			error: done.lastError,
		});
	}
	appendBackgroundBudgetEvents(store, storyId, budgetEvents);
	if (enqueued.length === 0 && runs.length === 0 && budgetEvents.length === 0) {
		return { enqueued: 0, discarded, runs };
	}
	const budget = readBackgroundBudgetSnapshot(store, storyId, registry);
	return { enqueued: enqueued.length, discarded, runs, budget };
}

interface CountingRecordContext {
	readonly usageEvents: LlmUsageEventInput[];
	readonly jobId: number;
	readonly jobKind: string;
	readonly now: () => number;
}

function isStreamingClient(client: LlmClient): client is LlmStreamingClient {
	return "stream" in client && typeof client.stream === "function";
}

function pushBackgroundUsageEvent(
	context: CountingRecordContext,
	request: LlmRequest,
	result: LlmResult,
	calls: number,
	startedAt: number,
	firstTokenMs: number | null,
): number {
	const resolved = resolveLlmUsageTokens(result.usage, {
		promptTokens: estimateLlmMessagesTokens(request.messages),
		completionTokens: estimateLlmOutputTokens(result.text, result.reasoning),
	});
	if (calls > 0 || resolved.totalTokens > 0) {
		context.usageEvents.push({
			createdAt: context.now(),
			role: resolveBackgroundJobRole(context.jobKind),
			source: context.jobKind,
			mode: null,
			model: result.model || request.model || "unknown",
			channel: result.channel,
			calls,
			promptTokens: resolved.promptTokens,
			completionTokens: resolved.completionTokens,
			totalTokens: resolved.totalTokens,
			cachedTokens: resolved.cachedTokens,
			firstTokenMs,
			durationMs: Math.max(0, context.now() - startedAt),
			estimated: resolved.estimated,
			backgroundJobId: context.jobId,
		});
	}
	return resolved.totalTokens;
}

/**
 * 给处理器的客户端套一层计数与 I11 预算准入：
 * 1. 常规任务发起实际调用前检查 `regularUsed < regularLimit`，超限立即抛受控延后错误；
 * 2. 上游失败（如 429/500）同样计入 `calls` 与常规 2N 配额；缓存命中不计费；
 * 3. 同时覆盖 `complete` 与 `stream`，并在渠道缺报 token 时用估算兜底写入全局用量事件。
 */
function countingClient(
	client: LlmClient,
	usage: { calls: number; tokens: number },
	regularBudget: { regularUsed: number; readonly regularLimit: number } | null,
	recordContext: CountingRecordContext,
): LlmClient {
	const accountSuccess = (
		request: LlmRequest,
		result: LlmResult,
		startedAt: number,
		firstTokenMs: number | null,
		remaining: number | null,
	): void => {
		if (regularBudget === null || remaining === null) {
			const billed =
				result.cached === true ? 0 : Math.max(1, result.attempts ?? 1);
			usage.calls += billed;
			if (result.cached === true) {
				usage.tokens += result.usage?.totalTokens ?? 0;
			} else {
				usage.tokens += pushBackgroundUsageEvent(
					recordContext,
					request,
					result,
					billed,
					startedAt,
					firstTokenMs,
				);
			}
			return;
		}
		if (result.cached === true) {
			regularBudget.regularUsed = Math.max(0, regularBudget.regularUsed - 1);
			usage.tokens += result.usage?.totalTokens ?? 0;
			return;
		}
		const billed = Math.max(1, result.attempts ?? 1);
		if (billed > remaining) {
			usage.calls += remaining;
			regularBudget.regularUsed = regularBudget.regularLimit;
			usage.tokens += pushBackgroundUsageEvent(
				recordContext,
				request,
				result,
				remaining,
				startedAt,
				firstTokenMs,
			);
			throw new BackgroundBudgetExceededError(
				regularBudget.regularLimit,
				regularBudget.regularLimit,
			);
		}
		usage.calls += billed;
		if (billed > 1) {
			regularBudget.regularUsed += billed - 1;
		}
		usage.tokens += pushBackgroundUsageEvent(
			recordContext,
			request,
			result,
			billed,
			startedAt,
			firstTokenMs,
		);
	};

	const accountFailure = (error: unknown, remaining: number | null): void => {
		if (error instanceof BackgroundBudgetExceededError) return;
		if (regularBudget === null || remaining === null) {
			usage.calls +=
				error instanceof LlmAllChannelsFailedError
					? Math.max(1, error.totalAttempts ?? error.failures.length)
					: 1;
			return;
		}
		const failedCalls =
			error instanceof LlmAllChannelsFailedError
				? Math.min(
						remaining,
						Math.max(1, error.totalAttempts ?? error.failures.length),
					)
				: 1;
		usage.calls += failedCalls;
		if (failedCalls > 1) {
			regularBudget.regularUsed += failedCalls - 1;
		}
	};

	const prepareBudgetOptions = (
		callOptions: LlmCallOptions | undefined,
	): {
		readonly remaining: number | null;
		readonly effectiveOptions: LlmCallOptions | undefined;
	} => {
		if (regularBudget === null) {
			return { remaining: null, effectiveOptions: callOptions };
		}
		const remaining = regularBudget.regularLimit - regularBudget.regularUsed;
		if (remaining <= 0) {
			throw new BackgroundBudgetExceededError(
				regularBudget.regularUsed,
				regularBudget.regularLimit,
			);
		}
		regularBudget.regularUsed += 1;
		const requestedMaxAttempts =
			callOptions?.maxAttempts !== undefined &&
			Number.isInteger(callOptions.maxAttempts) &&
			callOptions.maxAttempts > 0
				? callOptions.maxAttempts
				: remaining;
		const cappedMaxRounds = Math.min(
			callOptions?.continuation?.maxRounds ?? 1,
			Math.max(0, remaining - 1),
		);
		return {
			remaining,
			effectiveOptions: {
				...callOptions,
				maxAttempts: Math.min(requestedMaxAttempts, remaining),
				continuation: {
					...callOptions?.continuation,
					maxRounds: cappedMaxRounds,
				},
			},
		};
	};

	return new Proxy(client, {
		get(target, property, receiver) {
			if (property === "complete") {
				return async (...args: Parameters<LlmClient["complete"]>) => {
					const [request, callOptions, ...rest] = args;
					const { remaining, effectiveOptions } =
						prepareBudgetOptions(callOptions);
					const startedAt = recordContext.now();
					try {
						const result: LlmResult = await target.complete(
							request,
							effectiveOptions,
							...rest,
						);
						accountSuccess(request, result, startedAt, null, remaining);
						return result;
					} catch (error) {
						accountFailure(error, remaining);
						throw error;
					}
				};
			}
			if (property === "stream" && isStreamingClient(target)) {
				return (
					request: LlmRequest,
					callOptions?: LlmCallOptions,
				): LlmStream => {
					const { remaining, effectiveOptions } =
						prepareBudgetOptions(callOptions);
					const startedAt = recordContext.now();
					return createEventStream<LlmStreamEvent, LlmResult>(async (emit) => {
						let firstTokenMs: number | null = null;
						try {
							const inner = target.stream(request, effectiveOptions);
							for await (const event of inner) {
								if (event.type === "text_delta" && firstTokenMs === null) {
									firstTokenMs = Math.max(0, recordContext.now() - startedAt);
								}
								emit(event);
							}
							const result = await inner.result();
							accountSuccess(
								request,
								result,
								startedAt,
								firstTokenMs,
								remaining,
							);
							return result;
						} catch (error) {
							accountFailure(error, remaining);
							throw error;
						}
					});
				};
			}
			const value = Reflect.get(target, property, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

function resolveKinds(
	registry: BackgroundJobRegistry,
	requested: readonly string[] | undefined,
): string[] {
	const kinds: string[] = [];
	for (const kind of requested ?? [...registry.keys()]) {
		if (typeof kind !== "string" || kind.length === 0) {
			throw new Error("后台任务类型必须是非空字符串");
		}
		if (!registry.has(kind)) {
			throw new Error(`没有注册后台任务类型 ${kind}`);
		}
		if (kinds.includes(kind)) {
			throw new Error(`后台任务类型重复：${kind}`);
		}
		kinds.push(kind);
	}
	return kinds;
}

/**
 * 校验后台任务在当前故事分支与版本下是否已过期：
 * - 楼层级任务：所在 nodeId 已不在当前 head 祖先路径上即视为过期；
 * - 故事级任务：记录了 anchorNodeId 且该锚点已不在当前 head 路径上，或无锚点但版本已跳变。
 */
export function isBackgroundJobStale(
	store: StoryStore,
	job: BackgroundJob,
): boolean {
	const currentHead = store.ports.nodes.getHeadState(job.storyId);
	const pathIds = new Set(
		store.getPathToHead(job.storyId).map((node) => node.id),
	);
	if (job.nodeId !== null) {
		return pathIds.size > 0 && !pathIds.has(job.nodeId);
	}
	if (job.anchorNodeId !== null && job.anchorNodeId !== undefined) {
		return !pathIds.has(job.anchorNodeId);
	}
	if (
		job.storyRevision !== null &&
		job.storyRevision !== undefined &&
		currentHead.headRevision !== job.storyRevision
	) {
		return true;
	}
	return false;
}
