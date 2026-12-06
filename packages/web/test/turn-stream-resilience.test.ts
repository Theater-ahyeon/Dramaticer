import type {
	ActiveTurnStatusView,
	SseEvent,
	TurnAbortResultView,
	TurnCompletedPayload,
} from "@dramaticer/protocol";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import {
	type PlayTurnStreamApi,
	type PlayTurnStreaming,
	createPlayTurnStreamController,
	isRecoverableStreamDisconnect,
	notifyBackgroundTurnCompleted,
	stripNotificationPreview,
} from "../src/v4/usePlayTurnStream";

function makeCompletedPayload(
	storyId: string,
	raw: string,
	firstTokenMs: number | null = 320,
): TurnCompletedPayload {
	return {
		storyId,
		userNode: {
			id: "u1",
			storyId,
			parentId: null,
			role: "user",
			raw: "开始。",
			createdAt: "2026-12-06T00:00:00.000Z",
		},
		node: {
			id: "a1",
			storyId,
			parentId: "u1",
			role: "assistant",
			raw,
			createdAt: "2026-12-06T00:00:01.000Z",
		},
		blocks: [{ kind: "text", text: raw }],
		stateDiffs: [],
		plotNotes: [],
		usage: {
			promptTokens: 10,
			completionTokens: 5,
			totalTokens: 15,
			reasoningTokens: 0,
			cachedTokens: 0,
		},
		trace: {} as TurnCompletedPayload["trace"],
		firstTokenMs,
	};
}

function makeIdleStatus(storyId: string): ActiveTurnStatusView {
	return {
		storyId,
		active: false,
		status: "idle",
		runId: null,
		deepRunId: null,
		userNodeId: null,
		mode: null,
		lastSeq: 0,
		firstSeq: 0,
		startedAt: null,
		firstTokenMs: null,
		finishedAt: null,
	};
}

function makeFakeApi(
	overrides: Partial<PlayTurnStreamApi> = {},
): PlayTurnStreamApi {
	return {
		async *streamTurn() {
			// default empty
		},
		async *streamRegenerate() {
			// default empty
		},
		async *streamRetry() {
			// default empty
		},
		getActiveTurn: async (storyId) => makeIdleStatus(storyId),
		async *streamActiveTurn() {
			// default empty
		},
		abortTurn: async (storyId, runId): Promise<TurnAbortResultView> => ({
			storyId,
			runId,
			aborted: true,
			status: "aborted",
		}),
		steerTurn: async () => {},
		...overrides,
	};
}

function makeInitialStreaming(
	startedAt: number,
	overrides: Partial<PlayTurnStreaming> = {},
): PlayTurnStreaming {
	return {
		mode: "fast",
		said: "开始。",
		rawSaid: "开始。",
		pushLabel: null,
		text: "",
		thinking: "",
		startedAt,
		firstTokenMs: null,
		streamId: null,
		blocks: null,
		stages: [],
		checks: [],
		error: null,
		runId: null,
		...overrides,
	};
}

describe("usePlayTurnStream R3 断线续接、显式中止与 R12-下首字计时", () => {
	it("切页/卸载仅断开本地 SSE 读流，绝不调用服务端 abortTurn", async () => {
		const abortTurnCalls: [string, string][] = [];
		let capturedSignal: AbortSignal | undefined;
		const gate = Promise.withResolvers<void>();
		const fakeApi = makeFakeApi({
			abortTurn: async (storyId, runId) => {
				abortTurnCalls.push([storyId, runId]);
				return { storyId, runId, aborted: true, status: "aborted" };
			},
			async *streamTurn(_storyId, _req, signal) {
				capturedSignal = signal;
				yield {
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-abc",
					},
				};
				yield { event: "text.delta", data: { delta: "前半段" } };
				await new Promise<void>((resolve, reject) => {
					signal?.addEventListener(
						"abort",
						() => reject(new DOMException("aborted", "AbortError")),
						{ once: true },
					);
					void gate.promise.then(resolve);
				});
			},
		});

		const abortRef: { current: AbortController | null } = { current: null };
		const toasts: string[] = [];
		let latestStreaming: PlayTurnStreaming | null = null;
		const controller = createPlayTurnStreamController({
			abortRef,
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => 1_000,
			onStreamingChange: (next) => {
				latestStreaming = next;
			},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onToast: (msg) => toasts.push(msg),
		});

		const running = controller.startStream({
			storyId: "s1",
			initial: makeInitialStreaming(1_000),
			open: (signal) => fakeApi.streamTurn("s1", { text: "开始。" }, signal),
		});

		await vi.waitFor(() => {
			expect(latestStreaming?.text).toBe("前半段");
		});
		expect(controller.activeStreamId).toBe("turn-abc");

		// 切页/卸载：本地读流 signal 被中止，但不发任何 /abort 请求、不弹「已停止生成」。
		controller.unmount();
		expect(capturedSignal?.aborted).toBe(true);
		expect(abortTurnCalls).toEqual([]);
		expect(toasts).toEqual([]);
		expect(await running).toBe(false);
	});

	it("点击停下或按 Esc（触发 abortRef.current.abort）调用显式 abortTurn(storyId, runId)", async () => {
		const abortTurnCalls: [string, string][] = [];
		const fakeApi = makeFakeApi({
			abortTurn: async (storyId, runId) => {
				abortTurnCalls.push([storyId, runId]);
				return { storyId, runId, aborted: true, status: "aborted" };
			},
			async *streamTurn(_storyId, _req, signal) {
				yield {
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-stop-me",
					},
				};
				yield { event: "text.delta", data: { delta: "半句" } };
				await new Promise<void>((_, reject) => {
					signal?.addEventListener(
						"abort",
						() => reject(new DOMException("aborted", "AbortError")),
						{ once: true },
					);
				});
			},
		});

		const abortRef: { current: AbortController | null } = { current: null };
		const toasts: string[] = [];
		let refreshes = 0;
		let latestStreaming: PlayTurnStreaming | null = null;
		const controller = createPlayTurnStreamController({
			abortRef,
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => 2_000,
			onStreamingChange: (next) => {
				latestStreaming = next;
			},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {
				refreshes += 1;
			},
			onSettledRefresh: () => {},
			onToast: (msg) => toasts.push(msg),
		});

		const running = controller.startStream({
			storyId: "s1",
			initial: makeInitialStreaming(2_000),
			open: (signal) => fakeApi.streamTurn("s1", { text: "开始。" }, signal),
		});

		await vi.waitFor(() => {
			expect(latestStreaming?.text).toBe("半句");
		});
		// PlayComposer 点击「停下」或按 Esc 时直接调用 abortRef.current.abort()
		abortRef.current?.abort();
		expect(await running).toBe(false);
		expect(abortTurnCalls).toEqual([["s1", "turn-stop-me"]]);
		expect(latestStreaming).toBeNull();
		expect(toasts).toContain("已停止生成");
		expect(refreshes).toBe(1);
	});

	it("进入故事页时自动检查 getActiveTurn 并从 from=0 无缝续播思考流、正文与 firstTokenMs", async () => {
		let nowMs = 10_000;
		const resumedFromCalls: [string, number | undefined][] = [];
		const completedPayloads: TurnCompletedPayload[] = [];
		const bgNotices: [string, string][] = [];
		const snapshots: PlayTurnStreaming[] = [];
		const fakeApi = makeFakeApi({
			getActiveTurn: async (storyId) => ({
				storyId,
				active: true,
				status: "running",
				runId: "turn-bg-1",
				deepRunId: null,
				userNodeId: "u1",
				mode: "fast",
				lastSeq: 3,
				firstSeq: 1,
				startedAt: 9_000,
				firstTokenMs: null,
				finishedAt: null,
			}),
			async *streamActiveTurn(storyId, fromSeq) {
				resumedFromCalls.push([storyId, fromSeq]);
				yield {
					event: "turn.started",
					data: {
						storyId,
						userNodeId: "u1",
						runId: null,
						streamId: "turn-bg-1",
					},
				};
				yield { event: "thinking.delta", data: { delta: "先思考" } };
				yield {
					event: "turn.progress",
					data: { phase: "模型思考中", detail: "模型思考中（已等待 15 秒）" },
				};
				nowMs = 10_450;
				yield { event: "text.delta", data: { delta: "风起了。" } };
				yield {
					event: "turn.completed",
					data: makeCompletedPayload(storyId, "风起了。", 1_450),
				};
			},
		});

		const abortRef: { current: AbortController | null } = { current: null };
		let latestFirstTokenMs: number | null = null;
		const controller = createPlayTurnStreamController({
			abortRef,
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => nowMs,
			onStreamingChange: (next) => {
				if (next !== null) snapshots.push(next);
			},
			onFirstTokenMsChange: (ms) => {
				latestFirstTokenMs = ms;
			},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onTurnCompleted: (payload) => completedPayloads.push(payload),
			onToast: () => {},
			onBackgroundNotify: (storyId, rawText) =>
				bgNotices.push([storyId, rawText]),
		});

		const ok = await controller.probeAndResume("s1");
		expect(ok).toBe(true);
		expect(resumedFromCalls).toEqual([["s1", 0]]);
		expect(snapshots.some((s) => s.thinking === "先思考")).toBe(true);
		expect(
			snapshots.some((s) => s.checks.includes("模型思考中（已等待 15 秒）")),
		).toBe(true);
		// 快回合保持 runId === null，避免误显深回合「追加」按钮；streamId 保留供显式中止。
		expect(
			snapshots.some(
				(s) =>
					s.text === "风起了。" &&
					s.runId === null &&
					s.streamId === "turn-bg-1" &&
					s.firstTokenMs === 1_450,
			),
		).toBe(true);
		expect(latestFirstTokenMs).toBe(1_450);
		expect(completedPayloads).toHaveLength(1);
		expect(bgNotices).toEqual([["s1", "风起了。"]]);
		controller.unmount();
	});

	it("流式期间遇到可恢复网络中断时按 ?from=<lastSeq> 自动续接完成，不报错误卡片", async () => {
		const resumedFrom: number[] = [];
		const seenText: string[] = [];
		const fakeApi = makeFakeApi({
			getActiveTurn: async (storyId) => ({
				storyId,
				active: true,
				status: "running",
				runId: "turn-drop-1",
				deepRunId: null,
				userNodeId: "u1",
				mode: "fast",
				lastSeq: 4,
				firstSeq: 1,
				startedAt: 1_000,
				firstTokenMs: 100,
				finishedAt: null,
			}),
			async *streamTurn() {
				yield {
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-drop-1",
					},
				};
				yield { event: "text.delta", data: { delta: "前半" } };
				throw new ApiError(0, { code: "internal", message: "无法连接服务端" });
			},
			async *streamActiveTurn(_storyId, fromSeq) {
				resumedFrom.push(fromSeq ?? -1);
				yield { event: "text.delta", data: { delta: "后半" } };
				yield {
					event: "turn.completed",
					data: makeCompletedPayload("s1", "前半后半", 100),
				};
			},
		});

		const abortRef: { current: AbortController | null } = { current: null };
		let sawError = false;
		const controller = createPlayTurnStreamController({
			abortRef,
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => 1_100,
			onStreamingChange: (next) => {
				if (next !== null) {
					seenText.push(next.text);
					if (next.error !== null) sawError = true;
				}
			},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onToast: () => {},
			onBackgroundNotify: () => {},
		});

		const ok = await controller.startStream({
			storyId: "s1",
			initial: makeInitialStreaming(1_000),
			open: (signal) => fakeApi.streamTurn("s1", { text: "继续" }, signal),
		});
		expect(ok).toBe(true);
		expect(sawError).toBe(false);
		expect(resumedFrom).toEqual([2]);
		expect(seenText.at(-1)).toBe("前半后半");
		controller.unmount();
	});

	it("深回合续接保留 deepRunId 以支持追加指引与显式中止，环形缓冲溢出时自动重置从 0 无重放重复", async () => {
		const abortCalls: [string, string][] = [];
		const resumedFrom: number[] = [];
		const deepSnapshots: PlayTurnStreaming[] = [];
		const deepGate = Promise.withResolvers<void>();
		const deepApi = makeFakeApi({
			getActiveTurn: async (storyId) => ({
				storyId,
				active: true,
				status: "running",
				runId: "deep-run-42",
				deepRunId: "deep-run-42",
				userNodeId: "u1",
				mode: "deep",
				lastSeq: 5,
				firstSeq: 1,
				startedAt: 5_000,
				firstTokenMs: 250,
				finishedAt: null,
			}),
			abortTurn: async (storyId, runId) => {
				abortCalls.push([storyId, runId]);
				return { storyId, runId, aborted: true, status: "aborted" };
			},
			async *streamActiveTurn(_storyId, fromSeq, signal) {
				resumedFrom.push(fromSeq ?? -1);
				yield {
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: "deep-run-42",
						streamId: "turn-stream-42",
					},
				};
				yield { event: "text.delta", data: { delta: "深回合稿" } };
				await new Promise<void>((resolve, reject) => {
					signal?.addEventListener(
						"abort",
						() => reject(new DOMException("aborted", "AbortError")),
						{ once: true },
					);
					void deepGate.promise.then(resolve);
				});
			},
		});

		const abortRef: { current: AbortController | null } = { current: null };
		const controller = createPlayTurnStreamController({
			abortRef,
			getMode: () => "deep",
			getApi: () => deepApi,
			now: () => 5_400,
			onStreamingChange: (next) => {
				if (next !== null) deepSnapshots.push(next);
			},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onToast: () => {},
		});

		const resumePromise = controller.probeAndResume("s1");
		await vi.waitFor(() => {
			expect(deepSnapshots.some((s) => s.text === "深回合稿")).toBe(true);
		});
		expect(deepSnapshots.at(-1)?.runId).toBe("deep-run-42");
		abortRef.current?.abort();
		expect(await resumePromise).toBe(false);
		expect(abortCalls).toEqual([["s1", "turn-stream-42"]]);
		controller.unmount();

		// 环形缓冲溢出场景：断连前只读到 seq=2，但服务端 firstSeq 已推进到 10，自动清空旧累加并从 from=0 无损回放。
		const overflowFrom: number[] = [];
		let finalText = "";
		const overflowApi = makeFakeApi({
			getActiveTurn: async (storyId) => ({
				storyId,
				active: true,
				status: "running",
				runId: "turn-ovf-1",
				deepRunId: null,
				userNodeId: "u1",
				mode: "fast",
				lastSeq: 12,
				firstSeq: 10,
				startedAt: 1_000,
				firstTokenMs: 50,
				finishedAt: null,
			}),
			async *streamTurn() {
				yield {
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-ovf-1",
					},
				};
				yield { event: "text.delta", data: { delta: "旧前缀" } };
				throw new TypeError("network error");
			},
			async *streamActiveTurn(_storyId, fromSeq) {
				overflowFrom.push(fromSeq ?? -1);
				yield { event: "text.delta", data: { delta: "旧前缀+新中段" } };
				yield { event: "text.delta", data: { delta: "+结尾" } };
				yield {
					event: "turn.completed",
					data: makeCompletedPayload("s1", "旧前缀+新中段+结尾", 50),
				};
			},
		});
		const ovfController = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => overflowApi,
			now: () => 1_050,
			onStreamingChange: (next) => {
				if (next !== null) finalText = next.text;
			},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onToast: () => {},
			onBackgroundNotify: () => {},
		});
		const ovfOk = await ovfController.startStream({
			storyId: "s1",
			initial: makeInitialStreaming(1_000),
			open: (signal) => overflowApi.streamTurn("s1", { text: "继续" }, signal),
		});
		expect(ovfOk).toBe(true);
		expect(overflowFrom).toEqual([0]);
		expect(finalText).toBe("旧前缀+新中段+结尾");
		ovfController.unmount();
	});

	it("后台通知仅在页面隐藏且已授权时发送，不主动索取权限且自动清理标签摘要", () => {
		expect(
			stripNotificationPreview(
				'<thinking>内部</thinking>山门缓缓打开。<state_update>{"k":1}</state_update>',
			),
		).toBe("山门缓缓打开。");
		expect(stripNotificationPreview("<state_update>{}</state_update>")).toBe(
			"新回复已生成，可返回查看",
		);
		expect(
			isRecoverableStreamDisconnect(
				new ApiError(0, { code: "internal", message: "无法连接服务端" }),
			),
		).toBe(true);
		expect(
			isRecoverableStreamDisconnect(
				new ApiError(0, { code: "upstream_error", message: "额度不足" }),
			),
		).toBe(false);

		const created: {
			title: string;
			options?: NotificationOptions;
			closed: boolean;
			onclick: (() => void) | null;
		}[] = [];
		class FakeNotification {
			static permission: NotificationPermission = "granted";
			static requestPermission = vi.fn();
			onclick: (() => void) | null = null;
			readonly record: (typeof created)[number];
			constructor(title: string, options?: NotificationOptions) {
				this.record = { title, options, closed: false, onclick: null };
				created.push(this.record);
			}
			close() {
				this.record.closed = true;
			}
		}

		// 页面可见时不打扰
		expect(
			notifyBackgroundTurnCompleted("s1", "正文", {
				hidden: false,
				notificationCtor: FakeNotification as unknown as typeof Notification,
			}),
		).toBe(false);
		expect(created).toHaveLength(0);

		// 未授权时不弹窗也不调用 requestPermission
		FakeNotification.permission = "default";
		expect(
			notifyBackgroundTurnCompleted("s1", "正文", {
				hidden: true,
				notificationCtor: FakeNotification as unknown as typeof Notification,
			}),
		).toBe(false);
		expect(FakeNotification.requestPermission).not.toHaveBeenCalled();

		// 隐藏且已授权时发送简洁通知
		FakeNotification.permission = "granted";
		let focused = false;
		const sent = notifyBackgroundTurnCompleted("s1", "雨停了，灯塔亮起。", {
			hidden: true,
			notificationCtor: FakeNotification as unknown as typeof Notification,
			focusWindow: () => {
				focused = true;
			},
		});
		expect(sent).toBe(true);
		expect(created).toHaveLength(1);
		expect(created[0]?.title).toBe("回复已生成");
		expect(created[0]?.options?.body).toBe("雨停了，灯塔亮起。");
		expect(created[0]?.options?.tag).toBe("dramaticer-turn-s1");
		expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
		expect(focused).toBe(false);
	});
});
