import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StoryLoreSimulateResponse } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-lore-sim-"));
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

function post(origin: string, path: string, body: unknown): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("POST /api/stories/:id/lore/simulate", () => {
	it("无渠道配置下仍可 0-LLM 干跑，返回命中条目、关键词、token 占用与激活原因", async () => {
		const running = await startTestServer();
		const created = await post(running.origin, "/api/stories", {
			id: "sim-story",
			title: "试测故事",
		});
		expect(created.status).toBe(201);

		const card = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "林雪",
				description: "旧宅守夜人",
				first_mes: "雨夜门厅点着煤油灯。",
				character_book: {
					name: "旧宅世界书",
					entries: [
						{
							id: 1,
							keys: ["门厅", "暗门"],
							comment: "旧宅门厅",
							content: "门厅地砖下方藏着一扇通往酒窖的暗门。",
							enabled: true,
						},
						{
							id: 2,
							keys: [],
							comment: "旧宅夜禁常识",
							content: "子夜钟响后不可外出。",
							enabled: true,
							constant: true,
						},
					],
				},
			},
		};
		const imported = await post(
			running.origin,
			"/api/stories/sim-story/import",
			{
				card: { format: "json", data: JSON.stringify(card) },
			},
		);
		expect(imported.status).toBe(200);

		// 切为原样模式确保常驻与关键词直接对应
		const patched = await fetch(
			`${running.origin}/api/stories/sim-story/settings`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ importMode: "raw" }),
			},
		);
		expect(patched.status).toBe(200);

		const simHit = await post(
			running.origin,
			"/api/stories/sim-story/lore/simulate",
			{ text: "我走进门厅查看地砖。" },
		);
		expect(simHit.status).toBe(200);
		const body = (await simHit.json()) as StoryLoreSimulateResponse;
		expect(body.storyId).toBe("sim-story");
		expect(body.importMode).toBe("raw");
		expect(body.totalEntries).toBe(2);
		expect(body.hits).toHaveLength(2);
		expect(body.hits.some((h) => h.matchKind === "constant")).toBe(true);
		const kwHit = body.hits.find((h) => h.matchKind === "keyword");
		expect(kwHit?.matchedKeywords).toEqual(["门厅"]);
		expect(kwHit?.tokens).toBeGreaterThan(0);
		expect(kwHit?.reason).toContain("门厅");

		// 不含关键词时只剩常驻条目
		const simMiss = await post(
			running.origin,
			"/api/stories/sim-story/lore/simulate",
			{ text: "今天天气不错。" },
		);
		expect(simMiss.status).toBe(200);
		const missBody = (await simMiss.json()) as StoryLoreSimulateResponse;
		expect(missBody.hits).toHaveLength(1);
		expect(missBody.hits[0]?.matchKind).toBe("constant");

		// 校验非法参数返回 400
		const badReq = await post(
			running.origin,
			"/api/stories/sim-story/lore/simulate",
			{ text: 123 },
		);
		expect(badReq.status).toBe(400);

		// 不存在的故事返回 404
		const notFound = await post(
			running.origin,
			"/api/stories/missing/lore/simulate",
			{ text: "测试" },
		);
		expect(notFound.status).toBe(404);
	});
});
