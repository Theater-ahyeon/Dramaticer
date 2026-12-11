import { EventEmitter } from "node:events";
import {
	closeSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import type {
	LlmChannelsConfig,
	LlmRequest,
	LlmResult,
	LlmStream,
	LlmStreamEvent,
	LlmStreamingClient,
} from "@dramaticer/core";
import { StoryStore, readBackupArchive } from "@dramaticer/core";
import type {
	ActiveTurnStatusView,
	AssistantAbortResultView,
	AssistantConversationStatusView,
	BackgroundHealthView,
	BackgroundReplayAbortResultView,
	BackgroundReplayResult,
	BackgroundReplayStatusView,
	BackupStatusView,
	NodeCorrectAbortResultView,
	NodeCorrectResult,
	NodeCorrectStatusView,
	ServerEventPayload,
	StoryBootstrapView,
	StoryTree,
	WorldsmithAbortResultView,
	WorldsmithActiveTurnStatusView,
	WorldsmithSessionView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { ApiClient, invalidateChannelsCache } from "../../web/src/api/index.js";
import {
	DEFAULT_DETACHED_STREAM_RETENTION_MS,
	DetachedStreamHub,
	resolveResumeFromSeq,
} from "../src/detached-stream-hub.js";
import { ServerEventHub } from "../src/event-hub.js";
import { flushPendingResponse, sendJson } from "../src/http.js";
import { type RunningServer, startServer } from "../src/index.js";
import { streamZipArchive } from "../src/zip-stream.js";

const USAGE = {
	promptTokens: 10,
	completionTokens: 8,
	totalTokens: 18,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-c1-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function fakeConfig(modelId = "fake-model"): LlmChannelsConfig {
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
				},
			],
		]),
		models: new Map([
			[
				"main",
				{
					alias: "main",
					id: modelId,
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
		roles: new Map([
			["writer", "main"],
			["settler", "main"],
			["planner", "main"],
			["judge", "main"],
		]),
		embeddings: new Map(),
	};
}

const VALID_CHANNELS_YAML = `channels:
  fake:
    baseUrl: http://127.0.0.1:9
    apiKey: \${TEST_KEY}
models:
  main:
    id: fake-model
    channels: [fake]
roles:
  writer: main
  settler: main
`;

class FakeResponse extends EventEmitter {
	statusCode = 200;
	headers: Record<string, string | number> = {};
	chunks: string[] = [];
	rawBuffers: Buffer[] = [];
	writableEnded = false;
	destroyed = false;
	req?: { headers?: Record<string, string> };

	setTimeout(): this {
		return this;
	}
	writeHead(status: number, headers: Record<string, string | number>): this {
		this.statusCode = status;
		this.headers = headers;
		return this;
	}
	flushHeaders(): void {}
	write(chunk: string | Buffer): boolean {
		if (Buffer.isBuffer(chunk)) {
			this.rawBuffers.push(chunk);
			this.chunks.push(chunk.toString("utf8"));
		} else {
			this.chunks.push(chunk);
		}
		return true;
	}
	end(chunk?: string | Buffer): this {
		if (chunk !== undefined) this.write(chunk);
		this.writableEnded = true;
		return this;
	}
	destroy(): this {
		this.destroyed = true;
		return this;
	}
}

interface ParsedSseFrame {
	readonly id?: number;
	readonly event: string;
	readonly data: unknown;
}

function parseSseFrames(raw: string): ParsedSseFrame[] {
	const frames: ParsedSseFrame[] = [];
	for (const block of raw.split("\n\n")) {
		const trimmed = block.trim();
		if (trimmed.length === 0 || trimmed.startsWith(":")) continue;
		let id: number | undefined;
		let event = "";
		const dataLines: string[] = [];
		for (const line of trimmed.split("\n")) {
			if (line.startsWith("id:")) id = Number(line.slice(3).trim());
			else if (line.startsWith("event:")) event = line.slice(6).trim();
			else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
		}
		if (event && dataLines.length > 0) {
			frames.push({
				...(id === undefined ? {} : { id }),
				event,
				data: JSON.parse(dataLines.join("\n")) as unknown,
			});
		}
	}
	return frames;
}

async function readSseUntil(
	url: string,
	predicate: (frames: ParsedSseFrame[], raw: string) => boolean,
	headers: Record<string, string> = {},
	method: "GET" | "POST" = "GET",
	body?: unknown,
): Promise<{ readonly frames: ParsedSseFrame[]; readonly raw: string }> {
	return await new Promise((resolve, reject) => {
		const parsed = new URL(url);
		const req = http.request(
			{
				hostname: parsed.hostname,
				port: parsed.port,
				path: `${parsed.pathname}${parsed.search}`,
				method,
				headers: {
					Accept: "text/event-stream",
					...(body === undefined ? {} : { "Content-Type": "application/json" }),
					...headers,
				},
			},
			(res) => {
				let raw = "";
				let settled = false;
				const finish = () => {
					if (settled) return;
					settled = true;
					resolve({ frames: parseSseFrames(raw), raw });
				};
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					raw += chunk;
					const frames = parseSseFrames(raw);
					if (predicate(frames, raw)) {
						req.destroy();
						finish();
					}
				});
				res.on("end", finish);
				res.on("close", finish);
				res.on("error", (err) => {
					if (!settled) reject(err);
				});
			},
		);
		req.on("error", reject);
		if (body !== undefined) req.write(JSON.stringify(body));
		req.end();
	});
}

function createControllableStreamingClient(): {
	readonly client: LlmStreamingClient;
	arm: (mode?: "chat" | "json", gateComplete?: boolean) => Promise<void>;
	release: () => void;
} {
	let currentMode: "chat" | "json" = "chat";
	let shouldGateComplete = false;
	let firstChunk = Promise.withResolvers<void>();
	let gate = Promise.withResolvers<void>();
	const makeResult = (text: string): LlmResult => ({
		text,
		reasoning: "先想一想",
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
	});
	const raceGate = async (
		signal: AbortSignal | undefined,
		activeGate: Promise<void>,
	): Promise<void> => {
		if (signal === undefined) {
			await activeGate;
			return;
		}
		if (signal.aborted) {
			throw Object.assign(new Error("aborted"), { name: "AbortError" });
		}
		await new Promise<void>((resolve, reject) => {
			const onAbort = () =>
				reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
			signal.addEventListener("abort", onAbort, { once: true });
			void activeGate.then(() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			});
		});
	};
	const client: LlmStreamingClient = {
		async complete(req: LlmRequest) {
			if (shouldGateComplete) {
				const activeGate = gate.promise;
				const mode = currentMode;
				firstChunk.resolve();
				await raceGate(req.signal, activeGate);
				return makeResult(
					mode === "json"
						? JSON.stringify({
								entities: [],
								relations: [],
								axioms: [],
								threads: [],
								promises: [],
								worldFacts: [],
								directorAdvice: null,
							})
						: "局部改写后的崭新段落。",
				);
			}
			return makeResult(
				JSON.stringify({
					entities: [],
					relations: [],
					axioms: [],
					threads: [],
					promises: [],
					worldFacts: [],
					directorAdvice: null,
				}),
			);
		},
		stream(req: LlmRequest): LlmStream {
			const activeGate = gate.promise;
			const finalResult = makeResult("第一段话\n\n第二段话");
			async function* events(): AsyncGenerator<LlmStreamEvent> {
				yield { type: "thinking_delta", delta: "先想一想" };
				yield { type: "text_delta", delta: "第一段话" };
				firstChunk.resolve();
				await raceGate(req.signal, activeGate);
				yield { type: "text_delta", delta: "\n\n第二段话" };
			}
			return {
				async result() {
					return finalResult;
				},
				[Symbol.asyncIterator]: () => events(),
			};
		},
	};
	return {
		client,
		arm(mode = "chat", gateComplete = false) {
			currentMode = mode;
			shouldGateComplete = gateComplete;
			firstChunk = Promise.withResolvers<void>();
			gate = Promise.withResolvers<void>();
			return firstChunk.promise;
		},
		release: () => gate.resolve(),
	};
}

describe("Wave C1: DetachedStreamHub, SSE completeness, /bootstrap & streaming backup", () => {
	it("DetachedStreamHub: O(1) 环形缓冲、>=5分钟保留期、Last-Event-ID / ?from 续流与显式 abort", async () => {
		expect(DEFAULT_DETACHED_STREAM_RETENTION_MS).toBeGreaterThanOrEqual(
			300_000,
		);
		let clock = 1_000;
		let foldedCount = 0;
		const hub = new DetachedStreamHub<
			{ delta: { text: string }; done: { ok: boolean } },
			{ label: string }
		>({
			idPrefix: "test",
			maxEvents: 3,
			retentionMs: 300_000,
			now: () => clock,
			createCompactor: () => ({
				fold() {
					foldedCount += 1;
				},
				buildFrames(upToSeq) {
					return [
						`id: ${upToSeq}\nevent: delta\ndata: ${JSON.stringify({ text: "folded" })}\n\n`,
					];
				},
			}),
		});

		const s1 = hub.begin("res-1", { meta: { label: "a" } });
		expect(s1).not.toBeNull();
		expect(hub.begin("res-1", { meta: { label: "b" } })).toBeNull();
		if (s1 === null) return;

		for (let i = 1; i <= 5; i += 1) {
			s1.emit("delta", { text: `c${i}` });
		}
		expect(foldedCount).toBe(2);
		expect(s1.firstSeq).toBe(3);
		expect(s1.lastSeq).toBe(5);
		s1.emit("done", { ok: true });
		s1.finish("completed");

		// 保留期内（+299_999ms）仍可回放；超过 300_000ms 后过期释放
		clock += 299_999;
		expect(hub.getSession("res-1")).not.toBeNull();
		const replayRes = new FakeResponse();
		await hub.attachStream("res-1", replayRes as unknown as ServerResponse, {
			fromSeq: 4,
		});
		const replayed = parseSseFrames(replayRes.chunks.join(""));
		expect(replayed.map((f) => f.id)).toEqual([5, 6]);

		clock += 2;
		expect(hub.getSession("res-1")).toBeNull();

		// resolveResumeFromSeq 支持 ?from 与 Last-Event-ID
		expect(
			resolveResumeFromSeq(
				{
					headers: { "last-event-id": "7" },
				} as unknown as http.IncomingMessage,
				new URL("http://127.0.0.1/active"),
			),
		).toBe(7);
		expect(
			resolveResumeFromSeq(
				{
					headers: { "last-event-id": "7" },
				} as unknown as http.IncomingMessage,
				new URL("http://127.0.0.1/active?from=3"),
			),
		).toBe(3);

		// 显式 abort
		const s2 = hub.begin("res-2", { meta: { label: "abort" } });
		expect(s2).not.toBeNull();
		s2?.signal.addEventListener("abort", () => s2.finish("aborted"), {
			once: true,
		});
		const aborted = await hub.abortSession("res-2", "active");
		expect(aborted?.aborted).toBe(true);
		expect(aborted?.status).toBe("aborted");
	});

	it("turns / assistant / worldsmith / correct / replay 全 5 路脱离运行、断线续流、0 逐 token assistant_events 写库与显式 /abort", async () => {
		const dir = tempDir();
		const dbPath = join(dir, "c1.db");
		const mockLlm = createControllableStreamingClient();
		const server = await startServer({
			dbPath,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			channels: {
				load: async () => fakeConfig(),
				createClient: () => mockLlm.client,
			},
		});
		onTestFinished(() => server.close());

		const createdRes = await fetch(`${server.origin}/api/stories`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "C1 流式故事" }),
		});
		const story = (await createdRes.json()) as { id: string };

		// 1. Turns: 断线不中止、只发终态 blocks.replace、Last-Event-ID 续流
		mockLlm.arm("chat", false);
		const turnSse = await readSseUntil(
			`${server.origin}/api/stories/${story.id}/turns`,
			(frames) => frames.some((f) => f.event === "text.delta"),
			{},
			"POST",
			{ text: "开始测试" },
		);
		const seq1 = turnSse.frames[turnSse.frames.length - 1]?.id ?? 1;
		mockLlm.release();
		const resumedTurn = await readSseUntil(
			`${server.origin}/api/stories/${story.id}/turns/active`,
			(frames) => frames.some((f) => f.event === "turn.completed"),
			{ "Last-Event-ID": String(seq1) },
		);
		const allTurnEvents = [...turnSse.frames, ...resumedTurn.frames];
		expect(allTurnEvents.some((f) => f.event === "turn.completed")).toBe(true);
		const blockReplaceEvents = allTurnEvents.filter(
			(f) => f.event === "blocks.replace",
		);
		expect(blockReplaceEvents.length).toBeLessThanOrEqual(1);

		// Turns /abort 测试
		const turnAbortReady = mockLlm.arm("chat", false);
		const abortTurnWait = readSseUntil(
			`${server.origin}/api/stories/${story.id}/turns`,
			(frames) => frames.some((f) => f.event === "turn.started"),
			{},
			"POST",
			{ text: "待中止回合" },
		);
		await turnAbortReady;
		const activeTurnStatus = (await (
			await fetch(`${server.origin}/api/stories/${story.id}/turns/active`)
		).json()) as ActiveTurnStatusView;
		expect(activeTurnStatus.active).toBe(true);
		const abortTurnRes = await fetch(
			`${server.origin}/api/stories/${story.id}/turns/${activeTurnStatus.runId}/abort`,
			{ method: "POST" },
		);
		expect(abortTurnRes.status).toBe(200);
		await abortTurnWait;

		// 2. Assistant: 断线不中止、?from 续流、0 逐 token assistant_events 落盘、/abort
		mockLlm.arm("chat", false);
		const convRes = await fetch(
			`${server.origin}/api/assistant/conversations`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ skill: "guide", storyId: story.id }),
			},
		);
		const conv = (await convRes.json()) as { id: string };
		const asstFirst = await readSseUntil(
			`${server.origin}/api/assistant/conversations/${conv.id}/messages`,
			(frames) => frames.some((f) => f.event === "assistant.text.delta"),
			{},
			"POST",
			{ text: "请流式回答" },
		);
		const asstSeq = asstFirst.frames[asstFirst.frames.length - 1]?.id ?? 1;
		mockLlm.release();
		const asstRest = await readSseUntil(
			`${server.origin}/api/assistant/conversations/${conv.id}/stream?from=${asstSeq}`,
			(frames) => frames.some((f) => f.event === "assistant.completed"),
		);
		expect(asstRest.frames.some((f) => f.event === "assistant.completed")).toBe(
			true,
		);

		// 验证 SQLite assistant_events 表中没有 text.delta / thinking.delta（0 逐 token 写库）
		const verifyStore = StoryStore.open(dbPath);
		const tokenRows = verifyStore.extensionDb
			.prepare(
				"SELECT COUNT(*) AS cnt FROM assistant_events WHERE conversation_id = ? AND kind IN ('text.delta', 'thinking.delta')",
			)
			.get(conv.id) as { cnt: number };
		expect(tokenRows.cnt).toBe(0);
		verifyStore.close();

		// Assistant /abort
		const asstAbortReady = mockLlm.arm("chat", false);
		const asstAbortReq = readSseUntil(
			`${server.origin}/api/assistant/conversations/${conv.id}/messages`,
			(frames) => frames.some((f) => f.event === "assistant.started"),
			{},
			"POST",
			{ text: "需要中止" },
		);
		await asstAbortReady;
		const asstStatus = (await (
			await fetch(
				`${server.origin}/api/assistant/conversations/${conv.id}/status`,
			)
		).json()) as AssistantConversationStatusView;
		expect(asstStatus.active).toBe(true);
		const asstAbort = (await (
			await fetch(
				`${server.origin}/api/assistant/conversations/${conv.id}/abort`,
				{ method: "POST" },
			)
		).json()) as AssistantAbortResultView;
		expect(asstAbort.aborted).toBe(true);
		await asstAbortReq;

		// 3. Worldsmith: 断线不中止、?from 续流、/abort
		mockLlm.arm("chat", false);
		const wsCreate = await fetch(`${server.origin}/api/worldsmith/sessions`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "工坊会话" }),
		});
		const wsSession = (await wsCreate.json()) as WorldsmithSessionView;
		const wsFirst = await readSseUntil(
			`${server.origin}/api/worldsmith/sessions/${wsSession.id}/turns`,
			(frames) => frames.some((f) => f.event === "token"),
			{},
			"POST",
			{ text: "建一个海港" },
		);
		const wsSeq = wsFirst.frames[wsFirst.frames.length - 1]?.id ?? 1;
		mockLlm.release();
		const wsRest = await readSseUntil(
			`${server.origin}/api/worldsmith/sessions/${wsSession.id}/turns/active?from=${wsSeq}`,
			(frames) => frames.some((f) => f.event === "done"),
		);
		expect(wsRest.frames.some((f) => f.event === "done")).toBe(true);

		const wsAbortReady = mockLlm.arm("chat", false);
		const wsAbortReq = readSseUntil(
			`${server.origin}/api/worldsmith/sessions/${wsSession.id}/turns`,
			(frames) => frames.some((f) => f.event === "token"),
			{},
			"POST",
			{ text: "再写一段" },
		);
		await wsAbortReady;
		const wsActive = (await (
			await fetch(
				`${server.origin}/api/worldsmith/sessions/${wsSession.id}/turns/active`,
			)
		).json()) as WorldsmithActiveTurnStatusView;
		expect(wsActive.active).toBe(true);
		const blockedRestore = await fetch(`${server.origin}/api/restore`, {
			method: "POST",
			body: new Uint8Array([1, 2, 3, 4]),
		});
		expect(blockedRestore.status).toBe(409);
		const wsAbort = (await (
			await fetch(
				`${server.origin}/api/worldsmith/sessions/${wsSession.id}/turns/abort`,
				{ method: "POST" },
			)
		).json()) as WorldsmithAbortResultView;
		expect(wsAbort.aborted).toBe(true);
		await wsAbortReq;

		// 4. Correct: 选区重写 SSE 脱离运行、?from 续流 & JSON 兼容 + /abort
		const pathRes = await fetch(
			`${server.origin}/api/stories/${story.id}/path`,
		);
		const pathBody = (await pathRes.json()) as {
			readonly nodes: readonly { id: string; role: string; raw: string }[];
		};
		const assistantNode = pathBody.nodes.find((n) => n.role === "assistant");
		expect(assistantNode).toBeDefined();
		if (assistantNode === undefined) return;

		mockLlm.arm("chat", true);
		const corrFirst = await readSseUntil(
			`${server.origin}/api/nodes/${assistantNode.id}/correct?stream=1`,
			(frames) => frames.some((f) => f.event === "correct.started"),
			{},
			"POST",
			{ quote: "第二段话", instruction: "改成更紧凑" },
		);
		const corrSeq = corrFirst.frames[corrFirst.frames.length - 1]?.id ?? 1;
		mockLlm.release();
		const corrRest = await readSseUntil(
			`${server.origin}/api/stories/${story.id}/correct/active?from=${corrSeq}`,
			(frames) => frames.some((f) => f.event === "correct.completed"),
		);
		const corrDone = corrRest.frames.find(
			(f) => f.event === "correct.completed",
		);
		expect(corrDone).toBeDefined();
		expect((corrDone?.data as NodeCorrectResult).replacement).toContain(
			"崭新段落",
		);

		const corrAbortReady = mockLlm.arm("chat", true);
		const corrAbortReq = readSseUntil(
			`${server.origin}/api/nodes/${assistantNode.id}/correct?stream=1`,
			(frames) => frames.some((f) => f.event === "correct.started"),
			{},
			"POST",
			{ quote: "第一段话", instruction: "等待中止" },
		);
		await corrAbortReady;
		const corrStatus = (await (
			await fetch(`${server.origin}/api/stories/${story.id}/correct/active`)
		).json()) as NodeCorrectStatusView;
		expect(corrStatus.active).toBe(true);
		const corrAbort = (await (
			await fetch(`${server.origin}/api/stories/${story.id}/correct/abort`, {
				method: "POST",
			})
		).json()) as NodeCorrectAbortResultView;
		expect(corrAbort.aborted).toBe(true);
		await corrAbortReq;

		// 5. Replay (mode: "llm"): 重新读取当前分支头楼层，SSE 脱离运行、?from 续流 & /abort
		const afterCorrectPath = (await (
			await fetch(`${server.origin}/api/stories/${story.id}/path`)
		).json()) as {
			readonly nodes: readonly { id: string; role: string; raw: string }[];
		};
		const latestAssistantNode = [...afterCorrectPath.nodes]
			.reverse()
			.find((n) => n.role === "assistant");
		expect(latestAssistantNode).toBeDefined();
		if (latestAssistantNode === undefined) return;

		mockLlm.arm("json", true);
		const replayFirst = await readSseUntil(
			`${server.origin}/api/stories/${story.id}/background/replay?stream=1`,
			(frames) => frames.some((f) => f.event === "replay.started"),
			{},
			"POST",
			{ startNodeId: latestAssistantNode.id, mode: "llm" },
		);
		const replaySeq =
			replayFirst.frames[replayFirst.frames.length - 1]?.id ?? 1;
		mockLlm.release();
		const replayRest = await readSseUntil(
			`${server.origin}/api/stories/${story.id}/background/replay/active?from=${replaySeq}`,
			(frames) => frames.some((f) => f.event === "replay.completed"),
		);
		expect(
			(
				replayRest.frames.find((f) => f.event === "replay.completed")
					?.data as BackgroundReplayResult
			).mode,
		).toBe("llm");

		const replayAbortReady = mockLlm.arm("json", true);
		const replayAbortReq = readSseUntil(
			`${server.origin}/api/stories/${story.id}/background/replay?stream=1`,
			(frames) => frames.some((f) => f.event === "replay.started"),
			{},
			"POST",
			{ startNodeId: latestAssistantNode.id, mode: "llm" },
		);
		await replayAbortReady;
		const replayActive = (await (
			await fetch(
				`${server.origin}/api/stories/${story.id}/background/replay/active`,
			)
		).json()) as BackgroundReplayStatusView;
		expect(replayActive.active).toBe(true);
		const replayAbort = (await (
			await fetch(
				`${server.origin}/api/stories/${story.id}/background/replay/abort`,
				{ method: "POST" },
			)
		).json()) as BackgroundReplayAbortResultView;
		expect(replayAbort.aborted).toBe(true);
		await replayAbortReq;
	});

	it("SSE 事件完备性（assistant.updated / worldsmith.updated / canon.updated / 300ms 节流 jobs.updated）与 /background/health 0 磁盘渠道读", async () => {
		// 验证 300ms 节流 jobs.updated 与 getVersion
		const hub = new ServerEventHub();
		const fakeReq = new EventEmitter() as IncomingMessage;
		const fakeSse = new FakeResponse();
		hub.attach(fakeReq, fakeSse as unknown as ServerResponse);
		for (let i = 0; i < 5; i += 1) {
			hub.publish("jobs.updated", {
				storyId: "s1",
				detail: { jobId: "j1", i },
			});
		}
		// 立即只有首次沿（1条），尾沿在 300ms 后合批
		const immediate = parseSseFrames(fakeSse.chunks.join("")).filter(
			(f) => f.event === "jobs.updated",
		);
		expect(immediate.length).toBe(1);
		await new Promise((r) => setTimeout(r, 360));
		const afterThrottle = parseSseFrames(fakeSse.chunks.join("")).filter(
			(f) => f.event === "jobs.updated",
		);
		expect(afterThrottle.length).toBe(2);
		hub.close();

		const dir = tempDir();
		const channelsPath = join(dir, "channels.yaml");
		writeFileSync(channelsPath, VALID_CHANNELS_YAML, "utf8");
		const sseHealthDb = join(dir, "sse-health.db");
		const server = await startServer({
			dbPath: sseHealthDb,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			channels: { path: channelsPath, env: { TEST_KEY: "test-key" } },
		});
		onTestFinished(() => server.close());

		const storyRes = await fetch(`${server.origin}/api/stories`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "SSE 校验" }),
		});
		const story = (await storyRes.json()) as { id: string };

		// 订阅 /api/events 验证 assistant.updated / worldsmith.updated / canon.updated
		const seenKinds: string[] = [];
		const eventsDone = readSseUntil(`${server.origin}/api/events`, (frames) => {
			for (const f of frames) {
				const payload = f.data as ServerEventPayload;
				if (payload?.kind && !seenKinds.includes(payload.kind)) {
					seenKinds.push(payload.kind);
				}
			}
			return (
				seenKinds.includes("assistant.updated") &&
				seenKinds.includes("worldsmith.updated") &&
				seenKinds.includes("canon.updated")
			);
		});
		await fetch(`${server.origin}/api/assistant/conversations`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ skill: "guide", storyId: story.id }),
		});
		await fetch(`${server.origin}/api/worldsmith/sessions`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "SSE 工坊" }),
		});
		await fetch(`${server.origin}/api/canon/books`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "原著测试", text: "第一章 开端\n内容。" }),
		});
		await eventsDone;
		expect(seenKinds).toEqual(
			expect.arrayContaining([
				"assistant.updated",
				"worldsmith.updated",
				"canon.updated",
			]),
		);

		// 写入一条带 model 的后台失败记录，确保 health.model 非空且需要读取 channels.yaml 解析 roles
		server.store.enqueueStoryBackgroundJobs({
			storyId: story.id,
			kinds: ["summary"],
		});
		const job = server.store.listBackgroundJobs({ storyId: story.id })[0];
		expect(job).toBeDefined();
		if (job !== undefined) {
			server.store.startBackgroundJob(job.id);
			server.store.failBackgroundJob(job.id, {
				error: "模型 fake-model 的所有渠道都失败了：timeout",
				maxAttempts: 1,
			});
		}

		// 验证 GET /background/health 首次加载后轮询不再读 channels.yaml
		const firstHealth = (await (
			await fetch(`${server.origin}/api/stories/${story.id}/background/health`)
		).json()) as BackgroundHealthView;
		expect(firstHealth.model).toBe("fake-model");
		expect(firstHealth.roles).toEqual(
			expect.arrayContaining(["writer", "settler"]),
		);
		// 把磁盘文件改成损坏 YAML：若轮询还读盘会报错置空 roles；内存缓存命中时 0 读盘仍返回完整 roles
		writeFileSync(channelsPath, "not: [valid: yaml", "utf8");
		const secondHealth = (await (
			await fetch(`${server.origin}/api/stories/${story.id}/background/health`)
		).json()) as BackgroundHealthView;
		expect(secondHealth.roles).toEqual(firstHealth.roles);
	});

	it("真一次性 /bootstrap、/api/channels 应用级缓存与失效、懒加载 /tree、>32KB 异步压缩与流式 ZIP 备份/回滚", async () => {
		const dir = tempDir();
		const imagesMediaDir = join(dir, "images");
		const mediaDir = join(dir, "media");
		mkdirSync(join(imagesMediaDir, "story-media"), { recursive: true });
		mkdirSync(join(imagesMediaDir, "sandbox-assets"), { recursive: true });
		mkdirSync(mediaDir, { recursive: true });
		writeFileSync(
			join(imagesMediaDir, "story-media", "cover.txt"),
			"keep-me-in-backup",
		);
		writeFileSync(join(mediaDir, "custom.txt"), "custom-media-v1");
		writeFileSync(
			join(imagesMediaDir, "sandbox-assets", "cached.js"),
			"exclude-regenerable-asset",
		);
		const channelsPath = join(dir, "channels.yaml");
		writeFileSync(channelsPath, VALID_CHANNELS_YAML, "utf8");
		const server = await startServer({
			dbPath: join(dir, "boot-backup.db"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			images: { path: join(dir, "images.yaml"), mediaDir: imagesMediaDir },
			mediaDir,
			channels: { path: channelsPath, env: { TEST_KEY: "test-key" } },
		});
		onTestFinished(() => server.close());

		const created = (await (
			await fetch(`${server.origin}/api/stories`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ title: "首屏与备份故事" }),
			})
		).json()) as { id: string };

		// 1. /bootstrap 聚合全部首屏字段
		const boot = (await (
			await fetch(`${server.origin}/api/stories/${created.id}/bootstrap`)
		).json()) as StoryBootstrapView;
		expect(boot.story.id).toBe(created.id);
		expect(boot.floors.storyId).toBe(created.id);
		expect(boot.plugins.storyId).toBe(created.id);
		expect(boot.direction).toBeDefined();
		expect(boot.backgroundHealth.paused).toBe(false);

		// 2. Web ApiClient: /api/channels 应用级缓存 + 失效 & getTreeLazy
		invalidateChannelsCache();
		let channelFetchCount = 0;
		let treeFetchCount = 0;
		const client = new ApiClient({
			baseUrl: server.origin,
			fetch: async (input, init) => {
				if (input.endsWith("/api/channels")) channelFetchCount += 1;
				if (input.endsWith("/tree")) treeFetchCount += 1;
				return await fetch(input, init);
			},
		});
		await client.getChannels();
		await client.getChannels();
		expect(channelFetchCount).toBe(1);
		invalidateChannelsCache();
		await client.getChannels();
		expect(channelFetchCount).toBe(2);

		const t1: StoryTree = await client.getTreeLazy(created.id);
		const t2: StoryTree = await client.getTreeLazy(created.id);
		expect(t1.storyId).toBe(created.id);
		expect(t2.storyId).toBe(created.id);
		expect(treeFetchCount).toBe(1);
		client.invalidateTreeCache(created.id);
		await client.getTreeLazy(created.id);
		expect(treeFetchCount).toBe(2);

		// 3. > 32 KB 异步压缩 (http.ts)
		const bigBody = { data: "x".repeat(48 * 1024) };
		for (const enc of ["br", "gzip"] as const) {
			const fakeRes = new FakeResponse();
			fakeRes.req = { headers: { "accept-encoding": enc } };
			sendJson(fakeRes as unknown as ServerResponse, 200, bigBody);
			await flushPendingResponse(fakeRes as unknown as ServerResponse);
			expect(fakeRes.headers["Content-Encoding"]).toBe(enc);
			const rawCompressed = Buffer.concat(fakeRes.rawBuffers);
			const decompressed =
				enc === "br"
					? brotliDecompressSync(rawCompressed)
					: gunzipSync(rawCompressed);
			expect(
				(JSON.parse(decompressed.toString("utf8")) as { data: string }).data
					.length,
			).toBe(48 * 1024);
		}

		// 4. 流式 ZIP 全量备份排除 sandbox-assets，并可被 readBackupArchive / POST /api/restore 还原
		const statusView = (await (
			await fetch(`${server.origin}/api/backup/status`)
		).json()) as BackupStatusView;
		expect(statusView.mediaFileCount).toBe(2);
		expect(statusView.activeWorldsmithCount).toBe(0);

		const zipRes = await fetch(`${server.origin}/api/backup?mode=full`);
		expect(zipRes.status).toBe(200);
		const zipBuf = new Uint8Array(await zipRes.arrayBuffer());
		const entries = readBackupArchive(zipBuf);
		expect(entries["database.sqlite"]).toBeDefined();
		expect(entries["images/story-media/cover.txt"]).toBeDefined();
		expect(entries["media/custom.txt"]).toBeDefined();
		expect(Object.keys(entries).some((k) => k.includes("sandbox-assets"))).toBe(
			false,
		);

		const restoreRes = await fetch(`${server.origin}/api/restore`, {
			method: "POST",
			body: zipBuf,
		});
		expect(restoreRes.status).toBe(200);
		expect(
			readFileSync(join(imagesMediaDir, "story-media", "cover.txt"), "utf8"),
		).toBe("keep-me-in-backup");

		// 5. 若媒体目录替换失败，必须把已替换的 SQLite DB 也安全回滚回恢复前状态
		const beforeFailStory = (await (
			await fetch(`${server.origin}/api/stories`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ title: "回滚后应仍在" }),
			})
		).json()) as { id: string };
		if (process.platform === "win32") {
			const lockFd = openSync(join(mediaDir, "custom.txt"), "r+");
			try {
				const failRestore = await fetch(`${server.origin}/api/restore`, {
					method: "POST",
					body: zipBuf,
				});
				expect(failRestore.status).toBe(500);
				const checkAfterFail = await fetch(
					`${server.origin}/api/stories/${beforeFailStory.id}`,
				);
				expect(checkAfterFail.status).toBe(200);
			} finally {
				closeSync(lockFd);
			}
		}
	});

	it("zip-stream: 背压等待 drain 期间客户端提前关闭连接能立即 reject 不挂起", async () => {
		const backpressureRes = new FakeResponse();
		let writeCount = 0;
		backpressureRes.write = () => {
			writeCount += 1;
			if (writeCount === 1) {
				queueMicrotask(() => {
					backpressureRes.emit("close");
				});
				return false;
			}
			return true;
		};
		await expect(
			streamZipArchive(backpressureRes as unknown as ServerResponse, [
				{
					archivePath: "hello.txt",
					content: Buffer.from("hello world"),
					mtime: new Date(),
				},
			]),
		).rejects.toThrow("客户端已中断备份流下载");
		expect(backpressureRes.listenerCount("drain")).toBe(0);
		expect(backpressureRes.listenerCount("close")).toBe(0);
		expect(backpressureRes.listenerCount("error")).toBe(0);
	});
});
