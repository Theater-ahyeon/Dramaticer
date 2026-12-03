import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type BackgroundJobContext,
	type BackgroundJobRegistry,
	DIRECTOR_PLAN_JOB_KIND,
	type LlmClient,
	type LlmResult,
	StoryStore,
	createBackgroundJobRegistry,
	readBackgroundBudgetSnapshot,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
	type BackgroundRuntimeSource,
	BackgroundScheduler,
} from "../src/background.js";

const unusedClient: LlmClient = {
	async complete() {
		throw new Error("测试不发起模型请求");
	},
};

function tempStore(): StoryStore {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-background-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => store.close());
	return store;
}

function runtimeSource(): BackgroundRuntimeSource {
	return {
		async get() {
			return {
				backgroundClient: unusedClient,
				plannerClient: null,
				embedder: null,
			};
		},
	};
}

function seedStory(store: StoryStore, storyId: string): void {
	store.createStory({ id: storyId, title: storyId });
	store.appendNode({
		storyId,
		parentId: null,
		role: "assistant",
		raw: "开场",
	});
}

function registryOf(
	handler: (context: BackgroundJobContext) => Promise<void> | void,
): BackgroundJobRegistry {
	return createBackgroundJobRegistry({
		step: { handler, enqueue: "settled" },
	});
}

describe("server 后台任务调度", () => {
	it("回合排入后台队列后执行任务并写入状态", async () => {
		const store = tempStore();
		seedStory(store, "s1");
		const seen: string[] = [];
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry: () =>
				registryOf(({ job }) => {
					seen.push(job.storyId);
				}),
			log: () => undefined,
		});
		scheduler.schedule("s1");
		await scheduler.waitForIdle();
		expect(seen).toEqual(["s1"]);
		expect(store.countBackgroundJobs({ storyId: "s1" })).toMatchObject({
			pending: 0,
			done: 1,
			failed: 0,
		});
		await scheduler.close();
	});

	it("多个故事逐个执行，任一时刻只有一个处理器在跑", async () => {
		const store = tempStore();
		seedStory(store, "s1");
		seedStory(store, "s2");
		const gate = Promise.withResolvers<void>();
		const started: string[] = [];
		const order: string[] = [];
		let active = 0;
		let maxActive = 0;
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry: () =>
				registryOf(async ({ job }) => {
					started.push(job.storyId);
					active += 1;
					maxActive = Math.max(maxActive, active);
					await gate.promise;
					active -= 1;
					order.push(job.storyId);
				}),
			log: () => undefined,
		});
		scheduler.schedule("s1");
		scheduler.schedule("s2");
		await vi.waitFor(() => expect(started).toEqual(["s1"]));
		expect(order).toEqual([]);
		gate.resolve();
		await scheduler.waitForIdle();
		expect(started).toEqual(["s1", "s2"]);
		expect(order).toEqual(["s1", "s2"]);
		expect(maxActive).toBe(1);
		await scheduler.close();
	});

	it("重复调度把故事移到队头，不被先入队的积压饿死", async () => {
		const store = tempStore();
		seedStory(store, "s1");
		seedStory(store, "s2");
		seedStory(store, "s3");
		const gate = Promise.withResolvers<void>();
		const started: string[] = [];
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			limit: 1,
			createRegistry: () =>
				registryOf(async ({ job }) => {
					started.push(job.storyId);
					await gate.promise;
				}),
			log: () => undefined,
		});
		scheduler.schedule("s1");
		await vi.waitFor(() => expect(started).toEqual(["s1"]));
		scheduler.schedule("s2");
		scheduler.schedule("s3");
		scheduler.schedule("s3");
		gate.resolve();
		await scheduler.waitForIdle();
		expect(started).toEqual(["s1", "s3", "s2"]);
		await scheduler.close();
	});

	it("一个故事的积压不会挡住刚切过来的故事", async () => {
		const store = tempStore();
		seedStory(store, "s1");
		const head = store.getHead("s1");
		if (head === null) throw new Error("故事没有 head");
		store.appendNode({
			storyId: "s1",
			parentId: head.id,
			role: "assistant",
			raw: "第二楼",
		});
		seedStory(store, "s2");
		const gate = Promise.withResolvers<void>();
		const started: string[] = [];
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			limit: 1,
			createRegistry: () =>
				registryOf(async ({ job }) => {
					started.push(job.storyId);
					await gate.promise;
				}),
			log: () => undefined,
		});
		scheduler.schedule("s1");
		await vi.waitFor(() => expect(started).toEqual(["s1"]));
		scheduler.schedule("s2");
		gate.resolve();
		await scheduler.waitForIdle();
		expect(started).toEqual(["s1", "s2", "s1"]);
		await scheduler.close();
	});

	it("连续失败累计到上限后标为 failed 并保留错误", async () => {
		const store = tempStore();
		seedStory(store, "s1");
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry: () =>
				registryOf(() => {
					throw new Error("模拟失败");
				}),
			log: () => undefined,
		});
		scheduler.schedule("s1");
		await scheduler.waitForIdle();
		expect(store.countBackgroundJobs({ storyId: "s1" })).toMatchObject({
			pending: 1,
			failed: 0,
		});
		scheduler.schedule("s1");
		await scheduler.waitForIdle();
		expect(store.countBackgroundJobs({ storyId: "s1" })).toMatchObject({
			pending: 0,
			failed: 1,
		});
		const failed = store
			.listBackgroundJobs({ storyId: "s1" })
			.find((job) => job.status === "failed");
		expect(failed?.attempts).toBe(2);
		expect(failed?.lastError).toBe("模拟失败");
		await scheduler.close();
	});

	it("关闭调度时中止正在执行的处理器并把任务退回待办", async () => {
		const store = tempStore();
		seedStory(store, "s1");
		let started = false;
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry: () =>
				registryOf(async ({ signal }) => {
					started = true;
					const aborted = Promise.withResolvers<void>();
					if (signal?.aborted === true) {
						aborted.resolve();
					} else {
						signal?.addEventListener("abort", () => aborted.resolve(), {
							once: true,
						});
					}
					await aborted.promise;
					throw signal?.reason ?? new Error("取消");
				}),
			log: () => undefined,
		});
		scheduler.schedule("s1");
		await vi.waitFor(() => expect(started).toBe(true));
		await scheduler.close();
		expect(store.countBackgroundJobs({ storyId: "s1" })).toMatchObject({
			pending: 1,
			running: 0,
		});
		const job = store.listBackgroundJobs({ storyId: "s1" })[0];
		expect(job?.attempts).toBe(0);
		expect(job?.status).toBe("pending");
	});

	it("生产 BackgroundScheduler 透过 countingClient 计量 plannerClient（director_plan）并计入 2N 配额", async () => {
		const store = tempStore();
		store.createStory({ id: "s1", title: "scheduler plannerClient 计量" });
		store.updateStorySettings("s1", {
			cardName: "凛",
			characterPrompt: "凛是图书委员。",
		});
		store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "凛把书合上。",
		});

		let plannerCalls = 0;
		const plannerClient: LlmClient = {
			async complete(): Promise<LlmResult> {
				plannerCalls += 1;
				return {
					text: JSON.stringify({
						arcs: [
							{
								id: "arc-1",
								title: "徽章",
								throughLine: "查明来历",
								difficulty: 0.4,
								redLines: [],
								sequences: [
									{
										id: "seq-1",
										title: "开端",
										beats: [
											{
												id: "beat-1",
												goal: "对话",
												entrySigns: ["凛合上书"],
												fitPoints: ["徽章"],
											},
										],
									},
								],
							},
						],
					}),
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "fake-planner",
					channel: "fake-ch",
					usage: {
						promptTokens: 10,
						completionTokens: 10,
						totalTokens: 20,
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
		const scheduler = new BackgroundScheduler({
			store,
			runtime: {
				async get() {
					return {
						backgroundClient: unusedClient,
						plannerClient,
						embedder: null,
					};
				},
			},
			log: () => undefined,
		});
		scheduler.schedule("s1");
		await scheduler.waitForIdle();
		await scheduler.close();

		const planJob = store
			.listBackgroundJobs({ storyId: "s1", kinds: [DIRECTOR_PLAN_JOB_KIND] })
			.at(0);
		expect(plannerCalls).toBe(1);
		expect(planJob?.status).toBe("done");
		expect(planJob?.llmCalls).toBe(1);
		const snap = readBackgroundBudgetSnapshot(store, "s1");
		expect(snap.regularUsed).toBe(2); // scene_log (1 failed attempt with unusedClient) + director_plan (1)
	});
});
