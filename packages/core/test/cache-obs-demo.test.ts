import { describe, expect, it } from "vitest";
import {
	LATEST_SCHEMA_VERSION,
	type TurnTrace,
	commitGuardedLedgerWrites,
	createDemoStory,
	readContextBreakdown,
	readStoryCacheHistory,
	readStoryStagePanelDefinitions,
	resolveStoryStagePanels,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeCacheTrace(input: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly createdAt: string;
	readonly promptTokens: number;
	readonly cachedTokens: number | null;
	readonly prefixStabilityRate: number | null;
	readonly prefixRebuildReason?: NonNullable<
		TurnTrace["cache"]
	>["prefixRebuildReason"];
	readonly degraded?: boolean;
	readonly degradationReason?: string | null;
}): TurnTrace {
	return {
		storyId: input.storyId,
		nodeId: input.nodeId,
		parentNodeId: input.parentNodeId,
		templateId: "default",
		turnMode: "fast",
		profile: "native",
		createdAt: input.createdAt,
		context: {
			budgetTokens: 8000,
			totalTokens: input.promptTokens,
			entries: [],
		},
		llm: {
			role: "writer",
			model: "mock-writer",
			channel: "mock-ch",
			stopReason: "stop",
			finishReason: "stop",
			truncations: [],
			usage: {
				promptTokens: input.promptTokens,
				completionTokens: 120,
				totalTokens: input.promptTokens + 120,
				reasoningTokens: null,
				cachedTokens: input.cachedTokens,
			},
			attempts: 1,
			rounds: 1,
			cached: (input.cachedTokens ?? 0) > 0,
		},
		cache: {
			hitTokens: input.cachedTokens,
			promptTokens: input.promptTokens,
			source: input.cachedTokens === null ? "none" : "channel",
			prefixStabilityRate: input.prefixStabilityRate,
			prefixRebuildReason: input.prefixRebuildReason ?? null,
			degraded: input.degraded ?? false,
			degradationReason: input.degradationReason ?? null,
			cachedTokensRate:
				input.cachedTokens !== null && input.promptTokens > 0
					? input.cachedTokens / input.promptTokens
					: null,
		},
		tools: {
			transport: "native",
			rounds: 0,
			maxRounds: 3,
			capped: false,
			calls: [],
			rejected: [],
		},
		structured: {
			mode: "text-tags",
			acceptedStateUpdates: 0,
			acceptedNotes: 0,
			issues: [],
		},
		timing: { firstTokenMs: 320, durationMs: 1400 },
		deep: null,
		run: null,
	};
}

describe("提示词缓存观测台：byDay 指标与单故事缓存轨迹聚合", () => {
	it("保持 LATEST_SCHEMA_VERSION>=100 并在 byDay 中精确返回 cachedTokens / measuredPromptTokens / cacheHitRate", () => {
		expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(100);
		const { store } = openTempStore();
		const nowMs = Date.parse("2026-12-07T12:00:00.000Z");

		store.recordLlmUsage({
			createdAt: "2026-12-06T08:00:00.000Z",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m1",
			channel: "ch1",
			promptTokens: 2000,
			completionTokens: 300,
			cachedTokens: 1600,
			storyId: "s-day",
		});
		store.recordLlmUsage({
			createdAt: "2026-12-06T08:02:00.000Z",
			role: "settler",
			source: "scene_log",
			model: "m2",
			channel: "ch1",
			promptTokens: 1000,
			completionTokens: 150,
			cachedTokens: 800,
			storyId: "s-day",
		});
		// 未上报缓存的调用不计入 measuredPromptTokens 分母
		store.recordLlmUsage({
			createdAt: "2026-12-06T09:00:00.000Z",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m1",
			channel: "ch2",
			promptTokens: 500,
			completionTokens: 100,
			cachedTokens: null,
			storyId: "s-day",
		});
		store.recordLlmUsage({
			createdAt: "2026-12-07T08:00:00.000Z",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m1",
			channel: "ch1",
			promptTokens: 4000,
			completionTokens: 200,
			cachedTokens: 3600,
			storyId: "s-day",
		});

		const stats = store.queryUsageStats({ days: 7, nowMs });
		expect(stats.byDay).toHaveLength(2);
		const day1 = stats.byDay[0];
		const day2 = stats.byDay[1];
		expect(day1?.date).toBe("2026-12-06");
		expect(day1?.cachedTokens).toBe(2400);
		expect(day1?.measuredPromptTokens).toBe(3000);
		expect(day1?.cacheHitRate).toBe(0.8);
		expect(day1?.promptTokens).toBe(2500);
		expect(day1?.backgroundCalls).toBe(1);

		expect(day2?.date).toBe("2026-12-07");
		expect(day2?.cachedTokens).toBe(3600);
		expect(day2?.measuredPromptTokens).toBe(4000);
		expect(day2?.cacheHitRate).toBe(0.9);
	});

	it("readStoryCacheHistory 融合主写手 Trace 与后台用量事件、去重并提炼断缓存原因 Top 3", () => {
		const { store } = openTempStore();
		const story = store.createStory({ id: "s-cache-hist", title: "观测测试" });

		const u1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "开场。",
		});
		const a1 = store.appendNode({
			storyId: story.id,
			parentId: u1.id,
			role: "assistant",
			raw: "一楼回复。",
		});
		const u2 = store.appendNode({
			storyId: story.id,
			parentId: a1.id,
			role: "user",
			raw: "继续。",
		});
		const a2 = store.appendNode({
			storyId: story.id,
			parentId: u2.id,
			role: "assistant",
			raw: "二楼回复。",
		});
		const u3 = store.appendNode({
			storyId: story.id,
			parentId: a2.id,
			role: "user",
			raw: "追问。",
		});
		const a3 = store.appendNode({
			storyId: story.id,
			parentId: u3.id,
			role: "assistant",
			raw: "三楼回复。",
		});
		const u4 = store.appendNode({
			storyId: story.id,
			parentId: a3.id,
			role: "user",
			raw: "再问。",
		});
		const a4 = store.appendNode({
			storyId: story.id,
			parentId: u4.id,
			role: "assistant",
			raw: "四楼回复。",
		});

		store.saveTurnTrace(
			makeCacheTrace({
				storyId: story.id,
				nodeId: a1.id,
				parentNodeId: u1.id,
				createdAt: "2026-12-07T01:00:00.000Z",
				promptTokens: 2000,
				cachedTokens: 0,
				prefixStabilityRate: null,
				prefixRebuildReason: "initial",
			}),
		);
		// 主账本里有相同 trace:<nodeId> 时不应重复计入
		store.recordLlmUsage({
			createdAt: "2026-12-07T01:00:00.000Z",
			role: "writer",
			source: "turn",
			model: "mock-writer",
			promptTokens: 2000,
			completionTokens: 120,
			cachedTokens: 0,
			sourceRef: `trace:${a1.id}`,
		});
		store.saveTurnTrace(
			makeCacheTrace({
				storyId: story.id,
				nodeId: a2.id,
				parentNodeId: u2.id,
				createdAt: "2026-12-07T01:05:00.000Z",
				promptTokens: 2500,
				cachedTokens: 500,
				prefixStabilityRate: 0.4,
				prefixRebuildReason: "cold_prefix_changed",
			}),
		);
		store.saveTurnTrace(
			makeCacheTrace({
				storyId: story.id,
				nodeId: a3.id,
				parentNodeId: u3.id,
				createdAt: "2026-12-07T01:10:00.000Z",
				promptTokens: 3000,
				cachedTokens: 600,
				prefixStabilityRate: 0.5,
				prefixRebuildReason: "cold_prefix_changed",
			}),
		);
		store.saveTurnTrace(
			makeCacheTrace({
				storyId: story.id,
				nodeId: a4.id,
				parentNodeId: u4.id,
				createdAt: "2026-12-07T01:15:00.000Z",
				promptTokens: 3500,
				cachedTokens: 1000,
				prefixStabilityRate: 0.55,
				prefixRebuildReason: "degraded_layout",
				degraded: true,
				degradationReason: "原样世界书深度注入触发历史中插降级",
			}),
		);
		// 后台 settler 调用
		store.recordLlmUsage({
			createdAt: "2026-12-07T01:16:00.000Z",
			role: "settler",
			source: "scene_log",
			model: "mock-bg",
			promptTokens: 1000,
			completionTokens: 80,
			cachedTokens: 900,
			storyId: story.id,
		});

		const history = readStoryCacheHistory(store, story.id, { limit: 20 });
		expect(history.points).toHaveLength(5);
		expect(history.points.map((p) => p.role)).toEqual([
			"writer",
			"writer",
			"writer",
			"writer",
			"settler",
		]);
		expect(history.points[0]?.floorNo).toBe(2);
		expect(history.points[3]?.floorNo).toBe(8);
		expect(history.savedInputTokens).toBe(3000);
		expect(history.totalCachedTokens).toBe(3000);
		expect(history.totalMeasuredCalls).toBe(5);
		expect(history.avgCacheHitRate).toBe(0.25);
		expect(history.topBreakReasons).toEqual([
			{ code: "cold_prefix_changed", label: "冷前缀变更", count: 2 },
			{ code: "initial", label: "首次冷启动", count: 1 },
			{
				code: "worldbook_depth_degraded",
				label: "世界书深度注入降级",
				count: 1,
			},
		]);

		// 限制返回最近 2 条点位时，累计节省 Token 仍反映整部故事全量
		const sliced = readStoryCacheHistory(store, story.id, { limit: 2 });
		expect(sliced.points).toHaveLength(2);
		expect(sliced.savedInputTokens).toBe(3000);
	});
});

describe("零私有数据「一键体验示例故事」（createDemoStory，0-LLM）", () => {
	it("单事务原子写入 6 楼短剧、双候选、3 活实体关系、锁保护台账、伏笔、导演线、安全舞台面板与示范 Trace", () => {
		const { store } = openTempStore();
		const created = createDemoStory(store, {
			now: () => Date.parse("2026-12-07T10:00:00.000Z"),
		});

		expect(created.counts).toEqual({
			floors: 6,
			candidates: 2,
			entities: 3,
			relations: 3,
			axioms: 3,
			openThreads: 3,
			directorLines: 3,
			traces: 4,
		});

		const storyId = created.story.id;
		const path = store.getPathToNode(created.headNodeId);
		expect(path).toHaveLength(6);
		expect(path.at(-1)?.id).toBe(created.headNodeId);

		// 第 6 楼存在 2 个同父候选版本，可直接切换版本与字级对比
		const siblings = store.countSiblingsForNodes(storyId, [
			created.headNodeId,
			created.alternateNodeId,
		]);
		expect(siblings.get(created.headNodeId)).toEqual({ count: 2, index: 1 });
		expect(siblings.get(created.alternateNodeId)).toEqual({
			count: 2,
			index: 2,
		});

		// 世界法则、活实体档案与关系图谱
		expect(store.listWorldAxioms(storyId)).toHaveLength(3);
		expect(store.listEntities(storyId)).toHaveLength(3);
		expect(store.listEntityProfiles(storyId)).toHaveLength(3);
		expect(store.listEntityRelations(storyId)).toHaveLength(3);
		expect(store.listOpenThreads(storyId)).toHaveLength(3);

		// 玩家锁字段保护生效（I12）：后台试图改写锁定字段必须被拒收
		const lockedPaths = store.ports.playerEdits.listLockedStatePaths(
			storyId,
			created.headNodeId,
		);
		expect(lockedPaths).toContainEqual(["item", "零三号铜钥匙", "holder"]);
		const blockedAttempt = commitGuardedLedgerWrites(store, {
			storyId,
			nodeId: created.headNodeId,
			priority: "background_settler",
			source: "settler",
			writer: "test-settler",
			proposals: [
				{
					path: ["item", "零三号铜钥匙", "holder"],
					op: "set",
					value: "已被后台误改",
				},
			],
		});
		expect(blockedAttempt.accepted).toHaveLength(0);
		expect(blockedAttempt.rejected[0]?.code).toBe("player_lock");

		// 导演剧情线与候选推进方向
		expect(store.readDirectorLineStates(created.headNodeId)).toHaveLength(3);
		expect(store.listDirectorCandidateActions(created.headNodeId)).toHaveLength(
			3,
		);

		// 声明式安全舞台面板（无 HTML / JS）立即可投影
		const defs = readStoryStagePanelDefinitions(store, storyId);
		expect(defs).not.toBeNull();
		const panels = resolveStoryStagePanels(
			store,
			storyId,
			created.headNodeId,
			defs ?? undefined,
		);
		expect(panels).toHaveLength(1);
		expect(panels[0]?.sections.length).toBeGreaterThanOrEqual(3);
		const allWidgetItemCount = panels[0]?.sections.reduce(
			(total, section) =>
				total +
				section.widgets.reduce(
					(sectionTotal, widget) => sectionTotal + widget.items.length,
					0,
				),
			0,
		);
		expect(allWidgetItemCount).toBeGreaterThanOrEqual(10);

		// 示范 Trace 让上下文检视器与故事缓存观测立即可看，但不污染全局真实用量统计
		const breakdown = readContextBreakdown(store, created.headNodeId);
		expect(breakdown).not.toBeNull();
		expect(breakdown?.categories.length).toBeGreaterThanOrEqual(3);

		const cacheHistory = readStoryCacheHistory(store, storyId);
		expect(cacheHistory.points).toHaveLength(4);
		expect(cacheHistory.savedInputTokens).toBeGreaterThan(0);

		const globalUsage = store.queryUsageStats({
			days: 30,
			nowMs: Date.parse("2026-12-07T10:05:00.000Z"),
		});
		expect(globalUsage.totalCalls).toBe(0);

		// 0-LLM：未排入任何后台模型任务；重复调用生成独立副本
		expect(store.listBackgroundJobs({ storyId })).toHaveLength(0);
		const second = createDemoStory(store);
		expect(second.story.id).not.toBe(storyId);
	});
});
