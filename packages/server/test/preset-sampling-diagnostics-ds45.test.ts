import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type LlmChannelsConfig, createLlmClient } from "@dramaticer/core";
import type { TurnTrace } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import {
	bindPreset,
	createStory,
	reqJson,
} from "./preset-ds45-test-support.js";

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

async function startResponsesServer(): Promise<{
	readonly running: RunningServer;
	readonly bodies: Record<string, unknown>[];
}> {
	const bodies: Record<string, unknown>[] = [];
	const httpServer = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			bodies.push(
				raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {},
			);
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(responsesSse("好的。"));
		});
	});
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				httpServer.close(() => resolve());
				httpServer.closeAllConnections();
			}),
	);
	await new Promise<void>((resolve, reject) => {
		httpServer.once("error", reject);
		httpServer.listen(0, "127.0.0.1", () => resolve());
	});
	const { port } = httpServer.address() as AddressInfo;
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-preset-diag-ds45-"));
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
				"mock-responses",
				{
					id: "mock-responses",
					api: "openai-responses",
					baseUrl: `http://127.0.0.1:${port}/v1`,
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
					id: "gpt-test",
					contextWindow: 16_000,
					maxTokens: 2_048,
					reasoning: false,
					enabled: true,
					channels: ["mock-responses"],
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
	return { running, bodies };
}

describe("不支持协议的采样 droppedParams 进入最终可见诊断（ds45）", () => {
	it("openai-responses 不下发两项 penalty，节点 Trace 可见 droppedParams", async () => {
		const { running, bodies } = await startResponsesServer();
		const { origin } = running;
		const storyId = await createStory(origin, "诊断采样故事");
		const preset = {
			name: "诊断采样预设",
			top_p: 0.6,
			frequency_penalty: 0.25,
			presence_penalty: 0.3,
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "RESPONSES_DIAG_MARKER",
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
		await bindPreset(origin, storyId, JSON.stringify(preset), preset.name, {
			presetLibraryId: null,
		});
		const before = bodies.length;
		const turnRes = await reqJson(
			origin,
			"POST",
			`/api/stories/${storyId}/turns`,
			{ text: "响应协议采样探针" },
		);
		expect(turnRes.status).toBe(200);
		await turnRes.text();
		const head = running.store.getHead(storyId);
		if (head === null) throw new Error("回合后缺少头节点");
		const traceRes = await reqJson(
			origin,
			"GET",
			`/api/nodes/${head.id}/trace`,
		);
		expect(traceRes.status).toBe(200);
		const trace = (await traceRes.json()) as TurnTrace;
		expect(trace.llm.role).toBe("writer");
		expect(trace.llm.droppedParams).toEqual(
			expect.arrayContaining(["frequencyPenalty", "presencePenalty"]),
		);
		expect(trace.llm.droppedParams).not.toContain("topP");

		const body = bodies
			.slice(before)
			.find((item) => JSON.stringify(item).includes("RESPONSES_DIAG_MARKER"));
		expect(body).toBeDefined();
		if (body === undefined) return;
		expect(body.top_p).toBe(0.6);
		expect(body.frequency_penalty).toBeUndefined();
		expect(body.presence_penalty).toBeUndefined();
	});
});
