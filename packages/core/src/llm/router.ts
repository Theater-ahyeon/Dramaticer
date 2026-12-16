import { setTimeout as delay } from "node:timers/promises";
import { extractReasoningSignature } from "../domain/llm.js";
import { createTokenEstimator } from "../tokens.js";
import {
	readCachedResult,
	requestCacheKey,
	writeCachedResult,
} from "./cache.js";
import { createEventStream } from "./event-stream.js";
import {
	type ResolvedContinuationOptions,
	detectTruncation,
	resolveContinuationOptions,
} from "./truncation.js";
import {
	LlmAllChannelsFailedError,
	type LlmCallOptions,
	type LlmChannel,
	type LlmChannelFailure,
	type LlmModelInfo,
	LlmProviderError,
	type LlmProviderRequest,
	type LlmProviderResult,
	type LlmProviderStreamEvent,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	type LlmTruncationReason,
	type LlmUsage,
} from "./types.js";

export interface LlmRoute {
	readonly model: LlmModelInfo;
	/** 渠道 id，按优先级从高到低。 */
	readonly channels: readonly string[];
}

export interface LlmRouterOptions {
	readonly channels: ReadonlyMap<string, LlmChannel>;
	readonly routes: ReadonlyMap<string, LlmRoute>;
	/** 请求不指定 model 时使用的模型别名；只有一个模型时可以省略。 */
	readonly defaultModel?: string;
	readonly cacheDir?: string | null;
	readonly sleep?: (
		ms: number,
		signal: AbortSignal | undefined,
	) => Promise<void>;
	readonly now?: () => number;
}

/** 同一模型多渠道、重试、截断续写与缓存的路由层。 */
export class LlmRouter implements LlmStreamingClient {
	private readonly channels: ReadonlyMap<string, LlmChannel>;
	private readonly routes: ReadonlyMap<string, LlmRoute>;
	private readonly defaultModel: string;
	private readonly cacheDir: string | null;
	private readonly sleep: (
		ms: number,
		signal: AbortSignal | undefined,
	) => Promise<void>;
	private readonly now: () => number;
	private readonly queues = new Map<string, Promise<void>>();
	private readonly buckets = new Map<
		string,
		{ tokens: number; updatedAt: number }
	>();

	constructor(options: LlmRouterOptions) {
		this.channels = options.channels;
		this.routes = options.routes;
		if (this.routes.size === 0) {
			throw new Error("至少需要配置一个模型");
		}
		for (const [alias, route] of this.routes) {
			if (route.channels.length === 0) {
				throw new Error(`模型 ${alias} 没有配置渠道`);
			}
			for (const channelId of route.channels) {
				if (!this.channels.has(channelId)) {
					throw new Error(`模型 ${alias} 引用了不存在的渠道 ${channelId}`);
				}
			}
		}
		const defaultModel =
			options.defaultModel ??
			(this.routes.size === 1 ? [...this.routes.keys()][0] : undefined);
		if (defaultModel === undefined || !this.routes.has(defaultModel)) {
			throw new Error("必须指定一个存在于 routes 里的默认模型");
		}
		this.defaultModel = defaultModel;
		this.cacheDir = options.cacheDir ?? null;
		this.sleep =
			options.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
		this.now = options.now ?? Date.now;
	}

	stream(request: LlmRequest, options?: LlmCallOptions): LlmStream {
		return createEventStream((emit) =>
			this.execute(request, options, emit, false),
		);
	}

	complete(request: LlmRequest, options?: LlmCallOptions): Promise<LlmResult> {
		return this.execute(request, options, () => undefined, true);
	}

	private async execute(
		request: LlmRequest,
		options: LlmCallOptions | undefined,
		emit: (event: LlmStreamEvent) => void,
		useCache: boolean,
	): Promise<LlmResult> {
		if (request.messages.length === 0) {
			throw new Error("messages 不能为空");
		}
		throwIfAborted(request.signal);
		const alias = request.model ?? this.defaultModel;
		const route = this.routes.get(alias);
		if (route === undefined) {
			throw new Error(`没有配置模型 ${alias}`);
		}
		const channels = route.channels.map((id) => {
			const channel = this.channels.get(id);
			if (channel === undefined) {
				throw new Error(`路由里引用了不存在的渠道 ${id}`);
			}
			return channel;
		});
		const continuationOptions = resolveContinuationOptions(
			options?.continuation,
		);
		const cacheDir =
			useCache && request.continuation === undefined ? this.cacheDir : null;

		if (cacheDir !== null) {
			for (const channel of channels) {
				throwIfAborted(request.signal);
				const cached = await readCachedResult(
					cacheDir,
					requestCacheKey(channel, route.model.id, request),
				);
				if (cached !== null) return cached;
			}
		}

		const maxAttempts =
			options?.maxAttempts !== undefined &&
			Number.isInteger(options.maxAttempts) &&
			options.maxAttempts > 0
				? options.maxAttempts
				: undefined;
		/** 本次调用的输出上限；未配置续写额外额度时续写轮次与首轮共用此上限。 */
		const baseOutputCap = request.maxTokens ?? route.model.maxTokens;
		let outputCap = baseOutputCap;
		let outputTokens = 0;
		let rounds = 0;
		let attempts = 0;
		let generatedText = request.continuation?.text ?? "";
		let generatedReasoning = request.continuation?.reasoning ?? "";
		let continuation = request.continuation;
		let usage: LlmUsage = emptyUsage();
		let last: { result: LlmProviderResult; channel: LlmChannel } | null = null;
		let truncation: LlmTruncationReason | null = null;

		while (true) {
			throwIfAborted(request.signal);
			const remainingAttempts =
				maxAttempts === undefined
					? undefined
					: Math.max(0, maxAttempts - attempts);
			const priorChars = generatedText.length;
			let round: Awaited<ReturnType<LlmRouter["runRound"]>>;
			try {
				round = await this.runRound({
					route,
					channels,
					request,
					priorText: generatedText,
					priorReasoning: generatedReasoning,
					continuation,
					maxTokens: Math.min(
						route.model.maxTokens,
						Math.max(1, outputCap - outputTokens),
					),
					maxAttempts: remainingAttempts,
					emit,
				});
			} catch (error) {
				if (error instanceof LlmAllChannelsFailedError && attempts > 0) {
					throw new LlmAllChannelsFailedError(
						error.model,
						error.failures,
						attempts + error.totalAttempts,
					);
				}
				throw error;
			}
			attempts += round.attempts;
			rounds += 1;
			generatedText = round.text;
			generatedReasoning = round.reasoning;
			usage = addUsage(usage, round.usage);
			outputTokens += roundOutputTokens(round, priorChars);
			last = { result: round.result, channel: round.channel };
			const effectiveContinuation = resolveChannelContinuationOptions(
				continuationOptions,
				round.channel.autoContinueOnTruncation === true,
			);
			const totalRounds = 1 + effectiveContinuation.maxRounds;
			const isToolUseStop =
				round.result.stopReason === "toolUse" ||
				round.result.toolCalls.length > 0;
			truncation = isToolUseStop
				? null
				: detectTruncation(
						{ text: generatedText, stopReason: round.result.stopReason },
						truncationOptions(effectiveContinuation),
					);
			const interrupted =
				round.result.stopReason === "error" &&
				generatedText.length + generatedReasoning.length > 0;
			const extraPerRound = effectiveContinuation.extraOutputTokensPerRound;
			const maxTotalOutputCap =
				extraPerRound > 0
					? baseOutputCap + extraPerRound * effectiveContinuation.maxRounds
					: baseOutputCap;
			const shouldContinue =
				rounds < totalRounds &&
				(maxAttempts === undefined || attempts < maxAttempts) &&
				(outputTokens < outputCap ||
					(extraPerRound > 0 && outputTokens < maxTotalOutputCap)) &&
				((truncation !== null &&
					effectiveContinuation.continueOn.includes(truncation)) ||
					interrupted);
			if (!shouldContinue) break;
			if (extraPerRound > 0 && outputTokens >= outputCap) {
				outputCap = Math.min(maxTotalOutputCap, outputTokens + extraPerRound);
			}
			const nextSignature =
				extractReasoningSignature(round.result.native) ??
				continuation?.reasoningSignature;
			continuation = {
				text: generatedText,
				reasoning: generatedReasoning,
				...(nextSignature === undefined
					? {}
					: { reasoningSignature: nextSignature }),
				...(round.result.native === undefined
					? {}
					: { native: round.result.native }),
			};
		}
		throwIfAborted(request.signal);

		const finalSignature =
			extractReasoningSignature(last.result.native) ??
			continuation?.reasoningSignature;
		const final: LlmResult = {
			text: generatedText,
			reasoning: generatedReasoning,
			toolCalls: last.result.toolCalls,
			finishReason: last.result.finishReason,
			stopReason: last.result.stopReason,
			model: last.result.model,
			channel: last.channel.id,
			usage,
			raw: last.result.raw,
			...(last.result.native === undefined
				? {}
				: { native: last.result.native }),
			...("droppedParams" in last.result &&
			Array.isArray(last.result.droppedParams)
				? { droppedParams: last.result.droppedParams }
				: {}),
			cached: false,
			attempts,
			rounds,
			truncation,
			continuation:
				generatedText.length > 0 || generatedReasoning.length > 0
					? {
							text: generatedText,
							reasoning: generatedReasoning,
							...(finalSignature === undefined
								? {}
								: { reasoningSignature: finalSignature }),
							...(last.result.native === undefined
								? {}
								: { native: last.result.native }),
						}
					: null,
		};
		if (
			cacheDir !== null &&
			final.stopReason !== "aborted" &&
			final.stopReason !== "error" &&
			final.continuation !== null
		) {
			await writeCachedResult(
				cacheDir,
				requestCacheKey(last.channel, route.model.id, request),
				final,
			);
		}
		return final;
	}

	private async runRound(input: {
		readonly route: LlmRoute;
		readonly channels: readonly LlmChannel[];
		readonly request: LlmRequest;
		readonly priorText: string;
		readonly priorReasoning: string;
		readonly continuation: LlmRequest["continuation"];
		/** 本轮允许生成的输出 token 数；续写轮次只拿剩余额度。 */
		readonly maxTokens: number;
		readonly maxAttempts?: number;
		readonly emit: (event: LlmStreamEvent) => void;
	}): Promise<{
		readonly result: LlmProviderResult;
		readonly channel: LlmChannel;
		readonly attempts: number;
		readonly text: string;
		readonly reasoning: string;
		readonly usage: LlmUsage;
	}> {
		const failures: LlmChannelFailure[] = [];
		let attempts = 0;
		let roundText = "";
		let roundReasoning = "";
		let roundUsage = emptyUsage();
		let activeContinuation = input.continuation;
		let partial: { result: LlmProviderResult; channel: LlmChannel } | null =
			null;

		for (const channel of input.channels) {
			if (input.maxAttempts !== undefined && attempts >= input.maxAttempts) {
				break;
			}
			for (let retries = 0; ; ) {
				if (input.maxAttempts !== undefined && attempts >= input.maxAttempts) {
					break;
				}
				throwIfAborted(input.request.signal);
				await this.acquireSlot(channel, input.request.signal);
				attempts += 1;
				const providerRequest: LlmProviderRequest = {
					model: input.route.model,
					messages: input.request.messages,
					tools: input.request.tools,
					temperature: input.request.temperature,
					maxTokens: input.maxTokens,
					topP: input.request.topP,
					frequencyPenalty: input.request.frequencyPenalty,
					presencePenalty: input.request.presencePenalty,
					seed: input.request.seed,
					reasoning: input.request.reasoning,
					continuation: activeContinuation,
					...(input.request.cacheBreakpoints === undefined
						? {}
						: { cacheBreakpoints: input.request.cacheBreakpoints }),
					...(input.request.promptCacheKey === undefined
						? {}
						: { promptCacheKey: input.request.promptCacheKey }),
					...(input.request.responseFormat === undefined
						? {}
						: { responseFormat: input.request.responseFormat }),
					...(input.request.toolChoice === undefined
						? {}
						: { toolChoice: input.request.toolChoice }),
					signal: input.request.signal,
				};
				let attemptText = "";
				let attemptReasoning = "";
				const emitAttempt = (event: LlmProviderStreamEvent): void => {
					if (event.type === "text_delta") {
						attemptText += event.delta;
						input.emit({ type: "text_delta", delta: event.delta });
					} else {
						attemptReasoning += event.delta;
						input.emit({
							type: "thinking_delta",
							delta: event.delta,
						});
					}
				};
				let result: LlmProviderResult;
				try {
					const stream = channel.stream(providerRequest);
					for await (const event of stream) emitAttempt(event);
					result = await stream.result();
					if (attemptText.length === 0 && result.text.length > 0) {
						attemptText = result.text;
						input.emit({ type: "text_delta", delta: result.text });
					}
					if (attemptReasoning.length === 0 && result.reasoning.length > 0) {
						attemptReasoning = result.reasoning;
						input.emit({
							type: "thinking_delta",
							delta: result.reasoning,
						});
					}
				} catch (error) {
					throwIfAborted(input.request.signal);
					failures.push({ channel: channel.id, error });
					if (attemptText.length + attemptReasoning.length === 0) {
						if (isRetryable(error) && retries < channel.maxRetries) {
							retries += 1;
							const retryAfter =
								error instanceof LlmProviderError ? error.retryAfterMs : null;
							await this.backoff(
								channel,
								retries,
								input.request.signal,
								retryAfter,
							);
							continue;
						}
						break;
					}
					partial = {
						result: failedResult(
							error,
							attemptText,
							attemptReasoning,
							input.route.model.id,
						),
						channel,
					};
					roundText += attemptText;
					roundReasoning += attemptReasoning;
					break;
				}

				if (result.stopReason === "error" || result.stopReason === "aborted") {
					throwIfAborted(input.request.signal);
					failures.push({
						channel: channel.id,
						error: new LlmProviderError(
							result.errorMessage ??
								(result.finishReason === null
									? "渠道返回失败"
									: `渠道结束原因为 ${result.finishReason}`),
							{
								status: result.status,
								retryable: result.retryable,
							},
						),
					});
					if (attemptText.length + attemptReasoning.length === 0) {
						if (result.retryable && retries < channel.maxRetries) {
							retries += 1;
							await this.backoff(
								channel,
								retries,
								input.request.signal,
								result.retryAfterMs ?? null,
							);
							continue;
						}
						break;
					}
					partial = { result, channel };
					roundText += attemptText;
					roundReasoning += attemptReasoning;
					roundUsage = addUsage(roundUsage, result.usage);
					break;
				}

				roundText += attemptText;
				roundReasoning += attemptReasoning;
				roundUsage = addUsage(roundUsage, result.usage);
				return {
					result,
					channel,
					attempts,
					text: input.priorText + roundText,
					reasoning: input.priorReasoning + roundReasoning,
					usage: roundUsage,
				};
			}

			if (partial !== null) {
				activeContinuation = {
					text: input.priorText + roundText,
					reasoning: input.priorReasoning + roundReasoning,
				};
			}
		}

		if (partial !== null) {
			return {
				result: {
					...partial.result,
					text: roundText,
					reasoning: roundReasoning,
					continuation:
						roundText.length > 0 || roundReasoning.length > 0
							? { text: roundText, reasoning: roundReasoning }
							: null,
				},
				channel: partial.channel,
				attempts,
				text: input.priorText + roundText,
				reasoning: input.priorReasoning + roundReasoning,
				usage: roundUsage,
			};
		}
		throw new LlmAllChannelsFailedError(
			input.route.model.id,
			failures,
			attempts,
		);
	}

	private async acquireSlot(
		channel: LlmChannel,
		signal: AbortSignal | undefined,
	): Promise<void> {
		if (channel.requestsPerMinute <= 0) {
			throwIfAborted(signal);
			return;
		}
		const interval = 60_000 / channel.requestsPerMinute;
		// 高限额渠道（>=10 RPM）允许小突发（最多 3 路并行，如规划模式并行角色意图），低限额渠道保持精确匀速间距。
		const capacity =
			channel.requestsPerMinute >= 10
				? Math.min(3, Math.floor(channel.requestsPerMinute / 10))
				: 1;
		const previous = this.queues.get(channel.id) ?? Promise.resolve();
		const run = previous.then(async () => {
			throwIfAborted(signal);
			const now = this.now();
			const bucket = this.buckets.get(channel.id) ?? {
				tokens: capacity,
				updatedAt: now,
			};
			const elapsed = Math.max(0, now - bucket.updatedAt);
			let tokens = Math.min(capacity, bucket.tokens + elapsed / interval);
			if (tokens < 1) {
				const waitMs = Math.ceil((1 - tokens) * interval);
				await this.wait(waitMs, signal);
				const after = this.now();
				tokens = Math.min(
					capacity,
					tokens + Math.max(0, after - now) / interval,
				);
				this.buckets.set(channel.id, {
					tokens: Math.max(0, tokens - 1),
					updatedAt: after,
				});
			} else {
				this.buckets.set(channel.id, {
					tokens: tokens - 1,
					updatedAt: now,
				});
			}
		});
		this.queues.set(
			channel.id,
			run.catch(() => undefined),
		);
		await run;
	}

	private async backoff(
		channel: LlmChannel,
		retries: number,
		signal: AbortSignal | undefined,
		retryAfterMs: number | null = null,
	): Promise<void> {
		const expDelay = channel.retryBaseDelayMs * 2 ** (retries - 1);
		const delayMs =
			retryAfterMs !== null && retryAfterMs > 0
				? Math.max(expDelay, Math.min(60_000, retryAfterMs))
				: expDelay;
		await this.wait(delayMs, signal);
	}

	private async wait(
		ms: number,
		signal: AbortSignal | undefined,
	): Promise<void> {
		throwIfAborted(signal);
		if (ms <= 0) return;
		await this.sleep(ms, signal);
	}
}

const AUTO_CONTINUE_MAX_ROUNDS = 2;
const AUTO_CONTINUE_REASONS: readonly LlmTruncationReason[] = [
	"length",
	"unclosed_tag",
	"abrupt_end",
];

function resolveChannelContinuationOptions(
	base: ResolvedContinuationOptions,
	channelAutoContinue: boolean,
): ResolvedContinuationOptions {
	if (!channelAutoContinue || base.maxRounds <= 0) return base;
	const continueOn = [...base.continueOn];
	for (const reason of AUTO_CONTINUE_REASONS) {
		if (!continueOn.includes(reason)) continueOn.push(reason);
	}
	return {
		...base,
		maxRounds: Math.max(base.maxRounds, AUTO_CONTINUE_MAX_ROUNDS),
		continueOn,
		detectAbruptEnd: true,
	};
}

function truncationOptions(options: ResolvedContinuationOptions) {
	return {
		expectedTags: options.expectedTags,
		terminators: options.terminators,
		detectAbruptEnd: options.detectAbruptEnd,
	};
}

const estimateTokens = createTokenEstimator();

/** 一轮实际消耗的输出 token；渠道没有报告用量时按正文估算。 */
function roundOutputTokens(
	round: { readonly usage: LlmUsage; readonly text: string },
	priorChars: number,
): number {
	const reported = round.usage.completionTokens;
	if (reported !== null) return reported;
	return estimateTokens(round.text.slice(priorChars));
}

function failedResult(
	error: unknown,
	text: string,
	reasoning: string,
	model: string,
): LlmProviderResult {
	const providerError = error instanceof LlmProviderError ? error : undefined;
	return {
		text,
		reasoning,
		toolCalls: [],
		finishReason: null,
		stopReason: "error",
		model,
		usage: emptyUsage(),
		raw: null,
		retryable: providerError?.retryable ?? false,
		status: providerError?.status ?? null,
		errorMessage: providerError?.message ?? String(error),
		continuation:
			text.length > 0 || reasoning.length > 0 ? { text, reasoning } : null,
	};
}

function isRetryable(error: unknown): boolean {
	return error instanceof LlmProviderError && error.retryable;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw signal.reason;
}

function emptyUsage(): LlmUsage {
	return {
		promptTokens: null,
		completionTokens: null,
		totalTokens: null,
		reasoningTokens: null,
		cachedTokens: null,
	};
}

function addUsage(left: LlmUsage, right: LlmUsage): LlmUsage {
	return {
		promptTokens: addNullable(left.promptTokens, right.promptTokens),
		completionTokens: addNullable(
			left.completionTokens,
			right.completionTokens,
		),
		totalTokens: addNullable(left.totalTokens, right.totalTokens),
		reasoningTokens: addNullable(left.reasoningTokens, right.reasoningTokens),
		cachedTokens: addNullable(left.cachedTokens, right.cachedTokens),
	};
}

function addNullable(left: number | null, right: number | null): number | null {
	if (left === null) return right;
	if (right === null) return left;
	return left + right;
}
