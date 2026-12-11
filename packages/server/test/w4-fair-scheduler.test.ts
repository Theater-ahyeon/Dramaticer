import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type BackgroundJobContext,
	type BackgroundJobRegistry,
	type LlmClient,
	StoryStore,
	createBackgroundJobRegistry,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type BackgroundRuntimeSource,
	BackgroundScheduler,
	DEFAULT_FAIR_BUCKET_SLICE,
} from "../src/background.js";

const unusedClient: LlmClient = {
	async complete() {
		throw new Error("公平调度单测不发起模型请求");
	},
};

function tempStore(): StoryStore {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-w4-fair-sched-"));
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

function seedStoryWithFloors(
	store: StoryStore,
	storyId: string,
	floors: number,
): void {
	store.createStory({ id: storyId, title: storyId });
	store.updateStorySettings(storyId, { gapPlanSeconds: 0 });
	let parentId: string | null = null;
	for (let i = 1; i <= floors; i += 1) {
		const node = store.appendNode({
			storyId,
			parentId,
			role: "assistant",
			raw: `${storyId} 第 ${i} 楼`,
		});
		parentId = node.id;
	}
}

function registryOf(
	handler: (context: BackgroundJobContext) => Promise<void> | void,
): BackgroundJobRegistry {
	return createBackgroundJobRegistry({
		step: { handler, enqueue: "settled", usesLlm: false },
	});
}

describe("W4-A 按故事公平分桶后台调度器（BackgroundScheduler）", () => {
	it("故事 A 有 10 条积压、故事 B 有 2 条任务时，按公平时间片轮转执行 B 而无需等待 A 全部排干", async () => {
		const store = tempStore();
		seedStoryWithFloors(store, "story-A", 10);
		seedStoryWithFloors(store, "story-B", 2);

		const executionOrder: string[] = [];
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			createRegistry: () =>
				registryOf(async ({ job }) => {
					executionOrder.push(job.storyId);
					await Promise.resolve();
				}),
			log: () => {},
		});

		// 先排 A（10 条积压）再立刻排 B（2 条）：A 执行一个公平时间片（2 条）后必须轮转给 B，绝不先排干 A 的 10 条
		scheduler.schedule("story-A");
		scheduler.schedule("story-B");
		await scheduler.waitForIdle();

		expect(executionOrder).toHaveLength(12);
		expect(executionOrder.filter((id) => id === "story-A")).toHaveLength(10);
		expect(executionOrder.filter((id) => id === "story-B")).toHaveLength(2);

		const firstBIndex = executionOrder.indexOf("story-B");
		const lastBIndex = executionOrder.lastIndexOf("story-B");
		const lastAIndex = executionOrder.lastIndexOf("story-A");
		// B 必须在 A 完成首轮公平时间片（默认 2 条）之后立刻介入，远早于 A 的第 10 条结束
		expect(firstBIndex).toBe(DEFAULT_FAIR_BUCKET_SLICE);
		expect(lastBIndex).toBeLessThan(lastAIndex);
		expect(lastBIndex).toBeLessThan(6);

		await scheduler.close();
	});

	it("公平轮转时仍严格遵守 isStoryBusy 避让不变量且不卡死泵（#startPump 同步跳过重入保护）", async () => {
		const store = tempStore();
		seedStoryWithFloors(store, "story-A", 4);
		seedStoryWithFloors(store, "story-B", 2);

		const busyStories = new Set<string>(["story-A", "story-B"]);
		const executionOrder: string[] = [];
		const scheduler = new BackgroundScheduler({
			store,
			runtime: runtimeSource(),
			isStoryBusy: (storyId) => busyStories.has(storyId),
			createRegistry: () =>
				registryOf(({ job }) => {
					executionOrder.push(job.storyId);
				}),
			log: () => {},
		});

		// 两个故事都 busy：同步跳过后泵必须干净退出，不卡死后续调度
		scheduler.schedule("story-A");
		scheduler.schedule("story-B");
		await scheduler.waitForIdle();
		expect(executionOrder).toEqual([]);

		// 仅释放 story-B：story-A 继续避让，story-B 正常执行
		busyStories.delete("story-B");
		scheduler.schedule("story-A");
		scheduler.schedule("story-B");
		await scheduler.waitForIdle();
		expect(executionOrder).toEqual(["story-B", "story-B"]);
		expect(store.countBackgroundJobs({ storyId: "story-A" }).done).toBe(0);

		// 释放 story-A：story-A 随后恢复执行完 4 条
		busyStories.delete("story-A");
		scheduler.schedule("story-A");
		await scheduler.waitForIdle();
		expect(executionOrder.filter((id) => id === "story-A")).toHaveLength(4);

		await scheduler.close();
	});
});
