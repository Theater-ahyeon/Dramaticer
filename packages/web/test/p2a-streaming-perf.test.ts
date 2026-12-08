import { describe, expect, it } from "vitest";
import { createPlayPathPaginator } from "../src/v4/play-path-paging";
import { createStreamingStore } from "../src/v4/streamingStore";
import type { PlayTurnStreaming } from "../src/v4/usePlayTurnStream";

function makeStream(
	overrides: Partial<PlayTurnStreaming> = {},
): PlayTurnStreaming {
	return {
		mode: "fast",
		said: "你好",
		rawSaid: "你好",
		pushLabel: null,
		text: "",
		thinking: "",
		startedAt: 1_000,
		firstTokenMs: null,
		streamId: "s-1",
		blocks: null,
		stages: [],
		checks: [],
		error: null,
		runId: null,
		...overrides,
	};
}

describe("Phase 2a 60fps 外部流式存储与居中深楼层直跳", () => {
	it("createStreamingStore 将 50 次连续 text.delta 合并到单个 RAF 帧且零触发粗粒度壳层重绘", () => {
		const scheduled: (() => void)[] = [];
		const store = createStreamingStore({
			scheduleFrame: (cb) => {
				scheduled.push(cb);
				return scheduled.length;
			},
			cancelFrame: () => {},
		});

		let coarseCount = 0;
		let fineCount = 0;
		store.subscribeCoarse(() => {
			coarseCount += 1;
		});
		store.subscribeFine(() => {
			fineCount += 1;
		});

		// 1. 回合开始：结构状态 null -> active，立即通知粗+细各 1 次
		store.set(makeStream({ text: "你" }));
		expect(coarseCount).toBe(1);
		expect(fineCount).toBe(1);
		expect(store.getCoarseSnapshot()?.mode).toBe("fast");

		// 2. 连续 50 次 delta 吐字：0 次粗粒度通知，合并为 1 次 RAF 细粒度回调
		for (let i = 1; i <= 50; i++) {
			store.set(makeStream({ text: `你${"好".repeat(i)}` }));
		}
		expect(coarseCount).toBe(1);
		expect(fineCount).toBe(1);
		expect(scheduled).toHaveLength(1);

		// 执行这一帧 RAF：细粒度一次性拿到最新第 50 次文本
		scheduled[0]?.();
		expect(coarseCount).toBe(1);
		expect(fineCount).toBe(2);
		expect(store.getSnapshot()?.text).toBe(`你${"好".repeat(50)}`);

		// 3. 回合结束置 null：立即通知粗+细
		store.set(null);
		expect(coarseCount).toBe(2);
		expect(fineCount).toBe(3);
		expect(store.getCoarseSnapshot()).toBeNull();
		store.dispose();
	});

	it("paginator.loadAround 单次拉取居中窗口并透出 hasMoreAfter", async () => {
		const calls: { around?: string; limit?: number }[] = [];
		const paginator = createPlayPathPaginator({
			getPath: async (_sid, opts) => {
				calls.push({ around: opts.around, limit: opts.limit });
				return {
					storyId: "s1",
					headNodeId: "n100",
					headRevision: 100,
					hasMore: true,
					hasMoreAfter: true,
					startFloorNo: 10,
					nodes: [
						{
							id: "n12",
							storyId: "s1",
							parentId: "n11",
							role: "assistant",
							raw: "历史第 12 楼",
							createdAt: "2026-01-01T00:00:00Z",
							images: [],
						},
					],
				};
			},
			formatError: String,
			onStateChange: () => {},
		});
		paginator.seed("s1", {
			storyId: "s1",
			headNodeId: "n100",
			headRevision: 100,
			hasMore: true,
			nodes: [],
		});

		const ok = await paginator.loadAround("n12", { limit: 40 });
		expect(ok).toBe(true);
		expect(calls).toEqual([{ around: "n12", limit: 40 }]);
		expect(paginator.state.data?.hasMoreAfter).toBe(true);
		expect(paginator.state.data?.nodes[0]?.id).toBe("n12");
	});
});
