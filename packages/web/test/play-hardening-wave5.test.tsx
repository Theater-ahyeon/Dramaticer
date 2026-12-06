import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	ActiveTurnStatusView,
	StoryPath,
	TurnCompletedPayload,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type StoryPathOptions } from "../src/api";
import { HttpTransport } from "../src/api/http";
import {
	type NamedSseEvent,
	parseNamedSseStream,
	parseSseStream,
} from "../src/api/sse";
import {
	COARSE_POINTER_BELOW_GAP,
	FINE_POINTER_GAP,
	SelectionRewritePopover,
	resolveSelectionPopoverTop,
} from "../src/v4/SelectionRewritePopover";
import {
	PATH_MAX_LIMIT,
	type PlayPathState,
	clampPathPageLimit,
	createAutoScrollTracker,
	createPlayPathPaginator,
	mergeLatestPathPage,
	prependOlderPathPage,
} from "../src/v4/play-path-paging";
import {
	exportBackupFile,
	exportStoryFile,
	exportStoryPackFile,
	exportStoryWikiZipFile,
	tryNativeDownloadUrl,
} from "../src/v4/story-export";
import {
	type PlayTurnStreamApi,
	type PlayTurnStreaming,
	createPlayTurnStreamController,
} from "../src/v4/usePlayTurnStream";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function makeNode(
	storyId: string,
	index: number,
	parentId: string | null = index > 1 ? `${storyId}-n${index - 1}` : null,
): StoryPath["nodes"][number] {
	return {
		id: `${storyId}-n${index}`,
		storyId,
		parentId,
		role: index % 2 === 1 ? "user" : "assistant",
		raw: `楼层 ${index} 正文`,
		createdAt: `2026-12-06T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
		images: [],
	};
}

function makePath(
	storyId: string,
	nodes: readonly StoryPath["nodes"][number][],
	hasMore: boolean,
	headNodeId: string | null = nodes.at(-1)?.id ?? null,
	headRevision = 1,
): StoryPath {
	return {
		storyId,
		headNodeId,
		headRevision,
		nodes,
		hasMore,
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

function makeCompletedPayload(
	storyId: string,
	raw: string,
	firstTokenMs: number | null = 180,
): TurnCompletedPayload {
	return {
		storyId,
		userNode: {
			id: "u1",
			storyId,
			parentId: null,
			role: "user",
			raw: "推进",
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

function makeInitialStreaming(
	overrides: Partial<PlayTurnStreaming> = {},
): PlayTurnStreaming {
	return {
		mode: "fast",
		said: "继续",
		rawSaid: "继续",
		pushLabel: null,
		text: "",
		thinking: "",
		startedAt: 1_000,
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

function makeFakeTurnApi(
	overrides: Partial<PlayTurnStreamApi> = {},
): PlayTurnStreamApi {
	return {
		async *streamTurn() {},
		async *streamRegenerate() {},
		async *streamRetry() {},
		getActiveTurn: async (storyId) => makeIdleStatus(storyId),
		async *streamActiveTurn() {},
		abortTurn: async (storyId, runId) => ({
			storyId,
			runId,
			aborted: true,
			status: "aborted",
		}),
		steerTurn: async () => {},
		...overrides,
	};
}

describe("Wave 5B-1：长对话 >200 楼 before 游标分页与切故事完整复位", () => {
	it("支持 650 楼全量 before 游标向前翻页，单次 limit 永不超过 PATH_MAX_LIMIT 且按 nodeId 去重", async () => {
		const total = 650;
		const allNodes = Array.from({ length: total }, (_, idx) =>
			makeNode("s-long", idx + 1),
		);
		const calls: { storyId: string; options: StoryPathOptions }[] = [];

		const states: PlayPathState[] = [];
		const paginator = createPlayPathPaginator({
			getPath: async (storyId, options) => {
				calls.push({ storyId, options });
				const limit = options.limit ?? 60;
				if (limit < 1 || limit > PATH_MAX_LIMIT) {
					throw new ApiError(400, {
						code: "bad_request",
						message: "limit 必须在 1 到 200 之间",
					});
				}
				const end =
					options.before === undefined
						? allNodes.length
						: allNodes.findIndex((n) => n.id === options.before);
				if (end < 0) {
					throw new ApiError(404, {
						code: "not_found",
						message: "before 不在路径上",
					});
				}
				const start = Math.max(0, end - limit);
				return makePath(
					storyId,
					allNodes.slice(start, end),
					start > 0,
					allNodes.at(-1)?.id ?? null,
				);
			},
			formatError: (err) => (err instanceof Error ? err.message : String(err)),
			onStateChange: (next) => states.push(next),
		});

		await paginator.resetForStory("s-long");
		expect(paginator.state.data?.nodes).toHaveLength(60);
		expect(paginator.state.data?.nodes[0]?.id).toBe("s-long-n591");
		expect(paginator.state.data?.hasMore).toBe(true);

		// 并发双击 loadOlder 仅发出一次请求
		const [firstLoad, concurrentLoad] = await Promise.all([
			paginator.loadOlder(),
			paginator.loadOlder(),
		]);
		expect(firstLoad).toBe(true);
		expect(concurrentLoad).toBe(true);
		expect(calls).toHaveLength(2);
		expect(calls[1]?.options).toEqual({ limit: 60, before: "s-long-n591" });
		expect(paginator.state.data?.nodes).toHaveLength(120);
		expect(paginator.state.data?.nodes[0]?.id).toBe("s-long-n531");

		// 模拟跳楼深分页（请求 400 会被钳制在 PATH_MAX_LIMIT = 200）并一直拉到第 1 楼
		expect(clampPathPageLimit(400)).toBe(PATH_MAX_LIMIT);
		while (paginator.state.data?.hasMore) {
			await paginator.loadOlder({ limit: 400 });
		}

		expect(paginator.state.data?.nodes).toHaveLength(total);
		expect(paginator.state.data?.nodes[0]?.id).toBe("s-long-n1");
		expect(paginator.state.data?.nodes.at(-1)?.id).toBe("s-long-n650");
		expect(paginator.state.data?.hasMore).toBe(false);
		for (const call of calls) {
			expect(call.options.limit ?? 60).toBeLessThanOrEqual(PATH_MAX_LIMIT);
		}
		// 节点 id 严格唯一，无重复
		const uniqueIds = new Set(
			paginator.state.data?.nodes.map((node) => node.id),
		);
		expect(uniqueIds.size).toBe(total);
		expect(states.length).toBeGreaterThan(2);
	});

	it("新回合落库刷新时与已拉取的更早楼层无间隙拼接，切故事立即清空旧缓存并丢弃过期响应", async () => {
		const storyANodes = Array.from({ length: 120 }, (_, i) =>
			makeNode("sA", i + 1),
		);
		const storyBNodes = Array.from({ length: 10 }, (_, i) =>
			makeNode("sB", i + 1),
		);

		// 合并校验：新加 2 楼滚出旧最新页窗口时，自动保留前缀不丢楼且保留 hasMore=false
		const loadedAll = makePath("sA", storyANodes, false);
		const withTwoMore = [
			...storyANodes,
			makeNode("sA", 121),
			makeNode("sA", 122),
		];
		const latestAfterTurn = makePath("sA", withTwoMore.slice(-60), true);
		const merged = mergeLatestPathPage(loadedAll, latestAfterTurn);
		expect(merged.nodes).toHaveLength(122);
		expect(merged.nodes[0]?.id).toBe("sA-n1");
		expect(merged.nodes.at(-1)?.id).toBe("sA-n122");
		expect(merged.hasMore).toBe(false);

		// 重叠节点去重前插
		const deduped = prependOlderPathPage(
			makePath("sA", storyANodes.slice(60, 120), true),
			makePath("sA", storyANodes.slice(0, 65), false),
			"sA-n61",
		);
		expect(deduped.nodes).toHaveLength(120);
		expect(deduped.hasMore).toBe(false);

		// 切故事时丢弃旧故事在途的 loadOlder 响应
		const staleOlderGate = Promise.withResolvers<StoryPath>();
		const paginator = createPlayPathPaginator({
			getPath: async (storyId, options) => {
				if (storyId === "sA" && options.before !== undefined) {
					return staleOlderGate.promise;
				}
				if (storyId === "sA") {
					return makePath("sA", storyANodes.slice(60, 120), true);
				}
				return makePath("sB", storyBNodes, false);
			},
			formatError: (err) => String(err),
			onStateChange: () => {},
		});

		await paginator.resetForStory("sA");
		const inFlightOlder = paginator.loadOlder();
		await paginator.resetForStory("sB");
		staleOlderGate.resolve(makePath("sA", storyANodes.slice(0, 60), false));
		expect(await inFlightOlder).toBe(false);

		expect(paginator.state.storyId).toBe("sB");
		expect(paginator.state.data?.nodes).toHaveLength(10);
		expect(paginator.state.data?.nodes[0]?.id).toBe("sB-n1");
		expect(paginator.state.data?.hasMore).toBe(false);
	});
});

describe("Wave 5B-2：SSE id: 透传与长回合折帧重连幂等防重拼", () => {
	it("parseNamedSseStream 透传数字 id 且不跨帧污染", async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						'id: 2500\nevent: text.delta\ndata: {"delta":"折帧"}\n\n' +
							'id: 2501\nevent: text.delta\ndata: {"delta":"增量"}\n\n' +
							'id: 0\nevent: turn.progress\ndata: {"phase":"a","detail":"b"}\n\n' +
							'id: bad\nevent: text.delta\ndata: {"delta":"无序号"}\n\n',
					),
				);
				controller.close();
			},
		});
		const out: NamedSseEvent[] = [];
		for await (const ev of parseNamedSseStream(
			stream,
			new Set(["text.delta", "turn.progress"]),
		)) {
			out.push(ev);
		}
		expect(out).toEqual([
			{ event: "text.delta", data: { delta: "折帧" }, id: 2500 },
			{ event: "text.delta", data: { delta: "增量" }, id: 2501 },
			{
				event: "turn.progress",
				data: { phase: "a", detail: "b" },
				id: 0,
			},
			{ event: "text.delta", data: { delta: "无序号" } },
		]);

		// parseSseStream 同样保留 id
		const stream2 = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						'id: 42\nevent: thinking.delta\ndata: {"delta":"思"}\n\n',
					),
				);
				controller.close();
			},
		});
		const typed = [];
		for await (const ev of parseSseStream(stream2)) typed.push(ev);
		expect(typed[0]?.id).toBe(42);
	});

	it("长回合折帧后连续断连按真实 event.id 续接，绝不重复拼接正文或循环清屏", async () => {
		const resumeFroms: number[] = [];
		const textSnapshots: string[] = [];
		const thinkingSnapshots: string[] = [];
		let resumeAttempt = 0;

		const fakeApi = makeFakeTurnApi({
			getActiveTurn: async (storyId) => {
				if (resumeAttempt === 0) {
					// 首次断连：服务端已折叠 1..2500，缓存从 2501 开始
					return {
						storyId,
						active: true,
						status: "running",
						runId: "turn-long-1",
						deepRunId: null,
						userNodeId: "u1",
						mode: "fast",
						lastSeq: 2505,
						firstSeq: 2501,
						startedAt: 1_000,
						firstTokenMs: 120,
						finishedAt: null,
					};
				}
				// 第二次断连：此时客户端真实 lastSeq 应已同步到 2502（>= firstSeq - 1 = 2500），不应触发清屏！
				return {
					storyId,
					active: true,
					status: "running",
					runId: "turn-long-1",
					deepRunId: null,
					userNodeId: "u1",
					mode: "fast",
					lastSeq: 2505,
					firstSeq: 2501,
					startedAt: 1_000,
					firstTokenMs: 120,
					finishedAt: null,
				};
			},
			async *streamTurn() {
				yield {
					id: 1,
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-long-1",
					},
				};
				yield { id: 2, event: "text.delta", data: { delta: "旧首段" } };
				throw new ApiError(0, { code: "internal", message: "无法连接服务端" });
			},
			async *streamActiveTurn(_storyId, fromSeq) {
				resumeFroms.push(fromSeq ?? -1);
				resumeAttempt += 1;
				if (resumeAttempt === 1) {
					// 服务端发 3 帧共享 id: 2500 的折帧追赶 + 2 帧增量后再次闪断
					yield {
						id: 2500,
						event: "turn.started",
						data: {
							storyId: "s1",
							userNodeId: "u1",
							runId: null,
							streamId: "turn-long-1",
						},
					};
					yield {
						id: 2500,
						event: "thinking.delta",
						data: { delta: "全量思考" },
					};
					yield {
						id: 2500,
						event: "text.delta",
						data: { delta: "旧首段+中段" },
					};
					yield { id: 2501, event: "text.delta", data: { delta: "+A" } };
					yield { id: 2502, event: "text.delta", data: { delta: "+B" } };
					throw new TypeError("network drop 2");
				}
				// 第二次续接：只传 2503..2505
				yield { id: 2503, event: "text.delta", data: { delta: "+C" } };
				yield {
					id: 2504,
					event: "turn.completed",
					data: makeCompletedPayload("s1", "旧首段+中段+A+B+C", 120),
				};
			},
		});

		const controller = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => 1_200,
			onStreamingChange: (next) => {
				if (next !== null) {
					textSnapshots.push(next.text);
					thinkingSnapshots.push(next.thinking ?? "");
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
			initial: makeInitialStreaming(),
			open: (signal) => fakeApi.streamTurn("s1", { text: "继续" }, signal),
		});

		expect(ok).toBe(true);
		// 第一次因落后折帧从 0 续接；第二次必须带真实序号 2502，绝非假造的 5！
		expect(resumeFroms).toEqual([0, 2502]);
		expect(controller.lastSeq).toBe(2504);
		expect(textSnapshots.at(-1)).toBe("旧首段+中段+A+B+C");
		expect(thinkingSnapshots.at(-1)).toBe("全量思考");
		controller.unmount();
	});

	it("getActiveTurn 与 streamActiveTurn 间隙触发折帧追赶时幂等覆盖，不双倍拼接正文与思考", async () => {
		let finalText = "";
		let finalThinking = "";
		const fakeApi = makeFakeTurnApi({
			getActiveTurn: async (storyId) => ({
				storyId,
				active: true,
				status: "running",
				runId: "turn-race-1",
				deepRunId: null,
				userNodeId: "u1",
				mode: "fast",
				lastSeq: 905,
				// 此时尚未超过 client.lastSeq=900，客户端保留当前正文并用 ?from=900 续接
				firstSeq: 900,
				startedAt: 1_000,
				firstTokenMs: 100,
				finishedAt: null,
			}),
			async *streamTurn() {
				yield {
					id: 1,
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-race-1",
					},
				};
				yield { id: 899, event: "thinking.delta", data: { delta: "思考前段" } };
				yield { id: 900, event: "text.delta", data: { delta: "正文前段" } };
				throw new TypeError("socket closed");
			},
			async *streamActiveTurn(_storyId, fromSeq) {
				expect(fromSeq).toBe(900);
				// 服务端在连上瞬间已折叠到 909，因此发出完整折帧追赶（共享 id: 909）+ 重复帧 + 增量 910
				yield {
					id: 909,
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-race-1",
					},
				};
				yield {
					id: 909,
					event: "thinking.delta",
					data: { delta: "思考前段+补齐" },
				};
				yield {
					id: 909,
					event: "text.delta",
					data: { delta: "正文前段+补齐" },
				};
				// 故意重放同序号 text.delta 与更旧序号 text.delta，验证完全幂等
				yield {
					id: 909,
					event: "text.delta",
					data: { delta: "正文前段+补齐" },
				};
				yield { id: 898, event: "text.delta", data: { delta: "过期旧帧" } };
				yield { id: 910, event: "text.delta", data: { delta: "+尾声" } };
				yield {
					id: 911,
					event: "turn.completed",
					data: makeCompletedPayload("s1", "正文前段+补齐+尾声", 100),
				};
			},
		});

		const controller = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => 1_100,
			onStreamingChange: (next) => {
				if (next !== null) {
					finalText = next.text;
					finalThinking = next.thinking ?? "";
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
			initial: makeInitialStreaming(),
			open: (signal) => fakeApi.streamTurn("s1", { text: "继续" }, signal),
		});
		expect(ok).toBe(true);
		expect(finalText).toBe("正文前段+补齐+尾声");
		expect(finalThinking).toBe("思考前段+补齐");
		controller.unmount();
	});
});

describe("Wave 5B-3：同帧双发锁、落定等待刷新防瞬闪与流式防抢滚动", () => {
	it("同步 inFlight 锁阻断同帧连点双发，落定时等待 onRefresh 完成（含超时兜底）后再清 streaming", async () => {
		const streamGate = Promise.withResolvers<void>();
		const refreshGate = Promise.withResolvers<void>();
		let openCalls = 0;
		const streamingEvents: (PlayTurnStreaming | null)[] = [];

		const fakeApi = makeFakeTurnApi({
			async *streamTurn() {
				openCalls += 1;
				yield {
					id: 1,
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "turn-lock-1",
					},
				};
				yield { id: 2, event: "text.delta", data: { delta: "已落定的正文" } };
				await streamGate.promise;
				yield {
					id: 3,
					event: "turn.completed",
					data: makeCompletedPayload("s1", "已落定的正文", 80),
				};
			},
		});

		const controller = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => 1_080,
			onStreamingChange: (next) => streamingEvents.push(next),
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => refreshGate.promise,
			onSettledRefresh: () => {},
			onToast: () => {},
			onBackgroundNotify: () => {},
			refreshSettleTimeoutMs: 500,
		});

		// 同帧连发两次 startStream：第二次必须被同步锁拦下，绝不发出第二次请求
		const first = controller.startStream({
			storyId: "s1",
			initial: makeInitialStreaming(),
			open: (signal) => fakeApi.streamTurn("s1", { text: "一" }, signal),
		});
		expect(controller.isInFlight).toBe(true);
		const duplicate = await controller.startStream({
			storyId: "s1",
			initial: makeInitialStreaming(),
			open: (signal) => fakeApi.streamTurn("s1", { text: "二" }, signal),
		});
		expect(duplicate).toBe(false);
		expect(openCalls).toBe(1);

		// 结束流但 onRefresh 尚未完成：streaming 必须仍保留正文，防止刚写完的楼层瞬闪消失
		streamGate.resolve();
		await vi.waitFor(() => {
			expect(streamingEvents.some((s) => s?.text === "已落定的正文")).toBe(
				true,
			);
		});
		await Promise.resolve();
		expect(streamingEvents.at(-1)).not.toBeNull();

		// onRefresh 完成后再清 streaming 并释放锁
		refreshGate.resolve();
		expect(await first).toBe(true);
		expect(streamingEvents.at(-1)).toBeNull();
		expect(controller.isInFlight).toBe(false);

		// 超时兜底测试：onRefresh 挂死时超时后仍会清掉 streaming 并释放锁
		const timeoutEvents: (PlayTurnStreaming | null)[] = [];
		const timeoutApi = makeFakeTurnApi({
			async *streamTurn() {
				yield { id: 1, event: "text.delta", data: { delta: "短句" } };
				yield {
					id: 2,
					event: "turn.completed",
					data: makeCompletedPayload("s1", "短句", 50),
				};
			},
		});
		const timeoutController = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => timeoutApi,
			now: () => 2_000,
			onStreamingChange: (next) => timeoutEvents.push(next),
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => new Promise<void>(() => {}),
			onSettledRefresh: () => {},
			onToast: () => {},
			onBackgroundNotify: () => {},
			refreshSettleTimeoutMs: 30,
		});
		expect(
			await timeoutController.startStream({
				storyId: "s1",
				initial: makeInitialStreaming(),
				open: (signal) => timeoutApi.streamTurn("s1", { text: "三" }, signal),
			}),
		).toBe(true);
		expect(timeoutEvents.at(-1)).toBeNull();
		expect(timeoutController.isInFlight).toBe(false);
		controller.unmount();
		timeoutController.unmount();
	});

	it("AutoScrollTracker 响应向上 wheel/touchmove 立刻解除贴底，并防移动软键盘与内容撑高误断跟", () => {
		const tracker = createAutoScrollTracker(500, 800);
		expect(tracker.pinned).toBe(true);

		// 1. 移动软键盘弹起：visualViewport 高度从 800 骤减到 460，dist 突增到 340，但仍应保持贴底
		expect(tracker.onViewportResize(460, 1_000)).toEqual({ keepPinned: true });
		const afterKeyboard = tracker.onScroll({
			scrollHeight: 1300,
			scrollY: 500,
			viewportHeight: 460,
			nowMs: 1_080,
		});
		expect(afterKeyboard.pinned).toBe(true);
		expect(afterKeyboard.showJumpBottom).toBe(false);

		// 2. 长块撑高 scrollHeight（scrollY 未上移）仍保持贴底
		const afterTallBlock = tracker.onScroll({
			scrollHeight: 1650,
			scrollY: 500,
			viewportHeight: 800,
			nowMs: 2_000,
		});
		expect(afterTallBlock.pinned).toBe(true);

		// 3. 向上滚动鼠标滚轮：立刻解除贴底，即便随后 scroll 仍距底部 < 110px 也不抢回底部
		expect(tracker.onWheel(-40)).toEqual({ unpinnedNow: true });
		expect(tracker.pinned).toBe(false);
		const afterSmallWheel = tracker.onScroll({
			scrollHeight: 1300,
			scrollY: 460,
			viewportHeight: 800,
			nowMs: 2_100,
		});
		expect(afterSmallWheel.pinned).toBe(false);

		// 4. 滚回底部后恢复贴底，再用触屏下拉手指（向上翻阅）立刻解除贴底
		tracker.pinToBottom();
		expect(tracker.pinned).toBe(true);
		tracker.onTouchStart(300);
		expect(tracker.onTouchMove(320)).toEqual({ unpinnedNow: true });
		expect(tracker.pinned).toBe(false);
		tracker.onTouchEnd();

		// 5. 切故事复位重新贴底
		tracker.reset(0, 800);
		expect(tracker.pinned).toBe(true);
		expect(tracker.userUnpinned).toBe(false);
	});
});

describe("Wave 5B-4：Android 安全导出管线（downloadUrl 桥接）与触屏划词浮条定位", () => {
	it("存在 window.DramaticerDownload.downloadUrl 时所有 HTTP 二进制导出直走原生流式落盘且不触发 JS fetch", async () => {
		const nativeCalls: { url: string; filename: string; thisOk: boolean }[] =
			[];
		const bridge = {
			downloadUrl(this: unknown, url: string, filename: string) {
				nativeCalls.push({ url, filename, thisOk: this === bridge });
			},
		};
		vi.stubGlobal("window", {
			location: { href: "http://127.0.0.1:4321/settings?section=backup" },
			DramaticerDownload: bridge,
			setTimeout: () => 0,
		});

		const fetchCalled = vi.fn();
		const transport = new HttpTransport({
			fetch: async () => {
				fetchCalled();
				return new Response(new Uint8Array([1]));
			},
		});

		await exportBackupFile("full");
		await exportBackupFile("light");
		await exportStoryPackFile("story-1", "雾港手记");
		await exportStoryFile(
			"story-1",
			"epub",
			{ nodeId: "n9", includeUser: false, fallbackTitle: "雾港手记" },
			transport,
		);
		await exportStoryFile(
			"story-1",
			"md-zip",
			{ fallbackTitle: "雾港手记" },
			transport,
		);
		await exportStoryWikiZipFile(
			"story-1",
			{ nodeId: "n9", fallbackTitle: "雾港手记" },
			transport,
		);

		expect(fetchCalled).not.toHaveBeenCalled();
		expect(nativeCalls).toEqual([
			{
				url: "http://127.0.0.1:4321/api/backup?mode=full",
				filename: "dramaticer-backup-full.zip",
				thisOk: true,
			},
			{
				url: "http://127.0.0.1:4321/api/backup?mode=light",
				filename: "dramaticer-backup.sqlite",
				thisOk: true,
			},
			{
				url: "http://127.0.0.1:4321/api/stories/story-1/export-pack",
				filename: "雾港手记.dramaticer.zip",
				thisOk: true,
			},
			{
				url: "http://127.0.0.1:4321/api/stories/story-1/export-file?format=epub&nodeId=n9&includeUser=false",
				filename: "雾港手记.epub",
				thisOk: true,
			},
			{
				url: "http://127.0.0.1:4321/api/stories/story-1/export-file?format=md-zip",
				filename: "雾港手记.md.zip",
				thisOk: true,
			},
			{
				url: "http://127.0.0.1:4321/api/stories/story-1/export/wiki-zip?nodeId=n9",
				filename: "雾港手记-wiki-obsidian.zip",
				thisOk: true,
			},
		]);
	});

	it("无原生桥时 tryNativeDownloadUrl 返回 false，且 CanonBook/SandboxStoragePanel/WorldsmithStudio 不再同步 revokeObjectURL", () => {
		vi.stubGlobal("window", {
			location: { href: "http://127.0.0.1:4321/" },
		});
		expect(tryNativeDownloadUrl("/api/backup?mode=full", "a.zip")).toBe(false);

		const webV4Dir = resolve(import.meta.dirname, "../src/v4");
		for (const file of [
			"CanonBook.tsx",
			"SandboxStoragePanel.tsx",
			"WorldsmithStudio.tsx",
		]) {
			const src = readFileSync(resolve(webV4Dir, file), "utf8");
			expect(src).not.toContain("revokeObjectURL");
			expect(src).toContain("./story-export");
		}
	});

	it("触屏设备（pointer: coarse）优先将划词浮条置于选区下方并预留 28px 手柄间距，桌面端仍优先置顶", () => {
		// 桌面精指针：上方空间充足时置于上方（留 10px 间距）
		expect(
			resolveSelectionPopoverTop({
				selectionTop: 300,
				selectionBottom: 324,
				popHeight: 48,
				safeTop: 60,
				safeBottom: 700,
				coarsePointer: false,
			}),
		).toBe(300 - 48 - FINE_POINTER_GAP);

		// 触屏粗指针：下方空间充足时置于选区下方并预留 28px 手柄间距
		expect(
			resolveSelectionPopoverTop({
				selectionTop: 300,
				selectionBottom: 324,
				popHeight: 48,
				safeTop: 60,
				safeBottom: 700,
				coarsePointer: true,
			}),
		).toBe(324 + COARSE_POINTER_BELOW_GAP);

		// 触屏粗指针：选区太靠底部放不下时自动回退到选区上方
		expect(
			resolveSelectionPopoverTop({
				selectionTop: 620,
				selectionBottom: 644,
				popHeight: 48,
				safeTop: 60,
				safeBottom: 680,
				coarsePointer: true,
			}),
		).toBe(620 - 48 - FINE_POINTER_GAP);

		// 组件渲染验证：stub matchMedia("(pointer: coarse)") 为 true 时渲染到选区下方 + 28px
		vi.stubGlobal("window", {
			innerHeight: 800,
			innerWidth: 390,
			matchMedia: (query: string) => ({
				matches: query === "(pointer: coarse)",
			}),
		});
		const html = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={{
					nodeId: "n1",
					quote: "屋檐滴水",
					range: { start: 0, end: 4 },
					top: 300,
					bottom: 324,
					left: 24,
				}}
				disabled={false}
				onChoose={() => {}}
				onDismiss={() => {}}
			/>,
		);
		expect(html).toContain(`top:${324 + COARSE_POINTER_BELOW_GAP}px`);
	});
});
