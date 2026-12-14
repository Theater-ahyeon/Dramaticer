import { describe, expect, it } from "vitest";
import {
	LlmAllChannelsFailedError,
	type LlmClient,
	LlmProviderError,
	type LlmRequest,
	completeWithStructuredFallback,
} from "../src/index.js";

const INPUT = {
	baseRequest: { messages: [{ role: "user" as const, content: "提取场记" }] },
	schemaName: "scene_log",
	toolName: "submit_scene_log",
	toolDescription: "提交场记",
	schema: { type: "object", properties: {} },
} as const;

function countingClient(
	complete: (request: LlmRequest) => ReturnType<LlmClient["complete"]>,
): { client: LlmClient; requests: LlmRequest[] } {
	const requests: LlmRequest[] = [];
	return {
		requests,
		client: {
			complete(request) {
				requests.push(request);
				return complete(request);
			},
		},
	};
}

const EMPTY_RESULT = {
	text: "",
	reasoning: "",
	toolCalls: [],
	finishReason: "stop",
	stopReason: "stop",
	model: "fake",
	channel: "fake",
	usage: {
		promptTokens: 0,
		completionTokens: 0,
		totalTokens: 0,
		reasoningTokens: 0,
		cachedTokens: 0,
	},
	raw: null,
	cached: false,
	attempts: 1,
	rounds: 1,
	truncation: null,
	continuation: null,
} as const;

describe("结构化输出仅对格式不兼容降级", () => {
	it("成功的空回复保持首阶结果，不继续消耗调用", async () => {
		const { client, requests } = countingClient(async () => EMPTY_RESULT);
		const result = await completeWithStructuredFallback(client, INPUT);
		expect(result.tier).toBe("json_schema");
		expect(result.text).toBe("");
		expect(result.fallbackReasons).toEqual([]);
		expect(requests).toHaveLength(1);
	});

	it("强制工具阶收到空回复时保持该阶结果", async () => {
		const { client, requests } = countingClient(async (request) => {
			if (request.tools !== undefined) return EMPTY_RESULT;
			throw new LlmProviderError("response_format json_schema unsupported", {
				status: 400,
			});
		});
		const result = await completeWithStructuredFallback(client, INPUT);
		expect(result.tier).toBe("forced_tool");
		expect(result.fallbackReasons).toHaveLength(1);
		expect(requests).toHaveLength(2);
	});

	it.each([429, 500, 503])("HTTP %i 原样上抛", async (status) => {
		const failure = new LlmProviderError(
			"response_format json_schema request rejected by upstream",
			{ status },
		);
		const { client, requests } = countingClient(async () => {
			throw failure;
		});
		await expect(completeWithStructuredFallback(client, INPUT)).rejects.toBe(
			failure,
		);
		expect(requests).toHaveLength(1);
	});

	it("渠道汇总错误中的 429 原样上抛", async () => {
		const failure = new LlmAllChannelsFailedError("fake", [
			{
				channel: "primary",
				error: new LlmProviderError("response_format json_schema unsupported", {
					status: 400,
				}),
			},
			{
				channel: "fallback",
				error: new LlmProviderError("response_format request quota exhausted", {
					status: 429,
				}),
			},
		]);
		const { client, requests } = countingClient(async () => {
			throw failure;
		});
		await expect(completeWithStructuredFallback(client, INPUT)).rejects.toBe(
			failure,
		);
		expect(requests).toHaveLength(1);
	});

	it("没有格式不兼容证据的 HTTP 400 原样上抛", async () => {
		const failure = new LlmProviderError("messages must not be empty", {
			status: 400,
		});
		const { client, requests } = countingClient(async () => {
			throw failure;
		});
		await expect(completeWithStructuredFallback(client, INPUT)).rejects.toBe(
			failure,
		);
		expect(requests).toHaveLength(1);
	});
});
