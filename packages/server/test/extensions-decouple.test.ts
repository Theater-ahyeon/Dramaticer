import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	DECLARATIVE_PLUGIN_FORMAT,
	DECLARATIVE_PLUGIN_FORMAT_VERSION,
	emptyHostExtensions,
} from "@dramaticer/core";
import {
	type ApiErrorResponse,
	CANON_PACKAGE_FORMAT,
	CANON_PACKAGE_VERSION,
	type StorySandboxView,
	type StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-decouple-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startDecoupledServer(): Promise<RunningServer> {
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
		extensions: emptyHostExtensions(),
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

async function request(
	origin: string,
	path: string,
	init: RequestInit = {},
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		...init,
		headers: { "Content-Type": "application/json", ...init.headers },
	});
}

describe("server 与 @dramaticer/st-compat 解耦（emptyHostExtensions）", () => {
	it("不挂载 st-compat 时核心叙事接口、原生声明式渲染器与无卡原著开局正常运转", async () => {
		const { origin, store } = await startDecoupledServer();

		const health = await request(origin, "/api/health");
		expect(health.status).toBe(200);

		const created = await request(origin, "/api/stories", {
			method: "POST",
			body: JSON.stringify({ title: "纯原生故事" }),
		});
		expect(created.status).toBe(201);
		const story = (await created.json()) as StoryView;

		const node = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "<status>HP 100</status>",
		});

		const installRenderer = await request(
			origin,
			`/api/stories/${story.id}/sandbox/renderers`,
			{
				method: "POST",
				body: JSON.stringify({
					plugin: {
						format: DECLARATIVE_PLUGIN_FORMAT,
						formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
						name: "native.status",
						version: "1.0.0",
						kind: "floor-renderer",
						payload: {
							name: "原生状态栏",
							patterns: ["/<status>[\\s\\S]*?<\\/status>/"],
							permissions: [],
							template: "<div class='native'>{{content}}</div>",
						},
					},
				}),
			},
		);
		expect(installRenderer.status).toBe(200);
		const sandbox = (await installRenderer.json()) as StorySandboxView;
		expect(sandbox.renderers.map((r) => r.id)).toEqual(["native.status"]);

		const rendered = await request(origin, `/api/stories/${story.id}/render`, {
			method: "POST",
			body: JSON.stringify({ nodeIds: [node.id] }),
		});
		expect(rendered.status).toBe(200);
		const renderBody = (await rendered.json()) as {
			floors: Array<{ renderer: string | null; html: string | null }>;
		};
		expect(renderBody.floors[0]?.renderer).toBe("native.status");
		expect(renderBody.floors[0]?.html).toContain("native");

		const cardGet = await request(origin, `/api/stories/${story.id}/card`);
		expect(cardGet.status).toBe(200);

		// 原著不附带角色卡开局无需 st-compat
		const importedPkg = await request(origin, "/api/canon/packages/import", {
			method: "POST",
			body: JSON.stringify({
				package: {
					format: CANON_PACKAGE_FORMAT,
					version: CANON_PACKAGE_VERSION,
					exportedAt: "2026-11-27T00:00:00.000Z",
					book: {
						title: "测试原著",
						filename: "sample.txt",
						encoding: "utf-8",
						charCount: 100,
						chapterCount: 1,
						hasText: true,
					},
					chapters: [
						{
							ordinal: 1,
							volumeTitle: null,
							title: "第1章",
							kind: "chapter",
							charCount: 100,
							paragraphCount: 1,
						},
					],
					entities: [
						{
							name: "少年",
							aliases: [],
							kind: "人物",
							lead: "山门弟子。",
							base: "第1章 少年离开小镇。",
							baseEntries: [{ chapterOrdinal: 1, text: "少年离开小镇。" }],
							firstChapterOrdinal: 1,
							lastChapterOrdinal: 1,
						},
					],
					events: [
						{
							chapterOrdinal: 1,
							seq: 1,
							title: "启程",
							summary: "少年离开小镇。",
							digest: "清晨起风。少年背上行囊。他离开了小镇。",
							participants: ["少年"],
							location: "小镇",
							timeText: "清晨",
							paragraphStart: 1,
							paragraphEnd: 1,
							isInterlude: false,
							timelineOrder: 1,
							isTurningPoint: true,
						},
					],
					voices: [],
					facts: [],
				},
			}),
		});
		expect(importedPkg.status).toBe(201);
		const pkgData = (await importedPkg.json()) as { book: { id: string } };
		const bookId = pkgData.book.id;
		const compiled = await request(
			origin,
			`/api/canon/books/${bookId}/compiled`,
		);
		expect(compiled.status).toBe(200);
		const compiledData = (await compiled.json()) as {
			events: Array<{ id: number }>;
		};
		const startEventId = compiledData.events[0]?.id;
		if (startEventId === undefined) throw new Error("expected canon event");

		const startCanon = await request(origin, "/api/canon/start-story", {
			method: "POST",
			body: JSON.stringify({
				bookId,
				startEventId,
				identityKind: "custom",
				playerName: "旅人",
			}),
		});
		expect(startCanon.status).toBe(201);
	});

	it("未安装编解码扩展时所有依赖接口明确返回 501 not_implemented", async () => {
		const { origin } = await startDecoupledServer();
		const created = await request(origin, "/api/stories", {
			method: "POST",
			body: JSON.stringify({ title: "无扩展故事" }),
		});
		const story = (await created.json()) as StoryView;
		const enableVisualStage = await request(
			origin,
			`/api/stories/${story.id}/plugins`,
			{
				method: "PUT",
				body: JSON.stringify({ switches: { "native.visual-stage": true } }),
			},
		);
		expect(enableVisualStage.status).toBe(200);

		const checks: Array<{ path: string; method: string; body?: unknown }> = [
			{
				path: "/api/stories/from-card",
				method: "POST",
				body: { card: { format: "json", data: "{}" } },
			},
			{
				path: `/api/stories/${story.id}/import`,
				method: "POST",
				body: { card: { format: "json", data: "{}" } },
			},
			{
				path: `/api/stories/${story.id}/card/diff`,
				method: "POST",
				body: { card: { format: "json", data: "{}" } },
			},
			{
				path: `/api/stories/${story.id}/writing/preset`,
				method: "POST",
				body: { preset: "{}" },
			},
			{
				path: "/api/stories/from-chat",
				method: "POST",
				body: { content: "{}" },
			},
			{
				path: `/api/stories/${story.id}/export-chat`,
				method: "GET",
			},
			{
				path: `/api/stories/${story.id}/images/import-st`,
				method: "POST",
				body: { kind: "preset", data: {} },
			},
		];

		for (const check of checks) {
			const res = await request(origin, check.path, {
				method: check.method,
				...(check.body === undefined
					? {}
					: { body: JSON.stringify(check.body) }),
			});
			expect(res.status, `${check.method} ${check.path}`).toBe(501);
			const payload = (await res.json()) as ApiErrorResponse;
			expect(payload.error.code).toBe("not_implemented");
		}
	});
});
