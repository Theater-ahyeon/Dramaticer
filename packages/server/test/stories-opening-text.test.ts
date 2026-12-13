import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ApiErrorResponse,
	StoryPath,
	StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-opening-text-"));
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
		"<!doctype html><title>Dramaticer</title>",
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

describe("POST /api/stories openingText (第 0 楼持久化)", () => {
	it("传入非空 openingText 时原子写入第 0 楼助手根节点并设置 headNodeId", async () => {
		const server = await startTestServer();
		const openingText =
			"子时将过，茶馆檐角的雨水顺着铜铃滴进青石槽里。掌柜将半枚青铜徽记推过桌面。";

		const createRes = await fetch(`${server.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				id: "story-opening-1",
				title: "雨夜茶馆旧账",
				openingText: `  ${openingText}  `,
			}),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as StoryView;
		expect(created.id).toBe("story-opening-1");
		expect(created.title).toBe("雨夜茶馆旧账");
		expect(typeof created.headNodeId).toBe("string");
		expect(created.headNodeId).not.toBeNull();

		const pathRes = await fetch(
			`${server.origin}/api/stories/story-opening-1/path`,
		);
		expect(pathRes.status).toBe(200);
		const path = (await pathRes.json()) as StoryPath;
		expect(path.headNodeId).toBe(created.headNodeId);
		expect(path.nodes).toHaveLength(1);
		expect(path.nodes[0]).toMatchObject({
			id: created.headNodeId,
			storyId: "story-opening-1",
			parentId: null,
			role: "assistant",
			raw: openingText,
		});
	});

	it("空白 openingText 不写入节点，非字符串 openingText 返回 400", async () => {
		const server = await startTestServer();

		const blankRes = await fetch(`${server.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				id: "story-blank-opening",
				title: "空白开局",
				openingText: "   \n\t  ",
			}),
		});
		expect(blankRes.status).toBe(201);
		const blankStory = (await blankRes.json()) as StoryView;
		expect(blankStory.headNodeId).toBeNull();

		const pathRes = await fetch(
			`${server.origin}/api/stories/story-blank-opening/path`,
		);
		expect(pathRes.status).toBe(200);
		const path = (await pathRes.json()) as StoryPath;
		expect(path.nodes).toHaveLength(0);

		const badRes = await fetch(`${server.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "非法开局",
				openingText: 12345,
			}),
		});
		expect(badRes.status).toBe(400);
		const badBody = (await badRes.json()) as ApiErrorResponse;
		expect(badBody.error.details).toEqual({ path: "openingText" });
	});
});
