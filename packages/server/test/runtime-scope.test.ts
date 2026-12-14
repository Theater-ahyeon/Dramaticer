import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmChannelsConfig,
	SCENE_JOB_KIND,
	SETTLE_JOB_KIND,
	readPluginsScopeRevision,
	readWritingRevision,
} from "@dramaticer/core";
import type {
	ApiErrorResponse,
	MigrateLoreResult,
	StoryPluginConflictErrorDetails,
	StoryPluginsView,
	StoryRenderView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { StoryRuntimeManager } from "../src/runtime.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-runtime-scope-"));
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

async function jsonRequest(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

describe("Cordis 双作用域故事运行时、热重载与 API 契约", () => {
	it("GET/PUT /api/stories/:id/plugins 支持 4 档切换、409 冲突建议与 retain 留存", async () => {
		const running = await startTestServer();
		const { store, origin } = running;
		store.createStory({ id: "s1", title: "双作用域故事" });
		store.insertLoreEntries([
			{
				id: "lore-keep-1",
				storyId: "s1",
				name: "旧设定条目",
				content: "停用插件时应保持原样不丢失。",
				constant: true,
				keywords: [],
				source: "keep-source-1",
			},
		]);

		const initialRes = await jsonRequest(
			origin,
			"GET",
			"/api/stories/s1/plugins",
		);
		expect(initialRes.status).toBe(200);
		const initial = (await initialRes.json()) as StoryPluginsView;
		expect(initial.profileId).toBe("next-gen-native");
		expect(initial.scopeRevision).toBe(0);
		expect(initial.profiles).toHaveLength(4);
		expect(initial.plugins).toHaveLength(13);
		expect(initial.loreMigration.pendingCount).toBe(1);

		// 开启与 native.world-codex 互斥的 compat.st-worldbook -> 409 中文原因 + 切换建议
		const conflictRes = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s1/plugins",
			{ switches: { "compat.st-worldbook": true } },
		);
		expect(conflictRes.status).toBe(409);
		const conflictBody = (await conflictRes.json()) as ApiErrorResponse;
		expect(conflictBody.error.message).toContain("世界知识");
		const details = conflictBody.error
			.details as StoryPluginConflictErrorDetails;
		expect(details.conflicts.length).toBeGreaterThanOrEqual(1);
		expect(details.suggestions.length).toBeGreaterThanOrEqual(2);
		expect(readPluginsScopeRevision(store, "s1")).toBe(0);

		// 按建议切换：只保留 compat.st-worldbook
		const keepWorldbook = details.suggestions.find(
			(item) => item.id === "keep:compat.st-worldbook",
		);
		expect(keepWorldbook).toBeDefined();
		if (!keepWorldbook) throw new Error("missing keep:compat.st-worldbook");
		const resolvedRes = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s1/plugins",
			keepWorldbook.patch,
		);
		expect(resolvedRes.status).toBe(200);
		const resolved = (await resolvedRes.json()) as StoryPluginsView;
		expect(resolved.scopeRevision).toBe(1);
		expect(
			resolved.plugins.find((item) => item.id === "compat.st-worldbook")
				?.enabled,
		).toBe(true);
		expect(
			resolved.plugins.find((item) => item.id === "native.world-codex")
				?.enabled,
		).toBe(false);

		// 切到极简纯写：停用世界/记忆能力但默认 retain 不删数据
		const minimalRes = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s1/plugins",
			{ profileId: "minimalist-pure-write" },
		);
		expect(minimalRes.status).toBe(200);
		expect(readPluginsScopeRevision(store, "s1")).toBe(2);
		expect(store.listLoreEntries("s1")).toHaveLength(1);
	});

	it("POST /api/stories/:id/plugins/migrate-lore 幂等迁入并递增版本", async () => {
		const running = await startTestServer();
		const { store, origin } = running;
		store.createStory({ id: "s1", title: "迁移接口测试" });
		store.insertLoreEntries([
			{
				id: "e1",
				storyId: "s1",
				name: "顾寒舟",
				content: "北境镇守使。",
				constant: false,
				keywords: ["顾寒舟"],
				source: "s1:entity",
			},
			{
				id: "e2",
				storyId: "s1",
				name: "北境霜律",
				content: "寒潮降临时城门闭锁。",
				constant: true,
				keywords: [],
				source: "s1:axiom",
			},
		]);
		store.saveImportAuditEntries("s1", [
			{
				source: "s1:entity",
				title: "顾寒舟",
				content: "北境镇守使。",
				matches: [{ kind: "entity", rules: ["r-ent"] }],
				rulePrimary: "entity",
				constant: false,
			},
			{
				source: "s1:axiom",
				title: "北境霜律",
				content: "寒潮降临时城门闭锁。",
				matches: [{ kind: "common", rules: ["r-com"] }],
				rulePrimary: "common",
				constant: true,
			},
		]);

		const res = await jsonRequest(
			origin,
			"POST",
			"/api/stories/s1/plugins/migrate-lore",
			{},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as MigrateLoreResult;
		expect(body.migratedNow).toBe(2);
		expect(body.entitiesUpserted).toBe(1);
		expect(body.axiomsStaged).toBe(1);
		expect(body.status.pendingCount).toBe(0);

		const resAgain = await jsonRequest(
			origin,
			"POST",
			"/api/stories/s1/plugins/migrate-lore",
			{},
		);
		expect(resAgain.status).toBe(200);
		const bodyAgain = (await resAgain.json()) as MigrateLoreResult;
		expect(bodyAgain.migratedNow).toBe(0);
		expect(bodyAgain.alreadyMigrated).toBe(2);
	});

	it("StoryRuntimeManager 缓存按 scopeRevision 失效并及时 dispose，renderStoryFloors 严格门控 st-card-ui", async () => {
		const running = await startTestServer();
		const { store, origin } = running;
		store.createStory({ id: "s1", title: "热重载故事" });
		const stCardRes = await jsonRequest(
			origin,
			"POST",
			"/api/stories/s1/import",
			{
				card: {
					format: "json",
					data: JSON.stringify({
						spec: "chara_card_v2",
						spec_version: "2.0",
						data: {
							name: "测试卡",
							description: "包含酒馆美化正则",
							first_mes: "他推开铁门。<stat>体力：5</stat>",
							extensions: {
								regex_scripts: [
									{
										id: "r1",
										scriptName: "状态栏美化",
										findRegex: "/<stat>(.*?)<\\/stat>/g",
										replaceString: '<div class="st-stat">$1</div>',
										trimStrings: [],
										placement: [2],
										disabled: false,
										markdownOnly: false,
										promptOnly: false,
										runOnEdit: false,
									},
								],
							},
						},
					}),
				},
			},
		);
		expect(stCardRes.status).toBe(200);
		const pathRes = await jsonRequest(origin, "GET", "/api/stories/s1/path");
		expect(pathRes.status).toBe(200);
		const pathBody = (await pathRes.json()) as {
			readonly nodes: readonly { id: string; role: string }[];
		};
		const node = pathBody.nodes.find((item) => item.role === "assistant");
		expect(node).toBeDefined();
		if (!node) throw new Error("imported assistant node missing");

		const renderedOffRes = await jsonRequest(
			origin,
			"POST",
			"/api/stories/s1/render",
			{ nodeIds: [node.id] },
		);
		expect(renderedOffRes.status).toBe(200);
		const renderedOff = (await renderedOffRes.json()) as StoryRenderView;
		expect(renderedOff.floors[0]?.renderer).toBeNull();
		expect(renderedOff.floors[0]?.html).toBeNull();

		const channels: LlmChannelsConfig = {
			channels: new Map([
				[
					"p1",
					{
						id: "p1",
						api: "openai-completions",
						baseUrl: "http://127.0.0.1:9",
						apiKey: "test-key",
						requestsPerMinute: 0,
						maxRetries: 0,
						retryBaseDelayMs: 0,
						timeoutMs: 1_000,
						cacheRetention: "none",
					},
				],
			]),
			models: new Map([
				[
					"main",
					{
						alias: "main",
						id: "fake-model",
						contextWindow: 8_192,
						maxTokens: 1_024,
						reasoning: true,
						enabled: true,
						channels: ["p1"],
						tools: null,
						probe: null,
					},
				],
			]),
			roles: new Map<"writer" | "settler" | "planner" | "judge", string>([
				["writer", "main"],
				["settler", "main"],
				["planner", "main"],
			]),
			embeddings: new Map(),
			reranker: null,
		};
		const manager = new StoryRuntimeManager({
			store,
			loadConfig: async () => channels,
		});
		const scopeDisabled = await manager.getScope("s1");
		expect(scopeDisabled.isPluginEnabled("compat.st-card-sandbox")).toBe(false);
		expect(await manager.getScope("s1")).toBe(scopeDisabled);

		// 通过 HTTP API 启用 compat.st-card-sandbox -> scopeRevision++ & writing_revision++ & 旧 scope 失效重建
		const writingBefore = readWritingRevision(store, "s1");
		const toggleRes = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s1/plugins",
			{ switches: { "compat.st-card-sandbox": true } },
		);
		expect(toggleRes.status).toBe(200);
		expect(readWritingRevision(store, "s1")).toBe(writingBefore + 1);

		const scopeEnabled = await manager.getScope("s1");
		expect(scopeEnabled).not.toBe(scopeDisabled);
		expect(scopeEnabled.scopeRevision).toBe(1);
		expect(scopeEnabled.isPluginEnabled("compat.st-card-sandbox")).toBe(true);

		const renderedOnRes = await jsonRequest(
			origin,
			"POST",
			"/api/stories/s1/render",
			{ nodeIds: [node.id] },
		);
		expect(renderedOnRes.status).toBe(200);
		const renderedOn = (await renderedOnRes.json()) as StoryRenderView;
		expect(renderedOn.floors[0]?.renderer).toBe("st-content-regex");
		expect(renderedOn.floors[0]?.html).toContain('class="st-stat"');

		// StoryRuntimeManager.get() 在插件变更与 close() 时裁剪后台任务并正常回收
		const rt1 = await manager.get("s1");
		expect(rt1.backgroundRegistry.has(SETTLE_JOB_KIND)).toBe(true);
		expect(rt1.backgroundRegistry.has(SCENE_JOB_KIND)).toBe(true);

		// 切到极简模式再取 runtime，旧 scope 被替换，memory 后台任务被裁剪
		const minRes = await jsonRequest(origin, "PUT", "/api/stories/s1/plugins", {
			profileId: "minimalist-pure-write",
		});
		expect(minRes.status).toBe(200);
		const rt2 = await manager.get("s1");
		expect(rt2).not.toBe(rt1);
		expect(rt2.backgroundRegistry.has(SETTLE_JOB_KIND)).toBe(false);
		expect(rt2.backgroundRegistry.has(SCENE_JOB_KIND)).toBe(false);
		await manager.close();
	});
});
