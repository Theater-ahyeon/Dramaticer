import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type TurnTrace,
	createWorldsmithSession,
	updateWorldsmithSession,
} from "@dramaticer/core";
import type {
	StoryFloorsView,
	StoryMemoryView,
	WorldsmithFinalizeResult,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-subsystems-p0-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>test</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

function baseTrace(
	storyId: string,
	nodeId: string,
	parentNodeId: string,
	overrides: Partial<TurnTrace> = {},
): TurnTrace {
	return {
		storyId,
		nodeId,
		parentNodeId,
		templateId: "tpl",
		turnMode: "fast",
		profile: "native",
		createdAt: "2026-12-06T00:00:00.000Z",
		context: { budgetTokens: 8000, totalTokens: 1200, entries: [] },
		llm: {
			role: "writer",
			model: "m1",
			channel: "c1",
			stopReason: "stop",
			finishReason: "stop",
			truncations: [],
			usage: {
				promptTokens: 1200,
				completionTokens: 200,
				totalTokens: 1400,
				reasoningTokens: 0,
				cachedTokens: 960,
			},
			attempts: 1,
			rounds: 1,
			cached: false,
		},
		cache: {
			hitTokens: 960,
			promptTokens: 1200,
			source: "channel",
			prefixStabilityRate: 0.95,
			prefixRebuildReason: "chapter_archive_roll",
			cachedTokensRate: 0.8,
			degraded: false,
			degradationReason: null,
			breakFloor: null,
			coldPrefixHash: "1122334455667788",
			zoneTokens: {
				coldPrefix: 300,
				chapterArchives: 200,
				historyBlocks: 500,
				hotSuffix: 150,
				contract: 50,
			},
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
		timing: { firstTokenMs: 1_200, durationMs: 3_500 },
		deep: null,
		run: null,
		...overrides,
	};
}

describe("Wave 6B/7A 服务端路由回归", () => {
	it("GET /floors 正确展示规划写法与阶段总耗时、深度写法回退 totalMs，并透传五区缓存", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s1", title: "检视器回归" });
		const u1 = running.store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "推进一轮",
		});
		const aPlan = running.store.appendNode({
			id: "a-plan",
			storyId: "s1",
			parentId: u1.id,
			role: "assistant",
			raw: "规划正文。",
		});
		running.store.saveTurnTrace(
			baseTrace("s1", aPlan.id, u1.id, {
				turnMode: "fast",
				timing: { firstTokenMs: 20_500, durationMs: 82_800 },
				plan: {
					prepared: false,
					schedule: ["挑记忆", "角色意图", "定计划", "正文", "复查"],
					phases: [
						{
							name: "挑记忆",
							durationMs: 15_000,
							promptTokens: 400,
							completionTokens: 60,
						},
						{
							name: "角色意图",
							durationMs: 22_000,
							promptTokens: 600,
							completionTokens: 120,
						},
						{
							name: "定计划",
							durationMs: 25_000,
							promptTokens: 800,
							completionTokens: 180,
						},
					],
				},
			}),
		);
		const u2 = running.store.appendNode({
			id: "u2",
			storyId: "s1",
			parentId: aPlan.id,
			role: "user",
			raw: "深度一轮",
		});
		const aDeep = running.store.appendNode({
			id: "a-deep",
			storyId: "s1",
			parentId: u2.id,
			role: "assistant",
			raw: "深度正文。",
		});
		running.store.saveTurnTrace(
			baseTrace("s1", aDeep.id, u2.id, {
				turnMode: "deep",
				timing: { firstTokenMs: null, durationMs: 60_900 },
				deep: {
					maxToolCalls: 30,
					maxDurationMs: 180_000,
					toolCallCount: 19,
					durationMs: 60_900,
					stopReason: "completed",
					commit: "tool",
					drift: null,
				},
			}),
		);

		const res = await fetch(`${running.origin}/api/stories/s1/floors`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as StoryFloorsView;
		const planFloor = body.floors.find((f) => f.nodeId === aPlan.id);
		expect(planFloor?.cost?.mode).toBe("plan");
		expect(planFloor?.cost?.waitMs).toBe(82_800);
		expect(planFloor?.cost?.totalMs).toBe(82_800);
		expect(planFloor?.cost?.firstTokenMs).toBe(20_500);
		expect(planFloor?.cost?.plan?.phases).toHaveLength(3);
		expect(planFloor?.cost?.cache?.zoneTokens?.coldPrefix).toBe(300);

		const deepFloor = body.floors.find((f) => f.nodeId === aDeep.id);
		expect(deepFloor?.cost?.mode).toBe("deep");
		expect(deepFloor?.cost?.waitMs).toBe(60_900);
		expect(deepFloor?.cost?.totalMs).toBe(60_900);
		expect(deepFloor?.cost?.firstTokenMs).toBeNull();
	});

	it("GET /memory 返回 portraitNames，无立绘故事为空数组、有立绘时返回角色名", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s-mem", title: "记忆肖像" });

		const emptyRes = await fetch(`${running.origin}/api/stories/s-mem/memory`);
		expect(emptyRes.status).toBe(200);
		const emptyMem = (await emptyRes.json()) as StoryMemoryView;
		expect(emptyMem.portraitNames).toEqual([]);

		running.store.insertStoryMedia("s-mem", {
			slot: "portrait",
			name: "星澜",
			fileName: "story-media/x/abc.png",
			mediaType: "image/png",
			byteSize: 128,
		});
		const withPortraitRes = await fetch(
			`${running.origin}/api/stories/s-mem/memory`,
		);
		expect(withPortraitRes.status).toBe(200);
		const withPortrait = (await withPortraitRes.json()) as StoryMemoryView;
		expect(withPortrait.portraitNames).toEqual(["星澜"]);
	});

	it("POST /worldsmith/sessions/:id/finalize 支持 forceNew=true 另建新故事", async () => {
		const running = await startTestServer();
		const session = createWorldsmithSession(running.store, {
			title: "雾港档案",
		});
		updateWorldsmithSession(running.store, session.id, {
			title: "雾港档案",
			draft: {
				...session.draft,
				title: "雾港档案",
				openingGreeting: "海雾漫过石堤。",
			},
		});

		const r1 = await fetch(
			`${running.origin}/api/worldsmith/sessions/${encodeURIComponent(session.id)}/finalize`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "雾港档案" }),
			},
		);
		expect(r1.status).toBe(201);
		const first = (await r1.json()) as WorldsmithFinalizeResult;

		const r2 = await fetch(
			`${running.origin}/api/worldsmith/sessions/${encodeURIComponent(session.id)}/finalize`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "雾港档案 · 二周目", forceNew: true }),
			},
		);
		expect(r2.status).toBe(201);
		const second = (await r2.json()) as WorldsmithFinalizeResult;
		expect(second.story.id).not.toBe(first.story.id);
		expect(second.story.title).toBe("雾港档案 · 二周目");
	});
});
