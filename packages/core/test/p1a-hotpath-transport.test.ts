import { describe, expect, it } from "vitest";
import {
	type LlmChannel,
	LlmProviderError,
	LlmRouter,
	buildRetrievalQuery,
	buildTrigramQuery,
	createEventStream,
	retrieveMemory,
	runPlanPhases,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("Phase 1a：单通只读缓存、检索限幅与超时降级、LLM 传输加固、并行规划", () => {
	it("StoryStore.withReadScope 合并同轮重复只读查询并在任意写操作时立即失效", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-scope", title: "缓存作用域" });
		const n1 = store.appendNode({
			storyId: "s-scope",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});

		store.withReadScope(() => {
			const p1 = store.getPathToNode(n1.id);
			const p2 = store.getPathToNode(n1.id);
			expect(p1).toEqual(p2);
			// 返回浅拷贝，外部修改不污染作用域缓存
			p1.push(n1);
			expect(store.getPathToNode(n1.id)).toHaveLength(1);

			expect(store.getStoryValue("s-scope", "k1")).toBeNull();
			store.setStoryValue("s-scope", "k1", "v1");
			expect(store.getStoryValue("s-scope", "k1")).toBe("v1");
		});
	});

	it("FTS5 trigram 与 bigram 查询词数上限 <= 16，避免长输入拖慢 FTS5", () => {
		const longInput =
			"长街灯火摇曳青石堤岸潮水拍打钟声回荡商船雾气守夜人推开木门查看旧账本与铜钥匙并询问船长昨夜航线与潮汐变化";
		const trigram = buildTrigramQuery(longInput);
		expect(trigram).not.toBeNull();
		expect((trigram ?? "").split(" OR ").length).toBeLessThanOrEqual(16);

		const plan = buildRetrievalQuery(longInput);
		expect(plan?.bigramQuery).not.toBeNull();
		expect((plan?.bigramQuery ?? "").split(" OR ").length).toBeLessThanOrEqual(
			16,
		);
	});

	it("retrieveMemory 在 externalTimeoutMs 生效时对慢速 embedder/reranker 超时优雅降级到 BM25/RRF", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-timeout", title: "超时降级" });
		const n1 = store.appendNode({
			storyId: "s-timeout",
			parentId: null,
			role: "assistant",
			raw: "青铜匕首藏在旧井底的暗格里。",
		});
		const n2 = store.appendNode({
			storyId: "s-timeout",
			parentId: n1.id,
			role: "user",
			raw: "青铜匕首在哪？",
		});
		const slowEmbedder = {
			dimensions: 4,
			async embed(
				_texts: readonly string[],
				options?: { signal?: AbortSignal },
			) {
				await new Promise((resolve, reject) => {
					const timer = setTimeout(resolve, 2_000);
					options?.signal?.addEventListener("abort", () => {
						clearTimeout(timer);
						reject(new Error("aborted"));
					});
				});
				return [[1, 0, 0, 0]];
			},
		};
		const slowReranker = {
			async rerank(
				_q: string,
				_docs: readonly string[],
				options?: { signal?: AbortSignal },
			) {
				await new Promise((resolve, reject) => {
					const timer = setTimeout(resolve, 2_000);
					options?.signal?.addEventListener("abort", () => {
						clearTimeout(timer);
						reject(new Error("aborted"));
					});
				});
				return [];
			},
		};
		const started = Date.now();
		const result = await retrieveMemory({
			store,
			storyId: "s-timeout",
			query: "青铜匕首",
			beforeNodeId: n2.id,
			embedder: slowEmbedder,
			reranker: slowReranker,
			externalTimeoutMs: 40,
		});
		const elapsed = Date.now() - started;
		expect(elapsed).toBeLessThan(800);
		expect(result.hits.some((h) => h.nodeId === n1.id)).toBe(true);
	});

	it("LlmRouter 遵守 Retry-After 退避并允许高 RPM 渠道小突发并行", async () => {
		let clock = 0;
		const sleeps: number[] = [];
		let attempts = 0;
		const channel: LlmChannel = {
			id: "ch-ra",
			baseUrl: "http://example.invalid",
			apiKey: "k",
			requestsPerMinute: 30,
			maxRetries: 1,
			retryBaseDelayMs: 100,
			stream() {
				attempts += 1;
				if (attempts === 1) {
					return createEventStream(async () => {
						throw new LlmProviderError("rate limited", {
							status: 429,
							retryable: true,
							retryAfterMs: 2_500,
						});
					});
				}
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: "ok" });
					return {
						text: "ok",
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "m1",
						usage: {
							promptTokens: 10,
							completionTokens: 2,
							totalTokens: 12,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						retryable: false,
						status: 200,
						errorMessage: null,
						continuation: { text: "ok", reasoning: "" },
					};
				});
			},
		};
		const router = new LlmRouter({
			channels: new Map([["ch-ra", channel]]),
			routes: new Map([
				[
					"m1",
					{
						model: {
							id: "m1",
							contextWindow: 16_000,
							maxTokens: 1_024,
							reasoning: false,
						},
						channels: ["ch-ra"],
					},
				],
			]),
			defaultModel: "m1",
			sleep: async (ms) => {
				sleeps.push(ms);
				clock += ms;
			},
			now: () => clock,
		});
		const res = await router.complete({
			messages: [{ role: "user", content: "hi" }],
		});
		expect(res.text).toBe("ok");
		// 30 RPM 允许突发容量 3，因此前 2 次调用零限流等待，仅执行一次 2500ms Retry-After 退避
		expect(sleeps).toEqual([2_500]);
	});

	it("规划模式阶段二（角色意图）并发请求多名在场角色，按原顺序聚合", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-plan", title: "并行规划" });
		const a1 = store.appendNode({
			storyId: "s-plan",
			parentId: null,
			role: "assistant",
			raw: "林雪、沈青与陈伯三人都在屋里。",
		});
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-plan",
			beat: "碰面",
			present: ["林雪", "沈青", "陈伯"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		let inFlight = 0;
		let maxConcurrent = 0;
		const client = {
			async complete(req: { messages: readonly { content: string }[] }) {
				const sys = req.messages[0]?.content ?? "";
				const isIntent = sys.includes("一个人此刻想做什么");
				if (isIntent) {
					inFlight += 1;
					if (inFlight > maxConcurrent) maxConcurrent = inFlight;
					await new Promise((r) => setTimeout(r, 30));
					inFlight -= 1;
				}
				const nameMatch = /「([^」]+)」/.exec(sys);
				const text = isIntent
					? `${nameMatch?.[1] ?? "某人"}：观察局势`
					: "1. 三人交换眼神。";
				return {
					text,
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop" as const,
					model: "m-plan",
					channel: "c",
					usage: {
						promptTokens: 20,
						completionTokens: 10,
						totalTokens: 30,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
			},
		};
		const prep = await runPlanPhases({
			store,
			client,
			storyId: "s-plan",
			anchorNodeId: a1.id,
			playerMessage: "我环顾四周。",
			push: null,
		});
		expect(maxConcurrent).toBeGreaterThanOrEqual(2);
		expect(prep.text).toContain("林雪：观察局势");
		expect(prep.text).toContain("沈青：观察局势");
		expect(prep.text).toContain("陈伯：观察局势");
	});
});
