import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	CloneStoryWorldResponse,
	GlobalSearchResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-wave10-search-"));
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
		"<!doctype html><title>测试</title>",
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

describe("Wave 10B 服务端路由：GET /api/search 与 POST /api/stories/:id/clone-world", () => {
	it("GET /api/search 按分组返回跨故事正文/记忆百科/世界设定，安全转义特殊字符并校验参数", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s-1", title: "雾港旧案" });
		const f1 = running.store.appendNode({
			storyId: "s-1",
			parentId: null,
			role: "assistant",
			raw: "雾港码头浓雾翻涌，林雪点亮灯塔铜灯。",
		});
		const linxue = running.store.upsertEntity({
			storyId: "s-1",
			kind: "character",
			name: "林雪",
			description: "雾港灯塔守夜人",
			source: "card",
		});
		running.store.upsertWorldAxiom({
			storyId: "s-1",
			title: "灯塔禁令",
			content: "子夜灯塔熄灯三分钟。",
			sortOrder: 0,
			enabled: true,
		});
		running.store.insertLoreEntries([
			{
				storyId: "s-1",
				entityId: linxue.id,
				name: "灯塔结构",
				content: "雾港灯塔共七层。",
				constant: false,
				keywords: ["灯塔"],
				source: "lore:tower",
			},
		]);

		running.store.createStory({ id: "s-arch", title: "已归档故事" });
		running.store.appendNode({
			storyId: "s-arch",
			parentId: null,
			role: "assistant",
			raw: "归档灯塔正文不应被搜到。",
		});
		running.store.archiveStory("s-arch");

		const res = await fetch(
			`${running.origin}/api/search?q=${encodeURIComponent("灯塔")}&limit=30`,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as GlobalSearchResponse;
		expect(body.query).toBe("灯塔");
		expect(body.groups.map((g) => g.label)).toEqual([
			"故事正文",
			"记忆百科",
			"世界设定",
		]);
		const proseHit = body.groups.find((g) => g.key === "prose")?.hits[0];
		expect(proseHit).toMatchObject({
			storyId: "s-1",
			storyTitle: "雾港旧案",
			nodeId: f1.id,
			floorNo: 1,
			kind: "prose",
		});
		expect(
			body.groups.flatMap((g) => g.hits.map((h) => h.storyId)),
		).not.toContain("s-arch");

		// FTS 特殊符号安全返回 200
		const specialRes = await fetch(
			`${running.origin}/api/search?q=${encodeURIComponent('"OR" (NOT)* ^:-')}`,
		);
		expect(specialRes.status).toBe(200);

		// 非法 limit 返回 400
		const badLimitRes = await fetch(
			`${running.origin}/api/search?q=灯塔&limit=0`,
		);
		expect(badLimitRes.status).toBe(400);

		// 非 GET 方法返回 405
		const postRes = await fetch(`${running.origin}/api/search`, {
			method: "POST",
		});
		expect(postRes.status).toBe(405);
	});

	it("POST /api/stories/:id/clone-world 克隆共享世界并支持 includeLore 开关与严格入参校验", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s-src", title: "雾港旧案" });
		running.store.appendNode({
			storyId: "s-src",
			parentId: null,
			role: "assistant",
			raw: "旧局正文楼层。",
		});
		running.store.upsertWorldAxiom({
			storyId: "s-src",
			title: "潮汐戒严",
			content: "子夜封港。",
			sortOrder: 0,
			enabled: true,
		});
		const e1 = running.store.upsertEntity({
			storyId: "s-src",
			kind: "character",
			name: "林雪",
			description: "守夜人",
			source: "card",
		});
		const e2 = running.store.upsertEntity({
			storyId: "s-src",
			kind: "character",
			name: "沈砚",
			description: "巡夜官",
			source: "card",
		});
		running.store.upsertEntityRelation({
			storyId: "s-src",
			sourceEntityId: e1.id,
			relationType: "盟友",
			targetEntityId: e2.id,
			note: "互信",
		});
		running.store.insertLoreEntries([
			{
				storyId: "s-src",
				entityId: e1.id,
				name: "港口夜禁",
				content: "午夜关闭闸门。",
				constant: true,
				keywords: ["夜禁"],
				source: "lore:1",
			},
		]);

		// 1. 默认 includeLore=true
		const cloneRes = await fetch(
			`${running.origin}/api/stories/s-src/clone-world`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "雾港新篇" }),
			},
		);
		expect(cloneRes.status).toBe(201);
		const cloneBody = (await cloneRes.json()) as CloneStoryWorldResponse;
		expect(cloneBody.story.title).toBe("雾港新篇");
		expect(cloneBody.story.headNodeId).toBeNull();
		expect(cloneBody.origin.storyId).toBe("s-src");
		expect(cloneBody.origin.includeLore).toBe(true);
		expect(cloneBody.summary).toMatchObject({
			axioms: 1,
			entities: 2,
			relations: 1,
			loreEntries: 1,
		});

		// 2. includeLore=false 跳过世界书但保留世界图谱
		const noLoreRes = await fetch(
			`${running.origin}/api/stories/s-src/clone-world`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ includeLore: false }),
			},
		);
		expect(noLoreRes.status).toBe(201);
		const noLoreBody = (await noLoreRes.json()) as CloneStoryWorldResponse;
		expect(noLoreBody.story.title).toBe("雾港旧案（新局）");
		expect(noLoreBody.origin.includeLore).toBe(false);
		expect(noLoreBody.summary.loreEntries).toBe(0);
		expect(noLoreBody.summary.axioms).toBe(1);
		expect(noLoreBody.summary.entities).toBe(2);

		// 3. 错误处理：不存在的故事 404，非法字段 400
		const missingRes = await fetch(
			`${running.origin}/api/stories/no-such-story/clone-world`,
			{ method: "POST" },
		);
		expect(missingRes.status).toBe(404);

		const badTypeRes = await fetch(
			`${running.origin}/api/stories/s-src/clone-world`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ includeLore: "yes" }),
			},
		);
		expect(badTypeRes.status).toBe(400);
	});
});
