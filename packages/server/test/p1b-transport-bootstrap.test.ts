import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import type { StoryBootstrapView, StoryPath } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-p1b-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<{
	readonly running: RunningServer;
	readonly webRoot: string;
}> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(join(webRoot, "assets"), { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		`<!doctype html><title>App</title>${"<!-- pad -->".repeat(200)}`,
	);
	writeFileSync(
		join(webRoot, "assets", "bundle-abc123.js"),
		`console.log(${JSON.stringify("payload".repeat(400))});`,
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		heartbeatMs: 60_000,
	});
	onTestFinished(() => running.close());
	return { running, webRoot };
}

function rawGet(
	url: string,
	headers: Record<string, string> = {},
): Promise<{
	readonly status: number;
	readonly headers: http.IncomingHttpHeaders;
	readonly body: Buffer;
}> {
	return new Promise((resolve, reject) => {
		const req = http.get(url, { headers }, (res) => {
			const chunks: Buffer[] = [];
			res.on("data", (chunk: Buffer) => chunks.push(chunk));
			res.on("end", () =>
				resolve({
					status: res.statusCode ?? 0,
					headers: res.headers,
					body: Buffer.concat(chunks),
				}),
			);
			res.on("error", reject);
		});
		req.on("error", reject);
	});
}

describe("Phase 1b 传输压缩、静态缓存、SSE 失效总线与首屏 bootstrap", () => {
	it("大于 2KB 的 JSON 响应自动按 Accept-Encoding 启用 br / gzip 压缩", async () => {
		const { running } = await startTestServer();
		const story = running.store.createStory({ title: "压缩测试故事" });
		let parentId: string | null = null;
		for (let i = 0; i < 8; i++) {
			const node = running.store.appendNode({
				storyId: story.id,
				parentId,
				role: i % 2 === 0 ? "user" : "assistant",
				raw: `第 ${i + 1} 楼较长正文内容：${"雨声敲打着玻璃窗，灯火微微摇曳。".repeat(25)}`,
			});
			parentId = node.id;
		}

		const brRes = await rawGet(
			`${running.origin}/api/stories/${story.id}/path`,
			{
				"Accept-Encoding": "br, gzip",
			},
		);
		expect(brRes.status).toBe(200);
		expect(brRes.headers["content-encoding"]).toBe("br");
		expect(brRes.headers.vary).toContain("Accept-Encoding");
		const brDecoded = JSON.parse(
			brotliDecompressSync(brRes.body).toString("utf8"),
		) as StoryPath;
		expect(brDecoded.nodes).toHaveLength(8);
		expect(brRes.body.length).toBeLessThan(
			Buffer.byteLength(JSON.stringify(brDecoded), "utf8"),
		);

		const gzRes = await rawGet(
			`${running.origin}/api/stories/${story.id}/path`,
			{
				"Accept-Encoding": "gzip",
			},
		);
		expect(gzRes.status).toBe(200);
		expect(gzRes.headers["content-encoding"]).toBe("gzip");
		const gzDecoded = JSON.parse(
			gunzipSync(gzRes.body).toString("utf8"),
		) as StoryPath;
		expect(gzDecoded.nodes).toHaveLength(8);
	});

	it("静态资源支持弱 ETag + 304，hashed assets 返回 immutable 缓存头与 br 压缩", async () => {
		const { running } = await startTestServer();
		const assetUrl = `${running.origin}/assets/bundle-abc123.js`;
		const first = await rawGet(assetUrl, { "Accept-Encoding": "br" });
		expect(first.status).toBe(200);
		expect(first.headers["content-encoding"]).toBe("br");
		expect(first.headers["cache-control"]).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(first.headers.etag).toMatch(/^W\/"/);
		expect(brotliDecompressSync(first.body).toString("utf8")).toContain(
			"console.log(",
		);

		const second = await rawGet(assetUrl, {
			"Accept-Encoding": "br",
			"If-None-Match": String(first.headers.etag),
		});
		expect(second.status).toBe(304);
		expect(second.body.length).toBe(0);

		const index = await rawGet(`${running.origin}/`, {
			"Accept-Encoding": "gzip",
		});
		expect(index.status).toBe(200);
		expect(index.headers["cache-control"]).toBe("no-cache");
		expect(index.headers["content-encoding"]).toBe("gzip");
	});

	it("GET /api/stories/:id/bootstrap 单次聚合首屏数据，POST /head 对超 60 楼分页返回", async () => {
		const { running } = await startTestServer();
		const story = running.store.createStory({ title: "聚合首屏与分页" });
		let parentId: string | null = null;
		const nodeIds: string[] = [];
		for (let i = 0; i < 68; i++) {
			const node = running.store.appendNode({
				storyId: story.id,
				parentId,
				role: i % 2 === 0 ? "user" : "assistant",
				raw: `楼层 ${i + 1}`,
			});
			parentId = node.id;
			nodeIds.push(node.id);
		}

		const bootRes = await fetch(
			`${running.origin}/api/stories/${story.id}/bootstrap?limit=20`,
		);
		expect(bootRes.status).toBe(200);
		const boot = (await bootRes.json()) as StoryBootstrapView;
		expect(boot.story.id).toBe(story.id);
		expect(boot.path.nodes).toHaveLength(20);
		expect(boot.path.hasMore).toBe(true);
		expect(boot.activeTurn.active).toBe(false);
		expect(boot.settings.storyId).toBe(story.id);
		expect(boot.features.storyId).toBe(story.id);
		expect(boot.dock.storyId).toBe(story.id);
		expect(boot.greetings.storyId).toBe(story.id);

		const headRes = await fetch(
			`${running.origin}/api/stories/${story.id}/head`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ nodeId: nodeIds[65] }),
			},
		);
		expect(headRes.status).toBe(200);
		const headPath = (await headRes.json()) as StoryPath;
		expect(headPath.nodes).toHaveLength(60);
		expect(headPath.hasMore).toBe(true);
		expect(headPath.headNodeId).toBe(nodeIds[65]);
	});

	it("bootstrap 附带 story.sourceKind / hasCardFrontend 与 assistantSummary（运行态与待确认总数），变更卡发布 assistant.updated", async () => {
		const { running } = await startTestServer();
		const blank = running.store.createStory({ title: "空白故事" });
		const blankBootRes = await fetch(
			`${running.origin}/api/stories/${blank.id}/bootstrap`,
		);
		expect(blankBootRes.status).toBe(200);
		const blankBoot = (await blankBootRes.json()) as StoryBootstrapView;
		expect(blankBoot.story.sourceKind).toBe("blank");
		expect(blankBoot.story.hasCardFrontend).toBe(false);
		expect(blankBoot.assistantSummary).toEqual({
			running: false,
			failed: false,
			pendingActions: 0,
			conversationId: null,
		});

		const cardStory = running.store.createStory({ title: "卡面与原著故事" });
		running.store.appendNode({
			storyId: cardStory.id,
			parentId: null,
			role: "assistant",
			raw: "开局正文",
		});
		running.store.setStoryValue(cardStory.id, "card", { name: "测试角色卡" });
		running.store.setStoryValue(cardStory.id, "sandbox.detectedDomains", [
			"cdn.example.com",
		]);
		const cardBootRes = await fetch(
			`${running.origin}/api/stories/${cardStory.id}/bootstrap`,
		);
		const cardBoot = (await cardBootRes.json()) as StoryBootstrapView;
		expect(cardBoot.story.sourceKind).toBe("card");
		expect(cardBoot.story.hasCardFrontend).toBe(true);

		const nowIso = new Date().toISOString();
		running.store.extensionDb
			.prepare(
				"INSERT INTO canon_books (id, title, encoding, char_count, chapter_count, created_at) VALUES (?, ?, 'utf-8', 100, 1, ?)",
			)
			.run("book-1", "测试原著", nowIso);
		running.store.extensionDb
			.prepare(
				"INSERT INTO canon_chapters (id, book_id, ordinal, title, kind, paragraphs, paragraph_count, char_count, created_at) VALUES (?, ?, 1, '第一章', 'chapter', '[\"正文\"]', 1, 100, ?)",
			)
			.run("chap-1", "book-1", nowIso);
		const eventInfo = running.store.extensionDb
			.prepare(
				"INSERT INTO canon_events (book_id, chapter_id, chapter_ordinal, seq, title, summary, digest, paragraph_start, paragraph_end, created_at) VALUES (?, ?, 1, 1, '开篇事件', '摘要', '简述', 1, 1, ?)",
			)
			.run("book-1", "chap-1", nowIso);
		running.store.extensionDb
			.prepare(
				"INSERT INTO story_canon (story_id, book_id, start_event_id, start_chapter_ordinal, identity_kind, player_entity_name, created_at) VALUES (?, ?, ?, 1, 'custom', '林默', ?)",
			)
			.run(cardStory.id, "book-1", Number(eventInfo.lastInsertRowid), nowIso);
		const conv = running.store.createAssistantConversation({
			storyId: cardStory.id,
			skill: "guide",
		});
		running.store.setAssistantConversationStatus(conv.id, "running");
		running.store.createAssistantAction({
			conversationId: conv.id,
			storyId: cardStory.id,
			kind: "settings",
			summary: "待审阅助手动作",
			payload: { budgetTokens: 18_000 },
		});

		const sseController = new AbortController();
		const sseRes = await fetch(
			`${running.origin}/api/events?storyId=${encodeURIComponent(cardStory.id)}`,
			{ signal: sseController.signal },
		);
		const reader = sseRes.body?.getReader();
		expect(reader).toBeDefined();
		const decoder = new TextDecoder();
		let sseBuf = "";
		const readUntil = async (needle: string): Promise<string> => {
			for (let tries = 0; tries < 20; tries++) {
				if (sseBuf.includes(needle)) return sseBuf;
				const next = await reader?.read();
				if (next === undefined || next.done) break;
				sseBuf += decoder.decode(next.value, { stream: true });
			}
			return sseBuf;
		};
		await readUntil("event: connected");

		const createPropRes = await fetch(
			`${running.origin}/api/stories/${cardStory.id}/proposals`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					text: "玩家提案",
					diffs: [
						{
							op: "set",
							path: ["character", "凛", "location"],
							value: "屋顶",
						},
					],
				}),
			},
		);
		expect(createPropRes.status).toBe(201);
		await readUntil("event: assistant.updated");

		const canonBootRes = await fetch(
			`${running.origin}/api/stories/${cardStory.id}/bootstrap`,
		);
		const canonBoot = (await canonBootRes.json()) as StoryBootstrapView;
		expect(canonBoot.story.sourceKind).toBe("canon");
		expect(canonBoot.story.hasCardFrontend).toBe(true);
		expect(canonBoot.assistantSummary).toEqual({
			running: true,
			failed: false,
			pendingActions: 2,
			conversationId: conv.id,
		});

		running.store.setAssistantConversationStatus(conv.id, "failed");
		const failedBootRes = await fetch(
			`${running.origin}/api/stories/${cardStory.id}/bootstrap`,
		);
		const failedBoot = (await failedBootRes.json()) as StoryBootstrapView;
		expect(failedBoot.assistantSummary).toEqual({
			running: false,
			failed: true,
			pendingActions: 2,
			conversationId: conv.id,
		});

		sseController.abort();
	});

	it("GET /api/events 推送 connected 与按 storyId 过滤的 story.updated 事件", async () => {
		const { running } = await startTestServer();
		const s1 = running.store.createStory({ title: "故事一" });
		const s2 = running.store.createStory({ title: "故事二" });

		const controller = new AbortController();
		const res = await fetch(
			`${running.origin}/api/events?storyId=${encodeURIComponent(s1.id)}`,
			{ signal: controller.signal },
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const reader = res.body?.getReader();
		expect(reader).toBeDefined();
		const decoder = new TextDecoder();
		let buffer = "";

		const readUntil = async (needle: string): Promise<string> => {
			for (let tries = 0; tries < 20; tries++) {
				if (buffer.includes(needle)) return buffer;
				const next = await reader?.read();
				if (next === undefined || next.done) break;
				buffer += decoder.decode(next.value, { stream: true });
			}
			return buffer;
		};

		await readUntil("event: connected");
		expect(buffer).toContain(`"storyId":"${s1.id}"`);

		// 更新 s2（应被过滤）与 s1（应收到）
		await fetch(`${running.origin}/api/stories/${s2.id}/settings`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ temperature: 0.7 }),
		});
		await fetch(`${running.origin}/api/stories/${s1.id}/settings`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ temperature: 0.8 }),
		});

		await readUntil("event: story.updated");
		expect(buffer).toContain(`"storyId":"${s1.id}"`);
		expect(buffer).not.toContain(`"storyId":"${s2.id}"`);

		controller.abort();
	});
});
