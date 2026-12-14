import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	LlmChannelsConfig,
	LlmMessage,
	LlmRequest,
	LlmResult,
	LlmStream,
	LlmStreamingClient,
} from "@dramaticer/core";
import type {
	MediaBlobUploadResponse,
	StoryPath,
	TurnCompletedPayload,
} from "@dramaticer/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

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
					timeoutMs: 2_000,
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
					reasoning: false,
					enabled: true,
					channels: ["fake"],
					tools: null,
					probe: null,
				},
			],
		]),
		roles: new Map<"writer" | "settler" | "planner" | "judge", string>([
			["writer", "main"],
			["settler", "main"],
			["planner", "main"],
			["judge", "main"],
		]),
		embeddings: new Map(),
		reranker: null,
	};
}

function parseSseFrames(
	sseText: string,
): readonly { readonly event: string; readonly data: unknown }[] {
	const frames: { readonly event: string; readonly data: unknown }[] = [];
	for (const chunk of sseText.split(/\r?\n\r?\n/)) {
		const trimmed = chunk.trim();
		if (!trimmed) continue;
		let eventName = "";
		let dataLine = "";
		for (const line of trimmed.split(/\r?\n/)) {
			if (line.startsWith("event:")) eventName = line.slice(6).trim();
			if (line.startsWith("data:")) dataLine += line.slice(5).trim();
		}
		if (eventName && dataLine) {
			frames.push({ event: eventName, data: JSON.parse(dataLine) });
		}
	}
	return frames;
}

afterEach(async () => {
	while (servers.length > 0) {
		const s = servers.pop();
		if (s) await s.close();
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		}
	}
});

describe("W0-M4: turn attachmentMediaIds, toPathNodes, and turn.completed metadata", () => {
	it("persists attachmentMediaIds into node_attachments, forwards CompiledAttachmentRef to LLM, returns attachments on path, and populates floorMeta/headRevision in turn.completed", async () => {
		const capturedRequests: LlmRequest[] = [];
		const reply = "你展开图纸，夜灯映出银纹。";
		const usage = {
			promptTokens: 42,
			completionTokens: 15,
			totalTokens: 57,
			reasoningTokens: 0,
			cachedTokens: 10,
		};
		const makeResult = (): LlmResult => ({
			text: reply,
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "fake-model",
			channel: "fake",
			usage,
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: null,
		});
		const chatClient: LlmStreamingClient = {
			complete: async (req) => {
				capturedRequests.push(req);
				return makeResult();
			},
			stream: (req): LlmStream => {
				capturedRequests.push(req);
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "thinking_delta", delta: "先观察图纸" };
						yield { type: "text_delta", delta: reply };
					},
					result: async () => makeResult(),
				};
			},
		};

		const dir = mkdtempSync(join(tmpdir(), "dramaticer-w0m4-"));
		tempDirs.push(dir);
		const running = await startServer({
			dbPath: join(dir, "story.sqlite"),
			mediaDir: join(dir, "media"),
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
			channels: {
				load: async () => fakeChannelsConfig(),
				createClient: () => chatClient,
			},
		});
		servers.push(running);
		running.store.createStory({ id: "s-mm", title: "多模态测试" });

		// 1. Upload media blob via POST /api/media/blobs
		const uploadRes = await fetch(`${running.origin}/api/media/blobs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				contentBase64: TINY_PNG_BASE64,
				mimeType: "image/png",
				kind: "attachment",
				filename: "clue.png",
			}),
		});
		expect(uploadRes.status).toBe(201);
		const uploaded = (await uploadRes.json()) as MediaBlobUploadResponse;
		expect(uploaded.blob.id).toBeTruthy();

		// 2. Reject missing media blob & > 4 attachments before creating user node
		const missingRes = await fetch(`${running.origin}/api/stories/s-mm/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				text: "看看这张图",
				attachmentMediaIds: ["missing-blob-id"],
			}),
		});
		expect(missingRes.status).toBe(404);

		const tooManyRes = await fetch(`${running.origin}/api/stories/s-mm/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				text: "看看这些图",
				attachmentMediaIds: ["a", "b", "c", "d", "e"],
			}),
		});
		expect(tooManyRes.status).toBe(400);

		// 3. Submit turn with valid attachmentMediaIds
		const turnRes = await fetch(`${running.origin}/api/stories/s-mm/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				text: "请看这张图纸",
				attachmentMediaIds: [uploaded.blob.id],
			}),
		});
		expect(turnRes.status).toBe(200);
		const sseText = await turnRes.text();
		const frames = parseSseFrames(sseText);
		const completedFrame = frames.find((f) => f.event === "turn.completed");
		expect(completedFrame).toBeDefined();
		const completed = completedFrame?.data as TurnCompletedPayload;

		// Verify turn.completed carries userNode.attachments, floorMeta, headRevision
		expect(completed.userNode.attachments).toHaveLength(1);
		expect(completed.userNode.attachments?.[0]).toMatchObject({
			mediaBlobId: uploaded.blob.id,
			mimeType: "image/png",
			url: `/api/media/blobs/${uploaded.blob.id}`,
			filename: "clue.png",
		});
		expect(completed.floorMeta).toBeDefined();
		expect(completed.floorMeta?.nodeId).toBe(completed.node.id);
		expect(completed.floorMeta?.cost?.input).toBe(42);
		expect(completed.headRevision).toBe(
			running.store.getHeadState("s-mm").headRevision,
		);

		// Verify LLM request received the compiled attachment reference
		expect(capturedRequests.length).toBeGreaterThan(0);
		const userMsg = capturedRequests[0]?.messages.find(
			(m): m is Exclude<LlmMessage, { role: "tool" }> =>
				m.role === "user" &&
				Array.isArray(m.attachments) &&
				m.attachments.length > 0,
		);
		expect(userMsg?.attachments?.[0]).toMatchObject({
			mediaId: uploaded.blob.id,
			mimeType: "image/png",
			filename: "clue.png",
		});

		// Verify GET /api/stories/:id/path returns userNode attachments on reload
		const pathRes = await fetch(`${running.origin}/api/stories/s-mm/path`);
		expect(pathRes.status).toBe(200);
		const pathData = (await pathRes.json()) as StoryPath;
		const userPathNode = pathData.nodes.find(
			(n) => n.id === completed.userNode.id,
		);
		expect(userPathNode?.attachments).toHaveLength(1);
		expect(userPathNode?.attachments?.[0]).toMatchObject({
			mediaBlobId: uploaded.blob.id,
			mimeType: "image/png",
			url: `/api/media/blobs/${uploaded.blob.id}`,
			filename: "clue.png",
		});
	});

	it("forwards image-only user turns (empty text + attachmentMediaIds) with CompiledAttachmentRef to LLM", async () => {
		const capturedRequests: LlmRequest[] = [];
		const reply = "我看清了附件里的符号。";
		const makeResult = (): LlmResult => ({
			text: reply,
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "fake-model",
			channel: "fake",
			usage: {
				promptTokens: 20,
				completionTokens: 10,
				totalTokens: 30,
				reasoningTokens: 0,
				cachedTokens: 0,
			},
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: null,
		});
		const chatClient: LlmStreamingClient = {
			complete: async (req) => {
				capturedRequests.push(req);
				return makeResult();
			},
			stream: (req): LlmStream => {
				capturedRequests.push(req);
				return {
					async *[Symbol.asyncIterator]() {
						yield { type: "text_delta", delta: reply };
					},
					result: async () => makeResult(),
				};
			},
		};
		const dir = mkdtempSync(join(tmpdir(), "dramaticer-w0m4-imgonly-"));
		tempDirs.push(dir);
		const running = await startServer({
			dbPath: join(dir, "story.sqlite"),
			mediaDir: join(dir, "media"),
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
			channels: {
				load: async () => fakeChannelsConfig(),
				createClient: () => chatClient,
			},
		});
		servers.push(running);
		running.store.createStory({ id: "s-img-only", title: "纯图片回合" });

		const uploadRes = await fetch(`${running.origin}/api/media/blobs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				contentBase64: TINY_PNG_BASE64,
				mimeType: "image/png",
				kind: "attachment",
				filename: "only.png",
			}),
		});
		expect(uploadRes.status).toBe(201);
		const uploaded = (await uploadRes.json()) as MediaBlobUploadResponse;

		const turnRes = await fetch(
			`${running.origin}/api/stories/s-img-only/turns`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					text: "",
					attachmentMediaIds: [uploaded.blob.id],
				}),
			},
		);
		expect(turnRes.status).toBe(200);
		await turnRes.text();

		expect(capturedRequests.length).toBeGreaterThan(0);
		const userMsg = capturedRequests[0]?.messages.find(
			(m): m is Exclude<LlmMessage, { role: "tool" }> =>
				m.role === "user" &&
				Array.isArray(m.attachments) &&
				m.attachments.length > 0,
		);
		expect(userMsg?.attachments?.[0]).toMatchObject({
			mediaId: uploaded.blob.id,
			mimeType: "image/png",
			filename: "only.png",
		});
	});
});
