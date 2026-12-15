import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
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
	type LlmToolCall,
	StoryStore,
	createBackgroundJobRegistry,
	drainBackgroundJobs,
	mergePlannedArcs,
} from "@dramaticer/core";
import type {
	ActiveTurnStatusView,
	NodeActionResult,
	NodeCorrectResult,
	SseEventMap,
	SseEventName,
	StoryOpeningPickResult,
	StoryPath,
	TurnAbortResultView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ActiveTurnHub } from "../src/active-turns.js";
import { type RunningServer, startServer } from "../src/index.js";

const USAGE = {
	promptTokens: 11,
	completionTokens: 7,
	totalTokens: 18,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-server-"));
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
		roles: new Map(),
		embeddings: new Map(),
		reranker: null,
	};
}

function configWithBackground(): LlmChannelsConfig {
	const config = fakeConfig();
	const models = new Map(config.models);
	models.set("background", {
		alias: "background",
		id: "background-model",
		contextWindow: 8_192,
		maxTokens: 1_024,
		reasoning: true,
		enabled: true,
		channels: ["fake"],
		tools: null,
		probe: null,
	});
	return { ...config, models };
}

interface FakeReply {
	readonly text: string;
	readonly thinking?: string;
	readonly toolCalls?: readonly LlmToolCall[];
	/** 发完正文后挂起，直到请求被中止。 */
	readonly hangAfterText?: boolean;
	/** 发出第一个事件前等待的闸门。 */
	readonly wait?: Promise<void>;
	/** 发出 thinking 后、吐出首个正文字符前等待的闸门。 */
	readonly waitAfterThinking?: Promise<void>;
	/** 发出若干正文字符后暂停等待的闸门。 */
	readonly pauseAfterChars?: {
		readonly count: number;
		readonly gate: Promise<void>;
	};
}

class ScriptedClient implements LlmStreamingClient {
	readonly requests: LlmRequest[] = [];
	readonly #replies: FakeReply[];
	readonly #onStream: (() => void) | undefined;

	constructor(replies: readonly FakeReply[], onStream?: () => void) {
		this.#replies = [...replies];
		this.#onStream = onStream;
	}

	async complete(request: LlmRequest): Promise<LlmResult> {
		this.requests.push(request);
		const reply = this.#replies.shift();
		if (reply === undefined) {
			throw new Error("测试没有准备这一轮回复");
		}
		return this.#resultOf(reply);
	}

	#resultOf(reply: FakeReply): LlmResult {
		return {
			text: reply.text,
			reasoning: reply.thinking ?? "",
			toolCalls: reply.toolCalls ?? [],
			finishReason: (reply.toolCalls ?? []).length > 0 ? "tool_calls" : "stop",
			stopReason: (reply.toolCalls ?? []).length > 0 ? "toolUse" : "stop",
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
		this.#onStream?.();
		const reply = this.#replies.shift();
		if (reply === undefined) {
			throw new Error("测试没有准备这一轮回复");
		}
		const events: LlmStreamEvent[] = [];
		if (reply.thinking !== undefined) {
			events.push({ type: "thinking_delta", delta: reply.thinking });
		}
		for (const char of reply.text) {
			events.push({ type: "text_delta", delta: char });
		}
		const result = this.#resultOf(reply);
		let index = 0;
		let waited = false;
		let waitedThinking = false;
		let pausedChars = false;
		let emittedTextChars = 0;
		const awaitWithAbort = async (
			gate: Promise<void>,
			signal: AbortSignal | undefined,
		): Promise<void> => {
			if (signal === undefined) {
				await gate;
				return;
			}
			if (signal.aborted) throw signal.reason;
			const race = Promise.withResolvers<void>();
			const onAbort = () => race.reject(signal.reason);
			signal.addEventListener("abort", onAbort, { once: true });
			void gate.then(
				() => {
					signal.removeEventListener("abort", onAbort);
					race.resolve();
				},
				(err) => {
					signal.removeEventListener("abort", onAbort);
					race.reject(err);
				},
			);
			await race.promise;
		};
		const stream: LlmStream & AsyncIterator<LlmStreamEvent> = {
			[Symbol.asyncIterator]() {
				return stream;
			},
			async next(): Promise<IteratorResult<LlmStreamEvent>> {
				const signal = request.signal;
				if (signal?.aborted) throw signal.reason;
				if (!waited) {
					waited = true;
					if (reply.wait !== undefined) {
						await awaitWithAbort(reply.wait, signal);
					}
				}
				if (
					!waitedThinking &&
					reply.waitAfterThinking !== undefined &&
					index < events.length &&
					events[index]?.type === "text_delta"
				) {
					waitedThinking = true;
					await awaitWithAbort(reply.waitAfterThinking, signal);
				}
				if (
					!pausedChars &&
					reply.pauseAfterChars !== undefined &&
					emittedTextChars >= reply.pauseAfterChars.count
				) {
					pausedChars = true;
					await awaitWithAbort(reply.pauseAfterChars.gate, signal);
				}
				if (index < events.length) {
					const event = events[index] as LlmStreamEvent;
					index += 1;
					if (event.type === "text_delta") emittedTextChars += 1;
					return { done: false, value: event };
				}
				if (reply.hangAfterText === true) {
					if (signal === undefined) {
						throw new Error("挂起的回复需要中止信号");
					}
					const aborted = Promise.withResolvers<never>();
					signal.addEventListener(
						"abort",
						() => aborted.reject(signal.reason),
						{ once: true },
					);
					await aborted.promise;
				}
				return { done: true, value: undefined };
			},
			async result(): Promise<LlmResult> {
				return result;
			},
		};
		return stream;
	}
}

interface Frame {
	readonly id?: number;
	readonly event?: string;
	readonly data?: unknown;
	readonly comment?: string;
}

function parseFrame(raw: string): Frame {
	if (raw.startsWith(":")) return { comment: raw.slice(1).trim() };
	let id: number | undefined;
	let event = "message";
	const dataLines: string[] = [];
	for (const line of raw.split("\n")) {
		if (line.startsWith("id: ")) {
			const parsed = Number(line.slice("id: ".length).trim());
			if (Number.isInteger(parsed)) id = parsed;
		}
		if (line.startsWith("event: ")) event = line.slice("event: ".length);
		if (line.startsWith("data: ")) dataLines.push(line.slice("data: ".length));
	}
	return {
		...(id === undefined ? {} : { id }),
		event,
		data: dataLines.length > 0 ? JSON.parse(dataLines.join("\n")) : undefined,
	};
}

class FrameStream {
	readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
	readonly #decoder = new TextDecoder();
	readonly #queue: Frame[] = [];
	#buffer = "";
	#done = false;

	constructor(response: Response) {
		if (response.body === null) throw new Error("响应没有正文流");
		this.#reader = response.body.getReader();
	}

	async next(): Promise<Frame | null> {
		for (;;) {
			const frame = this.#queue.shift();
			if (frame !== undefined) return frame;
			if (this.#done) return null;
			const { done, value } = await this.#reader.read();
			if (done) {
				this.#done = true;
				continue;
			}
			this.#buffer += this.#decoder.decode(value, { stream: true });
			let split = this.#buffer.indexOf("\n\n");
			while (split !== -1) {
				this.#queue.push(parseFrame(this.#buffer.slice(0, split)));
				this.#buffer = this.#buffer.slice(split + 2);
				split = this.#buffer.indexOf("\n\n");
			}
		}
	}

	async readUntil(predicate: (frame: Frame) => boolean): Promise<Frame[]> {
		const frames: Frame[] = [];
		for (;;) {
			const frame = await this.next();
			if (frame === null) return frames;
			frames.push(frame);
			if (predicate(frame)) return frames;
		}
	}

	async readAll(): Promise<Frame[]> {
		return await this.readUntil(() => false);
	}
}

interface TurnServer {
	readonly running: RunningServer;
	readonly dbPath: string;
	readonly client: ScriptedClient;
	readonly logs: string[];
	readonly clientBuilds: () => number;
	readonly setConfig: (config: LlmChannelsConfig) => void;
}

async function startTurnServer(
	replies: readonly FakeReply[],
	onStream?: () => void,
	backgroundRegistry?: BackgroundJobRegistry,
	initialConfig?: LlmChannelsConfig,
	extra?: {
		readonly now?: () => number;
		readonly heartbeatMs?: number;
		/** 复用已有数据库（关闭并重开）；不传时新建临时库。 */
		readonly dbPath?: string;
	},
): Promise<TurnServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const dbPath = extra?.dbPath ?? join(dir, "story.db");
	const client = new ScriptedClient(replies, onStream);
	const logs: string[] = [];
	let config = initialConfig ?? fakeConfig();
	let builds = 0;
	const running = await startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: (line) => {
			logs.push(line);
		},
		heartbeatMs: extra?.heartbeatMs ?? 20,
		...(extra?.now === undefined ? {} : { now: extra.now }),
		channels: {
			load: async () => config,
			createClient: () => {
				builds += 1;
				return client;
			},
			...(backgroundRegistry === undefined
				? {}
				: { createBackgroundRegistry: () => backgroundRegistry }),
		},
	});
	onTestFinished(() => running.close());
	if (running.store.getStory("s1") === null) {
		running.store.createStory({ id: "s1", title: "测试故事" });
	}
	return {
		running,
		dbPath,
		client,
		logs,
		clientBuilds: () => builds,
		setConfig: (next) => {
			config = next;
		},
	};
}

function postTurn(
	origin: string,
	text: string,
	init: RequestInit = {},
): Promise<Response> {
	return fetch(`${origin}/api/stories/s1/turns`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ text }),
		...init,
	});
}

function eventNames(frames: readonly Frame[]): string[] {
	return frames
		.map((frame) => frame.event)
		.filter((event): event is string => event !== undefined);
}

function frameData<N extends SseEventName>(
	frames: readonly Frame[],
	event: N,
): SseEventMap[N] {
	const frame = frames.find((item) => item.event === event);
	if (frame === undefined) throw new Error(`没有收到事件 ${event}`);
	return frame.data as SseEventMap[N];
}

function frameDatas<N extends SseEventName>(
	frames: readonly Frame[],
	event: N,
): SseEventMap[N][] {
	return frames
		.filter((item) => item.event === event)
		.map((item) => item.data as SseEventMap[N]);
}

describe("POST /api/stories/:id/turns", () => {
	it("按顺序发出事件，写入楼层与结构化输出", async () => {
		const reply =
			'山门缓缓打开。<state_update>{"path":["场景","地点"],"op":"set","value":"山门"}</state_update><plot_note>{"text":"门后有人跟踪"}</plot_note>';
		const { running, logs } = await startTurnServer([
			{ text: reply, thinking: "先想一下" },
		]);
		const response = await postTurn(running.origin, "我推开山门。");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/event-stream");
		const frames = await new FrameStream(response).readAll();
		const names = eventNames(frames);

		expect(names[0]).toBe("turn.started");
		expect(names).toContain("thinking.delta");
		expect(names.filter((name) => name === "text.delta")).toHaveLength(
			[...reply].length,
		);
		const blockReplaceIndexes = names.flatMap((name, index) =>
			name === "blocks.replace" ? [index] : [],
		);
		expect(blockReplaceIndexes.length).toBeGreaterThan(0);
		expect(blockReplaceIndexes.at(-1)).toBe(names.length - 2);
		expect(names.at(-1)).toBe("turn.completed");
		expect(names.indexOf("text.delta")).toBeGreaterThan(0);
		expect(names.indexOf("text.delta")).toBeGreaterThan(
			names.indexOf("thinking.delta"),
		);

		const deltas = frameDatas(frames, "text.delta").map((frame) => frame.delta);
		expect(deltas.join("")).toBe(reply);

		const completed = frameData(frames, "turn.completed");
		expect(completed.userNode.role).toBe("user");
		expect(completed.userNode.raw).toBe("我推开山门。");
		expect(completed.node.role).toBe("assistant");
		expect(completed.node.raw).toBe(reply);
		const finalBlocks = frameDatas(frames, "blocks.replace").at(-1)?.blocks;
		expect(finalBlocks).toEqual(completed.blocks);
		const stateUpdate = completed.blocks.find(
			(item) => item.kind === "block" && item.name === "state_update",
		);
		expect(stateUpdate?.kind === "block" ? stateUpdate.display : null).toEqual({
			kind: "hidden",
		});
		expect(completed.stateDiffs).toHaveLength(1);
		expect(completed.stateDiffs[0]?.path).toEqual(["场景", "地点"]);
		expect(completed.plotNotes.map((note) => note.text)).toEqual([
			"门后有人跟踪",
		]);
		expect(completed.usage.totalTokens).toBe(USAGE.totalTokens);
		expect(completed.trace.llm.stopReason).toBe("stop");
		expect(completed.trace.llm.channel).toBe("fake");
		expect(typeof completed.firstTokenMs).toBe("number");
		expect(logs.join("\n")).not.toContain("山门");
		expect(logs.join("\n")).not.toContain("我推");
	});

	it("同一故事并发第二个回合返回 409", async () => {
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const { running, client } = await startTurnServer(
			[{ text: "第一段", wait: gate.promise }],
			() => started.resolve(),
		);
		const first = postTurn(running.origin, "第一句。");
		await started.promise;
		const stream = new FrameStream(await first);
		await stream.readUntil((frame) => frame.event === "turn.started");

		const second = await postTurn(running.origin, "第二句。");
		expect(second.status).toBe(409);
		const body = (await second.json()) as { error: { code: string } };
		expect(body.error.code).toBe("conflict");

		gate.resolve();
		const frames = await stream.readAll();
		expect(eventNames(frames).at(-1)).toBe("turn.completed");
		expect(client.requests).toHaveLength(1);
	});

	it("回合进行中按间隔发送心跳注释", async () => {
		const gate = Promise.withResolvers<void>();
		const { running } = await startTurnServer([
			{ text: "慢慢来", wait: gate.promise },
		]);
		const stream = new FrameStream(await postTurn(running.origin, "开始。"));
		const frames = await stream.readUntil((frame) => frame.comment === "ping");
		expect(frames.some((frame) => frame.comment === "ping")).toBe(true);
		gate.resolve();
		await stream.readAll();
	});

	it("客户端断开不中止后台生成，后台继续写完并落库", async () => {
		const gate = Promise.withResolvers<void>();
		const { running } = await startTurnServer([
			{
				text: "前半句后半句",
				pauseAfterChars: { count: 3, gate: gate.promise },
			},
		]);
		const controller = new AbortController();
		const response = await postTurn(running.origin, "开始。", {
			signal: controller.signal,
		});
		const stream = new FrameStream(response);
		let seenDeltas = 0;
		const initialFrames = await stream.readUntil((frame) => {
			if (frame.event === "text.delta") seenDeltas += 1;
			return seenDeltas === 3;
		});
		expect(eventNames(initialFrames)).toContain("turn.started");
		expect(
			frameDatas(initialFrames, "text.delta")
				.map((d) => d.delta)
				.join(""),
		).toBe("前半句");

		// 模拟玩家切页、刷新或断网：仅关闭本地 HTTP 连接，不调用 /abort。
		controller.abort();

		const activeRes = await fetch(
			`${running.origin}/api/stories/s1/turns/active`,
		);
		expect(activeRes.status).toBe(200);
		const activeView = (await activeRes.json()) as ActiveTurnStatusView;
		expect(activeView.active).toBe(true);
		expect(activeView.status).toBe("running");
		expect(activeView.runId).toBeTruthy();
		expect(activeView.lastSeq).toBeGreaterThanOrEqual(4);

		gate.resolve();
		await vi.waitFor(() => {
			const head = running.store.getHead("s1");
			expect(head?.role).toBe("assistant");
			expect(head?.raw).toBe("前半句后半句");
		});
		const head = running.store.getHead("s1");
		expect(running.store.getTurnTrace(head?.id ?? "")?.llm.stopReason).toBe(
			"stop",
		);
		const afterRes = await fetch(
			`${running.origin}/api/stories/s1/turns/active`,
		);
		const afterView = (await afterRes.json()) as ActiveTurnStatusView;
		expect(afterView.active).toBe(false);
		expect(afterView.status).toBe("completed");
	});

	it("显式 POST /api/stories/:id/turns/:runId/abort 中止上游并保留部分正文", async () => {
		const started = Promise.withResolvers<void>();
		const { running } = await startTurnServer(
			[{ text: "半句", hangAfterText: true }],
			() => started.resolve(),
		);
		running.store.createStory({ id: "s2", title: "其他故事" });
		const response = await postTurn(running.origin, "开始。");
		const stream = new FrameStream(response);
		let seenDeltas = 0;
		const frames = await stream.readUntil((frame) => {
			if (frame.event === "text.delta") seenDeltas += 1;
			return seenDeltas === 2;
		});
		const turnStarted = frameData(frames, "turn.started");
		expect(turnStarted.runId).toBeNull();
		const streamId = turnStarted.streamId;
		expect(typeof streamId).toBe("string");

		const missing = await fetch(
			`${running.origin}/api/stories/s1/turns/missing-run/abort`,
			{ method: "POST" },
		);
		expect(missing.status).toBe(404);
		const wrongStory = await fetch(
			`${running.origin}/api/stories/s2/turns/${encodeURIComponent(streamId as string)}/abort`,
			{ method: "POST" },
		);
		expect(wrongStory.status).toBe(404);

		const abortRes = await fetch(
			`${running.origin}/api/stories/s1/turns/${encodeURIComponent(streamId as string)}/abort`,
			{ method: "POST" },
		);
		expect(abortRes.status).toBe(200);
		const abortBody = (await abortRes.json()) as TurnAbortResultView;
		expect(abortBody).toEqual({
			storyId: "s1",
			runId: streamId,
			aborted: true,
			status: "aborted",
		});

		const remaining = await stream.readAll();
		expect(eventNames(remaining)).toContain("turn.error");
		expect(frameData(remaining, "turn.error").message).toContain(
			"已经生成的内容已保存",
		);
		const head = running.store.getHead("s1");
		expect(head?.role).toBe("assistant");
		expect(head?.raw).toBe("半句");
		expect(running.store.getTurnTrace(head?.id ?? "")?.llm.stopReason).toBe(
			"aborted",
		);

		// 短窗口内重复中止同一 runId 幂等返回 aborted: false。
		const repeatAbort = await fetch(
			`${running.origin}/api/stories/s1/turns/${encodeURIComponent(streamId as string)}/abort`,
			{ method: "POST" },
		);
		expect(repeatAbort.status).toBe(200);
		expect(await repeatAbort.json()).toEqual({
			storyId: "s1",
			runId: streamId,
			aborted: false,
			status: "aborted",
		});
	});

	it("断线重连 GET /turns/active?from=<seq> 完整续接至落库，完成后短窗口仍可回放且不阻塞新一轮", async () => {
		const gate = Promise.withResolvers<void>();
		const { running } = await startTurnServer([
			{
				thinking: "先构思",
				text: "一二三四五六",
				pauseAfterChars: { count: 2, gate: gate.promise },
			},
			{ text: "下一轮正文" },
		]);
		running.store.createStory({ id: "s2", title: "空闲故事" });

		const badFrom = await fetch(
			`${running.origin}/api/stories/s1/turns/active?from=bad`,
		);
		expect(badFrom.status).toBe(400);
		const idleStream = await fetch(
			`${running.origin}/api/stories/s2/turns/active?from=0`,
		);
		expect(idleStream.status).toBe(404);

		const controller = new AbortController();
		const initialRes = await postTurn(running.origin, "第一轮。", {
			signal: controller.signal,
		});
		const initialStream = new FrameStream(initialRes);
		let seenText = 0;
		const beforeDisconnect = await initialStream.readUntil((frame) => {
			if (frame.event === "text.delta") seenText += 1;
			return seenText === 2;
		});
		const seqs = beforeDisconnect
			.map((f) => f.id)
			.filter((id): id is number => id !== undefined);
		expect(seqs.length).toBeGreaterThanOrEqual(4);
		for (let i = 1; i < seqs.length; i += 1) {
			expect(seqs[i]).toBe((seqs[i - 1] as number) + 1);
		}
		const lastSeq = seqs.at(-1) as number;
		const firstPart = frameDatas(beforeDisconnect, "text.delta")
			.map((d) => d.delta)
			.join("");
		expect(firstPart).toBe("一二");

		// 断开原订阅连接，再并发挂接两个续接订阅（分别从 lastSeq 与 0 开始）。
		controller.abort();
		const resumeFromSeqPromise = fetch(
			`${running.origin}/api/stories/s1/turns/active?from=${lastSeq}`,
		);
		const resumeFromZeroPromise = fetch(
			`${running.origin}/api/stories/s1/turns/active?from=0`,
		);
		const [resumeFromSeqRes, resumeFromZeroRes] = await Promise.all([
			resumeFromSeqPromise,
			resumeFromZeroPromise,
		]);
		expect(resumeFromSeqRes.status).toBe(200);
		expect(resumeFromZeroRes.status).toBe(200);
		const resumeStream = new FrameStream(resumeFromSeqRes);
		const fullReplayStream = new FrameStream(resumeFromZeroRes);

		gate.resolve();
		const [resumedFrames, fullFrames] = await Promise.all([
			resumeStream.readAll(),
			fullReplayStream.readAll(),
		]);

		const resumedSeqs = resumedFrames
			.map((f) => f.id)
			.filter((id): id is number => id !== undefined);
		expect(resumedSeqs[0]).toBe(lastSeq + 1);
		const secondPart = frameDatas(resumedFrames, "text.delta")
			.map((d) => d.delta)
			.join("");
		expect(firstPart + secondPart).toBe("一二三四五六");
		expect(eventNames(resumedFrames).at(-1)).toBe("turn.completed");
		expect(frameData(resumedFrames, "turn.completed").node.raw).toBe(
			"一二三四五六",
		);

		// 多播从 from=0 回放的客户端收到完整思考流与全文。
		expect(
			frameDatas(fullFrames, "thinking.delta")
				.map((d) => d.delta)
				.join(""),
		).toBe("先构思");
		expect(
			frameDatas(fullFrames, "text.delta")
				.map((d) => d.delta)
				.join(""),
		).toBe("一二三四五六");
		expect(eventNames(fullFrames).at(-1)).toBe("turn.completed");

		// 完成后短窗口内重连依然能拉到终态回放（防竞态）。
		const postFinishRes = await fetch(
			`${running.origin}/api/stories/s1/turns/active?from=${lastSeq}`,
		);
		expect(postFinishRes.status).toBe(200);
		const postFinishFrames = await new FrameStream(postFinishRes).readAll();
		expect(eventNames(postFinishFrames).at(-1)).toBe("turn.completed");

		// 短窗口回放不阻塞同一故事立即发起下一轮。
		const nextTurnRes = await postTurn(running.origin, "第二轮。");
		expect(nextTurnRes.status).toBe(200);
		const nextFrames = await new FrameStream(nextTurnRes).readAll();
		expect(frameData(nextFrames, "turn.completed").node.raw).toBe("下一轮正文");
	});

	it("慢思考期间持续保活心跳并上报等待进度，首字到达后记录 firstTokenMs", async () => {
		let nowMs = 1_000_000;
		const gate = Promise.withResolvers<void>();
		const { running } = await startTurnServer(
			[
				{
					thinking: "深度推理中",
					text: "结论在此",
					waitAfterThinking: gate.promise,
				},
			],
			undefined,
			undefined,
			undefined,
			{ now: () => nowMs, heartbeatMs: 15 },
		);

		const response = await postTurn(running.origin, "请仔细推演。");
		const stream = new FrameStream(response);
		await stream.readUntil((frame) => frame.event === "thinking.delta");

		// 推进虚拟时钟超过 15 秒慢思考阈值，触发心跳保活与 turn.progress 提示。
		nowMs += 16_000;
		let sawPing = false;
		let sawSlowProgress = false;
		const waitFrames = await stream.readUntil((frame) => {
			if (frame.comment === "ping") sawPing = true;
			if (frame.event === "turn.progress") sawSlowProgress = true;
			return sawPing && sawSlowProgress;
		});
		expect(sawPing).toBe(true);
		const progress = frameData(waitFrames, "turn.progress");
		expect(progress.phase).toBe("模型思考中");
		expect(progress.detail).toContain("16 秒");

		const statusBeforeFirstToken = (await (
			await fetch(`${running.origin}/api/stories/s1/turns/active`)
		).json()) as ActiveTurnStatusView;
		expect(statusBeforeFirstToken.active).toBe(true);
		expect(statusBeforeFirstToken.firstTokenMs).toBeNull();

		nowMs += 4_000;
		gate.resolve();
		const tailFrames = await stream.readAll();
		const completed = frameData(tailFrames, "turn.completed");
		expect(completed.node.raw).toBe("结论在此");
		expect(completed.firstTokenMs).toBe(20_000);

		const statusAfter = (await (
			await fetch(`${running.origin}/api/stories/s1/turns/active`)
		).json()) as ActiveTurnStatusView;
		expect(statusAfter.active).toBe(false);
		expect(statusAfter.firstTokenMs).toBe(20_000);
	});

	it("服务端关闭时中止回合并保存已生成的正文", async () => {
		const started = Promise.withResolvers<void>();
		const { running, dbPath } = await startTurnServer(
			[{ text: "开头", hangAfterText: true }],
			() => started.resolve(),
		);
		const responsePromise = postTurn(running.origin, "开始。");
		await started.promise;
		const response = await responsePromise;
		const stream = new FrameStream(response);
		await stream.readUntil((frame) => frame.event === "text.delta");
		await running.close();

		const reopened = StoryStore.open(dbPath);
		try {
			const head = reopened.getHead("s1");
			expect(head?.role).toBe("assistant");
			expect(head?.raw).toBe("开头");
			expect(reopened.getTurnTrace(head?.id ?? "")?.llm.stopReason).toBe(
				"aborted",
			);
		} finally {
			reopened.close();
		}
	});

	it("函数调用模式只发一次主调用，读取工具最多两轮", async () => {
		const { running, client } = await startTurnServer([
			{
				text: "我先查记忆。",
				toolCalls: [
					{ id: "call-1", name: "memory_search", arguments: { query: "山门" } },
				],
			},
			{ text: "山门在山顶。" },
		]);
		running.store.appendNode({
			id: "n-greeting",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "山门静立在云雾深处。",
		});
		running.store.updateStorySettings("s1", {
			structuredOutput: "function-call",
		});

		const response = await postTurn(running.origin, "山门在哪里？");
		const frames = await new FrameStream(response).readAll();
		expect(frameDatas(frames, "tool.call")).toEqual([
			{ name: "memory_search", ok: true },
		]);
		expect(client.requests).toHaveLength(2);
		const completed = frameData(frames, "turn.completed");
		expect(completed.trace.tools.rounds).toBe(1);
		expect(completed.node.raw).toBe("山门在山顶。");
	});

	it("回合完成事件先返回，后台任务随后执行", async () => {
		const gate = Promise.withResolvers<void>();
		const ran: string[] = [];
		const registry = createBackgroundJobRegistry({
			// 用不会被「局面更新」合并掉的类型名，只看调度顺序。
			first_probe: {
				enqueue: "settled",
				handler: async ({ job }) => {
					ran.push(`first_probe:${job.nodeId ?? ""}`);
					await gate.promise;
				},
			},
			second_probe: {
				enqueue: "settled",
				handler: async ({ job }) => {
					ran.push(`second_probe:${job.nodeId ?? ""}`);
					await gate.promise;
				},
			},
			third_probe: {
				enqueue: "settled",
				handler: async ({ job }) => {
					ran.push(`third_probe:${job.nodeId ?? ""}`);
					await gate.promise;
				},
			},
		});
		const { running } = await startTurnServer(
			[{ text: "正文" }],
			undefined,
			registry,
			configWithBackground(),
		);
		try {
			const response = await postTurn(running.origin, "开始。");
			const frames = await new FrameStream(response).readAll();
			expect(eventNames(frames).at(-1)).toBe("turn.completed");
			await vi.waitFor(() => expect(ran.length).toBeGreaterThan(0));
			expect(ran[0]).toMatch(/^first_probe:/);
			gate.resolve();
			await vi.waitFor(() =>
				expect(running.store.countBackgroundJobs({ storyId: "s1" }).done).toBe(
					3,
				),
			);
		} finally {
			gate.resolve();
		}
	});

	it("重新生成新建兄弟助手楼层，旧楼层与旧 Trace 保留", async () => {
		const { running } = await startTurnServer([
			{ text: "第一次回复" },
			{ text: "第二次回复" },
		]);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "开始。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");

		const response = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/regenerate`,
			{ method: "POST" },
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/event-stream");
		const frames = await new FrameStream(response).readAll();
		expect(eventNames(frames)[0]).toBe("turn.started");
		expect(eventNames(frames).at(-1)).toBe("turn.completed");
		const regenerated = frameData(frames, "turn.completed");

		expect(regenerated.userNode.id).toBe(first.userNode.id);
		expect(regenerated.node.id).not.toBe(first.node.id);
		expect(regenerated.node.parentId).toBe(first.userNode.id);
		expect(regenerated.node.raw).toBe("第二次回复");
		expect(running.store.getNode(first.node.id)?.raw).toBe("第一次回复");
		expect(running.store.getTurnTrace(first.node.id)?.nodeId).toBe(
			first.node.id,
		);
		expect(running.store.getHead("s1")?.id).toBe(regenerated.node.id);

		const traceResponse = await fetch(
			`${running.origin}/api/nodes/${regenerated.node.id}/trace`,
		);
		expect(traceResponse.status).toBe(200);
		expect(await traceResponse.json()).toEqual(regenerated.trace);

		const notAssistant = await fetch(
			`${running.origin}/api/nodes/${first.userNode.id}/regenerate`,
			{ method: "POST" },
		);
		expect(notAssistant.status).toBe(400);
	});

	it("用户楼层可以重试这一轮，不追加新的用户楼层", async () => {
		const { running } = await startTurnServer([
			{ text: "第一次回复" },
			{ text: "重试回复" },
		]);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "开始。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");

		const response = await fetch(
			`${running.origin}/api/nodes/${first.userNode.id}/retry`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "fast" }),
			},
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/event-stream");
		const frames = await new FrameStream(response).readAll();
		const retried = frameData(frames, "turn.completed");

		expect(retried.userNode.id).toBe(first.userNode.id);
		expect(retried.userNode.raw).toBe(first.userNode.raw);
		expect(retried.node.id).not.toBe(first.node.id);
		expect(retried.node.parentId).toBe(first.userNode.id);
		expect(retried.node.raw).toBe("重试回复");
		expect(running.store.getHead("s1")?.id).toBe(retried.node.id);

		const notUser = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/retry`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			},
		);
		expect(notUser.status).toBe(400);
	});

	it("继续生成（push）允许空正文：前端推送回合不带用户楼层", async () => {
		const { running } = await startTurnServer([{ text: "风停了。" }]);
		running.store.appendNode({
			id: "a0",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});

		// `NextPlayView.tsx:278` 的 handlePush 发的是 `{ text: "", push }`。
		const response = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "", push: "quick", mode: "fast" }),
		});
		expect(response.status).toBe(200);
		const frames = await new FrameStream(response).readAll();
		const completed = frameData(frames, "turn.completed");
		expect(completed.node.role).toBe("assistant");
		expect(completed.userNode.parentId).toBe("a0");
		expect(running.store.getHeadState("s1").headNodeId).toBe(completed.node.id);
	});

	it("推进档位接受三档，非法档位在写楼层前拒绝", async () => {
		const { running } = await startTurnServer([{ text: "风停了。" }]);
		running.store.appendNode({
			id: "a0",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});

		const response = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "我等着。", push: "quick" }),
		});
		expect(response.status).toBe(200);
		const frames = await new FrameStream(response).readAll();
		const completed = frameData(frames, "turn.completed");
		expect(completed.userNode.raw).toBe("我等着。");
		// 每拍不再有程序选择的动作，也就不写导演决策。
		expect(running.store.getDirectorDecision(completed.userNode.id)).toBeNull();

		const before = running.store.listStoryNodes("s1").length;
		const invalid = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "再来。", push: "sprint" }),
		});
		expect(invalid.status).toBe(400);
		const body = (await invalid.json()) as {
			error: { code: string; details?: { path?: string } };
		};
		expect(body.error.code).toBe("bad_request");
		expect(body.error.details?.path).toBe("push");
		expect(running.store.listStoryNodes("s1")).toHaveLength(before);

		// 本轮临时开关：不认识的开关按 400 拒绝，不建楼层；合法的不改故事设置。
		const unknownSwitch = await fetch(
			`${running.origin}/api/stories/s1/turns`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "再来。", features: { bogus: true } }),
			},
		);
		expect(unknownSwitch.status).toBe(400);
		expect(running.store.listStoryNodes("s1")).toHaveLength(before);
		const once = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "再来。", features: { tools: false } }),
		});
		expect(once.status).toBe(200);
		await new FrameStream(once).readAll();
		expect(
			running.store.getStorySettings("s1").featureSwitches.tools,
		).toBeUndefined();
	});

	it("深回合执行工具前发送 turn.progress，同一阶段只发一次", async () => {
		const { running, client } = await startTurnServer([
			{
				text: "",
				toolCalls: [
					{ id: "call-1", name: "state_get", arguments: {} },
					{ id: "call-2", name: "state_get", arguments: {} },
				],
			},
			{ text: "查完了。" },
		]);
		running.store.updateStorySettings("s1", { turnMode: "deep" });
		const response = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "我查一遍。" }),
		});
		expect(response.status).toBe(200);
		const frames = await new FrameStream(response).readAll();
		const progress = frames
			.filter((frame) => frame.event === "turn.progress")
			.map((frame) => frame.data);
		expect(progress).toEqual([{ phase: "读取状态……", detail: "state_get" }]);
		const trace = frameData(frames, "turn.completed").trace;
		expect(trace.tools.calls[0]).toMatchObject({
			name: "state_get",
			permission: "read",
		});
		expect(client.requests).toHaveLength(2);
	});

	it("深回合草稿通过 SSE 投影，提交后发送 turn.committed", async () => {
		const draftText = "山门缓缓打开，他退后一步。";
		const { running, client } = await startTurnServer([
			{
				text: "",
				toolCalls: [
					{
						id: "draft-1",
						name: "draft_write",
						arguments: { text: draftText },
					},
				],
			},
			{
				text: "",
				toolCalls: [{ id: "commit-1", name: "commit_draft", arguments: {} }],
			},
		]);
		const response = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "我推门。", mode: "deep" }),
		});
		expect(response.status).toBe(200);
		const frames = await new FrameStream(response).readAll();
		const names = eventNames(frames);
		const completed = frameData(frames, "turn.completed");
		const committed = frameData(frames, "turn.committed");

		expect(frameData(frames, "draft.replace")).toEqual({
			text: draftText,
			version: 1,
		});
		expect(committed).toMatchObject({
			storyId: "s1",
			nodeId: completed.node.id,
			commit: "tool",
		});
		expect(committed.blocks).toEqual(completed.blocks);
		expect(names.indexOf("draft.replace")).toBeLessThan(
			names.indexOf("turn.committed"),
		);
		expect(names.indexOf("turn.committed")).toBeLessThan(
			names.indexOf("turn.completed"),
		);
		expect(completed.node.raw).toBe(draftText);
		expect(completed.trace.deep).toMatchObject({
			commit: "tool",
			drift: null,
		});
		expect(client.requests).toHaveLength(2);

		const run = running.store.getTurnRunForNode(completed.node.id);
		expect(run?.status).toBe("completed");
		const events = running.store.listTurnRunEvents(run?.runId as string);
		expect(JSON.stringify(events)).not.toContain("山门缓缓打开");
	});

	it("运行中追加要求进入下一次请求，事件与状态码按运行状态返回", async () => {
		const gate = Promise.withResolvers<void>();
		const { running, client } = await startTurnServer([
			{
				text: "",
				toolCalls: [{ id: "call-1", name: "state_get", arguments: {} }],
				wait: gate.promise,
			},
			{ text: "山神收回了手。" },
		]);
		running.store.createStory({ id: "s2", title: "另一个故事" });
		const response = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "我点亮火把。", mode: "deep" }),
		});
		expect(response.status).toBe(200);
		const stream = new FrameStream(response);
		const startedFrames = await stream.readUntil(
			(frame) => frame.event === "turn.started",
		);
		const runId = frameData(startedFrames, "turn.started").runId;
		expect(typeof runId).toBe("string");
		await vi.waitFor(() => expect(client.requests).toHaveLength(1));

		const steer = (storyId: string, id: string, text: unknown) =>
			fetch(`${running.origin}/api/stories/${storyId}/turns/${id}/steering`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text }),
			});

		const first = await steer("s1", runId as string, "不要杀他");
		expect(first.status).toBe(202);
		expect(await first.json()).toEqual({ runId });
		const firstEcho = await stream.readUntil(
			(frame) => frame.event === "turn.steering",
		);
		expect(frameData(firstEcho, "turn.steering")).toEqual({
			runId,
			text: "不要杀他",
		});

		const second = await steer("s1", runId as string, "让他先说完");
		expect(second.status).toBe(202);
		const secondEcho = await stream.readUntil(
			(frame) => frame.event === "turn.steering",
		);
		expect(frameData(secondEcho, "turn.steering")).toEqual({
			runId,
			text: "让他先说完",
		});

		const empty = await steer("s1", runId as string, "   ");
		expect(empty.status).toBe(400);
		const emptyBody = (await empty.json()) as {
			error: { details?: { path?: string } };
		};
		expect(emptyBody.error.details?.path).toBe("text");
		const tooLong = await steer("s1", runId as string, "字".repeat(2_001));
		expect(tooLong.status).toBe(400);
		const unknown = await steer("s1", "missing-run", "继续");
		expect(unknown.status).toBe(404);
		const otherStory = await steer("s2", runId as string, "继续");
		expect(otherStory.status).toBe(404);

		gate.resolve();
		const frames = await stream.readAll();
		const completed = frameData(frames, "turn.completed");
		expect(completed.node.raw).toBe("山神收回了手。");
		expect(running.store.listStoryNodes("s1")).toHaveLength(2);

		const guidance = client.requests[1]?.messages
			.filter((message) => message.role === "user")
			.map((message) => message.content)
			.slice(-2);
		expect(guidance).toEqual([
			"【玩家在运行中追加的指引】\n不要杀他",
			"【玩家在运行中追加的指引】\n让他先说完",
		]);
		const steering = running.store
			.listTurnRunEvents(runId as string)
			.filter((event) => event.kind === "steering");
		expect(steering).toHaveLength(2);
		expect(JSON.stringify(steering)).not.toContain("不要杀他");

		const finished = await steer("s1", runId as string, "结束以后");
		expect(finished.status).toBe(409);
		const finishedBody = (await finished.json()) as {
			error: { code: string };
		};
		expect(finishedBody.error.code).toBe("conflict");
	});

	it("回合请求的 mode 覆盖故事设置，深回合正常生成并记录上限", async () => {
		const { running, client } = await startTurnServer([
			{ text: "深回合的回复。" },
			{ text: "快回合的回复。" },
			{ text: "再看一次的回复。" },
		]);
		running.store.updateStorySettings("s1", { turnMode: "deep" });
		const turn = (payload: Record<string, unknown>) =>
			fetch(`${running.origin}/api/stories/s1/turns`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});

		const before = running.store.listStoryNodes("s1").length;
		const fromSettings = await turn({ text: "我看着他。" });
		expect(fromSettings.status).toBe(200);
		const settingsFrames = await new FrameStream(fromSettings).readAll();
		const settingsTrace = frameData(settingsFrames, "turn.completed").trace;
		expect(settingsTrace.turnMode).toBe("deep");
		expect(settingsTrace.deep).toMatchObject({
			maxToolCalls: 40,
			maxDurationMs: 600_000,
			toolCallCount: 0,
			stopReason: "completed",
		});
		expect(running.store.listStoryNodes("s1")).toHaveLength(before + 2);

		const fast = await turn({ text: "我看着他。", mode: "fast" });
		expect(fast.status).toBe(200);
		const frames = await new FrameStream(fast).readAll();
		expect(frameData(frames, "turn.completed").trace.turnMode).toBe("fast");
		expect(running.store.listStoryNodes("s1")).toHaveLength(before + 4);

		const afterFast = running.store.listStoryNodes("s1").length;
		const deep = await turn({ text: "再看一次。", mode: "deep" });
		expect(deep.status).toBe(200);
		const deepFrames = await new FrameStream(deep).readAll();
		const deepTrace = frameData(deepFrames, "turn.completed").trace;
		expect(deepTrace.turnMode).toBe("deep");
		expect(deepTrace.deep?.stopReason).toBe("completed");
		expect(running.store.listStoryNodes("s1")).toHaveLength(afterFast + 2);
		expect(client.requests).toHaveLength(3);

		const invalid = await turn({ text: "再来。", mode: "slow" });
		expect(invalid.status).toBe(400);
		const invalidError = (await invalid.json()) as {
			error: { code: string; details?: { path?: string } };
		};
		expect(invalidError.error.code).toBe("bad_request");
		expect(invalidError.error.details?.path).toBe("mode");
		expect(running.store.listStoryNodes("s1")).toHaveLength(afterFast + 2);

		const unknownField = await turn({ text: "再来。", mode: "fast", extra: 1 });
		expect(unknownField.status).toBe(400);
		expect(running.store.listStoryNodes("s1")).toHaveLength(afterFast + 2);
		expect(client.requests).toHaveLength(3);
	});

	it("重 roll 的原因进入偏好信号、用户意志与 Trace，非法原因在写楼层前拒绝", async () => {
		const { running } = await startTurnServer([
			{ text: "第一次回复" },
			{ text: "重写后的回复" },
		]);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "开始。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");

		const response = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/regenerate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ reason: "not-progressed" }),
			},
		);
		expect(response.status).toBe(200);
		const frames = await new FrameStream(response).readAll();
		const regenerated = frameData(frames, "turn.completed");
		expect(regenerated.trace.rerollReason).toBe("not-progressed");

		const events = running.store.listPreferenceEvents("s1", { kind: "swipe" });
		expect(events).toHaveLength(1);
		expect(events[0]?.payload).toEqual({
			abandonedNodeId: first.node.id,
			acceptedNodeId: regenerated.node.id,
			reason: "not-progressed",
		});
		const wills = running.store.getStateSnapshot(regenerated.node.id).state as {
			userWill?: Record<string, unknown>;
		};
		expect(Object.keys(wills.userWill ?? {})).toHaveLength(1);

		const before = running.store.listStoryNodes("s1").length;
		const invalid = await fetch(
			`${running.origin}/api/nodes/${regenerated.node.id}/regenerate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ reason: "shorter" }),
			},
		);
		expect(invalid.status).toBe(400);
		const body = (await invalid.json()) as {
			error: { code: string; details?: { path?: string } };
		};
		expect(body.error.code).toBe("bad_request");
		expect(body.error.details?.path).toBe("reason");
		expect(running.store.listStoryNodes("s1")).toHaveLength(before);
	});

	it("就地纠正只改选中段，旧楼层保留并写进用户意志", async () => {
		const { running, client } = await startTurnServer([
			{ text: "门开了。\n\n灯灭了。" },
			{ text: "灯忽然亮了。" },
		]);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "开始。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");
		const before = running.store.getNode(first.node.id)?.raw;

		const response = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/correct`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					quote: "灯灭了。",
					instruction: "这里让灯忽然亮起来",
				}),
			},
		);
		expect(response.status).toBe(201);
		const body = (await response.json()) as NodeCorrectResult;
		expect(body.beforeNodeId).toBe(first.node.id);
		expect(body.node.id).not.toBe(first.node.id);
		expect(body.node.raw).toBe("门开了。\n\n灯忽然亮了。");
		expect(body.replacement).toBe("灯忽然亮了。");
		expect(body.path.headNodeId).toBe(body.node.id);
		expect(body.willId).toMatch(/^will-/);
		expect(running.store.getNode(first.node.id)?.raw).toBe(before);
		expect(client.requests).toHaveLength(2);
		expect(client.requests[1]?.messages.at(-1)?.content).toContain(
			"这里让灯忽然亮起来",
		);
		const ledger = running.store.getStateSnapshot(body.node.id).state as {
			userWill?: Record<string, unknown>;
		};
		expect(Object.keys(ledger.userWill ?? {})).toEqual([body.willId]);

		const beforeCount = running.store.listStoryNodes("s1").length;
		const duplicate = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/correct`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ quote: "了。", instruction: "换个说法" }),
			},
		);
		expect(duplicate.status).toBe(400);
		const duplicateBody = (await duplicate.json()) as {
			error: { code: string; details?: { path?: string } };
		};
		expect(duplicateBody.error.details?.path).toBe("quote");

		const missing = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/correct`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ quote: "窗开了", instruction: "改一下" }),
			},
		);
		expect(missing.status).toBe(400);
		expect(running.store.listStoryNodes("s1")).toHaveLength(beforeCount);
		expect(client.requests).toHaveLength(2);
	});

	it("设置或渠道配置变化后重建运行时", async () => {
		const { running, clientBuilds, setConfig } = await startTurnServer([
			{ text: "一" },
			{ text: "二" },
			{ text: "三" },
			{ text: "四" },
		]);
		await new FrameStream(await postTurn(running.origin, "第一句。")).readAll();
		expect(clientBuilds()).toBe(1);

		await new FrameStream(await postTurn(running.origin, "第二句。")).readAll();
		expect(clientBuilds()).toBe(1);

		setConfig(fakeConfig("changed-model"));
		await new FrameStream(await postTurn(running.origin, "第三句。")).readAll();
		expect(clientBuilds()).toBe(2);

		running.store.updateStorySettings("s1", { budgetTokens: 5_000 });
		await new FrameStream(await postTurn(running.origin, "第四句。")).readAll();
		expect(clientBuilds()).toBe(3);
	});

	it("regenerate 携带过期 CAS 在开流前返回 409 CAS_CONFLICT，不调用模型也不写楼层", async () => {
		const { running, client } = await startTurnServer([
			{ text: "初版回复" },
			{ text: "不应该生成的回复" },
		]);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "开始。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");
		const headState = running.store.getHeadState("s1");
		const beforeCount = running.store.listStoryNodes("s1").length;

		const response = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/regenerate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					expectedHeadId: "stale-head",
					expectedRevision: headState.headRevision,
				}),
			},
		);
		expect(response.status).toBe(409);
		const body = (await response.json()) as {
			error: {
				code: string;
				details?: {
					code?: string;
					actualHeadId?: string | null;
					actualRevision?: number;
				};
			};
		};
		expect(body.error.code).toBe("conflict");
		expect(body.error.details).toMatchObject({
			code: "CAS_CONFLICT",
			actualHeadId: first.node.id,
			actualRevision: headState.headRevision,
		});
		expect(client.requests).toHaveLength(1);
		expect(running.store.listStoryNodes("s1")).toHaveLength(beforeCount);
	});

	it("regenerate 流式生成中途被 setHead 切分支时提交原子拦截，发 turn.error conflict 且不覆盖新分支", async () => {
		const regenGate = Promise.withResolvers<void>();
		let streamCount = 0;
		const secondStarted = Promise.withResolvers<void>();
		const { running } = await startTurnServer(
			[
				{ text: "分支一初版" },
				{ text: "中途失效的重写", wait: regenGate.promise },
			],
			() => {
				streamCount += 1;
				if (streamCount === 2) secondStarted.resolve();
			},
		);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "开始。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");
		const otherBranch = running.store.appendNode({
			id: "other-branch-leaf",
			storyId: "s1",
			parentId: first.userNode.id,
			role: "assistant",
			raw: "分支二已有候选",
			moveHead: false,
		});
		const cas = running.store.getHeadState("s1");
		expect(cas.headNodeId).toBe(first.node.id);
		const beforeCount = running.store.listStoryNodes("s1").length;

		const regenPromise = fetch(
			`${running.origin}/api/nodes/${first.node.id}/regenerate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					expectedHeadId: cas.headNodeId,
					expectedRevision: cas.headRevision,
				}),
			},
		);
		await secondStarted.promise;
		const stream = new FrameStream(await regenPromise);
		await stream.readUntil((frame) => frame.event === "turn.started");

		const switchRes = await fetch(`${running.origin}/api/stories/s1/head`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ nodeId: otherBranch.id }),
		});
		expect(switchRes.status).toBe(200);
		expect(running.store.getHeadState("s1").headNodeId).toBe(otherBranch.id);

		regenGate.resolve();
		const frames = await stream.readAll();
		expect(eventNames(frames)).toContain("turn.error");
		expect(eventNames(frames)).not.toContain("turn.completed");
		const turnError = frameData(frames, "turn.error");
		expect(turnError.code).toBe("conflict");
		expect(turnError.details).toMatchObject({
			code: "CAS_CONFLICT",
			actualHeadId: otherBranch.id,
		});
		expect(running.store.getHeadState("s1").headNodeId).toBe(otherBranch.id);
		expect(running.store.listStoryNodes("s1")).toHaveLength(beforeCount);
	});

	it("turns 流式生成中途被 setHead 切分支时提交原子拦截，深回合运行标 failed 且不覆盖新分支", async () => {
		const turnGate = Promise.withResolvers<void>();
		let streamCount = 0;
		const secondStarted = Promise.withResolvers<void>();
		const { running } = await startTurnServer(
			[
				{ text: "初版回复" },
				{ text: "切走后不该落库的深回合回复", wait: turnGate.promise },
			],
			() => {
				streamCount += 1;
				if (streamCount === 2) secondStarted.resolve();
			},
		);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "开始。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");
		const cas = running.store.getHeadState("s1");

		const turnPromise = fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				text: "玩家新消息",
				mode: "deep",
				expectedHeadId: cas.headNodeId,
				expectedRevision: cas.headRevision,
			}),
		});
		await secondStarted.promise;
		const stream = new FrameStream(await turnPromise);
		const startedFrames = await stream.readUntil(
			(frame) => frame.event === "turn.started",
		);
		const runId = frameData(startedFrames, "turn.started").runId;
		expect(runId).not.toBeNull();
		const countAfterUser = running.store.listStoryNodes("s1").length;

		const switchRes = await fetch(`${running.origin}/api/stories/s1/head`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ nodeId: first.node.id }),
		});
		expect(switchRes.status).toBe(200);

		turnGate.resolve();
		const frames = await stream.readAll();
		expect(eventNames(frames)).toContain("turn.error");
		expect(eventNames(frames)).not.toContain("turn.completed");
		const turnError = frameData(frames, "turn.error");
		expect(turnError.code).toBe("conflict");
		expect(turnError.details).toMatchObject({
			code: "CAS_CONFLICT",
			actualHeadId: first.node.id,
		});
		expect(running.store.getHeadState("s1").headNodeId).toBe(first.node.id);
		expect(running.store.listStoryNodes("s1")).toHaveLength(countAfterUser);
		expect(running.store.getTurnRun(runId as string)?.status).toBe("failed");
	});

	it("整条故事旅程：选开局、推进、改写分支、写入中途失败、重试、关闭重开、继续写、迟到结果不覆盖新版", async () => {
		const { running, dbPath } = await startTurnServer([
			{
				text: '门外的雨声更密了。<state_update>{"path":["场景","地点"],"op":"set","value":"山门"}</state_update>',
			},
			{ text: "这一句会在写入时回滚。" },
			{ text: "重试后的回复" },
		]);
		const store = running.store;
		const readPath = async (origin: string): Promise<StoryPath> => {
			const response = await fetch(`${origin}/api/stories/s1/path`);
			expect(response.status).toBe(200);
			return (await response.json()) as StoryPath;
		};

		// 1. 选开局：公开存储入口写入候选，公开 HTTP 接口选中它。
		const candidates = store.appendOpeningCandidates({
			storyId: "s1",
			raws: ["候选一：门外的雨下了一整夜。", "候选二：门厅的灯还亮着。"],
		});
		// 故事级后台任务在 head 为空时入队：anchorNodeId 与 storyRevision 记为 0，供第 8 步制造迟到结果。
		const lateJob = store.enqueueStoryBackgroundJobs({
			storyId: "s1",
			kinds: ["late_probe"],
		})[0];
		expect(lateJob?.nodeId).toBeNull();
		expect(lateJob?.anchorNodeId).toBeNull();
		expect(lateJob?.storyRevision).toBe(0);

		const picked = candidates[0];
		if (picked === undefined) throw new Error("测试没有写入候选");
		const pickResponse = await fetch(
			`${running.origin}/api/stories/s1/openings/${picked.id}/pick`,
			{ method: "POST" },
		);
		expect(pickResponse.status).toBe(200);
		const pickedView = (await pickResponse.json()) as StoryOpeningPickResult;
		expect(pickedView.node.role).toBe("assistant");
		expect(pickedView.node.parentId).toBeNull();
		expect(pickedView.path.nodes).toHaveLength(1);
		const afterPick = await readPath(running.origin);
		expect(afterPick.headNodeId).toBe(pickedView.node.id);
		expect(afterPick.nodes.map((node) => node.raw)).toEqual([picked.raw]);
		expect(
			store.listOpeningCandidates("s1", { status: "discarded" }).length,
		).toBe(1);

		// 2. 推进：一次真实回合。
		const turnFrames = await new FrameStream(
			await postTurn(running.origin, "我推开门。"),
		).readAll();
		expect(eventNames(turnFrames).at(-1)).toBe("turn.completed");
		const advanced = frameData(turnFrames, "turn.completed");
		expect(advanced.userNode.parentId).toBe(pickedView.node.id);
		expect(advanced.node.parentId).toBe(advanced.userNode.id);
		const afterAdvance = await readPath(running.origin);
		expect(afterAdvance.nodes.map((node) => node.id)).toEqual([
			pickedView.node.id,
			advanced.userNode.id,
			advanced.node.id,
		]);

		// 3. 从历史节点改写分支：新建兄弟助手楼层，原支与玩家锁不变。
		const lockTarget = JSON.stringify(["场景", "地点"]);
		store.savePlayerEdit({
			storyId: "s1",
			nodeId: pickedView.node.id,
			kind: "state",
			target: lockTarget,
			value: "山门",
			locked: true,
			source: "player",
		});
		const swipeResponse = await fetch(
			`${running.origin}/api/nodes/${advanced.node.id}/swipe`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "改写后的第二版正文。" }),
			},
		);
		expect(swipeResponse.status).toBe(201);
		const swiped = (await swipeResponse.json()) as NodeActionResult;
		expect(swiped.node.parentId).toBe(advanced.userNode.id);
		expect(swiped.node.id).not.toBe(advanced.node.id);
		expect(store.getNode(advanced.node.id)?.raw).toBe(advanced.node.raw);
		const afterSwipe = await readPath(running.origin);
		expect(afterSwipe.nodes.map((node) => node.id)).toEqual([
			pickedView.node.id,
			advanced.userNode.id,
			swiped.node.id,
		]);
		expect(
			store.ports.playerEdits.getLockedEditValue(
				"s1",
				"state",
				lockTarget,
				pickedView.node.id,
			),
		).toBe("山门");

		// 4. 写入中途失败：模型已经返回、助手楼层插入之后，head 更新被触发器拦下。
		const nodesBeforeFailure = store
			.listStoryNodes("s1")
			.map((node) => node.id);
		const diffsBeforeFailure = store.getStateDiffsAlongPath(
			swiped.node.id,
		).length;
		const notesBeforeFailure = store.getOpenPlotNotes("s1").length;
		const headBeforeFailure = store.getHeadState("s1");
		store.extensionDb.exec(`
			CREATE TABLE test_fail_gate (id INTEGER PRIMARY KEY);
			INSERT INTO test_fail_gate (id) VALUES (1);
			CREATE TRIGGER test_abort_assistant_head
			BEFORE UPDATE OF head_node_id ON stories
			WHEN EXISTS (SELECT 1 FROM test_fail_gate)
				AND EXISTS (SELECT 1 FROM nodes WHERE id = NEW.head_node_id AND role = 'assistant')
			BEGIN
				SELECT RAISE(ABORT, '写入中途失败');
			END
		`);
		let failFrames: Frame[];
		try {
			failFrames = await new FrameStream(
				await postTurn(running.origin, "这句话会在写入时失败。"),
			).readAll();
		} finally {
			store.extensionDb.exec(`
				DROP TRIGGER test_abort_assistant_head;
				DROP TABLE test_fail_gate
			`);
		}
		expect(eventNames(failFrames)).toContain("turn.error");
		expect(eventNames(failFrames)).not.toContain("turn.completed");
		const failedUserNodeId = frameData(failFrames, "turn.started").userNodeId;
		expect(failedUserNodeId).not.toBeNull();
		const nodesAfterFailure = store.listStoryNodes("s1").map((node) => node.id);
		expect(new Set(nodesAfterFailure).size).toBe(nodesAfterFailure.length);
		expect(nodesAfterFailure.length).toBe(nodesBeforeFailure.length + 1);
		expect(nodesAfterFailure).toContain(failedUserNodeId as string);
		expect(store.getHeadState("s1")).toEqual({
			storyId: "s1",
			headNodeId: failedUserNodeId,
			headRevision: headBeforeFailure.headRevision + 1,
		});
		expect(store.getStateDiffsAlongPath(swiped.node.id).length).toBe(
			diffsBeforeFailure,
		);
		expect(store.getOpenPlotNotes("s1").length).toBe(notesBeforeFailure);
		const afterFailure = await readPath(running.origin);
		expect(afterFailure.nodes.map((node) => node.id)).toEqual([
			pickedView.node.id,
			advanced.userNode.id,
			swiped.node.id,
			failedUserNodeId,
		]);

		// 5. 重试同一写入：不追加用户楼层，只补助手楼层。
		const retryResponse = await fetch(
			`${running.origin}/api/nodes/${failedUserNodeId as string}/retry`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			},
		);
		expect(retryResponse.status).toBe(200);
		const retried = frameData(
			await new FrameStream(retryResponse).readAll(),
			"turn.completed",
		);
		expect(retried.userNode.id).toBe(failedUserNodeId);
		expect(retried.node.parentId).toBe(failedUserNodeId);
		expect(retried.node.raw).toBe("重试后的回复");
		expect(
			store
				.listStoryNodes("s1")
				.filter(
					(node) => node.role === "user" && node.parentId === swiped.node.id,
				)
				.map((node) => node.id),
		).toEqual([failedUserNodeId]);
		const afterRetry = await readPath(running.origin);
		expect(afterRetry.nodes.map((node) => node.id)).toEqual([
			pickedView.node.id,
			advanced.userNode.id,
			swiped.node.id,
			failedUserNodeId,
			retried.node.id,
		]);

		// 6. 关闭并重开：服务入口与存储入口都重开，读到同一 head 与路径。
		const headBeforeClose = store.getHeadState("s1");
		const pathBeforeClose = afterRetry.nodes.map((node) => node.id);
		await running.close();
		const direct = StoryStore.open(dbPath);
		try {
			expect(direct.getHeadState("s1")).toEqual(headBeforeClose);
			expect(direct.getPathToHead("s1").map((node) => node.id)).toEqual(
				pathBeforeClose,
			);
		} finally {
			direct.close();
		}
		const reopened = await startTurnServer(
			[{ text: "继续之后的新回复" }],
			undefined,
			undefined,
			undefined,
			{ dbPath },
		);
		expect(reopened.running.store.getHeadState("s1")).toEqual(headBeforeClose);
		const afterReopen = await readPath(reopened.running.origin);
		expect(afterReopen.nodes.map((node) => node.id)).toEqual(pathBeforeClose);

		// 7. 继续写：只影响当前支，旧支与玩家锁保持原样。
		reopened.running.store.setStoryValue("s1", "late_probe_result", "新版结果");
		const continuedFrames = await new FrameStream(
			await postTurn(reopened.running.origin, "我继续往里走。"),
		).readAll();
		expect(eventNames(continuedFrames).at(-1)).toBe("turn.completed");
		const continued = frameData(continuedFrames, "turn.completed");
		expect(continued.userNode.parentId).toBe(retried.node.id);
		expect(continued.node.parentId).toBe(continued.userNode.id);
		expect(reopened.running.store.getNode(advanced.node.id)?.raw).toBe(
			advanced.node.raw,
		);
		expect(reopened.running.store.getNode(retried.node.id)?.raw).toBe(
			"重试后的回复",
		);
		const afterContinue = await readPath(reopened.running.origin);
		expect(afterContinue.nodes.map((node) => node.id)).toEqual([
			...pathBeforeClose,
			continued.userNode.id,
			continued.node.id,
		]);
		expect(
			reopened.running.store.ports.playerEdits.getLockedEditValue(
				"s1",
				"state",
				lockTarget,
				pickedView.node.id,
			),
		).toBe("山门");

		// 8. 迟到的后台结果不覆盖新版：任务在 head 为空时入队，结果在 head 前进后才执行。
		const lateRegistry = createBackgroundJobRegistry({
			late_probe: {
				enqueue: "story",
				needsRun: () => false,
				handler: ({ store: lateStore, isStale }) => {
					if (isStale?.() === true) return;
					lateStore.setStoryValue("s1", "late_probe_result", "旧版本结果");
				},
			},
		});
		const drained = await drainBackgroundJobs({
			store: reopened.running.store,
			registry: lateRegistry,
			client: reopened.client,
			storyId: "s1",
			kinds: ["late_probe"],
		});
		expect(drained.discarded).toBe(1);
		expect(drained.runs).toHaveLength(1);
		expect(drained.runs[0]?.status).toBe("stale");
		expect(
			reopened.running.store.getBackgroundJob(lateJob?.id ?? 0)?.status,
		).toBe("stale");
		expect(
			reopened.running.store.getStoryValue("s1", "late_probe_result"),
		).toBe("新版结果");
		expect((await readPath(reopened.running.origin)).nodes).toHaveLength(
			pathBeforeClose.length + 2,
		);
	});
});

describe("ActiveTurnHub", () => {
	function createMockSseResponse(): {
		readonly res: ServerResponse;
		readonly chunks: string[];
		readonly isEnded: () => boolean;
	} {
		const emitter = new EventEmitter();
		const chunks: string[] = [];
		let ended = false;
		const res = Object.assign(emitter, {
			destroyed: false,
			setTimeout: () => res,
			writeHead: () => res,
			flushHeaders: () => {},
			write(chunk: string) {
				chunks.push(chunk);
				return true;
			},
			end() {
				ended = true;
				emitter.emit("close");
				return res;
			},
		}) as unknown as ServerResponse;
		Object.defineProperty(res, "writableEnded", {
			configurable: true,
			get: () => ended,
		});
		return { res, chunks, isEnded: () => ended };
	}

	it("环形缓冲溢出时折叠前缀快照，from=0 回放无损且 60 秒后过期清理", async () => {
		let nowMs = 500_000;
		const hub = new ActiveTurnHub({
			maxEvents: 4,
			retentionMs: 60_000,
			now: () => nowMs,
		});
		const session = hub.begin("s1", { mode: "fast", heartbeatMs: 60_000 });
		expect(session).not.toBeNull();
		if (session === null) return;

		session.setUserNodeId("u1");
		session.emit("turn.started", {
			storyId: "s1",
			userNodeId: "u1",
			runId: null,
			streamId: session.streamId,
		});
		session.emit("thinking.delta", { delta: "推理A" });
		for (const ch of ["甲", "乙", "丙", "丁", "戊", "己"]) {
			nowMs += 10;
			session.emit("text.delta", { delta: ch });
		}
		expect(session.firstSeq).toBe(5);
		expect(session.lastSeq).toBe(8);
		session.finish("completed");

		const mock = createMockSseResponse();
		const attached = hub.attachStream("s1", mock.res, { fromSeq: 0 });
		expect(attached).not.toBeNull();
		await attached;
		expect(mock.isEnded()).toBe(true);

		const frames = mock.chunks
			.join("")
			.split("\n\n")
			.filter((raw) => raw.trim().length > 0)
			.map(parseFrame);
		expect(eventNames(frames)).toContain("turn.started");
		expect(
			frameDatas(frames, "thinking.delta")
				.map((d) => d.delta)
				.join(""),
		).toBe("推理A");
		expect(
			frameDatas(frames, "text.delta")
				.map((d) => d.delta)
				.join(""),
		).toBe("甲乙丙丁戊己");

		// 60 秒窗口过期后自动失效，不再返回回放。
		nowMs += 60_001;
		expect(hub.getStatus("s1").status).toBe("idle");
		expect(
			hub.attachStream("s1", createMockSseResponse().res, { fromSeq: 0 }),
		).toBeNull();
		await hub.abortAll();
	});
});

describe("私密信息隔离与历史改写后的记忆失效", () => {
	it("非知情者的回合上下文不含私密事实正文，导出包与日志也不含", async () => {
		const { running, client, logs } = await startTurnServer([
			{ text: "林雪把袖口按得更紧。" },
		]);
		const root = running.store.appendNode({
			id: "p-root",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "雨夜，门厅。林雪与阿宁都在。",
		});
		running.store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: root.id,
				path: ["time", "current"],
				op: "set",
				value: "雨夜",
				source: "model",
			},
			{
				storyId: "s1",
				nodeId: root.id,
				path: ["scene", "current", "place"],
				op: "set",
				value: "门厅",
				source: "model",
			},
			{
				storyId: "s1",
				nodeId: root.id,
				path: ["character", "林雪", "status"],
				op: "set",
				value: "警觉",
				source: "model",
			},
			{
				storyId: "s1",
				nodeId: root.id,
				path: ["character", "阿宁", "status"],
				op: "set",
				value: "困倦",
				source: "model",
			},
		]);
		running.store.saveSceneLog({
			nodeId: root.id,
			storyId: "s1",
			beat: "对峙",
			present: ["林雪", "阿宁"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		const lin = running.store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "林雪",
			source: "manual",
		});
		const aning = running.store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "阿宁",
			source: "manual",
		});
		running.store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s1",
			roleInStory: "main",
			summary: "守夜人",
			secrets: [
				{
					id: "sec-letter",
					fact: "林雪把密信缝进了自己的袖口夹层",
					knownBy: ["林雪"],
					mistakenBeliefs: {},
				},
			],
		});
		running.store.upsertEntityProfile({
			entityId: aning.id,
			storyId: "s1",
			roleInStory: "supporting",
			summary: "寄住的学徒",
		});
		running.store.setHead("s1", root.id);

		const frames = await new FrameStream(
			await postTurn(running.origin, "阿宁追问林雪袖子里藏着什么。"),
		).readAll();
		expect(eventNames(frames)).toContain("turn.completed");

		// 写手上下文里私密事实只能以「仅知情者：林雪」的形式出现，不得成为公开叙述。
		const request = client.requests[0];
		expect(request).toBeDefined();
		const promptText = JSON.stringify(request?.messages ?? []);
		expect(promptText).toContain("林雪");
		expect(promptText).toContain("仅知情者");
		// 秘密正文只出现在「私密事实（仅知情者：林雪）」这一行里，不得作为公开叙述出现。
		const lines = (request?.messages ?? [])
			.flatMap((message) =>
				typeof message.content === "string" ? [message.content] : [],
			)
			.flatMap((content) => content.split("\n"));
		const secretLines = lines.filter((line) => line.includes("密信"));
		expect(secretLines.length).toBeGreaterThan(0);
		for (const line of secretLines) {
			expect(line).toContain("仅知情者：林雪");
		}

		// 导出包不泄露私密事实正文。
		const packRes = await fetch(`${running.origin}/api/stories/s1/export-pack`);
		expect(packRes.status).toBe(200);
		const packBytes = new Uint8Array(await packRes.arrayBuffer());
		const packText = Buffer.from(packBytes).toString("utf8");
		expect(packText).not.toContain("缝进了自己的袖口夹层");

		// 服务端日志不含私密事实正文。
		expect(logs.join("\n")).not.toContain("缝进了自己的袖口夹层");
	});

	it("改写楼层后新回合的上下文不含被改写前的旧楼内容", async () => {
		const { running, client } = await startTurnServer([
			{ text: "第一版：林雪把信藏在书架后面。" },
			{ text: "第二版：林雪把信烧掉了。" },
			{ text: "改写之后的一轮回应。" },
		]);
		const firstFrames = await new FrameStream(
			await postTurn(running.origin, "林雪把信藏起来。"),
		).readAll();
		const first = frameData(firstFrames, "turn.completed");

		// 从第一楼改写出兄弟分支，head 移到新分支。
		const rewrite = await fetch(
			`${running.origin}/api/nodes/${first.node.id}/swipe`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "第二版：林雪把信烧掉了。" }),
			},
		);
		expect(rewrite.status).toBe(201);
		const rewritten = (await rewrite.json()) as NodeActionResult;
		expect(running.store.getHeadState("s1").headNodeId).toBe(rewritten.node.id);

		client.requests.length = 0;
		const nextFrames = await new FrameStream(
			await postTurn(running.origin, "接着往下写。"),
		).readAll();
		expect(eventNames(nextFrames)).toContain("turn.completed");

		const request = client.requests[0];
		expect(request).toBeDefined();
		const promptText = JSON.stringify(request?.messages ?? []);
		// 新回合引用的是改写后的分支，不含被改写掉的那一版正文。
		expect(promptText).toContain("林雪把信烧掉了");
		expect(promptText).not.toContain("林雪把信藏在书架后面");
	});
});
