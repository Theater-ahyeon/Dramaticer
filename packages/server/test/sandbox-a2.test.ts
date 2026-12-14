import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamingClient,
	createBackgroundJobRegistry,
} from "@dramaticer/core";
import type {
	ImportStoryResult,
	SandboxBackgroundGenerateResult,
	SandboxFloorsMutateResult,
	SandboxPromptInjectionsView,
	SandboxRejectionsView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const USAGE = {
	promptTokens: 12,
	completionTokens: 8,
	totalTokens: 20,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-sandbox-a2-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function fakeChannelsConfig(): LlmChannelsConfig {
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
		models: new Map([
			[
				"main",
				{
					alias: "main",
					id: "fake-main",
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: false,
					enabled: true,
					channels: ["fake"],
					tools: null,
					probe: null,
				},
			],
			[
				"background",
				{
					alias: "background",
					id: "fake-bg",
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: false,
					enabled: true,
					channels: ["fake"],
					tools: null,
					probe: null,
				},
			],
		]),
		roles: new Map(),
		embeddings: new Map(),
		reranker: null,
	};
}

class FakeBackgroundClient implements LlmStreamingClient {
	readonly requests: LlmRequest[] = [];

	async complete(request: LlmRequest): Promise<LlmResult> {
		this.requests.push(request);
		const lastUser = [...request.messages]
			.reverse()
			.find((m) => m.role === "user");
		return {
			text: `静默生成结果:${lastUser?.content ?? ""}`,
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "fake-bg",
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

	stream(): LlmStream {
		throw new Error("本测试不走流式");
	}
}

async function startA2Server(): Promise<{
	readonly server: RunningServer;
	readonly client: FakeBackgroundClient;
}> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const client = new FakeBackgroundClient();
	const config = fakeChannelsConfig();
	const server = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		channels: {
			load: async () => config,
			createClient: () => client,
			createBackgroundRegistry: () => createBackgroundJobRegistry({}),
		},
	});
	onTestFinished(() => server.close());
	return { server, client };
}

function stHelperCard(): string {
	return JSON.stringify({
		spec: "chara_card_v3",
		spec_version: "3.0",
		data: {
			name: "汐音",
			first_mes: "开场第一楼",
			extensions: {
				tavern_helper: {
					scripts: [
						{
							id: "s1",
							name: "助手脚本",
							enabled: true,
							type: "script",
							info: "",
							button: {},
							data: {},
							content: "console.log('ready');",
						},
					],
				},
			},
		},
	});
}

describe("A2 服务端：提示词注入池、I4 删楼隐藏/分支与 I18+I11 静默生成路由", () => {
	it("支持 /sandbox/prompts 增查删、/sandbox/floors op=delete（不改 nodes.raw）以及 /sandbox/generate I18 权限与 I11 预算门控", async () => {
		const { server, client } = await startA2Server();
		const importRes = await fetch(`${server.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ card: { format: "json", data: stHelperCard() } }),
		});
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportStoryResult;
		const storyId = imported.story.id;

		// 未启用 compat.st-card-sandbox 时拒绝提示词注入
		const deniedPromptRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/prompts`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					prompts: [{ id: "p1", content: "临时提示" }],
				}),
			},
		);
		expect(deniedPromptRes.status).toBe(403);

		// 启用原卡前端
		await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/plugins`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ switches: { "compat.st-card-sandbox": true } }),
			},
		);

		// 写入、查询并删除沙箱临时注入池
		const injectRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/prompts`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					prompts: [
						{
							id: "p1",
							content: "临时规则",
							position: "in_chat",
							depth: 1,
							role: "system",
						},
					],
					once: true,
				}),
			},
		);
		expect(injectRes.status).toBe(200);
		const injected = (await injectRes.json()) as SandboxPromptInjectionsView;
		expect(injected.injections).toHaveLength(1);
		expect(injected.injections[0]?.ephemeral).toBe(true);

		const uninjectRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/prompts`,
			{
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ renderer: "st-helper-host", ids: ["p1"] }),
			},
		);
		expect(uninjectRes.status).toBe(200);
		const uninjected =
			(await uninjectRes.json()) as SandboxPromptInjectionsView;
		expect(uninjected.injections).toEqual([]);

		// I18：backgroundGenerate 默认关闭，必须返 403 并记入 sandbox rejections
		const deniedGenRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/generate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					mode: "raw",
					prompt: "你好",
				}),
			},
		);
		expect(deniedGenRes.status).toBe(403);
		const rejRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/rejections`,
		);
		const rejView = (await rejRes.json()) as SandboxRejectionsView;
		expect(
			rejView.rejections.some((r) => r.target === "backgroundGenerate"),
		).toBe(true);

		// 玩家显式授予 backgroundGenerate（I18）
		await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/capabilities`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					capability: "backgroundGenerate",
					granted: true,
				}),
			},
		);

		// 首楼 1 层开场对应 I11 常规预算 = 2 次调用：前 2 次成功，第 3 次返回 429
		const nodesBefore = server.store.listStoryNodes(storyId).length;
		const gen1Res = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/generate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					mode: "raw",
					systemPrompt: "系统规则",
					prompt: "第一次静默生成",
					maxTokens: 128,
				}),
			},
		);
		expect(gen1Res.status).toBe(200);
		const gen1 = (await gen1Res.json()) as SandboxBackgroundGenerateResult;
		expect(gen1.text).toBe("静默生成结果:第一次静默生成");
		expect(gen1.budgetRemaining).toBe(1);
		// 绝不新增时间线楼层、不绕过主结算器
		expect(server.store.listStoryNodes(storyId).length).toBe(nodesBefore);
		expect(client.requests[0]?.messages).toEqual([
			{ role: "system", content: "系统规则" },
			{ role: "user", content: "第一次静默生成" },
		]);

		const gen2Res = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/generate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					mode: "quiet",
					prompt: "第二次静默生成",
				}),
			},
		);
		expect(gen2Res.status).toBe(200);
		const gen2 = (await gen2Res.json()) as SandboxBackgroundGenerateResult;
		expect(gen2.budgetRemaining).toBe(0);

		const gen3Res = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/generate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					mode: "raw",
					prompt: "超出预算",
				}),
			},
		);
		expect(gen3Res.status).toBe(429);

		// 授予 mutateFloors 后测试 op=delete（mode=branch & hide），严守 I4 原文与节点不可删改
		await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/capabilities`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ capability: "mutateFloors", granted: true }),
			},
		);
		const firstHead = server.store.getHead(storyId);
		expect(firstHead).not.toBeNull();
		const createdNode = server.store.appendNode({
			id: "u-extra",
			storyId,
			parentId: firstHead?.id ?? null,
			role: "user",
			raw: "待隐藏的用户楼层原文",
		});
		const delRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/floors`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					renderer: "st-helper-host",
					operations: [{ op: "delete", message_id: 1, mode: "branch" }],
				}),
			},
		);
		expect(delRes.status).toBe(200);
		const delBody = (await delRes.json()) as SandboxFloorsMutateResult;
		expect(delBody.headNodeId).toBe(firstHead?.id);
		expect(delBody.hiddenChangedNodeIds).toContain(createdNode.id);
		// I4 核验：节点与 raw 原文毫发无损
		expect(server.store.getNode(createdNode.id)?.raw).toBe(
			"待隐藏的用户楼层原文",
		);
	});
});
