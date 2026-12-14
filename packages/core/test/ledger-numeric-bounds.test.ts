import { describe, expect, it } from "vitest";
import {
	type BackgroundJob,
	type LedgerNumericClampEvent,
	type LlmClient,
	type LlmResult,
	type LlmStreamingClient,
	PendingLedgerView,
	SETTLE_JOB_KIND,
	assertLedgerNumericBound,
	assertLedgerNumericBoundsMap,
	clampLedgerNumericValue,
	commitGuardedLedgerWrites,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createSettleHandler,
	createStaticSlotProvider,
	matchLedgerNumericBound,
	parseLedgerNumericBounds,
	readLedger,
	readStoryLedgerNumericBounds,
	runChatTurn,
	writeStoryLedgerNumericBounds,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const FIXED_NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

function llmResult(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: {
			promptTokens: 10,
			completionTokens: 20,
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
	};
}

function jobFor(nodeId: string): BackgroundJob {
	return {
		id: 1,
		storyId: "s1",
		nodeId,
		kind: SETTLE_JOB_KIND,
		status: "running",
		attempts: 1,
		lastError: null,
		createdAt: new Date(FIXED_NOW).toISOString(),
		startedAt: new Date(FIXED_NOW).toISOString(),
		finishedAt: null,
	};
}

describe("数值台账 0-LLM 护栏：校验、匹配与钳制纯逻辑", () => {
	it("校验规则边界并拒绝非法配置", () => {
		expect(
			assertLedgerNumericBound({ min: 0, max: 100, maxDeltaPerTurn: 10 }),
		).toEqual({ min: 0, max: 100, maxDeltaPerTurn: 10 });
		expect(() => assertLedgerNumericBound({})).toThrow(/至少需要设置/);
		expect(() => assertLedgerNumericBound({ min: 80, max: 20 })).toThrow(
			/不能大于/,
		);
		expect(() => assertLedgerNumericBound({ maxDeltaPerTurn: -5 })).toThrow(
			/不能为负数/,
		);
		expect(() =>
			assertLedgerNumericBoundsMap({ "mvu..hp": { min: 0 } }),
		).toThrow(/空路径段/);
		expect(
			parseLedgerNumericBounds({
				"mvu.hp": { min: 0, max: 100 },
				"bad.rule": { min: 10, max: 5 },
			}),
		).toEqual({
			"mvu.hp": { min: 0, max: 100 },
		});
	});

	it("精确路径优先于通配路径，且通配段越少优先级越高", () => {
		const bounds = assertLedgerNumericBoundsMap({
			"mvu.*.affection": { min: 0, max: 100, maxDeltaPerTurn: 10 },
			"mvu.林雪.affection": { min: 0, max: 100, maxDeltaPerTurn: 5 },
			"mvu.*.*": { min: 0, max: 999 },
		});
		expect(
			matchLedgerNumericBound(["mvu", "林雪", "affection"], bounds)?.pattern,
		).toBe("mvu.林雪.affection");
		expect(
			matchLedgerNumericBound(["mvu", "阿宁", "affection"], bounds)?.pattern,
		).toBe("mvu.*.affection");
		expect(
			matchLedgerNumericBound(["mvu", "阿宁", "gold"], bounds)?.pattern,
		).toBe("mvu.*.*");
		expect(matchLedgerNumericBound(["character", "林雪"], bounds)).toBeNull();
	});

	it("先限制单轮最大变动幅再裁剪硬上下限", () => {
		const up = clampLedgerNumericValue({
			path: ["mvu", "affection"],
			proposedValue: 90,
			previousValue: 10,
			pattern: "mvu.affection",
			bound: { min: 0, max: 100, maxDeltaPerTurn: 15 },
		});
		expect(up.clamped).toBe(true);
		expect(up.value).toBe(25);
		expect(up.reason).toContain("单轮增幅");

		const downAndFloor = clampLedgerNumericValue({
			path: ["mvu", "hp"],
			proposedValue: -50,
			previousValue: 5,
			pattern: "mvu.hp",
			bound: { min: 0, max: 100, maxDeltaPerTurn: 20 },
		});
		expect(downAndFloor.clamped).toBe(true);
		expect(downAndFloor.value).toBe(0);
		expect(downAndFloor.reason).toContain("低于下限 0");

		const firstInit = clampLedgerNumericValue({
			path: ["mvu", "hp"],
			proposedValue: 150,
			previousValue: undefined,
			pattern: "mvu.hp",
			bound: { min: 0, max: 100, maxDeltaPerTurn: 10 },
		});
		expect(firstInit.clamped).toBe(true);
		expect(firstInit.value).toBe(100);
	});
});

describe("数值台账 0-LLM 护栏：全通道唯一结算网关集成", () => {
	it("后台结算、MVU 窄端口与 PendingLedgerView 写入超界/暴涨时自动钳制并写入结算记录与审计日志，玩家编辑不受限", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "数值护栏测试" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "林雪初见主角，好感 10，生命 50。",
		});
		store.appendNode({
			id: "u2",
			storyId: "s1",
			parentId: "a1",
			role: "user",
			raw: "我递给她一杯热茶。",
		});
		store.appendNode({
			id: "a2",
			storyId: "s1",
			parentId: "u2",
			role: "assistant",
			raw: "林雪接过热茶，微微点头。",
		});
		store.appendNode({
			id: "u3",
			storyId: "s1",
			parentId: "a2",
			role: "user",
			raw: "继续交谈。",
		});
		store.appendNode({
			id: "a3",
			storyId: "s1",
			parentId: "u3",
			role: "assistant",
			raw: "她受了点轻伤。",
		});

		// 在 a1 建立初值
		commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: "a1",
			priority: "player_edit",
			source: "player",
			proposals: [
				{ path: ["mvu", "affection"], op: "set", value: 10 },
				{ path: ["mvu", "hp"], op: "set", value: 50 },
				{
					path: ["relation", "林雪", "主角", "inertia"],
					op: "set",
					value: 0.5,
				},
			],
		});

		// 配置故事级数值护栏并验证持久化读取
		writeStoryLedgerNumericBounds(store, "s1", {
			"mvu.affection": { min: 0, max: 100, maxDeltaPerTurn: 10 },
			"mvu.hp": { min: 0, max: 100, maxDeltaPerTurn: 20 },
			"relation.*.*.inertia": { min: 0, max: 1, maxDeltaPerTurn: 0.2 },
		});
		expect(readStoryLedgerNumericBounds(store, "s1")).toEqual({
			"mvu.affection": { min: 0, max: 100, maxDeltaPerTurn: 10 },
			"mvu.hp": { min: 0, max: 100, maxDeltaPerTurn: 20 },
			"relation.*.*.inertia": { min: 0, max: 1, maxDeltaPerTurn: 0.2 },
		});

		// 1a. D10：LLM 结算器试图写 mvu.* 一律丢弃并记入 repairs 与 memory_rejections
		const settleClient: LlmClient = {
			async complete() {
				return llmResult(
					JSON.stringify([
						{
							nodeId: "a2",
							diffs: [
								{
									path: ["mvu", "affection"],
									op: "set",
									value: 95,
									confidence: 0.9,
								},
								{
									path: ["mvu", "hp"],
									op: "set",
									value: -30,
									confidence: 0.9,
								},
							],
						},
					]),
				);
			},
		};
		await createSettleHandler({ windowSize: 2 })({
			store,
			client: settleClient,
			job: jobFor("a2"),
		});
		expect(readLedger(store, "a2", ["mvu", "affection"])).toBe(10);
		expect(readLedger(store, "a2", ["mvu", "hp"])).toBe(50);
		const settlement = store.getLedgerSettlement("a2");
		expect(
			settlement?.repairs.filter(
				(repair) =>
					repair.action === "delete" &&
					repair.reason.includes("dropped_external_namespace_write"),
			),
		).toHaveLength(2);

		// 1b. 后台场末深线（scene_review）写入原生数值字段 relation.*.*.inertia 时自动钳制
		const reviewClamps: LedgerNumericClampEvent[] = [];
		const reviewOutcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: "a2",
			priority: "background_settler",
			source: "settler",
			writer: "scene_review",
			onClamp: (ev) => reviewClamps.push(ev),
			proposals: [
				{
					path: ["relation", "林雪", "主角", "inertia"],
					op: "set",
					value: 0.95,
				},
			],
		});
		expect(reviewOutcome.accepted[0]?.value).toBeCloseTo(0.7, 6);
		expect(reviewClamps).toHaveLength(1);

		// 2. MVU 仅传窄端口（ledgerDiffs + playerEdits + recordMemoryRejection），同样自动读取规则并钳制
		const mvuClamps: LedgerNumericClampEvent[] = [];
		const mvuOutcome = commitGuardedLedgerWrites(
			{
				ports: {
					ledgerDiffs: store.ports.ledgerDiffs,
					playerEdits: store.ports.playerEdits,
				},
				recordMemoryRejection: (rec) => store.recordMemoryRejection(rec),
			},
			{
				storyId: "s1",
				nodeId: "a3",
				priority: "rule_extension",
				source: "settler",
				writer: "compat.st-mvu",
				allowedPrefixes: ["mvu"],
				onClamp: (ev) => mvuClamps.push(ev),
				proposals: [{ path: ["mvu", "hp"], op: "set", value: -99 }],
			},
		);
		expect(mvuOutcome.accepted).toHaveLength(1);
		expect(mvuOutcome.accepted[0]?.value).toBe(30); // 50 - 20 = 30
		expect(mvuClamps).toHaveLength(1);
		expect(mvuClamps[0]).toMatchObject({
			originalValue: -99,
			clampedValue: 30,
			previousValue: 50,
			writer: "compat.st-mvu",
		});

		// 3. PendingLedgerView 同样经过唯一结算网关自动钳制
		const pending = PendingLedgerView.open(store, "a3", ["mvu"]);
		pending.stage(
			[{ path: ["mvu", "affection"], op: "set", value: 999 }],
			"settler",
		);
		const pendingCommit = pending.commit({ storyId: "s1", source: "settler" });
		expect(pendingCommit.accepted[0]?.value).toBe(20); // 10 + 10 = 20
		expect(pendingCommit.clamped).toHaveLength(1);

		// 4. 玩家手动编辑不受数值护栏限制（保留玩家主权）
		const playerOutcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: "a3",
			priority: "player_edit",
			source: "player",
			proposals: [{ path: ["mvu", "affection"], op: "set", value: 88 }],
		});
		expect(playerOutcome.clamped).toEqual([]);
		expect(readLedger(store, "a3", ["mvu", "affection"])).toBe(88);

		// 审计日志记录了全部 state_clamp 事件
		const clampLogs = store
			.listMemoryRejections("s1", 20)
			.filter((entry) => entry.kind === "state_clamp");
		expect(clampLogs.length).toBeGreaterThanOrEqual(3);
	});

	it("回合直写与 worldGuards 写入触发数值护栏时自动钳制并写入 TurnTrace.ledgerClamps", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "回合护栏" });
		store.appendNode({
			id: "root",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: "root",
			priority: "player_edit",
			source: "player",
			proposals: [
				{ path: ["mvu", "affection"], op: "set", value: 15 },
				{ path: ["mvu", "sanity"], op: "set", value: 60 },
			],
		});
		writeStoryLedgerNumericBounds(store, "s1", {
			"mvu.affection": { min: 0, max: 100, maxDeltaPerTurn: 5 },
			"mvu.sanity": { min: 0, max: 100, maxDeltaPerTurn: 10 },
		});

		const text =
			'她轻笑了一声。\n<state_update>{"path":["mvu","affection"],"op":"set","value":95,"reason":"突然心动"}</state_update>';
		const client: LlmStreamingClient = {
			async complete() {
				return llmResult(text);
			},
			stream() {
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: text });
					return llmResult(text);
				});
			},
		};

		const turn = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "向她挥手",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			structuredOutput: "text-tags",
			budgetTokens: 2_000,
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "你扮演林雪。" }],
					"card:林雪",
				),
				history: createHistorySlotProvider(store, { limit: 10 }),
			},
			worldGuards: [
				{
					pluginId: "mock-mvu-guard",
					allowedPrefixes: ["mvu"],
					priority: "rule_extension",
					onAfterAssistantTurn({ storyId, nodeId, ports }) {
						commitGuardedLedgerWrites(
							{
								ports: {
									ledgerDiffs: ports.ledgerDiffs,
									playerEdits: ports.playerEdits,
								},
								recordMemoryRejection: (rec) =>
									ports.scenes.recordMemoryRejection(rec),
							},
							{
								storyId,
								nodeId,
								priority: "rule_extension",
								source: "settler",
								writer: "mock-mvu-guard",
								allowedPrefixes: ["mvu"],
								proposals: [{ path: ["mvu", "sanity"], op: "set", value: -20 }],
							},
						);
						return {
							plugin: "mock-mvu-guard",
							durationMs: 1,
							outcome: "ok",
							reason: null,
						};
					},
				},
			],
		});

		expect(readLedger(store, turn.node.id, ["mvu", "affection"])).toBe(20);
		expect(readLedger(store, turn.node.id, ["mvu", "sanity"])).toBe(50);
		const savedTrace = store.getTurnTrace(turn.node.id);
		expect(savedTrace?.ledgerClamps).toHaveLength(2);
		expect(savedTrace?.ledgerClamps?.[0]).toMatchObject({
			path: ["mvu", "affection"],
			originalValue: 95,
			clampedValue: 20,
			writer: "model",
		});
		expect(savedTrace?.ledgerClamps?.[1]).toMatchObject({
			path: ["mvu", "sanity"],
			originalValue: -20,
			clampedValue: 50,
			writer: "mock-mvu-guard",
		});
	});
});
