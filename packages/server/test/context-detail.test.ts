import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type TurnTrace,
	assembleContext,
	createHistorySlotProvider,
	createLoreConstantSlotProvider,
	createLoreDynamicSlotProvider,
	createStaticSlotProvider,
	saveContextPack,
} from "@dramaticer/core";
import type {
	ApiErrorResponse,
	ContextReinjectQueueView,
	NodeContextDetailView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-ctx-detail-"));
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
		"<!doctype html><title>应用</title>",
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

const USAGE = {
	promptTokens: 100,
	completionTokens: 20,
	totalTokens: 120,
	reasoningTokens: 0,
	cachedTokens: 40,
};

describe("上下文全文与再注入接口", () => {
	it("GET /api/nodes/:id/context-detail 正确处理缺失节点、无 Trace 与完整合并视图", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s1", title: "详情接口测试" });
		const root = running.store.appendNode({
			id: "n0",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场白。",
		});
		const user = running.store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: root.id,
			role: "user",
			raw: "查探徽记。",
		});
		const reply = running.store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: user.id,
			role: "assistant",
			raw: "徽记下面压着一张纸条。",
		});
		running.store.insertLoreEntries([
			{
				id: "l-const",
				storyId: "s1",
				name: "钟楼戒律",
				content: "钟楼每逢子时鸣钟。",
				constant: true,
				source: "card:const",
			},
			{
				id: "l-dyn",
				storyId: "s1",
				name: "徽记由来",
				content: "铜徽记只发给守夜队长。",
				constant: false,
				keywords: ["徽记"],
				source: "card:dyn",
			},
		]);

		const assembled = await assembleContext({
			template: {
				id: "srv-tpl",
				segments: [
					{
						id: "lore_constant",
						kind: "slot",
						slot: "lore_constant",
						priority: 90,
					},
					{ id: "history", kind: "slot", slot: "history", priority: 100 },
					{
						id: "lore_dynamic",
						kind: "slot",
						slot: "lore_dynamic",
						priority: 80,
					},
					{ id: "memory", kind: "slot", slot: "memory", priority: 10 },
				],
			},
			budgetTokens: 90,
			storyId: "s1",
			nodeId: user.id,
			providers: {
				lore_constant: createLoreConstantSlotProvider(running.store),
				history: createHistorySlotProvider(running.store, { limit: 10 }),
				lore_dynamic: createLoreDynamicSlotProvider(running.store),
				memory: createStaticSlotProvider(
					[{ role: "system", content: "被裁掉的远期回忆内容".repeat(20) }],
					"memory:远期",
				),
			},
			tokenEstimator: (t) => t.length,
		});
		saveContextPack(running.store, {
			storyId: "s1",
			nodeId: user.id,
			fingerprint: "fp-srv",
			assembled,
		});
		const trace: TurnTrace = {
			storyId: "s1",
			nodeId: reply.id,
			parentNodeId: user.id,
			templateId: "srv-tpl",
			turnMode: "fast",
			profile: "native",
			createdAt: "2026-12-03T00:00:00.000Z",
			context: assembled.trace,
			llm: {
				role: "writer",
				model: "fake",
				channel: null,
				stopReason: "stop",
				finishReason: "stop",
				truncations: [],
				usage: USAGE,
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
			timing: { firstTokenMs: 10, durationMs: 20 },
			deep: null,
			run: null,
		};
		running.store.saveTurnTrace(trace);

		// 404：不存在的节点
		const missingRes = await fetch(
			`${running.origin}/api/nodes/nonexistent/context-detail`,
		);
		expect(missingRes.status).toBe(404);

		// 200：无 Trace 节点优雅返回
		const noTraceRes = await fetch(
			`${running.origin}/api/nodes/${root.id}/context-detail`,
		);
		expect(noTraceRes.status).toBe(200);
		const noTraceView = (await noTraceRes.json()) as NodeContextDetailView;
		expect(noTraceView.hasTrace).toBe(false);
		expect(noTraceView.blocks).toEqual([]);

		// 200：完整合并视图
		const detailRes = await fetch(
			`${running.origin}/api/nodes/${reply.id}/context-detail`,
		);
		expect(detailRes.status).toBe(200);
		const detail = (await detailRes.json()) as NodeContextDetailView;
		expect(detail.hasTrace).toBe(true);
		expect(detail.categories.find((c) => c.id === "lore")?.label).toBe("设定");
		expect(detail.dropped).toHaveLength(1);
		expect(detail.dropped[0]?.segmentId).toBe("memory");
		expect(detail.dropped[0]?.reason).toBe("超出预算");
		expect(detail.dropped[0]?.preview).toContain("被裁掉的远期回忆内容");

		// GET /api/stories/:id/context 同步带回 droppedCount 与设定分类
		const ctxRes = await fetch(`${running.origin}/api/stories/s1/context`);
		expect(ctxRes.status).toBe(200);
		const ctxJson = (await ctxRes.json()) as {
			droppedCount: number;
			breakdown: { categories: readonly { id: string; label: string }[] };
		};
		expect(ctxJson.droppedCount).toBe(1);
		expect(
			ctxJson.breakdown.categories.find((c) => c.id === "lore")?.label,
		).toBe("设定");
	});

	it("GET / POST / DELETE /api/stories/:id/context/reinject 校验入参并支持增删查", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s1", title: "再注入接口" });

		// 404：故事不存在
		const missingStory = await fetch(
			`${running.origin}/api/stories/no-story/context/reinject`,
		);
		expect(missingStory.status).toBe(404);

		// 400：缺少 segmentId 与 content
		const badPost = await fetch(
			`${running.origin}/api/stories/s1/context/reinject`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ label: "只有标题" }),
			},
		);
		expect(badPost.status).toBe(400);
		const badErr = (await badPost.json()) as ApiErrorResponse;
		expect(badErr.error.code).toBe("bad_request");

		// POST 排队两条
		const post1 = await fetch(
			`${running.origin}/api/stories/s1/context/reinject`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ segmentId: "memory", label: "记忆检索" }),
			},
		);
		expect(post1.status).toBe(200);
		const queue1 = (await post1.json()) as ContextReinjectQueueView;
		expect(queue1.items).toHaveLength(1);
		expect(queue1.items[0]?.segmentId).toBe("memory");

		const post2 = await fetch(
			`${running.origin}/api/stories/s1/context/reinject`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ label: "额外线索", content: "铁门后有阶梯。" }),
			},
		);
		expect(post2.status).toBe(200);
		const queue2 = (await post2.json()) as ContextReinjectQueueView;
		expect(queue2.items).toHaveLength(2);
		const secondId = queue2.items[1]?.id ?? "";

		// GET 列表
		const getRes = await fetch(
			`${running.origin}/api/stories/s1/context/reinject`,
		);
		expect(getRes.status).toBe(200);
		expect(
			((await getRes.json()) as ContextReinjectQueueView).items,
		).toHaveLength(2);

		// DELETE 按 id 删除单条
		const delOne = await fetch(
			`${running.origin}/api/stories/s1/context/reinject?id=${encodeURIComponent(secondId)}`,
			{ method: "DELETE" },
		);
		expect(delOne.status).toBe(200);
		const afterOne = (await delOne.json()) as ContextReinjectQueueView;
		expect(afterOne.items).toHaveLength(1);
		expect(afterOne.items[0]?.segmentId).toBe("memory");

		// DELETE 不带 id 清空全部
		const delAll = await fetch(
			`${running.origin}/api/stories/s1/context/reinject`,
			{ method: "DELETE" },
		);
		expect(delAll.status).toBe(200);
		expect(((await delAll.json()) as ContextReinjectQueueView).items).toEqual(
			[],
		);
	});
});
