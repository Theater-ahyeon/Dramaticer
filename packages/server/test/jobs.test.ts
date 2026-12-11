import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	appendBackgroundBudgetEvents,
	createBackgroundJobRegistry,
	drainBackgroundJobs,
	parseChannelsConfig,
} from "@dramaticer/core";
import type { StoryJobsView } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-jobs-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function writeWeb(root: string): void {
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, "index.html"), "<!doctype html><title>应用</title>");
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	writeWeb(webRoot);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => undefined,
	});
	onTestFinished(() => running.close());
	return running;
}

describe("GET /api/stories/:id/jobs", () => {
	it("返回各状态计数与最近的失败错误", async () => {
		const running = await startTestServer();
		const store = running.store;
		store.createStory({ id: "s1", title: "测试故事" });
		store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场",
		});
		const [job] = store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["probe"],
			conditions: { probe: "settled" },
			createdAt: "2026-11-08T00:00:00.000Z",
		});
		if (job === undefined) throw new Error("测试任务没有入队");
		store.startBackgroundJob(job.id, "2026-11-08T00:00:01.000Z");
		store.failBackgroundJob(job.id, {
			error: "模拟失败",
			maxAttempts: 1,
			finishedAt: "2026-11-08T00:00:02.000Z",
		});

		const response = await fetch(`${running.origin}/api/stories/s1/jobs`);
		expect(response.status).toBe(200);
		const view = (await response.json()) as StoryJobsView;
		expect(view.storyId).toBe("s1");
		expect(view.counts).toEqual({
			pending: 0,
			running: 0,
			done: 0,
			failed: 1,
			discarded: 0,
		});
		expect(view.recentErrors).toEqual([
			{
				jobId: job.id,
				nodeId: job.nodeId,
				kind: "probe",
				status: "failed",
				attempts: 1,
				error: "模拟失败",
				recordedAt: "2026-11-08T00:00:02.000Z",
			},
		]);
	});

	it("按实际模型调用分三类：每楼预算、一次性导入、插图", async () => {
		const running = await startTestServer();
		const store = running.store;
		store.createStory({ id: "s1", title: "测试故事" });
		store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场",
		});
		const run = (
			kind: string,
			condition: "settled" | "story",
			calls: number,
			tokens: number,
		) => {
			const [job] =
				condition === "story"
					? store.enqueueStoryBackgroundJobs({
							storyId: "s1",
							kinds: [kind],
							createdAt: "2026-11-24T00:00:00.000Z",
						})
					: store.enqueueMissingBackgroundJobs({
							storyId: "s1",
							kinds: [kind],
							conditions: { [kind]: "settled" },
							createdAt: "2026-11-24T00:00:00.000Z",
						});
			if (job === undefined) throw new Error(`${kind} 没有入队`);
			store.startBackgroundJob(job.id);
			store.addBackgroundJobUsage(job.id, { calls, tokens });
			store.finishBackgroundJob(job.id);
		};
		run("scene_log", "settled", 1, 400);
		run("scene_archive", "story", 1, 600);
		run("opening", "story", 2, 900);
		run("illustrate", "story", 1, 0);
		// 不调模型的任务（向量入库）不算调用。
		run("embeddings", "settled", 0, 0);

		const view = (await (
			await fetch(`${running.origin}/api/stories/s1/jobs`)
		).json()) as StoryJobsView;
		expect(view.calls).toEqual({
			perFloor: 2,
			oneTime: 2,
			images: 1,
			floors: 1,
			perFloorTokens: 1000,
			oneTimeTokens: 900,
		});
		expect(view.budget).toMatchObject({
			confirmedFloors: 0,
			budgetFloors: 1,
			regularUsed: 2,
			regularLimit: 2,
			remainingRegular: 0,
			exemptUsed: { import: 2, illustration: 1, replay: 0, total: 3 },
		});
	});

	it("budget 字段按 I11 口径分栏统计常规配额、三类豁免与延后事件", async () => {
		const running = await startTestServer();
		const store = running.store;
		store.createStory({ id: "s1", title: "I11 检视器分栏" });
		const a0 = store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场",
		});
		store.appendNode({
			storyId: "s1",
			parentId: a0.id,
			role: "user",
			raw: "推进",
		});
		const record = (kind: string, calls: number) => {
			const [job] = store.enqueueStoryBackgroundJobs({
				storyId: "s1",
				kinds: [kind],
				createdAt: "2026-12-03T10:00:00.000Z",
			});
			if (job === undefined) throw new Error(`${kind} 没有入队`);
			store.startBackgroundJob(job.id);
			store.addBackgroundJobUsage(job.id, { calls, tokens: calls * 100 });
			store.finishBackgroundJob(job.id);
		};
		record("scene_log", 2);
		record("canon_extract", 4);
		record("image_generate", 2);
		record("replay_settle", 3);
		appendBackgroundBudgetEvents(store, "s1", [
			{
				kind: "prepare",
				nodeId: a0.id,
				category: "regular",
				code: "budget_exhausted",
				reason: "I11 后台预算已达上限（已用 2 / 上限 2），已延后 prepare",
				regularUsed: 2,
				regularLimit: 2,
				at: "2026-12-03T10:00:05.000Z",
			},
		]);

		const view = (await (
			await fetch(`${running.origin}/api/stories/s1/jobs`)
		).json()) as StoryJobsView;
		expect(view.budget).toEqual({
			computeProfile: "lean",
			uncapped: false,
			confirmedFloors: 1,
			budgetFloors: 1,
			regularUsed: 2,
			regularLimit: 2,
			remainingRegular: 0,
			exemptUsed: {
				import: 4,
				illustration: 2,
				replay: 3,
				total: 9,
			},
			floorAutoRetries: {},
			recentEvents: [
				{
					kind: "prepare",
					nodeId: a0.id,
					category: "regular",
					code: "budget_exhausted",
					reason: "I11 后台预算已达上限（已用 2 / 上限 2），已延后 prepare",
					regularUsed: 2,
					regularLimit: 2,
					at: "2026-12-03T10:00:05.000Z",
				},
			],
		});
	});

	it("故事不存在返回 404，非 GET 返回 405", async () => {
		const running = await startTestServer();
		const missing = await fetch(`${running.origin}/api/stories/missing/jobs`);
		expect(missing.status).toBe(404);
		const wrongMethod = await fetch(
			`${running.origin}/api/stories/missing/jobs`,
			{
				method: "POST",
			},
		);
		expect(wrongMethod.status).toBe(405);
	});

	it("使用活动 BackgroundJobRegistry 对自定义 budgetCategory 与 image_organize 保持与 drain 一致", async () => {
		const dir = tempDir();
		const webRoot = join(dir, "web");
		writeWeb(webRoot);
		const customRegistry = createBackgroundJobRegistry({
			book_ingest: {
				enqueue: "story",
				tier: "gap",
				budgetCategory: "exempt_import",
				needsRun: () => false,
				async handler({ client }) {
					await client.complete({
						messages: [{ role: "user", content: "ingest" }],
					});
				},
			},
		});
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => undefined,
			channels: {
				load: async () =>
					parseChannelsConfig(
						`
channels:
  c1:
    api: openai-completions
    baseUrl: http://127.0.0.1:9
    apiKey: "\${TEST_KEY}"
models:
  main:
    id: fake
    channels: [c1]
roles:
  writer: main
`,
						{ TEST_KEY: "test" },
					),
				createBackgroundRegistry: () => customRegistry,
			},
		});
		onTestFinished(() => running.close());
		const store = running.store;
		store.createStory({ id: "s1", title: "自定义注册表口径" });
		store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场",
		});
		const [ingest] = store.enqueueStoryBackgroundJobs({
			storyId: "s1",
			kinds: ["book_ingest"],
		});
		if (ingest === undefined) throw new Error("未入队");
		const drain = await drainBackgroundJobs({
			store,
			registry: customRegistry,
			client: {
				async complete() {
					return {
						text: "ok",
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "m",
						channel: "c",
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
				},
			},
			storyId: "s1",
			kinds: ["book_ingest"],
		});

		const [organize] = store.enqueueStoryBackgroundJobs({
			storyId: "s1",
			kinds: ["image_organize"],
		});
		if (organize === undefined) throw new Error("未入队");
		store.startBackgroundJob(organize.id);
		store.addBackgroundJobUsage(organize.id, { calls: 1, tokens: 50 });
		store.finishBackgroundJob(organize.id);

		const view = (await (
			await fetch(`${running.origin}/api/stories/s1/jobs`)
		).json()) as StoryJobsView;
		expect(drain.budget?.exemptUsed.import).toBe(1);
		expect(view.budget?.exemptUsed.import).toBe(1);
		expect(view.budget?.exemptUsed.illustration).toBe(1);
		expect(view.budget?.regularUsed).toBe(0);
		expect(view.calls.oneTime).toBe(1);
		expect(view.calls.perFloor).toBe(0);
		expect(view.calls.images).toBe(1);
	});
});

describe("服务启动时的后台任务恢复", () => {
	it("把上一个进程遗留的 running 任务退回待办", async () => {
		const dir = tempDir();
		const dbPath = join(dir, "story.db");
		const webRoot = join(dir, "web");
		writeWeb(webRoot);
		const first = await startServer({
			dbPath,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => undefined,
		});
		first.store.createStory({ id: "s1", title: "测试故事" });
		first.store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场",
		});
		const [job] = first.store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["probe"],
			conditions: { probe: "settled" },
			createdAt: "2026-11-08T00:00:00.000Z",
		});
		if (job === undefined) throw new Error("测试任务没有入队");
		first.store.startBackgroundJob(job.id, "2026-11-08T00:00:01.000Z");
		expect(first.store.getBackgroundJob(job.id)?.status).toBe("running");
		await first.close();

		const second = await startServer({
			dbPath,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => undefined,
		});
		onTestFinished(() => second.close());
		expect(second.store.getBackgroundJob(job.id)).toMatchObject({
			status: "pending",
			attempts: 0,
			startedAt: null,
			finishedAt: null,
		});
	});
});
