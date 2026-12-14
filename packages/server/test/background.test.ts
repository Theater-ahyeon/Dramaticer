import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type BackgroundJobContext,
	type BackgroundJobRegistry,
	DIRECTOR_PLAN_JOB_KIND,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryStore,
	createBackgroundJobRegistry,
	createEventStream,
	readBackgroundBudgetSnapshot,
} from "@dramaticer/core";
import type {
	BackgroundHealthView,
	BackgroundReplayResult,
	StoryReplayRunsView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
	type BackgroundRuntimeSource,
	BackgroundScheduler,
} from "../src/background.js";
import { type RunningServer, startServer } from "../src/index.js";
import { scheduleRecoveredBackgroundJobs } from "../src/server-bootstrap.js";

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
	store.updateStorySettings(storyId, { gapPlanSeconds: 0 });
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

	it("可延后任务按真实间隙到期执行，服务重启后按创建时间恢复唤醒", async () => {
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		vi.setSystemTime(new Date("2026-12-11T00:00:00.000Z"));
		const store = tempStore();
		seedStory(store, "s1");
		store.updateStorySettings("s1", { gapPlanSeconds: 60 });
		const seen: number[] = [];
		const createRegistry = () =>
			createBackgroundJobRegistry({
				later: {
					tier: "deferred",
					enqueue: "settled",
					usesLlm: false,
					handler({ job }) {
						seen.push(job.id);
					},
				},
			});
		store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["later"],
			conditions: { later: "settled" },
		});
		const first = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry,
			log: () => {},
		});
		first.schedule("s1");
		await first.waitForIdle();
		expect(seen).toEqual([]);
		await first.close();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(seen).toEqual([]);

		vi.setSystemTime(new Date("2026-12-11T00:00:30.000Z"));
		const recovered = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry,
			log: () => {},
		});
		expect(scheduleRecoveredBackgroundJobs(store, recovered)).toBe(1);
		await recovered.waitForIdle();
		expect(store.listBackgroundJobs({ storyId: "s1" })[0]?.createdAt).toBe(
			"2026-12-11T00:00:00.000Z",
		);
		await vi.advanceTimersByTimeAsync(29_999);
		expect(seen).toEqual([]);
		await vi.advanceTimersByTimeAsync(2);
		await recovered.waitForIdle();
		expect(seen).toHaveLength(1);
		expect(store.countBackgroundJobs({ storyId: "s1" }).done).toBe(1);
		await recovered.close();
	});

	it("旧 deferred 任务遇到新楼层推迟间隙时不触发 setTimeout(0) 空转，且按新楼层到期执行", async () => {
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		vi.setSystemTime(new Date("2026-12-11T00:00:00.000Z"));
		const store = tempStore();
		store.createStory({ id: "s1", title: "s1" });
		store.updateStorySettings("s1", { gapPlanSeconds: 200 });
		const n1 = store.appendNode({
			id: "s1-n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第 10 楼",
		}).id;
		const seen: number[] = [];
		const logs: string[] = [];
		const createRegistry = () =>
			createBackgroundJobRegistry({
				later: {
					tier: "deferred",
					enqueue: "settled",
					usesLlm: false,
					handler({ job }) {
						seen.push(job.id);
					},
				},
			});
		store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["later"],
			conditions: { later: "settled" },
		});

		// T=100s：玩家连聊出新楼层，推迟真实间隙锚点至 T=100s
		vi.setSystemTime(new Date("2026-12-11T00:01:40.000Z"));
		store.appendNode({
			id: "s1-n2",
			storyId: "s1",
			parentId: n1,
			role: "assistant",
			raw: "第 11 楼",
		});

		// T=205s：已超过旧 job.createdAt + 200s，但距最新楼层仅 105s < 200s
		vi.setSystemTime(new Date("2026-12-11T00:03:25.000Z"));
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry,
			log: (msg) => logs.push(msg),
		});
		scheduler.schedule("s1");
		await scheduler.waitForIdle();
		expect(seen).toEqual([]);
		const logsAfterFirstRun = logs.length;

		// 推进 50 秒（至 T=255s，仍未满最新楼层 + 200s）：绝不空转重排
		await vi.advanceTimersByTimeAsync(50_000);
		expect(logs.length).toBe(logsAfterFirstRun);
		expect(seen).toEqual([]);

		// 推进至 T=300s 之后：真实间隙到期，deferred 任务正常执行
		await vi.advanceTimersByTimeAsync(46_000);
		await scheduler.waitForIdle();
		expect(seen.length).toBeGreaterThanOrEqual(1);
		expect(store.countBackgroundJobs({ storyId: "s1" }).pending).toBe(0);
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
			gapPlanSeconds: 0,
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

async function startReplayServer(
	client?: LlmStreamingClient,
): Promise<RunningServer> {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-replay-server-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const channelsFile = join(dir, "channels.yaml");
	writeFileSync(
		channelsFile,
		`channels:
  gateway:
    baseUrl: \${TEST_URL}
    apiKey: \${TEST_KEY}
models:
  main:
    id: fake-writer
    channels: [gateway]
  background:
    id: fake-bg
    channels: [gateway]
roles:
  writer: main
  settler: background
`,
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot: join(dir, "web"),
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		...(client === undefined
			? {}
			: {
					channels: {
						path: channelsFile,
						env: {
							TEST_KEY: "test-key",
							TEST_URL: "http://127.0.0.1:9/v1",
						},
						createClient: () => client,
						createBackgroundRegistry: () => createBackgroundJobRegistry({}),
					},
				}),
	});
	onTestFinished(() => running.close());
	return running;
}

function replayStreamingClient(opts: {
	readonly onComplete?: (request: LlmRequest) => Promise<LlmResult> | LlmResult;
	readonly onStream?: () => Promise<void>;
}): LlmStreamingClient {
	return {
		async complete(request) {
			if (opts.onComplete !== undefined) {
				return opts.onComplete(request);
			}
			return {
				text: "[]",
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-bg",
				channel: "gateway",
				usage: {
					promptTokens: 5,
					completionTokens: 5,
					totalTokens: 10,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: { text: "[]", reasoning: "" },
			};
		},
		stream() {
			return createEventStream(async () => {
				if (opts.onStream !== undefined) {
					await opts.onStream();
				}
				return {
					text: "回合正文",
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "fake-writer",
					channel: "gateway",
					usage: {
						promptTokens: 1,
						completionTokens: 1,
						totalTokens: 2,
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
			});
		},
	};
}

describe("P1a/06：后台健康灯与重放路由", () => {
	it("扩展 health 返回绿/红灯与 failedFloorNo，支持 deterministic 重算与 replay-runs 查询", async () => {
		const running = await startReplayServer();
		const store = running.store;
		store.createStory({ id: "s1", title: "重放路由测试" });
		const n1 = store.appendNode({
			id: "s1-n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场楼层。",
		}).id;
		const n2 = store.appendNode({
			id: "s1-n2",
			storyId: "s1",
			parentId: n1,
			role: "assistant",
			raw: "第二楼层。",
		}).id;
		store.savePlayerEdit({
			storyId: "s1",
			nodeId: n1,
			kind: "state",
			target: JSON.stringify(["mvu", "hp"]),
			value: 80,
			locked: true,
			source: "player",
		});
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: n1,
				path: ["mvu", "hp"],
				op: "set",
				value: 80,
				reason: "玩家锁定",
				source: "player",
			},
			{
				storyId: "s1",
				nodeId: n2,
				path: ["mvu", "hp"],
				op: "set",
				value: 1,
				reason: "违规覆盖",
				source: "model",
			},
		]);

		const initialRes = await fetch(
			`${running.origin}/api/stories/s1/background/health`,
		);
		expect(initialRes.status).toBe(200);
		const initialHealth = (await initialRes.json()) as BackgroundHealthView;
		expect(initialHealth.light).toBe("green");
		expect(initialHealth.staleBranches).toEqual([]);
		expect(initialHealth.activeReplay).toBeNull();

		// 构造一个失败后台任务以验证红灯与 failedFloorNo
		const jobs = store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["settle"],
			conditions: { settle: "settled" },
		});
		const job = jobs.find((item) => item.nodeId === n2);
		if (job === undefined) throw new Error("后台任务入队失败");
		store.startBackgroundJob(job.id);
		store.failBackgroundJob(job.id, {
			error: "模拟失败",
			maxAttempts: 1,
		});
		const redHealth = (await (
			await fetch(`${running.origin}/api/stories/s1/background/health`)
		).json()) as BackgroundHealthView;
		expect(redHealth.light).toBe("red");
		expect(redHealth.failedNodeId).toBe(n2);
		expect(redHealth.failedFloorNo).toBe(2);

		// 确定性重算不需要后台 LLM 客户端
		const head = store.ports.nodes.getHeadState("s1");
		const replayRes = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					startNodeId: n1,
					mode: "deterministic",
					expectedHeadId: head.headNodeId,
					expectedRevision: head.headRevision,
				}),
			},
		);
		expect(replayRes.status).toBe(200);
		const replayResult = (await replayRes.json()) as BackgroundReplayResult;
		expect(replayResult.status).toBe("committed");
		expect(replayResult.mode).toBe("deterministic");
		expect(replayResult.recomputedNodes).toBe(2);
		expect(store.getStateSnapshot(n2).state).toEqual({ mvu: { hp: 80 } });

		// 没有 channels 运行时配置时调用 mode=llm 返回 400
		const noClientRes = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId: n1, mode: "llm" }),
			},
		);
		expect(noClientRes.status).toBe(400);

		const runsRes = await fetch(
			`${running.origin}/api/stories/s1/background/replay-runs`,
		);
		expect(runsRes.status).toBe(200);
		const runsView = (await runsRes.json()) as StoryReplayRunsView;
		expect(runsView.runs[0]?.mode).toBe("deterministic");
		expect(runsView.runs[0]?.status).toBe("committed");
	});

	it("支持 llm 重放与 400/404/409 参数、路径、CAS 及并发冲突拦截", async () => {
		const turnGate = Promise.withResolvers<void>();
		const turnStarted = Promise.withResolvers<void>();
		const replayGate = Promise.withResolvers<void>();
		const replayStarted = Promise.withResolvers<void>();
		let holdReplay = false;

		const client = replayStreamingClient({
			async onComplete(req) {
				if (holdReplay) {
					holdReplay = false;
					replayStarted.resolve();
					await replayGate.promise;
				}
				if ((req.messages[0]?.content ?? "").includes("结算器")) {
					const content = req.messages.at(-1)?.content ?? "";
					const nodeId = content.includes('id="s1-n2"') ? "s1-n2" : "s1-n1";
					return {
						text: JSON.stringify([
							{
								nodeId,
								diffs: [
									{
										path: ["mvu", "hp"],
										op: "set",
										value: 75,
										confidence: 0.9,
										reason: "路由重放更新",
									},
								],
								conflicts: [],
								beatCompleted: false,
							},
						]),
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "fake-bg",
						channel: "gateway",
						usage: {
							promptTokens: 5,
							completionTokens: 5,
							totalTokens: 10,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: { text: "[]", reasoning: "" },
					};
				}
				return {
					text: "[]",
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "fake-bg",
					channel: "gateway",
					usage: {
						promptTokens: 5,
						completionTokens: 5,
						totalTokens: 10,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: { text: "[]", reasoning: "" },
				};
			},
			async onStream() {
				turnStarted.resolve();
				await turnGate.promise;
			},
		});

		const running = await startReplayServer(client);
		const store = running.store;
		store.createStory({ id: "s1", title: "冲突测试" });
		store.updateStorySettings("s1", {
			sceneLogEnabled: false,
			featureSwitches: { scribe: false },
		});
		store.createStory({ id: "s2", title: "其他故事" });
		const n1 = store.appendNode({
			id: "s1-n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第一楼",
		}).id;
		const n2 = store.appendNode({
			id: "s1-n2",
			storyId: "s1",
			parentId: n1,
			role: "assistant",
			raw: "第二楼",
		}).id;
		const branchLeaf = store.appendNode({
			id: "s1-b1",
			storyId: "s1",
			parentId: n1,
			role: "assistant",
			raw: "旁支楼",
		}).id;
		store.setHead("s1", n2);
		const otherNode = store.appendNode({
			id: "s2-n1",
			storyId: "s2",
			parentId: null,
			role: "assistant",
			raw: "别的故事",
		}).id;

		// 404：不存在或跨故事节点
		const notFound = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					startNodeId: otherNode,
					mode: "deterministic",
				}),
			},
		);
		expect(notFound.status).toBe(404);

		// 400：非当前路径节点 & 非法 mode
		const offPath = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					startNodeId: branchLeaf,
					mode: "deterministic",
				}),
			},
		);
		expect(offPath.status).toBe(400);

		const badMode = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId: n1, mode: "invalid" }),
			},
		);
		expect(badMode.status).toBe(400);

		// 409：CAS 版本不匹配
		const casConflict = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					startNodeId: n1,
					mode: "deterministic",
					expectedHeadId: branchLeaf,
				}),
			},
		);
		expect(casConflict.status).toBe(409);

		// 409：同一故事并发重放
		holdReplay = true;
		const firstReplayPromise = fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId: n1, mode: "llm" }),
			},
		);
		await replayStarted.promise;
		const secondReplay = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId: n1, mode: "llm" }),
			},
		);
		expect(secondReplay.status).toBe(409);
		replayGate.resolve();
		const firstReplay = await firstReplayPromise;
		expect(firstReplay.status).toBe(200);
		const firstResult = (await firstReplay.json()) as BackgroundReplayResult;
		expect(firstResult.status).toBe("committed");
		expect(firstResult.staleBranchHeadIds).toEqual([branchLeaf]);

		// 409：活跃回合期间禁止 llm 重放
		const turnPromise = fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "继续" }),
		});
		await turnStarted.promise;
		const duringTurn = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId: n1, mode: "llm" }),
			},
		);
		expect(duringTurn.status).toBe(409);
		turnGate.resolve();
		const turnRes = await turnPromise;
		expect(turnRes.status).toBe(200);
		await turnRes.text();
	});

	it("N-LLM 重放成功后单楼失败红灯与 3 次连续失败暂停均恢复绿灯", async () => {
		const client = replayStreamingClient({
			async onComplete(req) {
				if ((req.messages[0]?.content ?? "").includes("结算器")) {
					const content = req.messages.at(-1)?.content ?? "";
					const match = /id="([^"]+)"/.exec(content);
					const nodeId = match?.[1] ?? "s1-n1";
					return {
						text: JSON.stringify([
							{ nodeId, diffs: [], conflicts: [], beatCompleted: false },
						]),
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "fake-bg",
						channel: "gateway",
						usage: {
							promptTokens: 5,
							completionTokens: 5,
							totalTokens: 10,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: { text: "[]", reasoning: "" },
					};
				}
				return {
					text: "[]",
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "fake-bg",
					channel: "gateway",
					usage: {
						promptTokens: 5,
						completionTokens: 5,
						totalTokens: 10,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: { text: "[]", reasoning: "" },
				};
			},
			async onStream() {},
		});

		const running = await startReplayServer(client);
		const store = running.store;
		store.createStory({ id: "s1", title: "健康灯恢复测试" });
		store.updateStorySettings("s1", {
			sceneLogEnabled: false,
			featureSwitches: { scribe: false },
		});
		const n1 = store.appendNode({
			id: "s1-n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第一楼。",
		}).id;
		const n2 = store.appendNode({
			id: "s1-n2",
			storyId: "s1",
			parentId: n1,
			role: "assistant",
			raw: "第二楼。",
		}).id;
		const n3 = store.appendNode({
			id: "s1-n3",
			storyId: "s1",
			parentId: n2,
			role: "assistant",
			raw: "第三楼。",
		}).id;

		// 场景 A：n1/n3 已完成、单楼 n2 失败 -> 红灯 -> N-LLM 重放 -> 绿灯
		store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["settle"],
			conditions: { settle: "settled" },
		});
		const settleJobs = store.listBackgroundJobs({
			storyId: "s1",
			kinds: ["settle"],
		});
		const n1Settle = settleJobs.find((item) => item.nodeId === n1);
		const n2Settle = settleJobs.find((item) => item.nodeId === n2);
		const n3Settle = settleJobs.find((item) => item.nodeId === n3);
		if (
			n1Settle === undefined ||
			n2Settle === undefined ||
			n3Settle === undefined
		) {
			throw new Error("settle 任务入队失败");
		}
		store.startBackgroundJob(n1Settle.id);
		store.finishBackgroundJob(n1Settle.id);
		store.startBackgroundJob(n3Settle.id);
		store.finishBackgroundJob(n3Settle.id);
		store.startBackgroundJob(n2Settle.id);
		store.failBackgroundJob(n2Settle.id, {
			error: "单楼失败",
			maxAttempts: 1,
		});

		const singleRed = (await (
			await fetch(`${running.origin}/api/stories/s1/background/health`)
		).json()) as BackgroundHealthView;
		expect(singleRed.light).toBe("red");
		expect(singleRed.failedNodeId).toBe(n2);

		const singleReplayRes = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId: n2, mode: "llm" }),
			},
		);
		expect(singleReplayRes.status).toBe(200);
		const singleGreen = (await (
			await fetch(`${running.origin}/api/stories/s1/background/health`)
		).json()) as BackgroundHealthView;
		expect(singleGreen.light).toBe("green");
		expect(singleGreen.failedNodeId).toBeNull();
		expect(singleGreen.error).toBeNull();

		// 场景 B：3 次连续渠道失败触发暂停 -> N-LLM 重放 -> paused=false 且绿灯
		const channelErr =
			"模型 deepseek/v4 的所有渠道都失败了：bg：429 rate_limit";
		store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["events"],
			conditions: { events: "settled" },
		});
		for (const nodeId of [n1, n2, n3]) {
			const job = store
				.listBackgroundJobs({ storyId: "s1", kinds: ["events"] })
				.find((item) => item.nodeId === nodeId);
			if (job === undefined) throw new Error("events 任务入队失败");
			store.startBackgroundJob(job.id);
			store.failBackgroundJob(job.id, { error: channelErr, maxAttempts: 1 });
		}

		const pausedRed = (await (
			await fetch(`${running.origin}/api/stories/s1/background/health`)
		).json()) as BackgroundHealthView;
		expect(pausedRed.paused).toBe(true);
		expect(pausedRed.light).toBe("red");

		const pauseReplayRes = await fetch(
			`${running.origin}/api/stories/s1/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId: n1, mode: "llm" }),
			},
		);
		expect(pauseReplayRes.status).toBe(200);
		const pauseGreen = (await (
			await fetch(`${running.origin}/api/stories/s1/background/health`)
		).json()) as BackgroundHealthView;
		expect(pauseGreen.paused).toBe(false);
		expect(pauseGreen.light).toBe("green");
		expect(pauseGreen.failedNodeId).toBeNull();
		expect(pauseGreen.error).toBeNull();
	});
});
