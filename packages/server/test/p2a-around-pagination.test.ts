import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StoryPath } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

describe("Phase 2a GET /api/stories/:id/path?around=<nodeId> 居中深楼层直跳", () => {
	it("在 120 楼故事里通过 around 参数单次返回目标楼层居中窗口及 hasMore/hasMoreAfter", async () => {
		const dir = mkdtempSync(join(import.meta.dirname, ".tmp-p2a-"));
		onTestFinished(() =>
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
		);
		const webRoot = join(dir, "web");
		mkdirSync(webRoot, { recursive: true });
		writeFileSync(
			join(webRoot, "index.html"),
			"<!doctype html><title>T</title>",
		);

		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({ title: "长对话直跳测试" });
		let parentId: string | null = null;
		const ids: string[] = [];
		for (let i = 0; i < 120; i++) {
			const node = running.store.appendNode({
				storyId: story.id,
				parentId,
				role: i % 2 === 0 ? "user" : "assistant",
				raw: `第 ${i + 1} 楼正文`,
			});
			parentId = node.id;
			ids.push(node.id);
		}

		// 目标第 30 楼（0-based index 29），窗口 20
		const targetId = ids[29] ?? "";
		const res = await fetch(
			`${running.origin}/api/stories/${story.id}/path?around=${encodeURIComponent(targetId)}&limit=20`,
		);
		expect(res.status).toBe(200);
		const page = (await res.json()) as StoryPath;
		expect(page.nodes).toHaveLength(20);
		expect(page.nodes.some((n) => n.id === targetId)).toBe(true);
		expect(page.hasMore).toBe(true);
		expect(page.hasMoreAfter).toBe(true);
		expect(page.startFloorNo).toBe(20);

		// 顶部边界：第 2 楼应无更早楼层但 hasMoreAfter 为 true
		const topRes = await fetch(
			`${running.origin}/api/stories/${story.id}/path?around=${encodeURIComponent(ids[1] ?? "")}&limit=20`,
		);
		const topPage = (await topRes.json()) as StoryPath;
		expect(topPage.nodes).toHaveLength(20);
		expect(topPage.hasMore).toBe(false);
		expect(topPage.hasMoreAfter).toBe(true);
		expect(topPage.startFloorNo).toBe(1);
	});
});
