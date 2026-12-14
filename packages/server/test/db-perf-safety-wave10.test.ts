import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createBackgroundJobRegistry,
	emptyHostExtensions,
} from "@dramaticer/core";
import type {
	RestoreSafetySnapshotResult,
	SafetySnapshotsListView,
	StoryFloorsView,
	StoryJobsView,
	StoryPath,
	StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function bootTestServer() {
	const dir = makeTempDir(".tmp-w10a-srv-");
	const webRoot = join(dir, "web");
	const dbPath = join(dir, "dramaticer.db");
	const imagesMediaDir = join(dir, "images");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(imagesMediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>w10</title>",
	);
	const server = await startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => undefined,
		images: { path: join(dir, "images.yaml"), mediaDir: imagesMediaDir },
		extensions: emptyHostExtensions(),
		channels: {
			load: async () => ({
				channels: new Map(),
				models: new Map(),
				roles: new Map(),
				embeddings: new Map(),
				reranker: null,
			}),
			createBackgroundRegistry: () => createBackgroundJobRegistry({}),
		},
	});
	onTestFinished(() => server.close());
	return { dir, dbPath, server, url: server.origin };
}

describe("Wave 10A Server：优化读路径与高风险操作自动安全点端到端回归", () => {
	it("GET /api/stories、/path 分页、/jobs SQL 聚合与 /floors 批量读取返回完整一致数据", async () => {
		const { server, url } = await bootTestServer();
		const store = server.store;
		store.createStory({ id: "s-perf", title: "长程测试故事" });

		let parentId: string | null = null;
		let lastAsstId = "";
		for (let i = 1; i <= 100; i += 1) {
			const role = i % 2 === 1 ? "user" : "assistant";
			const id = `f-${String(i).padStart(3, "0")}`;
			store.appendNode({
				id,
				storyId: "s-perf",
				parentId,
				role,
				raw:
					role === "assistant"
						? `助手第 ${i} 楼正文，雾色漫过石桥。`
						: `玩家第 ${i} 楼输入`,
				createdAt: new Date(
					Date.UTC(2026, 5, 1, 0, 0, 0) + i * 1000,
				).toISOString(),
			});
			parentId = id;
			if (role === "assistant") lastAsstId = id;
		}
		store.saveSceneLog({
			nodeId: lastAsstId,
			storyId: "s-perf",
			beat: "石桥会面",
			present: ["林雪", "主角"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendStateDiff({
			storyId: "s-perf",
			nodeId: lastAsstId,
			path: ["location"],
			op: "set",
			value: "石桥",
			source: "model",
		});
		store.saveDirectorDecision({
			nodeId: "f-099",
			storyId: "s-perf",
			directive: null,
			mechanisms: [{ name: "pace", triggered: false, reason: "自然推进" }],
			signals: {},
		});
		store.saveTurnTrace({
			nodeId: lastAsstId,
			storyId: "s-perf",
			parentNodeId: "f-099",
			createdAt: "2026-06-01T00:02:00.000Z",
			templateId: "default",
			turnMode: "fast",
			profile: "native",
			context: {
				budgetTokens: 4096,
				totalTokens: 200,
				entries: [],
			},
			llm: {
				role: "writer",
				model: "mock-m",
				channel: "ch",
				stopReason: "stop",
				finishReason: "stop",
				truncations: [],
				usage: {
					promptTokens: 200,
					completionTokens: 80,
					totalTokens: 280,
					reasoningTokens: null,
					cachedTokens: 100,
				},
				attempts: 1,
				rounds: 1,
				cached: false,
			},
			tools: {
				transport: "native",
				rounds: 0,
				maxRounds: 3,
				capped: false,
				calls: [],
				rejected: [],
			},
			structured: {
				mode: "text-tags",
				acceptedStateUpdates: 0,
				acceptedNotes: 0,
				issues: [],
			},
			timing: { firstTokenMs: 120, durationMs: 420 },
			deep: null,
			run: null,
		});

		// 入队并记录后台任务用量与报错
		const jobs = store.enqueueMissingBackgroundJobs({
			storyId: "s-perf",
			kinds: ["scene_log", "events"],
			conditions: { scene_log: "settled", events: "settled" },
		});
		const j0 = jobs[0];
		if (!j0) throw new Error("后台任务未入队");
		store.startBackgroundJob(j0.id, "2026-06-01T01:00:00.000Z");
		store.addBackgroundJobUsage(j0.id, { calls: 2, tokens: 600 });
		store.failBackgroundJob(j0.id, {
			error: "模型超时",
			maxAttempts: 1,
			finishedAt: "2026-06-01T01:01:00.000Z",
		});

		// 1. GET /api/stories（轻 CTE + 仅读末助手楼层摘要）
		const storiesRes = await fetch(`${url}/api/stories`);
		expect(storiesRes.status).toBe(200);
		const stories = (await storiesRes.json()) as StoryView[];
		expect(stories).toHaveLength(1);
		expect(stories[0]?.floors).toBe(100);
		expect(stories[0]?.recap).toContain("助手第 100 楼正文");

		// 2. GET /api/stories/:id/path 分页
		const p1Res = await fetch(`${url}/api/stories/s-perf/path?limit=20`);
		expect(p1Res.status).toBe(200);
		const p1 = (await p1Res.json()) as StoryPath;
		expect(p1.nodes).toHaveLength(20);
		expect(p1.hasMore).toBe(true);
		expect(p1.nodes[0]?.id).toBe("f-081");
		expect(p1.nodes[19]?.id).toBe("f-100");

		const p2Res = await fetch(
			`${url}/api/stories/s-perf/path?limit=20&before=f-081`,
		);
		expect(p2Res.status).toBe(200);
		const p2 = (await p2Res.json()) as StoryPath;
		expect(p2.nodes[0]?.id).toBe("f-061");
		expect(p2.nodes[19]?.id).toBe("f-080");

		// 3. GET /api/stories/:id/jobs（SQL 计数与聚合）
		const jobsRes = await fetch(`${url}/api/stories/s-perf/jobs`);
		expect(jobsRes.status).toBe(200);
		const jobsView = (await jobsRes.json()) as StoryJobsView;
		expect(jobsView.calls.floors).toBe(50);
		expect(jobsView.calls.perFloor).toBe(2);
		expect(jobsView.calls.perFloorTokens).toBe(600);
		expect(jobsView.recentErrors).toHaveLength(1);
		expect(jobsView.recentErrors[0]?.error).toBe("模型超时");
		expect(jobsView.budget?.regularUsed).toBe(2);

		// 4. GET /api/stories/:id/floors（4 次批量查询拼出完整楼层批注与开销）
		const floorsRes = await fetch(`${url}/api/stories/s-perf/floors`);
		expect(floorsRes.status).toBe(200);
		const floorsView = (await floorsRes.json()) as StoryFloorsView;
		expect(floorsView.floors).toHaveLength(80);
		expect(floorsView.floors[0]?.no).toBe(21);
		const lastFloor = floorsView.floors[79];
		if (!lastFloor) throw new Error("缺少末楼视图");
		expect(lastFloor.nodeId).toBe("f-100");
		expect(lastFloor.cost?.input).toBe(200);
		expect(lastFloor.cost?.output).toBe(80);
		expect(lastFloor.notes.some((n) => n.title.includes("导演"))).toBe(true);
		expect(lastFloor.notes.some((n) => n.text.includes("石桥"))).toBe(true);
	});

	it("重放、清空沙箱、批量归档自动创建安全点；支持列表查询、路径穿越拦截与一键回滚", async () => {
		const { dir, server, url } = await bootTestServer();
		const store = server.store;
		store.createStory({ id: "s-a", title: "故事甲" });
		store.createStory({ id: "s-b", title: "故事乙" });
		const n1 = store.appendNode({
			id: "na-1",
			storyId: "s-a",
			parentId: null,
			role: "assistant",
			raw: "故事甲开场。",
		});
		store.setSandboxStorageItem("s-a", "local", "flag", "alive");

		// 1. 重放记忆（deterministic）触发 replay 安全点
		const replayRes = await fetch(`${url}/api/stories/s-a/background/replay`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ startNodeId: n1.id, mode: "deterministic" }),
		});
		expect(replayRes.status).toBe(200);

		// 2. 清空沙箱存储触发 sandbox_clear 安全点
		const purgeRes = await fetch(
			`${url}/api/stories/s-a/sandbox/storage?confirm=true`,
			{
				method: "DELETE",
			},
		);
		expect(purgeRes.status).toBe(200);
		expect(store.listSandboxStorage("s-a")).toHaveLength(0);

		// 3. 连续批量归档 2 个故事：首个请求触发 archive 安全点，短窗口内第二个请求合并复用，保住归档前全部故事
		const delA = await fetch(`${url}/api/stories/s-a`, { method: "DELETE" });
		expect(delA.status).toBe(200);
		const delB = await fetch(`${url}/api/stories/s-b`, { method: "DELETE" });
		expect(delB.status).toBe(200);
		expect(store.listStories({ archived: "active" })).toHaveLength(0);

		// 查询安全点列表
		const listRes = await fetch(`${url}/api/backup/safety-snapshots`);
		expect(listRes.status).toBe(200);
		const listText = await listRes.text();
		// I2：响应不得泄露绝对磁盘路径
		expect(listText).not.toContain(dir);
		const listView = JSON.parse(listText) as SafetySnapshotsListView;
		expect(listView.fileBacked).toBe(true);
		expect(listView.maxKeep).toBe(3);
		expect(listView.snapshots).toHaveLength(3);
		expect(listView.snapshots.map((s) => s.reason)).toEqual([
			"archive",
			"sandbox_clear",
			"replay",
		]);

		// 路径穿越与不存在文件名拦截
		const badRes = await fetch(
			`${url}/api/backup/safety-snapshots/${encodeURIComponent("../dramaticer.db")}/restore`,
			{ method: "POST" },
		);
		expect(badRes.status).toBe(400);

		const missingRes = await fetch(
			`${url}/api/backup/safety-snapshots/safety-20260101T000000000Z-0001-manual.sqlite/restore`,
			{ method: "POST" },
		);
		expect(missingRes.status).toBe(404);

		// 回滚到归档前的 archive 安全点 -> 故事甲、乙均恢复在架
		const archiveSnap = listView.snapshots[0];
		if (!archiveSnap) throw new Error("缺少 archive 安全点");
		const restoreArchiveRes = await fetch(
			`${url}/api/backup/safety-snapshots/${encodeURIComponent(archiveSnap.name)}/restore`,
			{ method: "POST" },
		);
		expect(restoreArchiveRes.status).toBe(200);
		const restoreOutcome =
			(await restoreArchiveRes.json()) as RestoreSafetySnapshotResult;
		expect(restoreOutcome.ok).toBe(true);
		expect(restoreOutcome.name).toBe(archiveSnap.name);
		expect(restoreOutcome.restoredStoriesCount).toBe(2);
		expect(store.listStories({ archived: "active" })).toHaveLength(2);

		// 回滚到清空沙箱前的 sandbox_clear 安全点 -> 沙箱键值也恢复
		const sandboxSnap = listView.snapshots[1];
		if (!sandboxSnap) throw new Error("缺少 sandbox_clear 安全点");
		const restoreSandboxRes = await fetch(
			`${url}/api/backup/safety-snapshots/${encodeURIComponent(sandboxSnap.name)}/restore`,
			{ method: "POST" },
		);
		expect(restoreSandboxRes.status).toBe(200);
		expect(store.listSandboxStorage("s-a")).toHaveLength(1);
		expect(store.listSandboxStorage("s-a")[0]?.value).toBe("alive");
	});
});
