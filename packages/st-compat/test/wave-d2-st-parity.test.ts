import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_STORY_PLUGIN_PROFILE_ID,
	type LlmCallOptions,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryPluginAssembler,
	StoryStore,
	assembleContext,
	compileTurnContext,
	createDefaultContextTemplate,
	createEventStream,
	editState,
	readLedger,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { afterEach, describe, expect, it } from "vitest";
import { StoryRuntimeManager } from "../../server/src/runtime.js";
import { type RunningServer, startServer } from "../../server/src/server.js";
import { createStCompatHostExtensions } from "../src/host-extensions.js";
import { readLazySandboxPromptPlan } from "../src/st-renderer/config.js";
import { ST_CARD_SANDBOX_PLUGIN_ID } from "../src/subplugins/card-sandbox.js";

const createdDirs: string[] = [];
const openedStores: StoryStore[] = [];
const activeCleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	for (const fn of activeCleanups.splice(0).reverse()) {
		try {
			await fn();
		} catch {
			// 忽略清理异常
		}
	}
	for (const store of openedStores.splice(0)) {
		try {
			store.close();
		} catch {
			// 忽略已关闭存储
		}
	}
	for (const dir of createdDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
});

function openTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-d2-"));
	createdDirs.push(dir);
	return dir;
}

function openStore(): StoryStore {
	const store = StoryStore.open(join(openTempDir(), "story.db"));
	openedStores.push(store);
	return store;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = openTempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>test</title>",
	);
	const server = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	activeCleanups.push(() => server.close());
	return server;
}

function createFakeClient(replies: readonly string[]): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			const text = replies[requests.length - 1] ?? "默认回复。";
			return {
				text,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-model",
				channel: "fake-channel",
				usage: {
					promptTokens: 10,
					completionTokens: 20,
					totalTokens: 30,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: { text, reasoning: "" },
			};
		},
		stream(request: LlmRequest, _options?: LlmCallOptions) {
			requests.push(request);
			const text = replies[requests.length - 1] ?? "默认回复。";
			const result: LlmResult = {
				text,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-model",
				channel: "fake-channel",
				usage: {
					promptTokens: 10,
					completionTokens: 20,
					totalTokens: 30,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: { text, reasoning: "" },
			};
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: text });
				return result;
			});
		},
	};
	return { client, requests };
}

describe("Wave D2: ST 生产级 EJS、MVU Floor 1 播种与惰性 injectPrompts 重算", () => {
	it("1. 生产管线对角色卡 6 个提示词字段与预设提示词执行有界、只读 MVU 的沙箱 EJS 求值", async () => {
		const store = openStore();
		store.createStory({ id: "s-ejs-prod", title: "生产 EJS" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		const presetCodec = ext.content.preset;
		if (!cardCodec || !presetCodec) throw new Error("codecs missing");

		const cardJson = JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "沈清晏",
				description:
					"<% define('badge', '金印'); %>档案：<%= getchar('name') %>，好感=<%= getvar('affection') %>，<%= setvar('affection', 999) %>",
				personality: "性格：冷峻，徽记=<%= badge %>",
				scenario: "场景：<%= getvar('$native.scene.place') ?? '大理寺' %>",
				system_prompt: "系统：<%- '守则<' + 'A>' %>",
				mes_example: "示例：<%= getvar('mood') %>",
				post_history_instructions:
					"尾注：<% if (getvar('affection') >= 10) { %>亲近模式<% } %>",
				first_mes: "夜雪初歇。",
				character_book: {
					name: "变量",
					entries: [
						{
							id: 1,
							keys: [],
							comment: "[initvar]",
							content: "affection: 15\nmood: 警觉",
							enabled: true,
							constant: true,
						},
					],
				},
			},
		});
		const parsedCard = cardCodec.parseCard({ format: "json", data: cardJson });
		const imported = cardCodec.importContent(store, "s-ejs-prod", {
			card: parsedCard,
		});
		store.updateStorySettings("s-ejs-prod", {
			cardName: imported.cardName,
			characterPrompt: imported.characterPrompt,
		});

		const f1 = store.appendNode({
			storyId: "s-ejs-prod",
			parentId: null,
			role: "assistant",
			raw: "夜雪初歇。",
		});
		store.setHead("s-ejs-prod", f1.id);
		store.appendStateDiffs([
			{
				storyId: "s-ejs-prod",
				nodeId: f1.id,
				path: ["scene", "place"],
				op: "set",
				value: "总控室",
				source: "model",
			},
		]);

		presetCodec.importPreset(store, "s-ejs-prod", {
			preset: JSON.stringify({
				name: "EJS预设",
				prompts: [
					{
						identifier: "p-top",
						name: "预设规则",
						role: "system",
						content:
							"预设徽记=<%= badge %>，预设好感=<%= getvar('affection') %>，卡名={{char}}",
						enabled: true,
					},
					{
						identifier: "chatHistory",
						name: "Chat History",
						marker: true,
						enabled: true,
					},
				],
				extensions: {
					SPreset: {
						MessageInjections: [
							{
								identifier: "sp-inj",
								role: "system",
								content: "注入状态=<%= getvar('mood') %>",
								position: "bottom",
							},
						],
					},
				},
			}),
		});

		updateStoryPluginScope(store, "s-ejs-prod", {
			switches: {
				"native.world-codex": false,
				"compat.st-preset": true,
				"compat.st-mvu": true,
			},
		});

		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s-ejs-prod",
			characterPrompt: imported.characterPrompt,
			extensions: ext,
		});
		activeCleanups.push(() => scope.dispose());

		const { client, requests } = createFakeClient(["她缓缓抬头。"]);
		const res = await runChatTurn({
			store,
			client,
			storyId: "s-ejs-prod",
			userText: "我递上茶盏。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			worldGuards: scope.worldGuards,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});

		const sent = requests[0]?.messages.map((m) => m.content).join("\n") ?? "";
		expect(sent).toContain("档案：沈清晏，好感=15");
		expect(sent).toContain("性格：冷峻，徽记=金印");
		expect(sent).toContain("场景：总控室");
		expect(sent).toContain("系统：守则<A>");
		expect(sent).toContain("示例：警觉");
		expect(sent).toContain("尾注：亲近模式");
		expect(sent).toContain("预设徽记=金印，预设好感=999，卡名=沈清晏");
		expect(sent).toContain("注入状态=警觉");
		// 修复硬编码 preparation: true 后，合法 setvar('affection', 999) 经受守台账落盘（守 I12/I4）
		expect(readLedger(store, res.node.id, ["mvu", "affection"])).toBe(999);
	});

	it("1b. 角色卡/预设 EJS 死循环受预算熔断且沙箱逃逸不泄漏宿主变量", async () => {
		const store = openStore();
		store.createStory({ id: "s-ejs-guard", title: "沙箱熔断" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		const presetCodec = ext.content.preset;
		if (!cardCodec || !presetCodec) throw new Error("codecs missing");

		const escapeCard = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "安全探针",
					description:
						"<%= typeof process !== 'undefined' ? process.version : 'SAFE_NO_PROCESS' %>",
					first_mes: "开场。",
				},
			}),
		});
		const importedSafe = cardCodec.importContent(store, "s-ejs-guard", {
			card: escapeCard,
		});
		store.updateStorySettings("s-ejs-guard", {
			cardName: importedSafe.cardName,
			characterPrompt: importedSafe.characterPrompt,
		});
		presetCodec.importPreset(store, "s-ejs-guard", {
			preset: JSON.stringify({
				name: "逃逸测试预设",
				prompts: [
					{
						identifier: "escape-probe",
						name: "逃逸探针",
						role: "system",
						content:
							"逃逸=<%= typeof require !== 'undefined' ? 'LEAK' : 'SAFE_NO_REQUIRE' %>",
						enabled: true,
					},
					{
						identifier: "chatHistory",
						name: "Chat History",
						marker: true,
						enabled: true,
					},
				],
			}),
		});
		updateStoryPluginScope(store, "s-ejs-guard", {
			switches: {
				"native.world-codex": false,
				"compat.st-preset": true,
			},
		});
		const assembler = new StoryPluginAssembler();
		const safeScope = await assembler.assemble({
			store,
			storyId: "s-ejs-guard",
			characterPrompt: importedSafe.characterPrompt,
			extensions: ext,
		});
		activeCleanups.push(() => safeScope.dispose());

		const { client, requests } = createFakeClient(["探针完成。", "超时恢复。"]);
		const safeRes = await runChatTurn({
			store,
			client,
			storyId: "s-ejs-guard",
			userText: "继续",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: safeScope.providers,
			transportRewriter: safeScope.transportRewriter,
			activePluginIds: safeScope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(safeRes.node.raw).toBe("探针完成。");
		const safeSent =
			requests[0]?.messages.map((m) => m.content).join("\n") ?? "";
		expect(safeSent).not.toContain("LEAK");
		expect(safeSent).toContain("SAFE_NO_PROCESS");
		expect(safeSent).toContain("SAFE_NO_REQUIRE");

		// 无限循环模板在短 hookBudgetMs 下被终止并记入 timeout，不阻塞或崩溃回合
		store.createStory({ id: "s-ejs-loop", title: "死循环熔断" });
		const loopCard = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "死循环",
					description: "<% while (true) {} %>不会输出",
					first_mes: "开场。",
				},
			}),
		});
		const importedLoop = cardCodec.importContent(store, "s-ejs-loop", {
			card: loopCard,
		});
		store.updateStorySettings("s-ejs-loop", {
			cardName: importedLoop.cardName,
			characterPrompt: importedLoop.characterPrompt,
		});
		updateStoryPluginScope(store, "s-ejs-loop", {
			switches: {
				"native.world-codex": false,
				"compat.st-preset": true,
			},
		});
		const loopScope = await assembler.assemble({
			store,
			storyId: "s-ejs-loop",
			characterPrompt: importedLoop.characterPrompt,
			extensions: ext,
		});
		activeCleanups.push(() => loopScope.dispose());
		const loopRes = await runChatTurn({
			store,
			client,
			storyId: "s-ejs-loop",
			userText: "触发死循环",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: loopScope.providers,
			transportRewriter: loopScope.transportRewriter,
			activePluginIds: loopScope.activePluginIds,
			budgetTokens: 4000,
			hookBudgetMs: 120,
			structuredOutput: "text-tags",
		});
		expect(loopRes.node.raw).toBe("超时恢复。");
		expect(
			loopRes.trace.hooks?.some((h) =>
				h.templates?.some((t) => t.outcome === "timeout"),
			),
		).toBe(true);
	});

	it("2. 导入含 [initvar]/metadata/first_mes <initvar> 的角色卡后 Floor 1 立即播种 mvu.*（守 I4/I12/I16）", async () => {
		const app = await startTestServer();

		const cardJson = JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "白露",
				description: "剑修。",
				first_mes: "剑意如霜。\n<initvar>\nmp: 80\nstance: 守势\n</initvar>",
				extensions: {
					initvar: { reputation: 5 },
				},
				character_book: {
					name: "初始化世界书",
					entries: [
						{
							id: 1,
							keys: ["init"],
							comment: "属性初始化",
							content: "[initvar]\nhp: 100\nmp: 20",
							enabled: true,
							constant: false,
						},
					],
				},
			},
		});

		const res = await fetch(`${app.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				card: { format: "json", data: cardJson },
			}),
		});
		expect(res.status).toBe(201);
		const created = (await res.json()) as { story: { id: string } };
		const storyId = created.story.id;
		const floor1 = app.store.getHead(storyId);
		expect(floor1).not.toBeNull();
		if (floor1 === null) throw new Error("Floor 1 missing");

		// Floor 1 导入后立即拥有完整 mvu 初始变量，且 I4 原文未改
		expect(floor1.raw).toContain("<initvar>");
		expect(readLedger(app.store, floor1.id, ["mvu"])).toEqual({
			hp: 100,
			mp: 80,
			stance: "守势",
			reputation: 5,
		});

		// 验证 I16：玩家锁定 mvu.hp 后，再次触发 compat.st-mvu 装配/补种绝不覆盖玩家锁
		editState(app.store, storyId, floor1.id, ["mvu", "hp"], 42);
		updateStoryPluginScope(app.store, storyId, {
			switches: { "compat.st-mvu": true },
		});
		const scope = await new StoryPluginAssembler().assemble({
			store: app.store,
			storyId,
			characterPrompt: "剑修。",
			extensions: createStCompatHostExtensions(),
		});
		activeCleanups.push(() => scope.dispose());
		expect(readLedger(app.store, floor1.id, ["mvu", "hp"])).toBe(42);
	});

	it("3. injectPrompts / uninjectPrompts 惰性增量重算，不拆毁重建 StoryRuntime", async () => {
		const app = await startTestServer();

		const cardJson = JSON.stringify({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "汐音",
				first_mes: "开场。",
				extensions: {
					tavern_helper: {
						scripts: [
							{
								id: "s1",
								name: "脚本",
								enabled: true,
								type: "script",
								content: "console.log('ok');",
							},
						],
					},
				},
			},
		});
		const importRes = await fetch(`${app.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ card: { format: "json", data: cardJson } }),
		});
		expect(importRes.status).toBe(201);
		const { story } = (await importRes.json()) as { story: { id: string } };
		const storyId = story.id;

		const pluginRes = await fetch(
			`${app.origin}/api/stories/${storyId}/plugins`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					switches: { [ST_CARD_SANDBOX_PLUGIN_ID]: true },
				}),
			},
		);
		const pluginText = await pluginRes.text();
		expect(pluginRes.status, pluginText).toBe(200);

		const runtimeManager = new StoryRuntimeManager({
			store: app.store,
			extensions: createStCompatHostExtensions(),
			loadConfig: async () => ({
				channels: new Map([
					[
						"p1",
						{
							id: "p1",
							api: "openai-completions",
							baseUrl: "http://127.0.0.1:9",
							apiKey: "k",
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
							id: "fake",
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
				roles: new Map([
					["writer", "main"],
					["settler", "main"],
					["planner", "main"],
				]),
				embeddings: new Map(),
				reranker: null,
			}),
		});
		activeCleanups.push(() => runtimeManager.close());

		const rtBefore = await runtimeManager.get(storyId);
		expect(rtBefore.storyScope.isPluginEnabled(ST_CARD_SANDBOX_PLUGIN_ID)).toBe(
			true,
		);
		expect(rtBefore.transportRewriter).not.toBeNull();
		expect(readLazySandboxPromptPlan(app.store, storyId).items).toHaveLength(0);

		const baseAssembled = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 4000,
			storyId,
			nodeId: app.store.getHead(storyId)?.id ?? null,
			providers: rtBefore.providers,
		});
		const emptyCompiled = compileTurnContext({
			assembled: baseAssembled,
			budgetTokens: 4000,
			transportRewriter: rtBefore.transportRewriter,
		});
		expect(emptyCompiled.cache.degraded).toBe(false);

		// 通过 HTTP 注入提示词：StoryRuntime 保持同一实例不被拆毁
		const injectRes = await fetch(
			`${app.origin}/api/stories/${storyId}/sandbox/prompts`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					prompts: [
						{
							id: "hud-inject",
							content: "HUD规则：保持第一人称",
							position: "after_prompt",
							role: "system",
						},
					],
				}),
			},
		);
		expect(injectRes.status).toBe(200);
		const rtAfterInject = await runtimeManager.get(storyId);
		expect(rtAfterInject).toBe(rtBefore);
		expect(rtAfterInject.storyScope).toBe(rtBefore.storyScope);

		const compiledAfterInject = compileTurnContext({
			assembled: baseAssembled,
			budgetTokens: 4000,
			transportRewriter: rtAfterInject.transportRewriter,
		});
		expect(
			compiledAfterInject.messages.map((m) => m.content).join("\n"),
		).toContain("HUD规则：保持第一人称");
		expect(compiledAfterInject.cache.degraded).toBe(true);

		// 通过 HTTP 移除注入词：仍为同一 StoryRuntime 实例，且恢复非降级态
		const uninjectRes = await fetch(
			`${app.origin}/api/stories/${storyId}/sandbox/prompts`,
			{
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					ids: ["hud-inject"],
				}),
			},
		);
		expect(uninjectRes.status).toBe(200);
		const rtAfterUninject = await runtimeManager.get(storyId);
		expect(rtAfterUninject).toBe(rtBefore);

		const compiledAfterUninject = compileTurnContext({
			assembled: baseAssembled,
			budgetTokens: 4000,
			transportRewriter: rtAfterUninject.transportRewriter,
		});
		expect(
			compiledAfterUninject.messages.map((m) => m.content).join("\n"),
		).not.toContain("HUD规则：保持第一人称");
		expect(compiledAfterUninject.cache.degraded).toBe(false);
	});
});
