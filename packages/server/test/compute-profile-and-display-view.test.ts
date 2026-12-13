import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
	StoryStore,
	createDefaultBackgroundJobRegistry,
	emptyHostExtensions,
	readBackgroundBudgetSnapshot,
	readRuntimeComputeProfile,
} from "@dramaticer/core";
import type {
	StoryDisplayViewResponse,
	StoryOverviewView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	fetchRuntimeComputeProfile,
	loadRuntimeComputeProfile,
	persistRuntimeComputeProfile,
	saveRuntimeComputeProfile,
} from "../../web/src/lib/compute-profile.js";
import {
	AssistantCompactionCoordinator,
	AssistantRunCoordinator,
} from "../src/assistant.js";
import { BackgroundScheduler } from "../src/background.js";
import { handleNextStoryRoute } from "../src/routes-next.js";
import type { ApiRouteOptions } from "../src/routes.js";
import { TurnCoordinator, TurnRunRegistry } from "../src/turns.js";

function openTempStore(prefix: string): StoryStore {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

function createMemoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => {
			map.set(k, v);
		},
		removeItem: (k: string) => {
			map.delete(k);
		},
		clear: () => map.clear(),
	};
}

async function startNextRoutesServer(store: StoryStore): Promise<{
	readonly origin: string;
	readonly scheduledStoryIds: string[];
}> {
	const scheduledStoryIds: string[] = [];
	const scheduler = new BackgroundScheduler({
		store,
		runtime: {
			get: async () => ({
				backgroundClient: null,
				plannerClient: null,
				embedder: null,
			}),
		},
		log: () => {},
	});
	const originalSchedule = scheduler.schedule.bind(scheduler);
	scheduler.schedule = (storyId: string) => {
		scheduledStoryIds.push(storyId);
		originalSchedule(storyId);
	};
	onTestFinished(async () => {
		await scheduler.close();
	});
	const routeOpts: ApiRouteOptions = {
		store,
		maxJsonBodyBytes: 1024 * 1024,
		runtime: null,
		assistantRuntime: null,
		assistantRuns: new AssistantRunCoordinator(),
		assistantCompactions: new AssistantCompactionCoordinator(),
		loadDocsIndex: async () => ({
			version: 1,
			root: "",
			generatedAt: "",
			documents: [],
		}),
		assistantSearch: null,
		turns: new TurnCoordinator(),
		runs: new TurnRunRegistry(),
		scheduler,
		log: () => {},
		heartbeatMs: 5_000,
		channelsPath: null,
		channelsEnv: {},
		envFile: null,
		imagesMediaDir: "",
		createChannel: () => {
			throw new Error("unused in test");
		},
		extensions: emptyHostExtensions<StoryStore>(),
	};

	const srv = http.createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const parts = url.pathname
			.replace(/^\/api\/?/, "")
			.split("/")
			.filter(Boolean);
		const storyId = parts[1] ?? "";
		handleNextStoryRoute(
			req,
			res,
			req.method ?? "GET",
			routeOpts,
			storyId,
			parts,
			url,
		)
			.then((handled) => {
				if (!handled && !res.writableEnded) {
					res.writeHead(404, { "content-type": "application/json" });
					res.end(
						JSON.stringify({ error: { code: "not_found", message: "404" } }),
					);
				}
			})
			.catch((err: { status?: number; code?: string; message?: string }) => {
				if (!res.writableEnded) {
					res.writeHead(err.status ?? 500, {
						"content-type": "application/json",
					});
					res.end(
						JSON.stringify({
							error: {
								code: err.code ?? "internal",
								message: err.message ?? String(err),
							},
						}),
					);
				}
			});
	});
	await new Promise<void>((resolve) =>
		srv.listen(0, "127.0.0.1", () => resolve()),
	);
	const addr = srv.address() as AddressInfo;
	onTestFinished(
		() => new Promise<void>((resolve) => srv.close(() => resolve())),
	);
	return { origin: `http://127.0.0.1:${addr.port}`, scheduledStoryIds };
}

describe("活线接线：compute-profile 后端持久化驱动 I11 间隙预算 + display-view 文本变换", () => {
	it("web compute-profile 真实读写后端接口、严守 I11 手动切换，并实时驱动后端间隙调度预算", async () => {
		const store = openTempStore(".tmp-compute-profile-wire-");
		const story = store.createStory({ title: "算力档位活线测试" });
		const u1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "第一轮输入",
		});
		store.appendNode({
			storyId: story.id,
			parentId: u1.id,
			role: "assistant",
			raw: "第一轮回复",
		});

		const { origin, scheduledStoryIds } = await startNextRoutesServer(store);
		const boundFetch = (path: string, init?: RequestInit) =>
			fetch(`${origin}${path}`, init);
		const memStorage = createMemoryStorage();
		const registry = createDefaultBackgroundJobRegistry();

		// 1) 默认 lean（每楼 2 次）
		const initial = await fetchRuntimeComputeProfile(story.id, {
			fetch: boundFetch,
			storage: memStorage,
		});
		expect(initial.profile).toBe("lean");
		expect(initial.callsPerFloor).toBe(2);
		expect(
			readBackgroundBudgetSnapshot(store, story.id, registry).regularLimit,
		).toBe(2);

		// 2) 后端接口同样严守 I11：manualByPlayer=false 拒绝切至 rich
		const rejected = await fetch(
			`${origin}/api/stories/${story.id}/background/compute-profile`,
			{
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ profile: "rich", manualByPlayer: false }),
			},
		);
		expect(rejected.status).toBe(403);
		expect(readRuntimeComputeProfile(store, story.id)).toBe("lean");

		// 3) 玩家手动切换至 rich -> 持久化到 SQLite -> 触发 scheduler.schedule -> 后端预算变为 6 次/楼
		const rich = await persistRuntimeComputeProfile("rich", {
			storyId: story.id,
			manualByPlayer: true,
			fetch: boundFetch,
			storage: memStorage,
		});
		expect(rich.profile).toBe("rich");
		expect(rich.callsPerFloor).toBe(6);
		expect(readRuntimeComputeProfile(store, story.id)).toBe("rich");
		expect(scheduledStoryIds).toContain(story.id);
		const richBudget = readBackgroundBudgetSnapshot(store, story.id, registry);
		expect(richBudget.computeProfile).toBe("rich");
		expect(richBudget.regularLimit).toBe(6);

		// 4) 清空 localStorage 后仍可从后端真源恢复
		memStorage.clear();
		expect(loadRuntimeComputeProfile(story.id, memStorage)).toBe("lean");
		const hydrated = await fetchRuntimeComputeProfile(story.id, {
			fetch: boundFetch,
			storage: memStorage,
		});
		expect(hydrated.profile).toBe("rich");
		expect(loadRuntimeComputeProfile(story.id, memStorage)).toBe("rich");

		// 5) 兼容旧同步入口 saveRuntimeComputeProfile 也能触发后台持久化到 abundant
		const syncSaved = saveRuntimeComputeProfile("abundant", {
			manualByPlayer: true,
			storyId: story.id,
			storage: memStorage,
			fetch: boundFetch,
		});
		expect(syncSaved).toBe("abundant");
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(readRuntimeComputeProfile(store, story.id)).toBe("abundant");
		const abundantBudget = readBackgroundBudgetSnapshot(
			store,
			story.id,
			registry,
		);
		expect(abundantBudget.computeProfile).toBe("abundant");
		expect(abundantBudget.uncapped).toBe(true);
	});

	it("display-view 与 overview 路由应用 display text_transforms 且绝不修改 node.raw（I4 / I8）", async () => {
		const store = openTempStore(".tmp-display-view-wire-");
		const story = store.createStory({ title: "显示视图测试" });
		const rawReply = "<ooc>作者注释</ooc>码头雾色渐浓，[代号A]缓缓走近。";
		const u1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "观察码头。",
		});
		const a1 = store.appendNode({
			storyId: story.id,
			parentId: u1.id,
			role: "assistant",
			raw: rawReply,
		});

		store.createTextTransform({
			id: "tx-display-clean",
			name: "隐藏 OOC 并替换代号",
			findRegex: "<ooc>[\\s\\S]*?</ooc>",
			replaceString: "",
			displayOnly: true,
			placement: ["display"],
			sortOrder: 1,
		});
		store.createTextTransform({
			id: "tx-display-alias",
			name: "替换展示代号",
			findRegex: "\\[代号A\\]",
			replaceString: "沈渡",
			displayOnly: true,
			placement: ["display"],
			sortOrder: 2,
		});
		store.createTextTransform({
			id: "tx-prompt-only-ignored",
			name: "仅 Prompt 生效规则",
			findRegex: "码头",
			replaceString: "禁区",
			promptOnly: true,
			placement: ["prompt"],
			sortOrder: 3,
		});

		const { origin } = await startNextRoutesServer(store);
		const viewRes = await fetch(
			`${origin}/api/stories/${story.id}/display-view`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ nodeIds: [a1.id] }),
			},
		);
		expect(viewRes.status).toBe(200);
		const view = (await viewRes.json()) as StoryDisplayViewResponse;
		expect(view.floors[0]?.displayText).toBe("码头雾色渐浓，沈渡缓缓走近。");

		const overviewRes = await fetch(
			`${origin}/api/stories/${story.id}/overview`,
		);
		expect(overviewRes.status).toBe(200);
		const overview = (await overviewRes.json()) as StoryOverviewView;
		expect(overview.recap).toContain("沈渡缓缓走近");
		expect(overview.recap).not.toContain("作者注释");
		expect(overview.recap).not.toContain("禁区");

		// I4 原文零修改
		expect(store.getNode(a1.id)?.raw).toBe(rawReply);
	});
});
