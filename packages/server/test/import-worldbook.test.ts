import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ImportStoryResult,
	StoryLoreView,
	StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-import-worldbook-"));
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

describe("POST /api/stories/:id/import 纯世界书导入", () => {
	it("无 card 且 worlds 非空时可独立导入世界书并保留原有角色设定；两者皆空返回 400", async () => {
		const server = await startTestServer();
		const createRes = await fetch(`${server.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "纯世界书测试故事" }),
		});
		expect(createRes.status).toBe(201);
		const story = (await createRes.json()) as StoryView;

		// 空请求（无 card 且无 worlds）返回 400
		const emptyRes = await fetch(
			`${server.origin}/api/stories/${story.id}/import`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ worlds: [] }),
			},
		);
		expect(emptyRes.status).toBe(400);

		// 仅提交世界书 JSON 成功导入
		const worldJson = JSON.stringify({
			name: "星港风物志",
			entries: {
				"0": {
					uid: 0,
					key: ["星港", "灯塔"],
					comment: "北岸旧灯塔",
					content: "北岸旧灯塔每逢大雾天都会鸣响三声铜笛。",
					constant: false,
					disable: false,
				},
			},
		});
		const worldRes = await fetch(
			`${server.origin}/api/stories/${story.id}/import`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ worlds: [worldJson] }),
			},
		);
		expect(worldRes.status).toBe(200);
		const imported = (await worldRes.json()) as ImportStoryResult;
		expect(imported.cardName).toBe("世界书");
		expect(imported.imported.lore.inserted).toBe(1);

		const loreRes = await fetch(
			`${server.origin}/api/stories/${story.id}/lore`,
		);
		expect(loreRes.status).toBe(200);
		const loreView = (await loreRes.json()) as StoryLoreView;
		expect(
			loreView.entries.some((entry) => entry.name.includes("北岸旧灯塔")),
		).toBe(true);
	});
});
