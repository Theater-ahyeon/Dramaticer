import type { TimelineNode } from "@dramaticer/core";
import type { StoryPath } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	type PlayPathState,
	createPlayPathPaginator,
} from "../src/v4/play-path-paging";
import { createFloorTtsStore } from "../src/v4/useFloorTts";

function node(
	id: string,
	parentId: string | null,
	role: "user" | "assistant",
	raw = id,
): TimelineNode {
	return {
		id,
		storyId: "s1",
		parentId,
		role,
		raw,
		createdAt: "2026-01-01T00:00:00Z",
	};
}

describe("Phase 1b 前端分页乐观摄入与 TTS 并发限流", () => {
	it("paginator.seed 与 appendCompletedTurn 正确处理首屏灌入、常规续写与重 roll", () => {
		const states: PlayPathState[] = [];
		let fetchCount = 0;
		const paginator = createPlayPathPaginator({
			getPath: async () => {
				fetchCount += 1;
				throw new Error("不应触发重复 getPath");
			},
			formatError: String,
			onStateChange: (next) => states.push(next),
		});
		const initial: StoryPath = {
			storyId: "s1",
			headNodeId: "a1",
			headRevision: 2,
			hasMore: false,
			nodes: [
				{ ...node("u1", null, "user"), images: [] },
				{
					...node("a1", "u1", "assistant"),
					images: [],
					candidateCount: 1,
					candidateIndex: 1,
				},
			],
		};
		paginator.seed("s1", initial);
		expect(fetchCount).toBe(0);
		expect(paginator.state.data?.nodes.map((n) => n.id)).toEqual(["u1", "a1"]);

		// 常规新回合直接追加
		const u2 = node("u2", "a1", "user", "我推门进去");
		const a2 = node("a2", "u2", "assistant", "室内灯火通明");
		expect(paginator.appendCompletedTurn("s1", u2, a2)).toBe(true);
		expect(paginator.state.data?.nodes.map((n) => n.id)).toEqual([
			"u1",
			"a1",
			"u2",
			"a2",
		]);
		expect(paginator.state.data?.headNodeId).toBe("a2");
		expect(paginator.state.data?.headRevision).toBe(4);
		expect(paginator.state.data?.nodes.at(-1)?.candidateCount).toBe(1);
		expect(paginator.state.data?.nodes.at(-1)?.candidateIndex).toBe(1);

		// 幂等重复调用不重复追加
		expect(paginator.appendCompletedTurn("s1", u2, a2)).toBe(true);
		expect(paginator.state.data?.nodes).toHaveLength(4);

		// 重 roll 替换尾部兄弟节点并递增候选计数
		const a2b = node("a2b", "u2", "assistant", "另一段回答");
		expect(paginator.appendCompletedTurn("s1", u2, a2b)).toBe(true);
		expect(paginator.state.data?.nodes.map((n) => n.id)).toEqual([
			"u1",
			"a1",
			"u2",
			"a2b",
		]);
		expect(paginator.state.data?.nodes.at(-1)?.candidateCount).toBe(2);
		expect(paginator.state.data?.nodes.at(-1)?.candidateIndex).toBe(2);

		// 父节点不衔接时返回 false，交由上层回退 reload
		const orphanU = node("u99", "missing-parent", "user");
		const orphanA = node("a99", "u99", "assistant");
		expect(paginator.appendCompletedTurn("s1", orphanU, orphanA)).toBe(false);
		expect(states.length).toBeGreaterThan(0);
	});

	it("createFloorTtsStore 对 8 个助手楼层归属请求限流并发上限 ≤ 3", async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		let totalCalls = 0;
		const resolvers: (() => void)[] = [];

		const nodes = Array.from({ length: 8 }, (_, idx) => ({
			...node(`a${idx + 1}`, idx === 0 ? null : `a${idx}`, "assistant"),
			images: [],
		}));

		const store = createFloorTtsStore(
			{
				storyId: "s1",
				ttsActive: false,
				ttsSettings: null,
				nodes,
				parsed: new Map(),
				metaById: new Map(),
				onError: () => {},
			},
			{
				attributeParagraphs: async (_sid, nid) => {
					inFlight += 1;
					totalCalls += 1;
					maxInFlight = Math.max(maxInFlight, inFlight);
					await new Promise<void>((resolve) => {
						resolvers.push(() => {
							inFlight -= 1;
							resolve();
						});
					});
					return [
						{
							paragraphIndex: 0,
							text: nid,
							speakerName: "旁白",
							speakerKind: "narrator",
							entityId: null,
							isDialogue: false,
						},
					];
				},
			},
		);

		store.syncInputs({
			storyId: "s1",
			ttsActive: true,
			ttsSettings: {
				enabled: true,
				mode: "browser",
				narrator: { voice: "", rate: 1, pitch: 1, lang: "zh-CN" },
				characters: [],
				endpoint: {
					baseUrl: "",
					model: "tts-1",
					apiKeyRef: "",
					responseFormat: "mp3",
					allowLocalhost: false,
				},
			},
			nodes,
			parsed: new Map(),
			metaById: new Map(),
			onError: () => {},
		});

		expect(maxInFlight).toBe(3);
		expect(totalCalls).toBe(3);

		while (resolvers.length > 0) {
			const done = resolvers.shift();
			done?.();
			await Promise.resolve();
			await Promise.resolve();
		}

		expect(totalCalls).toBe(8);
		expect(maxInFlight).toBeLessThanOrEqual(3);
		store.dispose();
	});
});
