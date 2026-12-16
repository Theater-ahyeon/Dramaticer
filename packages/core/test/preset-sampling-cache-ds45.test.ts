import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type LlmChannelsConfig,
	PiLlmChannel,
	createLlmClient,
} from "../src/index.js";
import { requestCacheKey } from "../src/llm/cache.js";

function openAiSse(text: string, finishReason = "stop"): string {
	return [
		`data: ${JSON.stringify({
			id: "chatcmpl_cache_ds45",
			object: "chat.completion.chunk",
			created: 1,
			model: "gpt-4o-mini",
			choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
		})}\n\n`,
		`data: ${JSON.stringify({
			id: "chatcmpl_cache_ds45",
			object: "chat.completion.chunk",
			created: 1,
			model: "gpt-4o-mini",
			choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
			usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
		})}\n\n`,
		"data: [DONE]\n\n",
	].join("");
}

function responsesSse(text: string): string {
	return [
		`data: ${JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } })}`,
		`data: ${JSON.stringify({ type: "response.content_part.added", item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text: "" } })}`,
		`data: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: text })}`,
		`data: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text }] } })}`,
		`data: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", model: "gpt-test", status: "completed", output: [{ type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text }] }], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } })}`,
		"",
	].join("\n\n");
}

function configFor(
	baseUrl: string,
	options: {
		readonly api?: "openai-completions" | "openai-responses";
		readonly modelId?: string;
		readonly maxRetries?: number;
	} = {},
): LlmChannelsConfig {
	const api = options.api ?? "openai-completions";
	const modelId = options.modelId ?? "gpt-4o-mini";
	return {
		channels: new Map([
			[
				"mock-openai",
				{
					id: "mock-openai",
					api,
					baseUrl,
					apiKey: "sk-test",
					requestsPerMinute: 0,
					maxRetries: options.maxRetries ?? 0,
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
					id: modelId,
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
}

async function startCoreOpenAiMock(
	handler?: (callIndex: number) => {
		readonly status: number;
		readonly contentType: string;
		readonly body: string;
	},
): Promise<{
	readonly baseUrl: string;
	readonly bodies: Record<string, unknown>[];
}> {
	const bodies: Record<string, unknown>[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			bodies.push(
				raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {},
			);
			const reply = handler?.(bodies.length - 1) ?? {
				status: 200,
				contentType: "text/event-stream",
				body: openAiSse("cache-ok"),
			};
			res.writeHead(reply.status, { "content-type": reply.contentType });
			res.end(reply.body);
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

describe("采样参数缓存隔离（ds45）", () => {
	it("requestCacheKey 区分 topP、frequencyPenalty、presencePenalty 的不同值与显式 0", () => {
		const identity = {
			baseUrl: "http://127.0.0.1:9/v1/",
			apiKey: "cache-ds45-key",
		};
		const baseRequest = {
			messages: [{ role: "user" as const, content: "cache-key-probe" }],
			temperature: 0.4,
		};
		const base = requestCacheKey(identity, "gpt-4o-mini", baseRequest);
		const withTopP = requestCacheKey(identity, "gpt-4o-mini", {
			...baseRequest,
			topP: 0.6,
		});
		expect(withTopP).not.toBe(base);
		expect(
			requestCacheKey(identity, "gpt-4o-mini", {
				...baseRequest,
				topP: 0.7,
			}),
		).not.toBe(withTopP);
		expect(
			requestCacheKey(identity, "gpt-4o-mini", {
				...baseRequest,
				topP: 0,
			}),
		).not.toBe(base);
		const withFrequency = requestCacheKey(identity, "gpt-4o-mini", {
			...baseRequest,
			frequencyPenalty: 0.25,
		});
		expect(withFrequency).not.toBe(base);
		expect(
			requestCacheKey(identity, "gpt-4o-mini", {
				...baseRequest,
				frequencyPenalty: 0.3,
			}),
		).not.toBe(withFrequency);
		expect(
			requestCacheKey(identity, "gpt-4o-mini", {
				...baseRequest,
				frequencyPenalty: 0,
			}),
		).not.toBe(base);
		const withPresence = requestCacheKey(identity, "gpt-4o-mini", {
			...baseRequest,
			presencePenalty: 0.3,
		});
		expect(withPresence).not.toBe(base);
		expect(
			requestCacheKey(identity, "gpt-4o-mini", {
				...baseRequest,
				presencePenalty: 0.4,
			}),
		).not.toBe(withPresence);
		expect(
			requestCacheKey(identity, "gpt-4o-mini", {
				...baseRequest,
				presencePenalty: 0,
			}),
		).not.toBe(base);
	});

	it("相同采样命中缓存，不同采样必须重新发出真实 HTTP 请求", async () => {
		const mock = await startCoreOpenAiMock();
		const { bodies } = mock;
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
						id: "gpt-4o-mini",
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
		const cacheDir = mkdtempSync(join(import.meta.dirname, ".tmp-cache-ds45-"));
		onTestFinished(() => {
			rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5 });
		});
		const client = createLlmClient(config, {
			defaultModel: "main",
			cacheDir,
			allowSameJudgeFamily: true,
		});
		const request = {
			model: "main",
			messages: [{ role: "user" as const, content: "cache-sampling-probe" }],
			temperature: 0.4,
			topP: 0.6,
			frequencyPenalty: 0.25,
			presencePenalty: 0.3,
		};
		const first = await client.complete(request);
		expect(first.cached).toBe(false);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]?.top_p).toBe(0.6);
		expect(bodies[0]?.frequency_penalty).toBe(0.25);
		expect(bodies[0]?.presence_penalty).toBe(0.3);

		const second = await client.complete(request);
		expect(second.cached).toBe(true);
		expect(bodies).toHaveLength(1);

		const third = await client.complete({ ...request, topP: 0.9 });
		expect(third.cached).toBe(false);
		expect(bodies).toHaveLength(2);
		expect(bodies[1]?.top_p).toBe(0.9);
		expect(bodies[1]?.frequency_penalty).toBe(0.25);
		expect(bodies[1]?.presence_penalty).toBe(0.3);
	});

	it("渠道层真实边界：PiLlmChannel 支持 top_p/frequency_penalty/presence_penalty 与显式 0", async () => {
		const mock = await startCoreOpenAiMock();
		const channel = new PiLlmChannel({
			id: "mock-openai",
			api: "openai-completions",
			baseUrl: mock.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 0,
			maxRetries: 0,
			retryBaseDelayMs: 0,
			timeoutMs: 10_000,
			cacheRetention: "none",
		});
		const stream = channel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "channel-sampling-probe" }],
			topP: 0.6,
			frequencyPenalty: 0.25,
			presencePenalty: 0.3,
		});
		for await (const _event of stream) {
			// drain
		}
		await stream.result();
		expect(mock.bodies[0]?.top_p).toBe(0.6);
		expect(mock.bodies[0]?.frequency_penalty).toBe(0.25);
		expect(mock.bodies[0]?.presence_penalty).toBe(0.3);

		const zeroStream = channel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "channel-zero-probe" }],
			topP: 0,
			frequencyPenalty: 0,
			presencePenalty: 0,
		});
		for await (const _event of zeroStream) {
			// drain
		}
		await zeroStream.result();
		expect(Object.hasOwn(mock.bodies[1] ?? {}, "top_p")).toBe(true);
		expect(mock.bodies[1]?.top_p).toBe(0);
		expect(mock.bodies[1]?.frequency_penalty).toBe(0);
		expect(mock.bodies[1]?.presence_penalty).toBe(0);
	});

	it("重试与续写请求沿用同一组采样参数", async () => {
		const retryMock = await startCoreOpenAiMock((call) =>
			call === 0
				? {
						status: 500,
						contentType: "application/json",
						body: JSON.stringify({ error: { message: "boom" } }),
					}
				: {
						status: 200,
						contentType: "text/event-stream",
						body: openAiSse("retry-ok"),
					},
		);
		const retryClient = createLlmClient(
			configFor(retryMock.baseUrl, { maxRetries: 1 }),
			{
				defaultModel: "main",
				cacheDir: null,
				allowSameJudgeFamily: true,
			},
		);
		const retryResult = await retryClient.complete({
			model: "main",
			messages: [{ role: "user", content: "retry-probe" }],
			topP: 0.6,
			frequencyPenalty: 0.25,
			presencePenalty: 0.3,
		});
		expect(retryResult.text).toBe("retry-ok");
		expect(retryMock.bodies).toHaveLength(2);
		for (const body of retryMock.bodies) {
			expect(body.top_p).toBe(0.6);
			expect(body.frequency_penalty).toBe(0.25);
			expect(body.presence_penalty).toBe(0.3);
		}

		const continueMock = await startCoreOpenAiMock((call) => ({
			status: 200,
			contentType: "text/event-stream",
			body: openAiSse(
				call === 0 ? "part-one" : "part-two",
				call === 0 ? "length" : "stop",
			),
		}));
		const continueClient = createLlmClient(configFor(continueMock.baseUrl), {
			defaultModel: "main",
			cacheDir: null,
			allowSameJudgeFamily: true,
		});
		await continueClient.complete({
			model: "main",
			messages: [{ role: "user", content: "continue-probe" }],
			topP: 0.6,
			frequencyPenalty: 0.25,
			presencePenalty: 0.3,
		});
		expect(continueMock.bodies).toHaveLength(2);
		for (const body of continueMock.bodies) {
			expect(body.top_p).toBe(0.6);
			expect(body.frequency_penalty).toBe(0.25);
			expect(body.presence_penalty).toBe(0.3);
		}
	});

	it("独立请求不继承前一次显式采样值", async () => {
		const mock = await startCoreOpenAiMock();
		const client = createLlmClient(configFor(mock.baseUrl), {
			defaultModel: "main",
			cacheDir: null,
			allowSameJudgeFamily: true,
		});
		await client.complete({
			model: "main",
			messages: [{ role: "user", content: "sampling-first" }],
			topP: 0.6,
			frequencyPenalty: 0.25,
			presencePenalty: 0.3,
		});
		await client.complete({
			model: "main",
			messages: [{ role: "user", content: "plain-second" }],
			temperature: 0.4,
		});
		expect(mock.bodies).toHaveLength(2);
		expect(mock.bodies[1]?.top_p).toBeUndefined();
		expect(mock.bodies[1]?.frequency_penalty).toBeUndefined();
		expect(mock.bodies[1]?.presence_penalty).toBeUndefined();
	});

	it("不支持该协议的字段不下发，droppedParams 传至客户端可见结果", async () => {
		const mock = await startCoreOpenAiMock(() => ({
			status: 200,
			contentType: "text/event-stream",
			body: responsesSse("responses-ok"),
		}));
		const client = createLlmClient(
			configFor(mock.baseUrl, {
				api: "openai-responses",
				modelId: "gpt-test",
			}),
			{
				defaultModel: "main",
				cacheDir: null,
				allowSameJudgeFamily: true,
			},
		);
		const result = await client.complete({
			model: "main",
			messages: [{ role: "user", content: "responses-probe" }],
			topP: 0.6,
			frequencyPenalty: 0.25,
			presencePenalty: 0.3,
		});
		expect(result.text).toBe("responses-ok");
		expect(result.droppedParams).toEqual(
			expect.arrayContaining(["frequencyPenalty", "presencePenalty"]),
		);
		expect(result.droppedParams).not.toContain("topP");
		expect(mock.bodies).toHaveLength(1);
		expect(mock.bodies[0]?.top_p).toBe(0.6);
		expect(mock.bodies[0]?.frequency_penalty).toBeUndefined();
		expect(mock.bodies[0]?.presence_penalty).toBeUndefined();
	});
});
