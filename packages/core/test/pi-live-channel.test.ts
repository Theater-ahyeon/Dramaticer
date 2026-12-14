import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { PiLlmChannel } from "../src/index.js";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map(
			(server) =>
				new Promise<void>((resolve, reject) => {
					server.close((error) => (error ? reject(error) : resolve()));
					server.closeAllConnections();
				}),
		),
	);
});

function toolSse(): string {
	const call = {
		id: "call_live",
		type: "function",
		function: { name: "submit_scene_log", arguments: '{"beat":"试探"}' },
	};
	return [
		`data: ${JSON.stringify({ id: "chat_1", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, ...call }] }, finish_reason: null }] })}\n\n`,
		`data: ${JSON.stringify({ id: "chat_1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
		"data: [DONE]\n\n",
	].join("");
}

async function captureRequest(
	options: {
		readonly status?: number;
	} = {},
): Promise<{
	readonly baseUrl: string;
	readonly bodies: Record<string, unknown>[];
}> {
	const bodies: Record<string, unknown>[] = [];
	const server = createServer((req, res) => {
		let raw = "";
		req.setEncoding("utf8");
		req.on("data", (chunk: string) => {
			raw += chunk;
		});
		req.on("end", () => {
			bodies.push(JSON.parse(raw) as Record<string, unknown>);
			const status = options.status ?? 200;
			res.writeHead(status, {
				"content-type":
					status === 200 ? "text/event-stream" : "application/json",
			});
			res.end(
				status === 200
					? toolSse()
					: '{"error":{"code":400,"message":"stop","status":"INVALID_ARGUMENT"}}',
			);
		});
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		get bodies() {
			return bodies;
		},
	};
}

const MODEL = {
	id: "gpt-test",
	contextWindow: 128_000,
	maxTokens: 2_048,
	reasoning: false,
} as const;
const TOOL = {
	name: "submit_scene_log",
	description: "提交场记",
	parameters: {
		type: "object",
		properties: { beat: { type: "string" } },
		required: ["beat"],
		additionalProperties: false,
	},
} as const;

describe("PiLlmChannel 真实工具协议", () => {
	it("OpenAI 兼容渠道流式保留工具调用并按指定名称强制 tool_choice", async () => {
		const server = await captureRequest();
		const observed: Record<string, unknown>[] = [];
		const channel = new PiLlmChannel({
			id: "openai-live-shape",
			api: "openai-completions",
			baseUrl: server.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
			onPayload: (payload) => {
				if (typeof payload === "object" && payload !== null) {
					observed.push(payload as Record<string, unknown>);
				}
			},
		});
		const stream = channel.stream({
			model: MODEL,
			messages: [{ role: "user", content: "提取场记" }],
			tools: [TOOL],
			toolChoice: { type: "tool", name: TOOL.name },
		});
		const events = [];
		for await (const event of stream) events.push(event);
		const result = await stream.result();

		expect(events).toEqual([]);
		expect(result.toolCalls).toEqual([
			{ id: "call_live", name: TOOL.name, arguments: { beat: "试探" } },
		]);
		expect(result.stopReason).toBe("toolUse");
		expect(server.bodies[0]?.tool_choice).toEqual({
			type: "function",
			name: TOOL.name,
		});
		expect(observed).toEqual(server.bodies);
	});

	it("OpenAI Responses 强制工具选择写入 tool_choice，any 写入 required", async () => {
		for (const choice of [{ type: "tool", name: TOOL.name }, "any"] as const) {
			const server = await captureRequest({ status: 400 });
			const channel = new PiLlmChannel({
				id: "responses-live-shape",
				api: "openai-responses",
				baseUrl: server.baseUrl,
				apiKey: "sk-test",
				requestsPerMinute: 60,
				maxRetries: 0,
				retryBaseDelayMs: 50,
				timeoutMs: 10_000,
			});
			const result = await channel
				.stream({
					model: MODEL,
					messages: [{ role: "user", content: "提取场记" }],
					tools: [TOOL],
					toolChoice: choice,
				})
				.result();
			expect(result).toMatchObject({ stopReason: "error", status: 400 });
			expect(server.bodies[0]?.tool_choice).toEqual(
				choice === "any" ? "required" : { type: "function", name: TOOL.name },
			);
		}
	});

	it("Gemini 强制工具选择写入 config.toolConfig", async () => {
		const server = await captureRequest({ status: 400 });
		const channel = new PiLlmChannel({
			id: "gemini-live-shape",
			api: "google-generative-ai",
			baseUrl: server.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
		});
		const result = await channel
			.stream({
				model: MODEL,
				messages: [{ role: "user", content: "提取场记" }],
				tools: [TOOL],
				toolChoice: { type: "tool", name: TOOL.name },
			})
			.result();
		expect(result).toMatchObject({ stopReason: "error", status: 400 });
		expect(server.bodies[0]?.toolConfig).toEqual({
			functionCallingConfig: {
				mode: "ANY",
				allowedFunctionNames: [TOOL.name],
			},
		});
	});
});
