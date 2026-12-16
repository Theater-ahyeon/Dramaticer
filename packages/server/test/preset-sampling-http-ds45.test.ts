import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type LlmChannelsConfig, createLlmClient } from "@dramaticer/core";
import {
	createCardPromptRegexClient,
	createCardPromptRegexStreamingClient,
} from "@dramaticer/st-compat";
import { ST_PRESET_RAW_KV_KEY } from "@dramaticer/st-compat";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import {
	RecordingClient,
	bindPreset,
	createStory,
	readPresetReport,
	readWriting,
	reqJson,
} from "./preset-ds45-test-support.js";

const OPENAI_COMPAT_MODEL = "gpt-4o-mini";

interface MockHttpChannel {
	readonly baseUrl: string;
	readonly bodies: Record<string, unknown>[];
}

function openAiSse(text: string): string {
	return [
		`data: ${JSON.stringify({
			id: "chatcmpl_ds45",
			object: "chat.completion.chunk",
			created: 1,
			model: OPENAI_COMPAT_MODEL,
			choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
		})}\n\n`,
		`data: ${JSON.stringify({
			id: "chatcmpl_ds45",
			object: "chat.completion.chunk",
			created: 1,
			model: OPENAI_COMPAT_MODEL,
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
		})}\n\n`,
		"data: [DONE]\n\n",
	].join("");
}

async function startMockOpenAiChannel(): Promise<MockHttpChannel> {
	const bodies: Record<string, unknown>[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			const parsed =
				raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
			bodies.push(parsed);
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(openAiSse("好的。"));
		});
	});
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	);
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const { port } = server.address() as AddressInfo;
	return { baseUrl: `http://127.0.0.1:${port}/v1`, bodies };
}

async function startHttpChannelServer(): Promise<{
	readonly running: RunningServer;
	readonly bodies: Record<string, unknown>[];
}> {
	const mock = await startMockOpenAiChannel();
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-preset-http-ds45-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const config: LlmChannelsConfig = {
		channels: new Map([
			[
				"mock-openai",
				{
					id: "mock-openai",
					api: "openai-completions",
					baseUrl: mock.baseUrl,
					apiKey: "sk-test",
					requestsPerMinute: 0,
					maxRetries: 0,
					retryBaseDelayMs: 0,
					timeoutMs: 10_000,
					cacheRetention: "none",
				},
			],
		]),
		models: new Map([
			[
				"main",
				{
					alias: "main",
					id: OPENAI_COMPAT_MODEL,
					contextWindow: 128_000,
					maxTokens: 4_096,
					reasoning: false,
					enabled: true,
					channels: ["mock-openai"],
					tools: null,
					probe: null,
				},
			],
		]),
		roles: new Map(),
		embeddings: new Map(),
		reranker: null,
	};
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		channels: {
			load: async () => config,
			createClient: (cfg, alias) =>
				createLlmClient(cfg, {
					defaultModel: alias,
					cacheDir: null,
					allowSameJudgeFamily: true,
				}),
		},
	});
	onTestFinished(() => running.close());
	return { running, bodies: mock.bodies };
}

function samplingPreset(
	marker: string,
	sampling: Record<string, unknown>,
	extraPrompts: readonly Record<string, unknown>[] = [],
): string {
	return JSON.stringify({
		name: "采样验证预设",
		...sampling,
		prompts: [
			{
				identifier: "main",
				name: "主体",
				role: "system",
				content: marker,
				enabled: true,
			},
			...extraPrompts,
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [
					{ identifier: "main", enabled: true },
					...extraPrompts.map((prompt) => ({
						identifier: prompt.identifier,
						enabled: prompt.enabled !== false,
					})),
				],
			},
		],
	});
}

async function runHttpTurn(
	origin: string,
	bodies: readonly Record<string, unknown>[],
	storyId: string,
	text: string,
	marker: string,
): Promise<Record<string, unknown>> {
	const before = bodies.length;
	const res = await reqJson(origin, "POST", `/api/stories/${storyId}/turns`, {
		text,
	});
	expect(res.status).toBe(200);
	await res.text();
	const found = bodies.slice(before).find((body) => {
		const messages = body.messages;
		return Array.isArray(messages) && JSON.stringify(messages).includes(marker);
	});
	if (found === undefined) {
		throw new Error(`没有捕获到包含 ${marker} 的出站请求体`);
	}
	return found;
}

function expectNoOptionalSampling(body: Record<string, unknown>): void {
	expect(Object.hasOwn(body, "top_p")).toBe(false);
	expect(Object.hasOwn(body, "frequency_penalty")).toBe(false);
	expect(Object.hasOwn(body, "presence_penalty")).toBe(false);
}

describe("预设采样到 OpenAI 兼容实际 HTTP 请求体（ds45）", () => {
	it("非零小数 top_p/frequency_penalty/presence_penalty 进入真实出站请求体", async () => {
		const { running, bodies } = await startHttpChannelServer();
		const { origin } = running;
		const storyId = await createStory(origin, "非零采样故事");
		await bindPreset(
			origin,
			storyId,
			samplingPreset("NONZERO_SAMPLING_MARKER", {
				temperature: 0.4,
				top_p: 0.6,
				frequency_penalty: 0.25,
				presence_penalty: 0.3,
			}),
			"非零采样预设",
			{ presetLibraryId: null },
		);
		const body = await runHttpTurn(
			origin,
			bodies,
			storyId,
			"非零采样探针",
			"NONZERO_SAMPLING_MARKER",
		);
		expect(body.temperature).toBe(0.4);
		expect(body.top_p).toBe(0.6);
		expect(body.frequency_penalty).toBe(0.25);
		expect(body.presence_penalty).toBe(0.3);
	});

	it("合理字符串数值进入请求体，用户显式 0 保留为 0 而非缺省", async () => {
		const { running, bodies } = await startHttpChannelServer();
		const { origin } = running;
		const stringStory = await createStory(origin, "字符串采样故事");
		await bindPreset(
			origin,
			stringStory,
			samplingPreset("STRING_SAMPLING_MARKER", {
				top_p: "0.6",
				frequency_penalty: "0.25",
				presence_penalty: "0.3",
			}),
			"字符串采样预设",
			{ presetLibraryId: null },
		);
		const stringBody = await runHttpTurn(
			origin,
			bodies,
			stringStory,
			"字符串采样探针",
			"STRING_SAMPLING_MARKER",
		);
		expect(stringBody.top_p).toBe(0.6);
		expect(stringBody.frequency_penalty).toBe(0.25);
		expect(stringBody.presence_penalty).toBe(0.3);

		const zeroStory = await createStory(origin, "显式零采样故事");
		await bindPreset(
			origin,
			zeroStory,
			samplingPreset("ZERO_SAMPLING_MARKER", {
				top_p: 0,
				frequency_penalty: "0",
				presence_penalty: "0.0",
			}),
			"显式零采样预设",
			{ presetLibraryId: null },
		);
		const zeroBody = await runHttpTurn(
			origin,
			bodies,
			zeroStory,
			"显式零采样探针",
			"ZERO_SAMPLING_MARKER",
		);
		expect(Object.hasOwn(zeroBody, "top_p")).toBe(true);
		expect(zeroBody.top_p).toBe(0);
		expect(Object.hasOwn(zeroBody, "frequency_penalty")).toBe(true);
		expect(zeroBody.frequency_penalty).toBe(0);
		expect(Object.hasOwn(zeroBody, "presence_penalty")).toBe(true);
		expect(zeroBody.presence_penalty).toBe(0);
	});

	it("缺省、空值、换绑和第二故事隔离：不继承旧采样值", async () => {
		const { running, bodies } = await startHttpChannelServer();
		const { origin } = running;
		const storyA = await createStory(origin, "热切采样故事");
		const storyB = await createStory(origin, "缺省采样故事");
		await bindPreset(
			origin,
			storyA,
			samplingPreset("SWITCH_NONZERO_MARKER", {
				top_p: 0.6,
				frequency_penalty: 0.25,
				presence_penalty: 0.3,
			}),
			"非零",
			{ presetLibraryId: null },
		);
		await bindPreset(
			origin,
			storyB,
			samplingPreset("MISSING_SAMPLING_MARKER", {}),
			"缺省",
			{ presetLibraryId: null },
		);
		const aFirst = await runHttpTurn(
			origin,
			bodies,
			storyA,
			"第一步",
			"SWITCH_NONZERO_MARKER",
		);
		expect(aFirst.top_p).toBe(0.6);
		expect(aFirst.frequency_penalty).toBe(0.25);
		expect(aFirst.presence_penalty).toBe(0.3);

		const bFirst = await runHttpTurn(
			origin,
			bodies,
			storyB,
			"第一步",
			"MISSING_SAMPLING_MARKER",
		);
		expectNoOptionalSampling(bFirst);

		await bindPreset(
			origin,
			storyA,
			samplingPreset("SWITCH_CHANGED_MARKER", {
				top_p: 0.9,
				frequency_penalty: 0.1,
				presence_penalty: 0.2,
			}),
			"换绑新值",
			{ presetLibraryId: null },
		);
		const aChanged = await runHttpTurn(
			origin,
			bodies,
			storyA,
			"换绑新值",
			"SWITCH_CHANGED_MARKER",
		);
		expect(aChanged.top_p).toBe(0.9);
		expect(aChanged.frequency_penalty).toBe(0.1);
		expect(aChanged.presence_penalty).toBe(0.2);

		await bindPreset(
			origin,
			storyA,
			samplingPreset("SWITCH_AFTER_MARKER", {}),
			"换绑缺省",
			{ presetLibraryId: null },
		);
		const aSecond = await runHttpTurn(
			origin,
			bodies,
			storyA,
			"第二步",
			"SWITCH_AFTER_MARKER",
		);
		expectNoOptionalSampling(aSecond);

		const bSecond = await runHttpTurn(
			origin,
			bodies,
			storyB,
			"第二步",
			"MISSING_SAMPLING_MARKER",
		);
		expectNoOptionalSampling(bSecond);

		await bindPreset(
			origin,
			storyA,
			samplingPreset("SWITCH_NULL_MARKER", {
				top_p: null,
				frequency_penalty: null,
				presence_penalty: null,
			}),
			"空值",
			{ presetLibraryId: null },
		);
		const aThird = await runHttpTurn(
			origin,
			bodies,
			storyA,
			"第三步",
			"SWITCH_NULL_MARKER",
		);
		expectNoOptionalSampling(aThird);

		await bindPreset(
			origin,
			storyA,
			samplingPreset("SWITCH_ZERO_MARKER", {
				top_p: 0,
				frequency_penalty: 0,
				presence_penalty: 0,
			}),
			"显式零",
			{ presetLibraryId: null },
		);
		const aFourth = await runHttpTurn(
			origin,
			bodies,
			storyA,
			"第四步",
			"SWITCH_ZERO_MARKER",
		);
		expect(aFourth.top_p).toBe(0);
		expect(aFourth.frequency_penalty).toBe(0);
		expect(aFourth.presence_penalty).toBe(0);

		const bThird = await runHttpTurn(
			origin,
			bodies,
			storyB,
			"第三步",
			"MISSING_SAMPLING_MARKER",
		);
		expectNoOptionalSampling(bThird);
	});

	it("不支持的参数、思考预算、后处理、未知字段与禁用条目：原件保留、报告跳过、不进入请求", async () => {
		const { running, bodies } = await startHttpChannelServer();
		const { origin } = running;
		const storyId = await createStory(origin, "不支持采样故事");
		const preset = {
			name: "不支持采样预设",
			top_p: 0.6,
			frequency_penalty: 0.25,
			presence_penalty: 0.3,
			top_k: "40",
			top_a: "0.5",
			min_p: "0.05",
			repetition_penalty: "1.1",
			seed: "0",
			n: "1",
			openai_max_context: "8192",
			thinking_budget_tokens: "256",
			prompt_post_processing: "merge_consecutive",
			custom_sampling: { keep: ["0", 0, { nested: true }] },
			未知顶层: "保留",
			prompts: [
				{
					identifier: "main",
					name: "启用条目",
					role: "system",
					content: "UNSUPPORTED_SAMPLING_MARKER",
					enabled: true,
				},
				{
					identifier: "disabled",
					name: "禁用条目",
					role: "system",
					content: "DISABLED_PROMPT_MARKER",
					enabled: false,
					未知提示字段: 7,
				},
			],
			prompt_order: [
				{
					character_id: 100001,
					order: [
						{ identifier: "main", enabled: true },
						{ identifier: "disabled", enabled: false },
					],
				},
			],
		};
		const bound = await bindPreset(
			origin,
			storyId,
			JSON.stringify(preset),
			preset.name,
			{ presetLibraryId: null },
		);
		expect(bound.entries.map((entry) => entry.content)).toEqual([
			"UNSUPPORTED_SAMPLING_MARKER",
		]);
		expect(running.store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY)).toEqual(
			preset,
		);
		const report = await readPresetReport(origin, storyId);
		const conflicts = report.report?.conflicts ?? [];
		expect(
			conflicts.some((item) => item.includes("thinking_budget_tokens")),
		).toBe(true);
		expect(
			conflicts.some((item) => item.includes("prompt_post_processing")),
		).toBe(true);
		expect(conflicts.some((item) => item.includes("sampling:top_p"))).toBe(
			false,
		);
		expect(
			conflicts.some((item) => item.includes("sampling:frequency_penalty")),
		).toBe(false);
		expect(
			conflicts.some((item) => item.includes("sampling:presence_penalty")),
		).toBe(false);
		expect(conflicts.some((item) => item.includes("sampling:n"))).toBe(true);
		expect(
			conflicts.some((item) => item.includes("sampling:openai_max_context")),
		).toBe(true);

		const body = await runHttpTurn(
			origin,
			bodies,
			storyId,
			"不支持采样探针",
			"UNSUPPORTED_SAMPLING_MARKER",
		);
		expect(body.top_p).toBe(0.6);
		expect(body.frequency_penalty).toBe(0.25);
		expect(body.presence_penalty).toBe(0.3);
		expect(JSON.stringify(body)).not.toContain("DISABLED_PROMPT_MARKER");
		expect(Object.hasOwn(body, "custom_sampling")).toBe(false);
		expect(Object.hasOwn(body, "未知顶层")).toBe(false);
		expect(Object.hasOwn(body, "prompt_post_processing")).toBe(false);
		for (const key of [
			"top_k",
			"top_a",
			"min_p",
			"repetition_penalty",
			"seed",
			"n",
			"openai_max_context",
		]) {
			const skipped = conflicts.some((item) => item.includes(key));
			const carried = Object.hasOwn(body, key);
			if (carried) {
				expect(skipped).toBe(false);
			} else {
				expect(skipped).toBe(true);
			}
		}
	});

	it("非法值：保持预设解析报错，不把非法采样当作生效项导入", async () => {
		const { running } = await startHttpChannelServer();
		const { origin } = running;
		const storyId = await createStory(origin, "非法采样故事");
		const preset = {
			name: "非法采样预设",
			top_p: "abc",
			frequency_penalty: "oops",
			presence_penalty: 0.3,
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "INVALID_SAMPLING_MARKER",
					enabled: true,
				},
			],
			prompt_order: [
				{
					character_id: 100001,
					order: [{ identifier: "main", enabled: true }],
				},
			],
		};
		const bindRes = await reqJson(
			origin,
			"POST",
			`/api/stories/${storyId}/writing/preset`,
			{
				preset: JSON.stringify(preset),
				name: preset.name,
				presetLibraryId: null,
			},
		);
		expect(bindRes.status).toBe(400);
		await bindRes.text();
		expect(
			running.store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY),
		).toBeNull();
		expect((await readWriting(origin, storyId)).entries).toEqual([]);
	});

	it("后台非流式包装不注入故事预设采样，流式主回合包装注入", async () => {
		const { running } = await startHttpChannelServer();
		const { origin } = running;
		const storyId = await createStory(origin, "后台隔离采样");
		await bindPreset(
			origin,
			storyId,
			samplingPreset("BACKGROUND_ISOLATION_MARKER", {
				top_p: 0.6,
				frequency_penalty: 0.25,
				presence_penalty: 0.3,
			}),
			"后台隔离",
			{ presetLibraryId: null },
		);
		const backgroundRecorder = new RecordingClient();
		const background = createCardPromptRegexClient(
			backgroundRecorder,
			running.store,
			storyId,
		);
		await background.complete({
			model: "main",
			messages: [{ role: "user", content: "后台请求" }],
		});
		expect(backgroundRecorder.requests[0]?.topP).toBeUndefined();
		expect(backgroundRecorder.requests[0]?.frequencyPenalty).toBeUndefined();
		expect(backgroundRecorder.requests[0]?.presencePenalty).toBeUndefined();

		const streamRecorder = new RecordingClient();
		const streaming = createCardPromptRegexStreamingClient(
			streamRecorder,
			running.store,
			storyId,
		);
		await streaming.complete({
			model: "main",
			messages: [{ role: "user", content: "主回合请求" }],
		});
		expect(streamRecorder.requests[0]?.topP).toBe(0.6);
		expect(streamRecorder.requests[0]?.frequencyPenalty).toBe(0.25);
		expect(streamRecorder.requests[0]?.presencePenalty).toBe(0.3);
	});
});
