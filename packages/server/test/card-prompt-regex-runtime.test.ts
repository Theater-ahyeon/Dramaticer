import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type BackgroundJobRegistry,
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamingClient,
	createBackgroundJobRegistry,
	createEventStream,
	createOpeningCandidatesHandler,
	createOpeningHandler,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import {
	createCardPromptRegexClient,
	createCardPromptRegexStreamingClient,
	createStCompatHostExtensions,
} from "@dramaticer/st-compat";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { readArchivedCardFields } from "../../st-compat/src/subplugins/st-card-fields.js";
import { type RunningServer, startServer } from "../src/index.js";
import { StoryRuntimeManager } from "../src/runtime.js";

const USAGE = {
	promptTokens: 10,
	completionTokens: 10,
	totalTokens: 20,
	reasoningTokens: 0,
	cachedTokens: 0,
};

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description:
			"林雪持有SECRET，提示词标记PROMPT_ONLY，显示标记DISPLAY_ONLY，应用计数COUNT。",
		first_mes: "门关着，林雪握着SECRET。",
		extensions: {
			regex_scripts: [
				{
					id: "plain",
					scriptName: "普通脱敏",
					findRegex: "/SECRET/g",
					replaceString: "【已脱敏】",
					trimStrings: [],
					placement: [1, 2],
					disabled: false,
					markdownOnly: false,
					promptOnly: false,
					runOnEdit: false,
				},
				{
					id: "count",
					scriptName: "应用次数计数",
					findRegex: "/COUNT/g",
					replaceString: "COUNT·",
					trimStrings: [],
					placement: [1, 2],
					disabled: false,
					markdownOnly: false,
					promptOnly: false,
					runOnEdit: false,
				},
				{
					id: "display-only",
					scriptName: "仅显示脱敏",
					findRegex: "/DISPLAY_ONLY/g",
					replaceString: "【显示已脱敏】",
					trimStrings: [],
					placement: [1, 2],
					disabled: false,
					markdownOnly: true,
					promptOnly: false,
					runOnEdit: false,
				},
				{
					id: "prompt-only",
					scriptName: "提示词脱敏",
					findRegex: "/PROMPT_ONLY/g",
					replaceString: "【提示词已脱敏】",
					trimStrings: [],
					placement: [1, 2],
					disabled: false,
					markdownOnly: false,
					promptOnly: true,
					runOnEdit: false,
				},
			],
		},
	},
};

class RuntimeClient implements LlmStreamingClient {
	readonly requests: LlmRequest[] = [];

	async complete(request: LlmRequest): Promise<LlmResult> {
		this.requests.push(request);
		return this.result(this.response(request));
	}

	stream(request: LlmRequest): LlmStream {
		this.requests.push(request);
		const text = this.response(request);
		const result = this.result(text);
		return createEventStream(async (emit) => {
			emit({ type: "text_delta", delta: text });
			return result;
		});
	}

	private response(request: LlmRequest): string {
		const system = request.messages[0]?.content ?? "";
		if (system.includes("开局导演")) {
			return JSON.stringify({
				place: "门厅",
				time: "清晨",
				participants: [{ name: "林雪", wants: "守住秘密" }],
				conflict: "门外传来脚步声",
				directions: ["开门", "询问", "等待"],
			});
		}
		if (system.includes("开场作者")) {
			return JSON.stringify({
				candidates: ["候选一。", "候选二。", "候选三。"],
			});
		}
		if (system.includes("正在为玩家的下一次输入准备选项")) {
			return JSON.stringify({
				actions: ["观察", "询问", "等待", "推门"],
				sceneChange: "保持安静",
			});
		}
		return "林雪看着门口。";
	}

	private result(text: string): LlmResult {
		return {
			text,
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "fake-model",
			channel: "fake",
			usage: USAGE,
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: null,
		};
	}
}

function config(): LlmChannelsConfig {
	return {
		channels: new Map([
			[
				"fake",
				{
					id: "fake",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:9",
					apiKey: "",
					requestsPerMinute: 0,
					maxRetries: 0,
					retryBaseDelayMs: 0,
					timeoutMs: 1_000,
					cacheRetention: "none",
				},
			],
		]),
		models: new Map(
			["main", "background"].map((alias) => [
				alias,
				{
					alias,
					id: `${alias}-model`,
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: true,
					enabled: true,
					channels: ["fake"],
					tools: null,
					probe: null,
				},
			]),
		),
		roles: new Map(),
		embeddings: new Map(),
		reranker: null,
	};
}

function registry(): BackgroundJobRegistry {
	return createBackgroundJobRegistry({
		opening: createOpeningHandler(),
		opening_candidates: createOpeningCandidatesHandler(),
	});
}

async function start(): Promise<{
	readonly running: RunningServer;
	readonly client: RuntimeClient;
}> {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-card-regex-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const client = new RuntimeClient();
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		channels: {
			load: async () => config(),
			createClient: () => client,
			createBackgroundRegistry: () => registry(),
		},
	});
	onTestFinished(() => running.close());
	return { running, client };
}

async function post(origin: string, path: string): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({}),
	});
}

async function importCard(running: RunningServer): Promise<string> {
	const imported = await fetch(`${running.origin}/api/stories/from-card`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			title: "正则运行时",
			card: { format: "json", data: JSON.stringify(CARD) },
		}),
	});
	expect(imported.status).toBe(201);
	const body = (await imported.json()) as { story: { id: string } };
	return body.story.id;
}

function expectRedacted(
	request: LlmRequest | undefined,
	expectDisplayOnly = false,
): void {
	expect(request).toBeDefined();
	const text =
		request?.messages.map((message) => message.content).join("\n") ?? "";
	expect(text).toContain("【已脱敏】");
	expect(text).toContain("【提示词已脱敏】");
	expect(text).not.toContain("SECRET");
	expect(text).not.toContain("PROMPT_ONLY");
	if (expectDisplayOnly) expect(text).toContain("DISPLAY_ONLY");
}

describe("服务端真实后台路径应用角色卡提示词正则", () => {
	it.each([true, false])(
		"沙箱开关为 %s 时主回合统一经过卡正则客户端包装器",
		async (sandboxEnabled) => {
			const { running, client } = await start();
			const storyId = await importCard(running);
			updateStoryPluginScope(running.store, storyId, {
				switches: { "compat.st-card-sandbox": sandboxEnabled },
			});
			let streamingWrapperCalls = 0;
			const manager = new StoryRuntimeManager({
				store: running.store,
				loadConfig: async () => config(),
				createClient: () => client,
				extensions: createStCompatHostExtensions(),
				wrapStoryStreamingClient: (wrapped, id) => {
					streamingWrapperCalls += 1;
					return createCardPromptRegexStreamingClient(
						wrapped,
						running.store,
						id,
					);
				},
			});
			onTestFinished(() => manager.close());
			const runtime = await manager.get(storyId);
			await runChatTurn({
				store: running.store,
				client: runtime.chatClient,
				storyId,
				userText: "继续。",
				template: runtime.template,
				providers: runtime.providers,
				transportRewriter: runtime.transportRewriter,
				activePluginIds: runtime.storyScope.activePluginIds,
				budgetTokens: 4000,
				structuredOutput: runtime.settings.structuredOutput,
			});
			expect(streamingWrapperCalls).toBe(1);
			expect(client.requests).toHaveLength(1);
			expectRedacted(client.requests[0], true);
			const text =
				client.requests[0]?.messages
					.map((message) => message.content)
					.join("\n") ?? "";
			expect(text.split("COUNT·").length - 1).toBe(1);
		},
	);

	it.each([true, false])(
		"沙箱开关为 %s 时主回合与后台提示词都恰好应用一次卡正则",
		async (sandboxEnabled) => {
			const { running, client } = await start();
			const storyId = await importCard(running);
			updateStoryPluginScope(running.store, storyId, {
				switches: { "compat.st-card-sandbox": sandboxEnabled },
			});
			const openingNodeId = running.store.getHead(storyId)?.id;
			if (openingNodeId === undefined) throw new Error("开场楼层缺失");
			const turn = await fetch(
				`${running.origin}/api/stories/${storyId}/turns`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ text: "继续。" }),
				},
			);
			expect(turn.status).toBe(200);
			await turn.text();
			expectRedacted(client.requests[0], true);
			const mainText =
				client.requests[0]?.messages
					.map((message) => message.content)
					.join("\n") ?? "";
			expect(mainText.split("COUNT·").length - 1).toBe(1);

			client.requests.length = 0;
			running.store.updateStorySettings(storyId, {
				characterPrompt:
					"林雪持有SECRET，提示词标记PROMPT_ONLY，显示标记DISPLAY_ONLY，应用计数COUNT。",
			});
			const manager = new StoryRuntimeManager({
				store: running.store,
				loadConfig: async () => config(),
				createClient: () => client,
				extensions: createStCompatHostExtensions(),
				wrapStoryClient: (client, id) =>
					createCardPromptRegexClient(client, running.store, id),
				wrapStoryStreamingClient: (client, id) =>
					createCardPromptRegexStreamingClient(client, running.store, id),
			});
			onTestFinished(() => manager.close());
			const runtime = await manager.get(storyId);
			const openingEntry = runtime.backgroundRegistry.get("opening");
			if (openingEntry === undefined) throw new Error("开局任务未注册");
			if (runtime.backgroundClient === null) throw new Error("后台客户端缺失");
			await openingEntry.handler({
				store: running.store,
				client: runtime.backgroundClient,
				job: {
					id: 2,
					storyId,
					nodeId: null,
					kind: "opening",
					status: "running",
					attempts: 1,
					lastError: null,
					createdAt: "2026-12-13T00:00:00.000Z",
					startedAt: null,
					finishedAt: null,
				},
			});
			expect(client.requests).toHaveLength(1);
			const backgroundRequest = client.requests[0];
			expectRedacted(backgroundRequest, true);
			const backgroundText =
				backgroundRequest?.messages
					.map((message) => message.content)
					.join("\n") ?? "";
			expect(backgroundText.split("COUNT·").length - 1).toBe(1);
			expect(running.store.getNode(openingNodeId)?.raw).toBe(
				"门关着，林雪握着SECRET。",
			);
			expect(
				readArchivedCardFields(running.store, storyId)?.description,
			).toContain("COUNT");
		},
	);

	it("开局生成路由最终请求脱敏且卡片归档保留原文", async () => {
		const { running, client } = await start();
		const storyId = await importCard(running);
		const response = await post(
			running.origin,
			`/api/stories/${storyId}/openings/generate`,
		);
		expect(response.status).toBe(202);
		await vi.waitFor(() => {
			expect(
				client.requests.some((request) =>
					(request.messages[0]?.content ?? "").includes("开场作者"),
				),
			).toBe(true);
		});
		const request = client.requests.find((item) =>
			(item.messages[0]?.content ?? "").includes("开场作者"),
		);
		expectRedacted(request, true);
		expect(running.store.getHead(storyId)?.raw).toBe(
			"门关着，林雪握着SECRET。",
		);
		expect(
			readArchivedCardFields(running.store, storyId)?.description,
		).toContain("SECRET");
	});

	it("导演候选后台任务最终请求脱敏且楼层原文保留", async () => {
		const { running, client } = await start();
		const storyId = await importCard(running);
		running.store.appendNode({
			id: "secret-floor",
			storyId,
			parentId: running.store.getHead(storyId)?.id ?? null,
			role: "assistant",
			raw: "林雪说出SECRET与PROMPT_ONLY。",
		});
		running.store.setHead(storyId, "secret-floor");
		const turn = await fetch(`${running.origin}/api/stories/${storyId}/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "继续。" }),
		});
		expect(turn.status).toBe(200);
		await turn.text();
		expectRedacted(client.requests[0], true);
		expect(
			client.requests[0]?.messages
				.map((message) => message.content)
				.join("\n")
				.split("【已脱敏】").length - 1,
		).toBe(4);
		const manager = new StoryRuntimeManager({
			store: running.store,
			loadConfig: async () => config(),
			createClient: () => client,
			extensions: createStCompatHostExtensions(),
			wrapStoryClient: (client, id) =>
				createCardPromptRegexClient(client, running.store, id),
		});
		onTestFinished(() => manager.close());
		const runtime = await manager.get(storyId);
		const entry = runtime.backgroundRegistry.get("candidate_actions");
		if (entry === undefined) throw new Error("导演候选任务未注册");
		if (runtime.backgroundClient === null) throw new Error("后台客户端缺失");
		await entry.handler({
			store: running.store,
			client: runtime.backgroundClient,
			job: {
				id: 1,
				storyId,
				nodeId: "secret-floor",
				kind: "candidate_actions",
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-13T00:00:00.000Z",
				startedAt: null,
				finishedAt: null,
			},
		});
		const request = client.requests.find((item) =>
			(item.messages[0]?.content ?? "").includes(
				"正在为玩家的下一次输入准备选项",
			),
		);
		expectRedacted(request);
		expect(running.store.getNode("secret-floor")?.raw).toContain("SECRET");

		running.store.updateStorySettings(storyId, {
			characterPrompt:
				"林雪持有SECRET，提示词标记PROMPT_ONLY，显示标记DISPLAY_ONLY。",
		});
		const openingEntry = runtime.backgroundRegistry.get("opening");
		if (openingEntry === undefined) throw new Error("开局任务未注册");
		await openingEntry.handler({
			store: running.store,
			client: runtime.backgroundClient,
			job: {
				id: 2,
				storyId,
				nodeId: null,
				kind: "opening",
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-13T00:00:00.000Z",
				startedAt: null,
				finishedAt: null,
			},
		});
		const openingRequest = client.requests
			.filter((item) => (item.messages[0]?.content ?? "").includes("开局导演"))
			.at(-1);
		expectRedacted(openingRequest, true);
	});
});
