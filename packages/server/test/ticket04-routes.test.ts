import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type BackgroundJobRegistry,
	type LlmCallOptions,
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	createBackgroundJobRegistry,
} from "@dramaticer/core";
import type {
	LivingWorldStateView,
	NodeCorrectResult,
	SceneControlResult,
	SessionZeroView,
	StoryPath,
	WritingView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const USAGE = {
	promptTokens: 10,
	completionTokens: 10,
	totalTokens: 20,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-ticket04-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function fakeConfig(): LlmChannelsConfig {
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
					id: "fake-model",
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: true,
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

class ScriptedClient implements LlmStreamingClient {
	readonly requests: LlmRequest[] = [];
	readonly #replies: readonly string[];
	#idx = 0;

	constructor(replies: readonly string[]) {
		this.#replies = replies;
	}

	async complete(request: LlmRequest): Promise<LlmResult> {
		this.requests.push(request);
		const text = this.#replies[this.#idx++] ?? "改写完成。";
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

	stream(request: LlmRequest, _options?: LlmCallOptions): LlmStream {
		this.requests.push(request);
		const text = this.#replies[this.#idx++] ?? "生成回复。";
		let emitted = false;
		const res: LlmResult = {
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
		const stream: LlmStream & AsyncIterator<LlmStreamEvent> = {
			[Symbol.asyncIterator]() {
				return stream;
			},
			async next(): Promise<IteratorResult<LlmStreamEvent>> {
				if (!emitted) {
					emitted = true;
					return { done: false, value: { type: "text_delta", delta: text } };
				}
				return { done: true, value: undefined };
			},
			async result() {
				return res;
			},
		};
		return stream;
	}
}

async function startTestServer(
	replies: readonly string[] = [],
	registry?: BackgroundJobRegistry,
): Promise<{
	readonly server: RunningServer;
	readonly client: ScriptedClient;
	readonly url: string;
}> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>app</title>",
	);
	const client = new ScriptedClient(replies);
	const server = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => undefined,
		channels: {
			load: async () => fakeConfig(),
			createClient: () => client,
			createBackgroundRegistry: () =>
				registry ?? createBackgroundJobRegistry({}),
		},
	});
	onTestFinished(() => server.close());
	return { server, client, url: server.origin };
}

describe("Ticket 04 server routes", () => {
	it("未启用 native.plan-mode 时拒绝切换/运行 plan 写法，启用后放行", async () => {
		const { server, url } = await startTestServer(["常规一楼。", "规划一楼。"]);
		server.store.createStory({ id: "s-plan-gate", title: "规划门禁" });

		const putDenied = await fetch(`${url}/api/stories/s-plan-gate/settings`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ turnMode: "plan" }),
		});
		expect(putDenied.status).toBe(400);

		const turnDenied = await fetch(`${url}/api/stories/s-plan-gate/turns`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "测试", mode: "plan" }),
		});
		expect(turnDenied.status).toBe(400);

		const enableRes = await fetch(`${url}/api/stories/s-plan-gate/plugins`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ switches: { "native.plan-mode": true } }),
		});
		expect(enableRes.status).toBe(200);

		const putAllowed = await fetch(`${url}/api/stories/s-plan-gate/settings`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ turnMode: "plan" }),
		});
		expect(putAllowed.status).toBe(200);
	});

	it("OOC/director_cue 回合、/correct truncate_continue 与 CAS 409、/scene-control scene-cut", async () => {
		const { server, url } = await startTestServer([
			"第一楼：巷口雨落。\n\n第二楼：木门半掩。",
			"第二楼：门外站着一名黑衣信使。",
			"第二楼：门外站着一名黑衣信使。",
		]);
		server.store.createStory({ id: "s-craft", title: "创作流程" });
		server.store.appendNode({
			id: "n0",
			storyId: "s-craft",
			parentId: null,
			role: "assistant",
			raw: "茶楼寂静。",
		});

		const turnRes = await fetch(`${url}/api/stories/s-craft/turns`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				text: "让暴雨提前降下",
				turnKind: "director_cue",
				oocDirective: "让暴雨提前降下",
			}),
		});
		expect(turnRes.status).toBe(200);
		await turnRes.text();

		const pathRes = await fetch(`${url}/api/stories/s-craft/path`);
		expect(pathRes.status).toBe(200);
		const pathJson = (await pathRes.json()) as StoryPath;
		const cueNode = pathJson.nodes.find((n) => n.turnKind === "director_cue");
		expect(cueNode?.oocDirective).toBe("让暴雨提前降下");
		const assistantNode = pathJson.nodes.at(-1);
		if (assistantNode === undefined) throw new Error("缺少助手楼层");
		expect(assistantNode.role).toBe("assistant");

		// 过时 CAS 返回 409
		const staleRes = await fetch(
			`${url}/api/nodes/${assistantNode.id}/correct`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					quote: "第二楼：木门半掩。",
					instruction: "改成信使上门",
					mode: "truncate_continue",
					expectedHeadId: "wrong-head",
				}),
			},
		);
		expect(staleRes.status).toBe(409);

		// 正确 CAS 执行 truncate_continue 并带出 rewriteSourceNodeId
		const okCorrect = await fetch(
			`${url}/api/nodes/${assistantNode.id}/correct`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					quote: "第一楼：巷口雨落。",
					instruction: "改成信使上门",
					mode: "truncate_continue",
					expectedHeadId: pathJson.headNodeId,
					expectedRevision: pathJson.headRevision,
				}),
			},
		);
		expect(okCorrect.status).toBe(201);
		const correctJson = (await okCorrect.json()) as NodeCorrectResult;
		expect(correctJson.node.raw).toBe(
			"第一楼：巷口雨落。\n\n第二楼：门外站着一名黑衣信使。",
		);
		expect(correctJson.beforeNodeId).toBe(assistantNode.id);
		expect(correctJson.path.nodes.at(-1)?.rewriteSourceNodeId).toBe(
			assistantNode.id,
		);

		// 一键切场 scene-cut
		const cutRes = await fetch(
			`${url}/api/nodes/${correctJson.node.id}/scene-control`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind: "scene-cut", time: "次日黎明" }),
			},
		);
		expect(cutRes.status).toBe(201);
		const cutJson = (await cutRes.json()) as SceneControlResult;
		expect(cutJson.control.kind).toBe("end-scene");
		expect(
			cutJson.scenes.some((s) => s.endNodeId === correctJson.node.id),
		).toBe(true);
		expect(
			server.store.listSceneControlKindsOnPath(
				correctJson.node.id,
				"jump-time",
			),
		).toHaveLength(1);
	});

	it("/writing/exemplars、/craft/session-zero 与 /living-world 路由", async () => {
		const { server, url } = await startTestServer();
		server.store.createStory({ id: "s-routes", title: "路由集成" });
		const root = server.store.appendNode({
			id: "a0",
			storyId: "s-routes",
			parentId: null,
			role: "assistant",
			raw: "雾夜将临。",
		});

		const exRes = await fetch(`${url}/api/stories/s-routes/writing/exemplars`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ exemplars: ["短句克制示范。"] }),
		});
		expect(exRes.status).toBe(200);
		const exJson = (await exRes.json()) as WritingView;
		expect(exJson.exemplars).toEqual(["短句克制示范。"]);

		const szPatch = await fetch(
			`${url}/api/stories/s-routes/craft/session-zero`,
			{
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					entryPoint: "渡船靠岸",
					initialTension: "互相防备",
					boundaries: "不发糖",
				}),
			},
		);
		expect(szPatch.status).toBe(200);
		const szGet = await fetch(`${url}/api/stories/s-routes/craft/session-zero`);
		expect(szGet.status).toBe(200);
		const szJson = (await szGet.json()) as SessionZeroView;
		expect(szJson.sessionZero?.entryPoint).toBe("渡船靠岸");
		expect(szJson.exemplars).toEqual(["短句克制示范。"]);

		const npc = server.store.upsertEntity({
			storyId: "s-routes",
			kind: "character",
			name: "秦掌柜",
			description: "码头茶寮掌柜",
			source: "manual",
		});
		server.store.upsertNpcAgendas([
			{
				storyId: "s-routes",
				entityId: npc.id,
				goal: "核对夜班货单",
			},
		]);
		server.store.insertPendingWorldBeats([
			{
				id: "beat-srv-1",
				storyId: "s-routes",
				sourceNodeId: root.id,
				entityId: npc.id,
				title: "码头发来密信",
				summary: "夜班货船提前抵达。",
				visibility: "rumor",
			},
			{
				id: "beat-srv-2",
				storyId: "s-routes",
				sourceNodeId: root.id,
				entityId: npc.id,
				title: "渡口钟声提前敲响",
				summary: "水手聚在栈桥边低声交谈。",
				visibility: "approach",
			},
		]);
		const lwGet = await fetch(`${url}/api/stories/s-routes/living-world`);
		expect(lwGet.status).toBe(200);
		const lwJson = (await lwGet.json()) as LivingWorldStateView;
		expect(lwJson.beats).toHaveLength(2);
		expect(lwJson.agendas[0]?.entityName).toBe("秦掌柜");
		expect(lwJson.rhythm.phase).toBeDefined();

		const surfaceAct = await fetch(
			`${url}/api/stories/s-routes/living-world/beats/beat-srv-2`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "surface" }),
			},
		);
		expect(surfaceAct.status).toBe(200);
		const afterSurface = (await surfaceAct.json()) as LivingWorldStateView;
		const queuedBeat = afterSurface.beats.find((b) => b.id === "beat-srv-2");
		expect(queuedBeat?.status).toBe("queued");
		expect(queuedBeat?.surfacedNodeId).toBeNull();

		const beatAct = await fetch(
			`${url}/api/stories/s-routes/living-world/beats/beat-srv-1`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "dismiss" }),
			},
		);
		expect(beatAct.status).toBe(200);
		const afterAct = (await beatAct.json()) as LivingWorldStateView;
		expect(afterAct.beats.find((b) => b.id === "beat-srv-1")?.status).toBe(
			"dismissed",
		);
		expect(afterAct.paused).toBe(false);

		const pauseOn = await fetch(
			`${url}/api/stories/s-routes/living-world/pause`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ paused: true }),
			},
		);
		expect(pauseOn.status).toBe(200);
		const pausedView = (await pauseOn.json()) as LivingWorldStateView;
		expect(pausedView.paused).toBe(true);
		expect(pausedView.rhythm.throttled).toBe(true);
		expect(pausedView.rhythm.paused).toBe(true);

		const badPause = await fetch(
			`${url}/api/stories/s-routes/living-world/pause`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ paused: "yes" }),
			},
		);
		expect(badPause.status).toBe(400);

		const pauseOff = await fetch(
			`${url}/api/stories/s-routes/living-world/pause`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ paused: false }),
			},
		);
		expect(pauseOff.status).toBe(200);
		const resumedView = (await pauseOff.json()) as LivingWorldStateView;
		expect(resumedView.paused).toBe(false);
		expect(resumedView.rhythm.paused).toBeFalsy();
	});
});
