import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnTrace } from "@dramaticer/core";
import type {
	CreateDemoStoryResponse,
	StoryCacheHistoryView,
	StoryStagePanelsResponse,
	UsageStatsView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-cache-demo-"));
	onTestFinished(() =>
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		}),
	);
	return dir;
}

function makeServerTrace(input: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly createdAt: string;
	readonly promptTokens: number;
	readonly cachedTokens: number;
	readonly prefixStabilityRate: number | null;
	readonly prefixRebuildReason?: NonNullable<
		TurnTrace["cache"]
	>["prefixRebuildReason"];
	readonly degraded?: boolean;
	readonly degradationReason?: string | null;
}): TurnTrace {
	return {
		storyId: input.storyId,
		nodeId: input.nodeId,
		parentNodeId: input.parentNodeId,
		templateId: "default",
		turnMode: "fast",
		profile: "native",
		createdAt: input.createdAt,
		context: {
			budgetTokens: 8000,
			totalTokens: input.promptTokens,
			entries: [],
		},
		llm: {
			role: "writer",
			model: "mock-writer",
			channel: "mock-ch",
			stopReason: "stop",
			finishReason: "stop",
			truncations: [],
			usage: {
				promptTokens: input.promptTokens,
				completionTokens: 100,
				totalTokens: input.promptTokens + 100,
				reasoningTokens: null,
				cachedTokens: input.cachedTokens,
			},
			attempts: 1,
			rounds: 1,
			cached: input.cachedTokens > 0,
		},
		cache: {
			hitTokens: input.cachedTokens,
			promptTokens: input.promptTokens,
			source: "channel",
			prefixStabilityRate: input.prefixStabilityRate,
			prefixRebuildReason: input.prefixRebuildReason ?? null,
			degraded: input.degraded ?? false,
			degradationReason: input.degradationReason ?? null,
			cachedTokensRate:
				input.promptTokens > 0 ? input.cachedTokens / input.promptTokens : null,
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
		timing: { firstTokenMs: 250, durationMs: 1100 },
		deep: null,
		run: null,
	};
}

describe("Wave 13 Track B 服务端路由：缓存观测台与一键体验示例故事", () => {
	it("GET /api/stats/usage 返回 byDay 缓存口径；GET /api/stories/:id/cache-history 返回轨迹与断缓存归因 Top 3", async () => {
		const dir = tempDir();
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			now: () => Date.parse("2026-12-07T12:00:00.000Z"),
			log: () => {},
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({
			id: "story-cache-obs",
			title: "缓存轨迹故事",
		});
		const u1 = running.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "一楼输入",
		});
		const a1 = running.store.appendNode({
			storyId: story.id,
			parentId: u1.id,
			role: "assistant",
			raw: "一楼输出",
		});
		const u2 = running.store.appendNode({
			storyId: story.id,
			parentId: a1.id,
			role: "user",
			raw: "二楼输入",
		});
		const a2 = running.store.appendNode({
			storyId: story.id,
			parentId: u2.id,
			role: "assistant",
			raw: "二楼输出",
		});

		running.store.saveTurnTrace(
			makeServerTrace({
				storyId: story.id,
				nodeId: a1.id,
				parentNodeId: u1.id,
				createdAt: "2026-12-06T09:00:00.000Z",
				promptTokens: 2000,
				cachedTokens: 0,
				prefixStabilityRate: null,
				prefixRebuildReason: "initial",
			}),
		);
		running.store.saveTurnTrace(
			makeServerTrace({
				storyId: story.id,
				nodeId: a2.id,
				parentNodeId: u2.id,
				createdAt: "2026-12-07T09:00:00.000Z",
				promptTokens: 3000,
				cachedTokens: 2400,
				prefixStabilityRate: 0.72,
				prefixRebuildReason: "cold_prefix_changed",
			}),
		);

		const usageRes = await fetch(`${running.origin}/api/stats/usage?days=7`);
		expect(usageRes.status).toBe(200);
		const usage = (await usageRes.json()) as UsageStatsView;
		expect(usage.byDay).toHaveLength(2);
		expect(usage.byDay[0]).toMatchObject({
			date: "2026-12-06",
			cachedTokens: 0,
			measuredPromptTokens: 2000,
			cacheHitRate: 0,
		});
		expect(usage.byDay[1]).toMatchObject({
			date: "2026-12-07",
			cachedTokens: 2400,
			measuredPromptTokens: 3000,
			cacheHitRate: 0.8,
		});

		const histRes = await fetch(
			`${running.origin}/api/stories/${story.id}/cache-history?limit=15`,
		);
		expect(histRes.status).toBe(200);
		const history = (await histRes.json()) as StoryCacheHistoryView;
		expect(history.storyId).toBe(story.id);
		expect(history.limit).toBe(15);
		expect(history.savedInputTokens).toBe(2400);
		expect(history.points).toHaveLength(2);
		expect(history.points[1]?.cacheHitRate).toBe(0.8);
		expect(history.topBreakReasons.map((r) => r.label)).toEqual([
			"冷前缀变更",
			"首次冷启动",
		]);

		const missingRes = await fetch(
			`${running.origin}/api/stories/no-such-story/cache-history`,
		);
		expect(missingRes.status).toBe(404);
	});

	it("POST /api/stories/demo 0-LLM 创建独立示例故事副本，开箱即有实体关系、双候选、锁保护台账、舞台面板与检视 Trace", async () => {
		const dir = tempDir();
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		onTestFinished(() => running.close());

		const createRes = await fetch(`${running.origin}/api/stories/demo`, {
			method: "POST",
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as CreateDemoStoryResponse;
		expect(created.story.title).toContain("雾钟戏院");
		expect(created.story.headNodeId).toBeTruthy();
		expect(created.counts.floors).toBe(6);
		expect(created.counts.candidates).toBe(2);
		expect(created.counts.entities).toBe(3);
		expect(created.counts.relations).toBe(3);

		const sid = created.story.id;
		const headId = created.story.headNodeId ?? "";

		// 路径与同楼双候选
		const pathRes = await fetch(`${running.origin}/api/stories/${sid}/path`);
		expect(pathRes.status).toBe(200);
		const pathBody = (await pathRes.json()) as {
			readonly nodes: readonly {
				readonly id: string;
				readonly candidateCount?: number;
			}[];
		};
		expect(pathBody.nodes).toHaveLength(6);
		expect(pathBody.nodes.at(-1)?.candidateCount).toBe(2);

		const candRes = await fetch(
			`${running.origin}/api/nodes/${headId}/candidates?includeContent=1`,
		);
		expect(candRes.status).toBe(200);
		const candBody = (await candRes.json()) as { readonly total: number };
		expect(candBody.total).toBe(2);

		// 舞台面板立即可看且返回定制安全面板
		const panelRes = await fetch(
			`${running.origin}/api/stories/${sid}/stage-panel`,
		);
		expect(panelRes.status).toBe(200);
		const panelBody = (await panelRes.json()) as StoryStagePanelsResponse;
		expect(panelBody.enabled).toBe(true);
		expect(panelBody.panels[0]?.panelId).toBe("demo-fogbell-stage");
		expect(panelBody.panels[0]?.sections.length).toBe(3);

		// 上下文检视与缓存历史立即可看
		const ctxRes = await fetch(`${running.origin}/api/stories/${sid}/context`);
		expect(ctxRes.status).toBe(200);
		const ctxBody = (await ctxRes.json()) as {
			readonly breakdown: { readonly totalTokens: number } | null;
		};
		expect(ctxBody.breakdown?.totalTokens).toBeGreaterThan(0);

		const cacheRes = await fetch(
			`${running.origin}/api/stories/${sid}/cache-history`,
		);
		expect(cacheRes.status).toBe(200);
		const cacheBody = (await cacheRes.json()) as StoryCacheHistoryView;
		expect(cacheBody.points.length).toBeGreaterThanOrEqual(3);
		expect(cacheBody.savedInputTokens).toBeGreaterThan(0);

		// 再次点击生成独立副本
		const secondRes = await fetch(`${running.origin}/api/stories/demo`, {
			method: "POST",
		});
		expect(secondRes.status).toBe(201);
		const second = (await secondRes.json()) as CreateDemoStoryResponse;
		expect(second.story.id).not.toBe(sid);
	});
});
