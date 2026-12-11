import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ActiveTurnStatusView,
	StoryBootstrapView,
	TurnAbortResultView,
	TurnCompletedPayload,
} from "@dramaticer/protocol";
import { describe, expect, it, vi } from "vitest";
import {
	DEFAULT_LIMITS,
	NEXT_ENTRY_LIMITS,
	checkBudget,
	checkEntryBudget,
} from "../scripts/budget.mjs";
import type { SseEvent } from "../src/api";
import {
	FLOOR_WINDOW_DEFAULT,
	FLOOR_WINDOW_MAX_DOM,
	computeBoundedFloorWindow,
} from "../src/v4/PlayFloorList";
import {
	type PlayTurnStreamApi,
	type PlayTurnStreaming,
	STREAM_RECONNECT_BACKOFF_MS,
	createPlayTurnStreamController,
} from "../src/v4/usePlayTurnStream";
import type { BootstrapField } from "../src/v4/useStoryBootstrap";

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
			raw: "继续",
			createdAt: "2026-01-01T00:00:00Z",
		},
		node: {
			id: "a1",
			storyId,
			parentId: "u1",
			role: "assistant",
			raw,
			createdAt: "2026-01-01T00:00:01Z",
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

function makeBootstrapFixture(storyId: string): StoryBootstrapView {
	return {
		story: {
			id: storyId,
			title: "测试故事",
			createdAt: "2026-01-01T00:00:00Z",
			headNodeId: "a1",
			floors: 2,
		},
		path: {
			storyId,
			headNodeId: "a1",
			headRevision: 1,
			nodes: [],
			hasMore: false,
		},
		floors: {
			storyId,
			headNodeId: "a1",
			floors: [],
		},
		activeTurn: {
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
		},
		settings: {
			storyId,
			turnMode: "fast",
			director: { enabled: true },
			plan: {
				stages: [],
				preRun: false,
			},
			deep: {
				maxToolCalls: 12,
				maxDraftRounds: 3,
				maxSeconds: 180,
				maxTokens: 32000,
			},
			imageConfig: {
				mode: "off",
				workflowId: "",
				profileId: "",
			},
		} as unknown as StoryBootstrapView["settings"],
		features: {
			storyId,
			groups: [],
		} as unknown as StoryBootstrapView["features"],
		plugins: {
			storyId,
			plugins: [],
		} as unknown as StoryBootstrapView["plugins"],
		dock: {
			storyId,
			present: [],
			secrets: [],
			soon: [],
			sceneGoal: null,
			recap: null,
		},
		greetings: {
			storyId,
			atOpening: false,
			current: 0,
			greetings: [],
		},
		direction: {
			storyId,
			pushDirections: [],
		} as unknown as StoryBootstrapView["direction"],
		backgroundHealth: {
			light: "green",
			paused: false,
			failures: 0,
			failedNodeId: null,
			failedFloorNo: null,
			kind: null,
			roles: [],
			model: null,
			channel: null,
			error: null,
			at: null,
			pendingCount: 0,
			runningCount: 0,
			staleBranches: [],
			activeReplay: null,
		},
	};
}

function makeStreaming(startedAt = 1_000): PlayTurnStreaming {
	return {
		mode: "fast",
		said: "继续",
		rawSaid: "继续",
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
	};
}

describe("Wave C3：CSS 拆分预算、流式退避续传、Bootstrap 与有界窗口", () => {
	it("budget.mjs 保持 ADR-0176 v4 上限（200 / 24 / 58 / 12 KB）并支持 D5 entry:next 独立限额（14 / 22 / 8 / 38 / 55 KB）", () => {
		expect(DEFAULT_LIMITS).toEqual({
			jsKb: 200,
			initialCssKb: 24,
			totalCssKb: 58,
			maxLazyCssKb: 12,
		});
		expect(NEXT_ENTRY_LIMITS).toEqual({
			jsKb: 200,
			initialCssKb: 14,
			residentCssKb: 22,
			maxLazyCssKb: 8,
			totalCssKb: 38,
			playChunkKb: 55,
		});

		const dir = mkdtempSync(join(tmpdir(), "dramaticer-budget-c3-"));
		try {
			mkdirSync(join(dir, "assets"), { recursive: true });
			writeFileSync(
				join(dir, "index.html"),
				`<!doctype html><html><head>
<script type="module" src="/assets/index.js"></script>
<link rel="stylesheet" href="/assets/index.css">
</head><body></body></html>`,
			);
			writeFileSync(join(dir, "assets", "index.js"), "console.log('ok');");

			// 构造首屏 ~18 KB gz + 多个懒加载单块 <= 10 KB gz => 首屏 <= 24 KB，总计 <= 58 KB
			const pseudoRandom = (bytes: number, seed: number) => {
				const buf = Buffer.alloc(bytes);
				let x = seed;
				for (let i = 0; i < bytes; i++) {
					x = (x * 1664525 + 1013904223) >>> 0;
					buf[i] = 33 + (x % 90);
				}
				return buf;
			};
			writeFileSync(join(dir, "assets", "index.css"), pseudoRandom(20_000, 11));
			writeFileSync(join(dir, "assets", "lazy1.css"), pseudoRandom(11_000, 29));
			writeFileSync(join(dir, "assets", "lazy2.css"), pseudoRandom(11_000, 31));

			const pass = checkBudget(dir);
			expect(pass.initialCssKb).toBeLessThanOrEqual(24);
			expect(pass.maxLazyCssKb).toBeLessThanOrEqual(12);
			expect(pass.totalCssKb).toBeLessThanOrEqual(58);
			expect(pass.failures).toEqual([]);

			// 总 CSS 超 58 KB 但首屏 <= 24 KB 且单懒加载块 <= 12 KB => 仅报总 CSS 超预算
			writeFileSync(join(dir, "assets", "lazy3.css"), pseudoRandom(11_000, 73));
			writeFileSync(join(dir, "assets", "lazy4.css"), pseudoRandom(11_000, 79));
			writeFileSync(join(dir, "assets", "lazy5.css"), pseudoRandom(11_000, 83));
			const failTotal = checkBudget(dir);
			expect(failTotal.initialCssKb).toBeLessThanOrEqual(24);
			expect(failTotal.maxLazyCssKb).toBeLessThanOrEqual(12);
			expect(failTotal.totalCssKb).toBeGreaterThan(58);
			expect(failTotal.failures.some((msg) => msg.startsWith("CSS "))).toBe(
				true,
			);
			expect(
				failTotal.failures.some((msg) => msg.startsWith("首屏 CSS ")),
			).toBe(false);

			// 首屏 CSS 超 24 KB => 精确报首屏 CSS 超预算
			writeFileSync(join(dir, "assets", "index.css"), pseudoRandom(34_000, 97));
			const failInitial = checkBudget(dir);
			expect(failInitial.initialCssKb).toBeGreaterThan(24);
			expect(
				failInitial.failures.some((msg) => msg.startsWith("首屏 CSS ")),
			).toBe(true);

			// D5 按入口分别记账：在同目录 manifest 下 entry:next 独立执行 14 / 22 / 8 / 38 / 55 KB 门禁
			mkdirSync(join(dir, ".vite"), { recursive: true });
			writeFileSync(
				join(dir, "assets", "next-main.js"),
				"console.log('next');",
			);
			writeFileSync(
				join(dir, "assets", "next-main.css"),
				pseudoRandom(10_000, 101),
			);
			writeFileSync(
				join(dir, "assets", "next-play.js"),
				pseudoRandom(12_000, 103),
			);
			writeFileSync(
				join(dir, "assets", "next-play.css"),
				pseudoRandom(6_000, 107),
			);
			writeFileSync(
				join(dir, ".vite", "manifest.json"),
				JSON.stringify({
					"index.html": {
						file: "assets/index.js",
						css: ["assets/index.css"],
						isEntry: true,
					},
					"src/shell/next.tsx": {
						file: "assets/next-main.js",
						css: ["assets/next-main.css"],
						dynamicImports: ["src/shell/Play.tsx"],
						isEntry: true,
						name: "next",
					},
					"src/shell/Play.tsx": {
						file: "assets/next-play.js",
						css: ["assets/next-play.css"],
						isDynamicEntry: true,
					},
				}),
			);
			const nextPass = checkEntryBudget(dir, { entry: "next" });
			expect(nextPass.entry).toBe("entry:next");
			expect(nextPass.source).toBe("manifest");
			expect(nextPass.initialCssKb).toBeLessThanOrEqual(14);
			expect(nextPass.residentCssKb).toBeLessThanOrEqual(22);
			expect(nextPass.maxLazyCssKb).toBeLessThanOrEqual(8);
			expect(nextPass.totalCssKb).toBeLessThanOrEqual(38);
			expect(nextPass.playChunkKb).toBeLessThanOrEqual(55);
			expect(nextPass.failures).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("usePlayTurnStream 断线重连遵循 500 -> 1500 -> 3000 -> 6000ms 封顶退避，并在取得新帧后重置退避", async () => {
		expect(STREAM_RECONNECT_BACKOFF_MS).toEqual([500, 1500, 3000, 6000]);

		const delays: number[] = [];
		let resumeAttempt = 0;
		const status: ActiveTurnStatusView = {
			storyId: "s1",
			active: true,
			status: "running",
			runId: "run-1",
			deepRunId: null,
			userNodeId: "u1",
			mode: "fast",
			lastSeq: 5,
			firstSeq: 1,
			startedAt: 1_000,
			firstTokenMs: 20,
			finishedAt: null,
		};

		const fakeApi: PlayTurnStreamApi = {
			async *streamTurn() {
				yield {
					id: 1,
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "run-1",
					},
				} satisfies SseEvent;
				yield {
					id: 2,
					event: "text.delta",
					data: { delta: "首段" },
				} satisfies SseEvent;
				throw new TypeError("network drop 0");
			},
			async *streamRegenerate() {},
			async *streamRetry() {},
			getActiveTurn: async () => status,
			async *streamActiveTurn() {
				resumeAttempt += 1;
				if (resumeAttempt < 0) {
					yield {
						id: 0,
						event: "text.delta",
						data: { delta: "" },
					} satisfies SseEvent;
				}
				throw new TypeError(`network drop ${resumeAttempt}`);
			},
			abortTurn: async (sid, runId): Promise<TurnAbortResultView> => ({
				storyId: sid,
				runId,
				aborted: true,
				status: "aborted",
			}),
			steerTurn: async () => {},
		};

		const controller = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => fakeApi,
			now: () => 1_050,
			sleep: async (ms) => {
				delays.push(ms);
			},
			onStreamingChange: () => {},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onToast: () => {},
		});

		const ok = await controller.startStream({
			storyId: "s1",
			initial: makeStreaming(),
			open: (signal) => fakeApi.streamTurn("s1", { text: "继续" }, signal),
		});
		expect(ok).toBe(false);
		expect(delays).toEqual([500, 1500, 3000, 6000]);
		controller.unmount();

		// 若某次重连成功收到更高序号帧后再掉线，退避应从 500ms 重新开始
		const resetDelays: number[] = [];
		let phase = 0;
		const resetApi: PlayTurnStreamApi = {
			...fakeApi,
			async *streamActiveTurn() {
				phase += 1;
				if (phase === 2) {
					yield {
						id: 3,
						event: "text.delta",
						data: { delta: "续段" },
					} satisfies SseEvent;
					throw new TypeError("drop after progress");
				}
				if (phase === 3) {
					yield {
						id: 4,
						event: "turn.completed",
						data: makeCompletedPayload("s1", "首段续段", 20),
					} satisfies SseEvent;
					return;
				}
				throw new TypeError("transient fail");
			},
		};
		let latestText = "";
		const resetController = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => resetApi,
			now: () => 1_050,
			sleep: async (ms) => {
				resetDelays.push(ms);
			},
			onStreamingChange: (s) => {
				if (s !== null && s.text !== "") latestText = s.text;
			},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onToast: () => {},
		});
		const resetOk = await resetController.startStream({
			storyId: "s1",
			initial: makeStreaming(),
			open: (signal) => resetApi.streamTurn("s1", { text: "继续" }, signal),
		});
		expect(resetOk).toBe(true);
		expect(resetDelays).toEqual([500, 1500, 500]);
		expect(latestText).toBe("首段续段");
		resetController.unmount();
	});

	it("resumeOnWake 在后台断连恢复后通过 ?from=<seq> 无损续传剩余正文", async () => {
		const activeTurnCalls: string[] = [];
		const streamFromSeqs: (number | undefined)[] = [];
		let textSnapshot = "";
		let phase = 0;

		const wakeApi: PlayTurnStreamApi = {
			async *streamTurn() {
				yield {
					id: 1,
					event: "turn.started",
					data: {
						storyId: "s1",
						userNodeId: "u1",
						runId: null,
						streamId: "run-wake",
					},
				} satisfies SseEvent;
				yield {
					id: 2,
					event: "text.delta",
					data: { delta: "前半段，" },
				} satisfies SseEvent;
				throw new TypeError("tab suspended");
			},
			async *streamRegenerate() {},
			async *streamRetry() {},
			getActiveTurn: async (sid) => {
				activeTurnCalls.push(sid);
				if (phase === 0) {
					return {
						storyId: sid,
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
				return {
					storyId: sid,
					active: true,
					status: "running",
					runId: "run-wake",
					deepRunId: null,
					userNodeId: "u1",
					mode: "fast",
					lastSeq: 3,
					firstSeq: 1,
					startedAt: 1_000,
					firstTokenMs: 15,
					finishedAt: null,
				};
			},
			async *streamActiveTurn(_sid, fromSeq) {
				streamFromSeqs.push(fromSeq);
				yield {
					id: 3,
					event: "text.delta",
					data: { delta: "后半段。" },
				} satisfies SseEvent;
				yield {
					id: 4,
					event: "turn.completed",
					data: makeCompletedPayload("s1", "前半段，后半段。", 15),
				} satisfies SseEvent;
			},
			abortTurn: async (sid, runId): Promise<TurnAbortResultView> => ({
				storyId: sid,
				runId,
				aborted: true,
				status: "aborted",
			}),
			steerTurn: async () => {},
		};

		const controller = createPlayTurnStreamController({
			abortRef: { current: null },
			getMode: () => "fast",
			getApi: () => wakeApi,
			now: () => 1_050,
			sleep: async () => {},
			onStreamingChange: (s) => {
				if (s !== null && s.text !== "") textSnapshot = s.text;
			},
			onFirstTokenMsChange: () => {},
			onStartTurn: () => {},
			onRefresh: () => {},
			onSettledRefresh: () => {},
			onToast: () => {},
		});

		const dropped = await controller.startStream({
			storyId: "s1",
			initial: makeStreaming(),
			open: (signal) => wakeApi.streamTurn("s1", { text: "继续" }, signal),
		});
		expect(dropped).toBe(false);
		expect(textSnapshot).toBe("前半段，");

		// 切回前台触发 resumeOnWake：此时服务端恢复 active: true
		phase = 1;
		const resumedOk = await controller.resumeOnWake("s1");
		expect(resumedOk).toBe(true);
		expect(activeTurnCalls).toContain("s1");
		expect(streamFromSeqs).toEqual([2]);
		expect(textSnapshot).toBe("前半段，后半段。");
		controller.unmount();
	});

	it("StoryBootstrapView 完整覆盖全部 11 个首屏聚合字段", () => {
		const fixture = makeBootstrapFixture("s1");
		const fields: readonly BootstrapField[] = [
			"story",
			"path",
			"floors",
			"activeTurn",
			"settings",
			"features",
			"plugins",
			"dock",
			"greetings",
			"direction",
			"backgroundHealth",
		];
		for (const field of fields) {
			expect(fixture[field]).toBeDefined();
		}
		expect(fields).toHaveLength(11);
	});

	it("computeBoundedFloorWindow 在超过 80 楼时将实际挂载 DOM 节点限制在 80 个以内并支持居中跳楼", () => {
		expect(FLOOR_WINDOW_MAX_DOM).toBe(80);
		const nodes = Array.from({ length: 120 }, (_, idx) => ({
			id: `n-${idx + 1}`,
		}));

		// 末尾窗口
		const tail = computeBoundedFloorWindow(nodes, 120);
		expect(tail.visibleNodes).toHaveLength(80);
		expect(tail.hiddenCount).toBe(40);
		expect(tail.hiddenAfterCount).toBe(0);
		expect(tail.visibleNodes[0]?.id).toBe("n-41");
		expect(tail.visibleNodes.at(-1)?.id).toBe("n-120");

		// 跳到第 20 楼：围绕第 20 楼建立有界窗口，同时记录前后隐藏数
		const jumped = computeBoundedFloorWindow(nodes, FLOOR_WINDOW_DEFAULT, 19);
		expect(jumped.visibleNodes.length).toBeLessThanOrEqual(80);
		expect(jumped.visibleNodes.some((n) => n.id === "n-20")).toBe(true);
		expect(jumped.hiddenAfterCount).toBeGreaterThan(0);

		const spy = vi.fn();
		spy(jumped.visibleNodes.length);
		expect(spy).toHaveBeenCalledWith(FLOOR_WINDOW_DEFAULT);
	});
});
