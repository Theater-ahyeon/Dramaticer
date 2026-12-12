import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	PiLlmChannel,
	applyPromptCacheKeyToOpenAiPayload,
	buildPromptCacheKey,
	isPromptCacheKeyRejectedError,
	normalizePromptCacheKey,
} from "../src/index.js";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
	vi.useRealTimers();
	while (servers.length > 0) {
		const srv = servers.pop();
		if (srv) {
			const closed = new Promise<void>((resolve) => srv.close(() => resolve()));
			srv.closeAllConnections();
			await closed;
		}
	}
});

async function startMockServer(
	handler: (
		body: Record<string, unknown>,
		callIndex: number,
	) => { status: number; contentType: string; body: string },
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
			const parsed =
				raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
			bodies.push(parsed);
			const reply = handler(parsed, bodies.length);
			res.writeHead(reply.status, { "content-type": reply.contentType });
			res.end(reply.body);
		});
	});
	servers.push(server);
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const { port } = server.address() as AddressInfo;
	return { baseUrl: `http://127.0.0.1:${port}/v1`, bodies };
}

function openAiSseParts(text: string): readonly [string, string, string] {
	return [
		`data: ${JSON.stringify({
			id: "chatcmpl_1",
			object: "chat.completion.chunk",
			created: 1,
			model: "gpt-4o-mini",
			choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
		})}\n\n`,
		`data: ${JSON.stringify({
			id: "chatcmpl_1",
			object: "chat.completion.chunk",
			created: 1,
			model: "gpt-4o-mini",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: {
				prompt_tokens: 400,
				completion_tokens: 10,
				total_tokens: 410,
				prompt_tokens_details: { cached_tokens: 320 },
			},
		})}\n\n`,
		"data: [DONE]\n\n",
	];
}

function openAiSse(text: string): string {
	return openAiSseParts(text).join("");
}

function anthropicSse(text: string): string {
	return [
		`event: message_start\ndata: ${JSON.stringify({
			type: "message_start",
			message: {
				id: "msg_1",
				type: "message",
				role: "assistant",
				model: "claude-sonnet-4-5",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 100, output_tokens: 1 },
			},
		})}\n\n`,
		`event: content_block_start\ndata: ${JSON.stringify({
			type: "content_block_start",
			index: 0,
			content_block: { type: "text", text: "" },
		})}\n\n`,
		`event: content_block_delta\ndata: ${JSON.stringify({
			type: "content_block_delta",
			index: 0,
			delta: { type: "text_delta", text },
		})}\n\n`,
		`event: content_block_stop\ndata: ${JSON.stringify({
			type: "content_block_stop",
			index: 0,
		})}\n\n`,
		`event: message_delta\ndata: ${JSON.stringify({
			type: "message_delta",
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 8 },
		})}\n\n`,
		`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
	].join("");
}

describe("PiLlmChannel：OpenAI 兼容 prompt_cache_key 透传与 400/422 自动降级记忆", () => {
	it("规范化并限长 promptCacheKey（<= 64 字符），且不覆盖已有 prompt_cache_key", () => {
		expect(buildPromptCacheKey("story-1", "writer")).toBe(
			"dramaticer:writer:story-1",
		);
		expect(buildPromptCacheKey("   ", "writer")).toBeUndefined();
		expect(normalizePromptCacheKey("  ")).toBeUndefined();
		expect(normalizePromptCacheKey("dramaticer:writer:s1")).toBe(
			"dramaticer:writer:s1",
		);
		const longKeyA = `dramaticer:writer:${"a".repeat(80)}-A`;
		const longKeyB = `dramaticer:writer:${"a".repeat(80)}-B`;
		const normA = normalizePromptCacheKey(longKeyA);
		const normB = normalizePromptCacheKey(longKeyB);
		expect(normA?.length).toBeLessThanOrEqual(64);
		expect(normB?.length).toBeLessThanOrEqual(64);
		expect(normA).not.toBe(normB);

		expect(applyPromptCacheKeyToOpenAiPayload({ model: "m" }, "k1")).toEqual({
			model: "m",
			prompt_cache_key: "k1",
		});
		expect(
			applyPromptCacheKeyToOpenAiPayload(
				{ model: "m", prompt_cache_key: "existing" },
				"k1",
			),
		).toBeUndefined();

		expect(
			isPromptCacheKeyRejectedError(
				400,
				"Unknown parameter: 'prompt_cache_key'",
			),
		).toBe(true);
		expect(
			isPromptCacheKeyRejectedError(422, "extra inputs are not permitted"),
		).toBe(true);
		expect(
			isPromptCacheKeyRejectedError(401, "Invalid api key prompt_cache_key"),
		).toBe(false);
		expect(isPromptCacheKeyRejectedError(500, "Internal error")).toBe(false);
	});

	it("OpenAI 兼容渠道按 promptCacheKey 透传 prompt_cache_key；cacheRetention='none' 与 Anthropic 渠道不注入", async () => {
		const openAiMock = await startMockServer(() => ({
			status: 200,
			contentType: "text/event-stream",
			body: openAiSse("ok"),
		}));
		const channel = new PiLlmChannel({
			id: "openai-compat",
			api: "openai-completions",
			baseUrl: openAiMock.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
		});

		const s1 = channel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: true,
			},
			messages: [{ role: "user", content: "hi" }],
			promptCacheKey: "dramaticer:writer:story-1",
		});
		for await (const _ of s1) {
			// drain
		}
		await s1.result();
		expect(openAiMock.bodies[0]?.prompt_cache_key).toBe(
			"dramaticer:writer:story-1",
		);

		// cacheRetention === "none" 时跳过 prompt_cache_key
		const noCacheChannel = new PiLlmChannel({
			id: "openai-nocache",
			api: "openai-completions",
			baseUrl: openAiMock.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
			cacheRetention: "none",
		});
		const s2 = noCacheChannel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: true,
			},
			messages: [{ role: "user", content: "hi" }],
			promptCacheKey: "dramaticer:writer:story-1",
		});
		for await (const _ of s2) {
			// drain
		}
		await s2.result();
		expect(openAiMock.bodies[1]?.prompt_cache_key).toBeUndefined();

		// Anthropic 渠道绝不注入 prompt_cache_key
		const antMock = await startMockServer(() => ({
			status: 200,
			contentType: "text/event-stream",
			body: anthropicSse("ok"),
		}));
		const antChannel = new PiLlmChannel({
			id: "claude",
			api: "anthropic-messages",
			baseUrl: antMock.baseUrl,
			apiKey: "sk-ant-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
		});
		const s3 = antChannel.stream({
			model: {
				id: "claude-sonnet-4-5",
				contextWindow: 200_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi" }],
			promptCacheKey: "dramaticer:writer:story-1",
		});
		for await (const _ of s3) {
			// drain
		}
		await s3.result();
		expect(antMock.bodies[0]?.prompt_cache_key).toBeUndefined();
	});

	it("第三方中转拒收 prompt_cache_key（400/422）时无感回退重试并按渠道记忆跳过，同时保留 enable_thinking", async () => {
		const mock = await startMockServer((body) => {
			if (body.prompt_cache_key !== undefined) {
				return {
					status: 422,
					contentType: "application/json",
					body: JSON.stringify({
						error: {
							message: "Unknown parameter: 'prompt_cache_key'",
							type: "invalid_request_error",
						},
					}),
				};
			}
			return {
				status: 200,
				contentType: "text/event-stream",
				body: openAiSse("fallback ok"),
			};
		});
		const channel = new PiLlmChannel({
			id: "strict-relay",
			api: "openai-completions",
			baseUrl: mock.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
		});

		const s1 = channel.stream({
			model: {
				id: "deepseek-chat",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi" }],
			promptCacheKey: "dramaticer:settler:story-1",
		});
		for await (const _ of s1) {
			// drain
		}
		const r1 = await s1.result();
		expect(r1.stopReason).toBe("stop");
		expect(r1.text).toBe("fallback ok");
		expect(mock.bodies).toHaveLength(2);
		expect(mock.bodies[0]?.prompt_cache_key).toBe("dramaticer:settler:story-1");
		expect(mock.bodies[0]?.enable_thinking).toBe(false);
		// 回退后去掉 prompt_cache_key，但仍保留 enable_thinking: false
		expect(mock.bodies[1]?.prompt_cache_key).toBeUndefined();
		expect(mock.bodies[1]?.enable_thinking).toBe(false);

		// 同一渠道后续请求不再发送 prompt_cache_key
		const s2 = channel.stream({
			model: {
				id: "deepseek-chat",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi again" }],
			promptCacheKey: "dramaticer:settler:story-1",
		});
		for await (const _ of s2) {
			// drain
		}
		const r2 = await s2.result();
		expect(r2.stopReason).toBe("stop");
		expect(mock.bodies).toHaveLength(3);
		expect(mock.bodies[2]?.prompt_cache_key).toBeUndefined();
		expect(mock.bodies[2]?.enable_thinking).toBe(false);
	});

	it("第三方中转以通用 400 拒收所有额外字段时，依次回退 prompt_cache_key 与 enable_thinking 并全部记住", async () => {
		const mock = await startMockServer((body) => {
			if (
				body.prompt_cache_key !== undefined ||
				body.enable_thinking !== undefined
			) {
				return {
					status: 400,
					contentType: "application/json",
					body: JSON.stringify({
						error: {
							message: "extra inputs are not permitted",
							type: "invalid_request_error",
						},
					}),
				};
			}
			return {
				status: 200,
				contentType: "text/event-stream",
				body: openAiSse("clean ok"),
			};
		});
		const channel = new PiLlmChannel({
			id: "very-strict-relay",
			api: "openai-completions",
			baseUrl: mock.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
		});

		const s1 = channel.stream({
			model: {
				id: "strict-model",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi" }],
			promptCacheKey: "dramaticer:writer:story-1",
		});
		for await (const _ of s1) {
			// drain
		}
		const r1 = await s1.result();
		expect(r1.stopReason).toBe("stop");
		expect(r1.text).toBe("clean ok");
		expect(mock.bodies).toHaveLength(3);
		expect(mock.bodies[2]?.prompt_cache_key).toBeUndefined();
		expect(mock.bodies[2]?.enable_thinking).toBeUndefined();

		// 下一轮直接单次成功，零额外重试
		const s2 = channel.stream({
			model: {
				id: "strict-model",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi again" }],
			promptCacheKey: "dramaticer:writer:story-1",
		});
		for await (const _ of s2) {
			// drain
		}
		await s2.result();
		expect(mock.bodies).toHaveLength(4);
		expect(mock.bodies[3]?.prompt_cache_key).toBeUndefined();
		expect(mock.bodies[3]?.enable_thinking).toBeUndefined();
	});
});

describe("PiLlmChannel 空闲超时", () => {
	async function startPausedStream(text: string) {
		const parts = openAiSseParts(text);
		let response: ServerResponse | undefined;
		const server = createServer((req, res) => {
			req.resume();
			req.on("end", () => {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(parts[0]);
				response = res;
			});
		});
		servers.push(server);
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", () => resolve()),
		);
		const { port } = server.address() as AddressInfo;
		return {
			baseUrl: `http://127.0.0.1:${port}/v1`,
			finish(): void {
				if (response === undefined) throw new Error("流式响应尚未开始");
				response.end(parts[1] + parts[2]);
			},
		};
	}

	it("慢流空闲超过 90 秒但未达配置上限时继续完成", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const server = await startPausedStream("第一段");
		const channel = new PiLlmChannel({
			id: "slow-stream",
			api: "openai-completions",
			baseUrl: server.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 120_000,
		});
		expect(channel.idleTimeoutMs).toBe(120_000);

		const stream = channel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: true,
			},
			messages: [{ role: "user", content: "hi" }],
		});
		const first = await stream[Symbol.asyncIterator]().next();
		expect(first.value).toEqual({ type: "text_delta", delta: "第一段" });

		await vi.advanceTimersByTimeAsync(91_000);
		server.finish();
		const result = await stream.result();
		expect(result.text).toBe("第一段");
		expect(result.stopReason).toBe("stop");
	});

	it("显式 idleTimeoutMs 覆盖继承值并按空闲时长中止", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const server = await startPausedStream("第一段");
		const channel = new PiLlmChannel({
			id: "slow-stream",
			api: "openai-completions",
			baseUrl: server.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 120_000,
			idleTimeoutMs: 1_000,
		});
		expect(channel.idleTimeoutMs).toBe(1_000);

		const stream = channel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: true,
			},
			messages: [{ role: "user", content: "hi" }],
		});
		await stream[Symbol.asyncIterator]().next();
		await vi.advanceTimersByTimeAsync(1_000);
		await expect(stream.result()).rejects.toMatchObject({
			message: "上游流式响应空闲超时（1000ms）",
			status: 200,
			retryable: true,
		});
		server.finish();
	});
});
