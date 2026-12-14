import { describe, expect, it } from "vitest";
import { BackgroundBudgetExceededError } from "../src/background/budget.js";
import { createBackgroundUsageClient } from "../src/background/usage-client.js";
import type { LlmUsageEventInput } from "../src/domain/usage-stats.js";
import { createEventStream } from "../src/llm/event-stream.js";
import {
	LlmAllChannelsFailedError,
	type LlmCallOptions,
	type LlmClient,
	LlmProviderError,
	type LlmRequest,
	type LlmResult,
	type LlmStreamEvent,
	type LlmStreamingClient,
} from "../src/llm/types.js";

function makeResult(overrides: Partial<LlmResult> = {}): LlmResult {
	return {
		text: "回复正文",
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "test-model",
		channel: "test-ch",
		usage: {
			promptTokens: 40,
			completionTokens: 20,
			totalTokens: 60,
			reasoningTokens: 0,
			cachedTokens: 10,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
		...overrides,
	};
}

const sampleRequest: LlmRequest = {
	messages: [{ role: "user", content: "记录本轮局势变化" }],
};

describe("createBackgroundUsageClient", () => {
	it("常规模式按 2N 预算准入、缓存命中回退配额、超限抛 BackgroundBudgetExceededError", async () => {
		let tick = 1_000;
		const seenOptions: (LlmCallOptions | undefined)[] = [];
		const responses: LlmResult[] = [
			makeResult({
				cached: true,
				usage: {
					promptTokens: 0,
					completionTokens: 0,
					totalTokens: 12,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
			}),
			makeResult({ attempts: 1 }),
			makeResult({ attempts: 3 }),
		];
		const baseClient: LlmClient = {
			async complete(_request, callOptions) {
				seenOptions.push(callOptions);
				tick += 25;
				const next = responses.shift();
				if (next === undefined) throw new Error("unexpected call");
				return next;
			},
		};
		const usage = { calls: 0, tokens: 0 };
		const usageEvents: LlmUsageEventInput[] = [];
		const budget = { regularUsed: 0, regularLimit: 2 };
		const wrapped = createBackgroundUsageClient(baseClient, {
			usage,
			usageEvents,
			jobId: 7,
			jobKind: "director_plan",
			regularBudget: budget,
			now: () => tick,
		});

		await wrapped.complete(sampleRequest, {
			maxAttempts: 5,
			continuation: { maxRounds: 4 },
		});
		expect(budget.regularUsed).toBe(0);
		expect(usage).toEqual({ calls: 0, tokens: 12 });
		expect(usageEvents).toHaveLength(0);
		expect(seenOptions[0]).toMatchObject({
			maxAttempts: 2,
			continuation: { maxRounds: 1 },
		});

		await wrapped.complete(sampleRequest);
		expect(budget.regularUsed).toBe(1);
		expect(usage).toEqual({ calls: 1, tokens: 72 });
		expect(usageEvents).toHaveLength(1);
		expect(usageEvents[0]).toMatchObject({
			role: "planner",
			source: "director_plan",
			calls: 1,
			totalTokens: 60,
			cachedTokens: 10,
			durationMs: 25,
			backgroundJobId: 7,
		});

		await expect(wrapped.complete(sampleRequest)).rejects.toThrow(
			BackgroundBudgetExceededError,
		);
		expect(budget.regularUsed).toBe(2);
		expect(usage.calls).toBe(2);
		expect(usageEvents).toHaveLength(2);
		expect(usageEvents[1]?.calls).toBe(1);

		await expect(wrapped.complete(sampleRequest)).rejects.toThrow(
			BackgroundBudgetExceededError,
		);
	});

	it("豁免/重放模式覆盖 stream 首字耗时与估算兜底，并计入全渠道失败次数", async () => {
		let tick = 5_000;
		const completeArities: number[] = [];
		let failNext = false;
		const baseClient: LlmStreamingClient = {
			async complete(...args) {
				completeArities.push(args.length);
				if (failNext) {
					throw new LlmAllChannelsFailedError(
						"m1",
						[
							{
								channel: "ch1",
								error: new LlmProviderError("429", {
									status: 429,
									retryable: true,
								}),
							},
						],
						3,
					);
				}
				return makeResult();
			},
			stream() {
				return createEventStream<LlmStreamEvent, LlmResult>(async (emit) => {
					tick += 40;
					emit({ type: "text_delta", delta: "流式正文" });
					await new Promise((resolve) => setTimeout(resolve, 0));
					tick += 60;
					return makeResult({
						text: "流式正文",
						usage: {
							promptTokens: null,
							completionTokens: null,
							totalTokens: null,
							reasoningTokens: null,
							cachedTokens: null,
						},
					});
				});
			},
		};
		const usage = { calls: 0, tokens: 0 };
		const usageEvents: LlmUsageEventInput[] = [];
		const wrapped = createBackgroundUsageClient(baseClient, {
			usage,
			usageEvents,
			jobId: 9,
			jobKind: "replay_scene_log",
			regularBudget: null,
			role: "settler",
			now: () => tick,
		}) as LlmStreamingClient;

		await wrapped.complete(sampleRequest);
		expect(completeArities).toEqual([1]);

		const stream = wrapped.stream(sampleRequest);
		const deltas: string[] = [];
		for await (const event of stream) {
			if (event.type === "text_delta") deltas.push(event.delta);
		}
		await stream.result();
		expect(deltas).toEqual(["流式正文"]);
		expect(usageEvents).toHaveLength(2);
		expect(usageEvents[1]).toMatchObject({
			role: "settler",
			source: "replay_scene_log",
			firstTokenMs: 40,
			durationMs: 100,
			estimated: true,
			backgroundJobId: 9,
		});
		expect(usageEvents[1]?.totalTokens).toBeGreaterThan(0);

		failNext = true;
		await expect(wrapped.complete(sampleRequest)).rejects.toThrow(
			LlmAllChannelsFailedError,
		);
		expect(usage.calls).toBe(5);
	});
});
