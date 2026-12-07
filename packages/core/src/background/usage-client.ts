import {
	type LlmUsageEventInput,
	type LlmUsageRole,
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
import { BackgroundBudgetExceededError } from "./budget.js";

export interface BackgroundUsageCounter {
	calls: number;
	tokens: number;
}

export interface BackgroundRegularBudgetState {
	regularUsed: number;
	readonly regularLimit: number;
}

export interface BackgroundUsageClientOptions {
	readonly usage: BackgroundUsageCounter;
	readonly usageEvents: LlmUsageEventInput[];
	readonly jobId: number;
	readonly jobKind: string;
	/** 传入常规 2N 预算状态时启用准入与超限保护；null 表示豁免预算（如重放或豁免任务）。 */
	readonly regularBudget: BackgroundRegularBudgetState | null;
	/** 可选覆盖用量角色；缺省按 `resolveBackgroundJobRole(jobKind)` 归类。 */
	readonly role?: LlmUsageRole;
	readonly now?: () => number;
}

function isStreamingClient(client: LlmClient): client is LlmStreamingClient {
	return "stream" in client && typeof client.stream === "function";
}

function pushBackgroundUsageEvent(
	options: {
		readonly usageEvents: LlmUsageEventInput[];
		readonly jobId: number;
		readonly jobKind: string;
		readonly role: LlmUsageRole;
		readonly now: () => number;
	},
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
		options.usageEvents.push({
			createdAt: options.now(),
			role: options.role,
			source: options.jobKind,
			mode: null,
			model: result.model || request.model || "unknown",
			channel: result.channel,
			calls,
			promptTokens: resolved.promptTokens,
			completionTokens: resolved.completionTokens,
			totalTokens: resolved.totalTokens,
			cachedTokens: resolved.cachedTokens,
			firstTokenMs,
			durationMs: Math.max(0, options.now() - startedAt),
			estimated: resolved.estimated,
			backgroundJobId: options.jobId,
		});
	}
	return resolved.totalTokens;
}

/**
 * 给后台任务与重放处理器的客户端套一层用量计数与可选 I11 预算准入：
 * 1. 常规任务发起实际调用前检查 `regularUsed < regularLimit`，超限立即抛受控延后错误；
 * 2. 上游失败（如 429/500）同样计入 `calls` 与常规 2N 配额；缓存命中不计费；
 * 3. 同时覆盖 `complete` 与 `stream`，并在渠道缺报 token 时用估算兜底写入全局用量事件。
 */
export function createBackgroundUsageClient(
	client: LlmClient,
	options: BackgroundUsageClientOptions,
): LlmClient {
	const { usage, regularBudget } = options;
	const now = options.now ?? Date.now;
	const role = options.role ?? resolveBackgroundJobRole(options.jobKind);
	const recordContext = {
		usageEvents: options.usageEvents,
		jobId: options.jobId,
		jobKind: options.jobKind,
		role,
		now,
	};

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
					const startedAt = now();
					try {
						const result: LlmResult =
							regularBudget === null
								? await target.complete(...args)
								: await target.complete(request, effectiveOptions, ...rest);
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
					const startedAt = now();
					return createEventStream<LlmStreamEvent, LlmResult>(async (emit) => {
						let firstTokenMs: number | null = null;
						try {
							const inner = target.stream(request, effectiveOptions);
							for await (const event of inner) {
								if (event.type === "text_delta" && firstTokenMs === null) {
									firstTokenMs = Math.max(0, now() - startedAt);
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
