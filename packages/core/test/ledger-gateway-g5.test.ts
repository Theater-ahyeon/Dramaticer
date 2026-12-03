import { describe, expect, it } from "vitest";
import {
	type BackgroundJob,
	type GuardedLedgerRejection,
	LEDGER_PATH_GUIDE,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	PendingLedgerView,
	SETTLE_JOB_KIND,
	type StoryStore,
	commitGuardedLedgerWrites,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createSceneLogHandler,
	createSettleHandler,
	createStaticSlotProvider,
	diffVolatileFieldOverwrites,
	editState,
	readLedger,
	runChatTurn,
	stateTargetOfPath,
	validateLedgerDiff,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const FIXED_NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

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

function createFakeClient(replies: readonly string[]): {
	readonly client: LlmClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmClient = {
		async complete(request) {
			requests.push(request);
			const reply = replies[requests.length - 1];
			if (reply === undefined) throw new Error("假客户端没有更多回复");
			return llmResult(reply);
		},
	};
	return { client, requests };
}

function jobFor(kind: string, nodeId: string): BackgroundJob {
	return {
		id: 1,
		storyId: "s1",
		nodeId,
		kind,
		status: "running",
		attempts: 1,
		lastError: null,
		createdAt: new Date(FIXED_NOW).toISOString(),
		startedAt: new Date(FIXED_NOW).toISOString(),
		finishedAt: null,
	};
}

/** 构造一条连续 6 层助手楼（a1..a6）的故事主线。 */
function seedSixFloors(store: StoryStore): readonly string[] {
	store.createStory({ id: "s1", title: "G5 契约故事" });
	const assistantIds: string[] = [];
	let parentId: string | null = null;
	for (let i = 1; i <= 6; i += 1) {
		if (i > 1) {
			const userId = `u${i}`;
			store.appendNode({
				id: userId,
				storyId: "s1",
				parentId,
				role: "user",
				raw: `第 ${i} 轮行动。`,
			});
			parentId = userId;
		}
		const assistantId = `a${i}`;
		store.appendNode({
			id: assistantId,
			storyId: "s1",
			parentId,
			role: "assistant",
			raw: `第 ${i} 楼：林雪站在檐下，换了外衣，衣袖被树枝划破。`,
		});
		assistantIds.push(assistantId);
		parentId = assistantId;
	}
	return assistantIds;
}

describe("G5：schema 与 LEDGER_PATH_GUIDE 扩展（injuries/mood/posture）", () => {
	it("合法支持 injuries 字符串数组（含 []）、injuries.<slug>、mood、posture 并拒绝非法形态", () => {
		const valid = [
			{
				path: ["character", "林雪", "injuries"],
				op: "set" as const,
				value: ["左肩擦伤", "右腕扭伤"],
			},
			{
				path: ["character", "林雪", "injuries"],
				op: "set" as const,
				value: [],
			},
			{
				path: ["character", "林雪", "injuries"],
				op: "delete" as const,
			},
			{
				path: ["character", "林雪", "injuries", "left_shoulder"],
				op: "set" as const,
				value: "左肩剑伤",
			},
			{
				path: ["character", "林雪", "injuries", "left_shoulder"],
				op: "delete" as const,
			},
			{
				path: ["character", "林雪", "mood"],
				op: "set" as const,
				value: "戒备",
			},
			{
				path: ["character", "林雪", "posture"],
				op: "set" as const,
				value: "倚窗而立",
			},
		];
		for (const diff of valid) {
			expect(() => validateLedgerDiff(diff), diff.path.join(".")).not.toThrow();
		}

		const invalid = [
			{
				path: ["character", "林雪", "injuries"],
				op: "set" as const,
				value: "左肩擦伤",
			},
			{
				path: ["character", "林雪", "injuries"],
				op: "set" as const,
				value: [""],
			},
			{
				path: ["character", "林雪", "injuries"],
				op: "set" as const,
				value: { left: "左肩擦伤" },
			},
			{
				path: ["character", "林雪", "injuries", "left", "extra"],
				op: "set" as const,
				value: "多一段",
			},
			{
				path: ["character", "林雪", "mood"],
				op: "set" as const,
				value: "   ",
			},
			{
				path: ["character", "林雪", "posture"],
				op: "set" as const,
				value: 42,
			},
		];
		for (const diff of invalid) {
			expect(() => validateLedgerDiff(diff), diff.path.join(".")).toThrow();
		}

		const guide = LEDGER_PATH_GUIDE.join("\n");
		expect(guide).toContain("injuries");
		expect(guide).toContain("injuries.<");
		expect(guide).toContain("mood");
		expect(guide).toContain("posture");
	});
});

describe("G5：玩家锁跨 5 楼零覆盖（全四通道 + 父级子树锁）", () => {
	it("锁定叶路径 character.林雪.outfit 后，连续 5 楼全通道覆盖次数 = 0 且记入 memory_rejections 与 Trace", async () => {
		const { store } = openTempStore();
		const [a1, a2, a3, a4, a5, a6] = seedSixFloors(store) as [
			string,
			string,
			string,
			string,
			string,
			string,
		];
		editState(store, "s1", a1, ["character", "林雪", "outfit"], "素白长袍");

		// 第 2 楼：settle 通道试图改写被锁的 outfit，同时修改未锁的 mood（只结算 a1..a2，保留 a3 给 scene_log）
		const settleClient = createFakeClient([
			JSON.stringify([
				{
					nodeId: a2,
					diffs: [
						{
							path: ["character", "林雪", "outfit"],
							op: "set",
							value: "黑衣",
							confidence: 0.9,
						},
						{
							path: ["character", "林雪", "mood"],
							op: "set",
							value: "警觉",
							confidence: 0.8,
						},
					],
				},
			]),
		]);
		await createSettleHandler({ windowSize: 2 })({
			store,
			client: settleClient.client,
			job: jobFor(SETTLE_JOB_KIND, a2),
		});
		expect(readLedger(store, a2, ["character", "林雪", "outfit"])).toBe(
			"素白长袍",
		);
		expect(readLedger(store, a2, ["character", "林雪", "mood"])).toBe("警觉");
		expect(
			store
				.getLedgerSettlement(a2)
				?.repairs.some(
					(r) =>
						r.action === "conflict" &&
						r.path.join(".") === "character.林雪.outfit",
				),
		).toBe(true);

		// 第 3 楼：scene_log 通道试图改写被锁的 outfit，同时写入未锁的 posture
		const sceneLogClient = createFakeClient([
			JSON.stringify({
				beat: "换装试探",
				states: [
					{
						path: ["character", "林雪", "outfit"],
						op: "set",
						value: "绯红披风",
						confidence: 0.9,
						sourceQuote: "换了外衣",
					},
					{
						path: ["character", "林雪", "posture"],
						op: "set",
						value: "扶栏远眺",
						confidence: 0.8,
						sourceQuote: "林雪站在檐下",
					},
				],
				present: ["林雪"],
				sceneEnds: false,
			}),
		]);
		await createSceneLogHandler()({
			store,
			client: sceneLogClient.client,
			job: jobFor("scene_log", a3),
		});
		expect(readLedger(store, a3, ["character", "林雪", "outfit"])).toBe(
			"素白长袍",
		);
		expect(readLedger(store, a3, ["character", "林雪", "posture"])).toBe(
			"扶栏远眺",
		);
		expect(
			store
				.getSceneLog(a3)
				?.repairs.some((r) => r.path.join(".") === "character.林雪.outfit"),
		).toBe(true);

		// 第 4 楼：PendingLedgerView 通道试图改写被锁的 outfit
		const pending = PendingLedgerView.open(store, a4);
		pending.stage(
			[
				{ path: ["character", "林雪", "outfit"], op: "set", value: "粗布短打" },
				{ path: ["character", "林雪", "location"], op: "set", value: "回廊" },
			],
			"settler",
		);
		const pendingCommit = pending.commit({ storyId: "s1", source: "settler" });
		expect(pendingCommit.accepted.map((d) => d.path)).toEqual([
			["character", "林雪", "location"],
		]);
		expect(pendingCommit.rejected).toHaveLength(1);
		expect(pendingCommit.rejected[0]?.path).toEqual([
			"character",
			"林雪",
			"outfit",
		]);
		expect(readLedger(store, a4, ["character", "林雪", "outfit"])).toBe(
			"素白长袍",
		);

		// 第 5 楼：沙箱 writeState 经统一网关试图改写被锁的 outfit
		const sandboxTrace: GuardedLedgerRejection[] = [];
		const sandboxOutcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: a5,
			priority: "rule_extension",
			source: "settler",
			writer: "楼层渲染插件 native-panel",
			onRejection: (r) => sandboxTrace.push(r),
			proposals: [
				{ path: ["character", "林雪", "outfit"], op: "set", value: "锦缎礼服" },
			],
		});
		expect(sandboxOutcome.accepted).toEqual([]);
		expect(sandboxOutcome.rejected[0]).toMatchObject({
			code: "player_lock",
			lockingPrefix: ["character", "林雪", "outfit"],
		});
		expect(sandboxTrace).toHaveLength(1);
		expect(readLedger(store, a5, ["character", "林雪", "outfit"])).toBe(
			"素白长袍",
		);

		// 第 6 楼：反向整对象删除 ["character", "林雪"] 同样被子锁拦下
		const reverseOutcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: a6,
			priority: "background_settler",
			source: "settler",
			writer: "settle",
			proposals: [{ path: ["character", "林雪"], op: "delete" }],
		});
		expect(reverseOutcome.accepted).toEqual([]);
		expect(reverseOutcome.rejected[0]).toMatchObject({
			code: "player_lock",
			lockingPrefix: ["character", "林雪", "outfit"],
		});
		expect(readLedger(store, a6, ["character", "林雪", "outfit"])).toBe(
			"素白长袍",
		);

		// 连续 5 楼（a2..a6）对 outfit 的覆盖次数 = 0，5 次尝试全部记入 memory_rejections
		for (const nodeId of [a2, a3, a4, a5, a6]) {
			const outfitDiffs = store
				.getStateDiffs(nodeId)
				.filter(
					(d) =>
						d.path.join(".") === "character.林雪.outfit" ||
						d.path.join(".") === "character.林雪",
				);
			expect(outfitDiffs).toEqual([]);
		}
		const rejections = store.listMemoryRejections("s1", 20);
		expect(rejections).toHaveLength(5);
		expect(rejections.every((item) => item.reason.includes("锁定"))).toBe(true);
	});

	it("锁定父路径 character.林雪 拦截其下全部子树字段，兄弟分支不受影响", () => {
		const { store } = openTempStore();
		const [a1, a2, a3, a4, a5, a6] = seedSixFloors(store) as [
			string,
			string,
			string,
			string,
			string,
			string,
		];
		store.ports.playerEdits.savePlayerEdit({
			storyId: "s1",
			nodeId: a2,
			kind: "state",
			target: stateTargetOfPath(["character", "林雪"]),
			value: null,
			locked: true,
			source: "player",
		});

		for (const nodeId of [a2, a3, a4, a5, a6]) {
			const outcome = commitGuardedLedgerWrites(store, {
				storyId: "s1",
				nodeId,
				priority: "rule_extension",
				proposals: [
					{ path: ["character", "林雪", "outfit"], op: "set", value: "新衣" },
					{
						path: ["character", "林雪", "injuries"],
						op: "set",
						value: ["擦伤"],
					},
					{
						path: ["character", "林雪", "injuries", "cut"],
						op: "set",
						value: "划伤",
					},
					{ path: ["character", "林雪", "mood"], op: "set", value: "平静" },
					{ path: ["character", "卫宫", "outfit"], op: "set", value: "校服" },
				],
			});
			expect(outcome.accepted.map((d) => d.path)).toEqual([
				["character", "卫宫", "outfit"],
			]);
			expect(outcome.rejected).toHaveLength(4);
			expect(
				outcome.rejected.every(
					(r) =>
						r.code === "player_lock" &&
						r.lockingPrefix?.join(".") === "character.林雪",
				),
			).toBe(true);
		}
		expect(readLedger(store, a6, ["character", "林雪"])).toBeUndefined();

		// 兄弟分支从 a1 分叉，没有 a2 上的父锁，可正常写入
		const sibling = store.appendNode({
			id: "a2-alt",
			storyId: "s1",
			parentId: a1,
			role: "assistant",
			raw: "另一条分支。",
		});
		const altOutcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: sibling.id,
			priority: "background_settler",
			proposals: [
				{ path: ["character", "林雪", "outfit"], op: "set", value: "灰袍" },
			],
		});
		expect(altOutcome.accepted).toHaveLength(1);
		expect(readLedger(store, sibling.id, ["character", "林雪", "outfit"])).toBe(
			"灰袍",
		);
	});
});

describe("G5：领域中性写域隔离与四级静态优先级组合场景", () => {
	it("allowedPrefixes: ['mvu'] 硬拒绝 character.林雪.outfit，放行未锁 mvu.*", () => {
		const { store } = openTempStore();
		const [a1, a2] = seedSixFloors(store) as [string, string];
		editState(store, "s1", a1, ["mvu", "locked_stat"], 100);

		const trace: GuardedLedgerRejection[] = [];
		const outcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: a2,
			priority: "rule_extension",
			source: "settler",
			allowedPrefixes: ["mvu"],
			writer: "rule-mvu",
			onRejection: (r) => trace.push(r),
			proposals: [
				{ path: ["character", "林雪", "outfit"], op: "set", value: "盗改" },
				{ path: ["scene", "current", "place"], op: "set", value: "越界" },
				{ path: ["mvu", "locked_stat"], op: "set", value: 999 },
				{ path: ["mvu", "hp"], op: "set", value: 80 },
			],
		});

		expect(outcome.accepted.map((d) => d.path)).toEqual([["mvu", "hp"]]);
		expect(readLedger(store, a2, ["mvu", "hp"])).toBe(80);
		expect(readLedger(store, a2, ["mvu", "locked_stat"])).toBe(100);
		expect(readLedger(store, a2, ["character", "林雪"])).toBeUndefined();
		expect(trace.map((r) => [r.path.join("."), r.code])).toEqual([
			["character.林雪.outfit", "scope_violation"],
			["scene.current.place", "scope_violation"],
			["mvu.locked_stat", "player_lock"],
		]);
		expect(store.listMemoryRejections("s1", 10)).toHaveLength(3);
	});

	it("G5 组合场景：锁 outfit + 不锁 injuries + 同楼规则扩展与后台结算同时提议修改两者", () => {
		const { store } = openTempStore();
		const [a1, a2] = seedSixFloors(store) as [string, string];
		editState(store, "s1", a1, ["character", "林雪", "outfit"], "素白长袍");

		const trace: GuardedLedgerRejection[] = [];
		const outcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: a2,
			onRejection: (r) => trace.push(r),
			proposals: [
				// 后台结算器先提交（检验优先级不依赖提交顺序）
				{
					path: ["character", "林雪", "outfit"],
					op: "set",
					value: "结算器想改的红衣",
					priority: "background_settler",
					source: "settler",
					writer: "background_settler",
				},
				{
					path: ["character", "林雪", "injuries"],
					op: "set",
					value: ["轻微擦伤"],
					priority: "background_settler",
					source: "settler",
					writer: "background_settler",
				},
				// 确定性规则扩展后提交：outfit 仍被玩家锁挡下，injuries 凭借高优先级胜出
				{
					path: ["character", "林雪", "outfit"],
					op: "set",
					value: "规则扩展想改的铠甲",
					priority: "rule_extension",
					source: "settler",
					writer: "rule_extension",
				},
				{
					path: ["character", "林雪", "injuries"],
					op: "set",
					value: ["右臂剑伤"],
					priority: "rule_extension",
					source: "settler",
					writer: "rule_extension",
				},
				// 同楼玩家手动编辑（第 2 级）胜过规则扩展（第 3 级）
				{
					path: ["character", "林雪", "mood"],
					op: "set",
					value: "冷静克制",
					priority: "player_edit",
					source: "player",
					writer: "player_edit",
				},
				{
					path: ["character", "林雪", "mood"],
					op: "set",
					value: "慌张",
					priority: "rule_extension",
					source: "settler",
					writer: "rule_extension",
				},
			],
		});

		expect(readLedger(store, a2, ["character", "林雪", "outfit"])).toBe(
			"素白长袍",
		);
		expect(readLedger(store, a2, ["character", "林雪", "injuries"])).toEqual([
			"右臂剑伤",
		]);
		expect(readLedger(store, a2, ["character", "林雪", "mood"])).toBe(
			"冷静克制",
		);
		expect(outcome.accepted.map((d) => d.path)).toEqual([
			["character", "林雪", "injuries"],
			["character", "林雪", "mood"],
		]);
		expect(trace.map((r) => [r.path.join("."), r.code, r.writer])).toEqual([
			["character.林雪.outfit", "player_lock", "background_settler"],
			["character.林雪.outfit", "player_lock", "rule_extension"],
			["character.林雪.injuries", "priority_conflict", "background_settler"],
			["character.林雪.mood", "priority_conflict", "rule_extension"],
		]);
		expect(store.listMemoryRejections("s1", 10)).toHaveLength(4);
	});
});

describe("G5：后台易变字段全量覆写差分（不叠罗汉）与前台主模型零强约束（I13）", () => {
	it("scene_log 连续替换 injuries/outfit/mood/posture 与痊愈 [] 不残留旧值，且单条 injuries.<slug> 支持独立锁", async () => {
		const { store } = openTempStore();
		const [a1, a2, a3, a4] = seedSixFloors(store) as [
			string,
			string,
			string,
			string,
		];

		// 第 1 楼：写入旧伤、衣着、情绪、姿态
		const c1 = createFakeClient([
			JSON.stringify({
				beat: "负伤",
				states: [
					{
						path: ["character", "林雪", "injuries"],
						op: "set",
						value: ["旧伤"],
						confidence: 0.9,
						sourceQuote: "衣袖被树枝划破",
					},
					{
						path: ["character", "林雪", "outfit"],
						op: "set",
						value: "沾泥布衣",
						confidence: 0.9,
						sourceQuote: "换了外衣",
					},
					{
						path: ["character", "林雪", "mood"],
						op: "set",
						value: "惶恐",
						confidence: 0.8,
						sourceQuote: "林雪站在檐下",
					},
					{
						path: ["character", "林雪", "posture"],
						op: "set",
						value: "蜷缩",
						confidence: 0.8,
						sourceQuote: "林雪站在檐下",
					},
				],
				present: ["林雪"],
				sceneEnds: false,
			}),
		]);
		await createSceneLogHandler()({
			store,
			client: c1.client,
			job: jobFor("scene_log", a1),
		});
		expect(c1.requests[0]?.messages[0]?.content).toContain("完整新值");
		expect(readLedger(store, a1, ["character", "林雪"])).toEqual({
			injuries: ["旧伤"],
			outfit: "沾泥布衣",
			mood: "惶恐",
			posture: "蜷缩",
		});

		// 第 2 楼：替换成新擦伤与新衣着，旧伤不叠罗汉
		const c2 = createFakeClient([
			JSON.stringify({
				beat: "包扎",
				states: [
					{
						path: ["character", "林雪", "injuries"],
						op: "set",
						value: ["新擦伤"],
						confidence: 0.9,
						sourceQuote: "衣袖被树枝划破",
					},
					{
						path: ["character", "林雪", "outfit"],
						op: "set",
						value: "干爽素袍",
						confidence: 0.9,
						sourceQuote: "换了外衣",
					},
					{
						path: ["character", "林雪", "mood"],
						op: "set",
						value: "平静",
						confidence: 0.9,
						sourceQuote: "林雪站在檐下",
					},
					{
						path: ["character", "林雪", "posture"],
						op: "set",
						value: "挺直",
						confidence: 0.9,
						sourceQuote: "林雪站在檐下",
					},
				],
				present: ["林雪"],
				sceneEnds: false,
			}),
		]);
		await createSceneLogHandler()({
			store,
			client: c2.client,
			job: jobFor("scene_log", a2),
		});
		expect(readLedger(store, a2, ["character", "林雪"])).toEqual({
			injuries: ["新擦伤"],
			outfit: "干爽素袍",
			mood: "平静",
			posture: "挺直",
		});

		// 第 3 楼：痊愈 []，重复未变的 outfit 自动去重不落冗余 diff
		const c3 = createFakeClient([
			JSON.stringify({
				beat: "痊愈",
				states: [
					{
						path: ["character", "林雪", "injuries"],
						op: "set",
						value: [],
						confidence: 0.9,
						sourceQuote: "林雪站在檐下",
					},
					{
						path: ["character", "林雪", "outfit"],
						op: "set",
						value: "干爽素袍",
						confidence: 0.9,
						sourceQuote: "换了外衣",
					},
				],
				present: ["林雪"],
				sceneEnds: false,
			}),
		]);
		await createSceneLogHandler()({
			store,
			client: c3.client,
			job: jobFor("scene_log", a3),
		});
		expect(readLedger(store, a3, ["character", "林雪", "injuries"])).toEqual(
			[],
		);
		expect(store.getStateDiffs(a3).map((d) => d.path)).toEqual([
			["character", "林雪", "injuries"],
		]);

		// 稳定键字典 injuries.<slug>：锁其中一条伤势，后台输出新字典只删除未锁旧伤、新增新伤
		editState(
			store,
			"s1",
			a3,
			["character", "林雪", "injuries", "old_scar"],
			"旧剑疤",
		);
		commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: a3,
			priority: "background_settler",
			proposals: [
				{
					path: ["character", "林雪", "injuries", "bruise"],
					op: "set",
					value: "左颊淤青",
				},
			],
		});
		const expanded = diffVolatileFieldOverwrites(
			store.getStateSnapshot(a3).state,
			[
				{
					path: ["character", "林雪", "injuries"],
					op: "set" as const,
					value: { new_cut: "右手划伤" },
				},
			],
		);
		const a4Outcome = commitGuardedLedgerWrites(store, {
			storyId: "s1",
			nodeId: a4,
			priority: "background_settler",
			proposals: expanded,
		});
		expect(a4Outcome.rejected.map((r) => r.path)).toEqual([
			["character", "林雪", "injuries", "old_scar"],
		]);
		expect(readLedger(store, a4, ["character", "林雪", "injuries"])).toEqual({
			old_scar: "旧剑疤",
			new_cut: "右手划伤",
		});
	});

	it("I13：前台快速写法不强迫主模型输出结构化状态，纯文学正文照常落盘", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "快速纯正文" });
		store.appendNode({
			id: "n-root",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "檐下雨声绵密。",
		});
		let capturedSystem = "";
		const client: LlmStreamingClient = {
			async complete() {
				throw new Error("快速写法不应走 complete");
			},
			stream(request) {
				capturedSystem = request.messages
					.filter((m) => m.role === "system")
					.map((m) => m.content)
					.join("\n");
				const text = "林雪抬头看了你一眼，没有回答，只是把伞往你这边倾了倾。";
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
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "你扮演林雪。" }],
					"card:林雪",
				),
				history: createHistorySlotProvider(store, { limit: 10 }),
			},
			userText: "我替她接过伞柄。",
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});
		expect(turn.node.raw).toBe(
			"林雪抬头看了你一眼，没有回答，只是把伞往你这边倾了倾。",
		);
		expect(turn.stateDiffs).toEqual([]);
		expect(turn.trace.turnMode).toBe("fast");
		expect(capturedSystem).not.toContain("完整新值");
		expect(capturedSystem).not.toContain("injuries.<");
	});
});

describe("G5：UnitOfWork 与统一受守结算网关原子回滚集成", () => {
	it("事务内经网关写 state_diffs 与 memory_rejections 后中途抛错，整笔 100% 回滚", () => {
		const { store } = openTempStore();
		const [a1] = seedSixFloors(store) as [string];
		editState(store, "s1", a1, ["character", "林雪", "outfit"], "素白长袍");
		const beforeRejections = store.listMemoryRejections("s1", 50).length;

		expect(() =>
			store.uow.run(({ nodes }) => {
				const node = nodes.appendNode({
					id: "n-rollback",
					storyId: "s1",
					parentId: a1,
					role: "assistant",
					raw: "回滚测试楼层。",
				});
				const outcome = commitGuardedLedgerWrites(store, {
					storyId: "s1",
					nodeId: node.id,
					priority: "rule_extension",
					proposals: [
						{
							path: ["character", "林雪", "outfit"],
							op: "set",
							value: "被锁项",
						},
						{
							path: ["character", "林雪", "injuries"],
							op: "set",
							value: ["轻伤"],
						},
					],
				});
				expect(outcome.accepted).toHaveLength(1);
				expect(outcome.rejected).toHaveLength(1);
				throw new Error("模拟跨域提交中途故障");
			}),
		).toThrow("模拟跨域提交中途故障");

		expect(store.getNode("n-rollback")).toBeNull();
		expect(store.listMemoryRejections("s1", 50)).toHaveLength(beforeRejections);

		// 正常提交后，节点、已接受 diff 与拒收记录原子可见
		store.uow.run(({ nodes }) => {
			const node = nodes.appendNode({
				id: "n-commit",
				storyId: "s1",
				parentId: a1,
				role: "assistant",
				raw: "提交成功楼层。",
			});
			commitGuardedLedgerWrites(store, {
				storyId: "s1",
				nodeId: node.id,
				priority: "rule_extension",
				proposals: [
					{ path: ["character", "林雪", "outfit"], op: "set", value: "被锁项" },
					{
						path: ["character", "林雪", "injuries"],
						op: "set",
						value: ["轻伤"],
					},
				],
			});
		});
		expect(store.getNode("n-commit")).not.toBeNull();
		expect(readLedger(store, "n-commit", ["character", "林雪", "outfit"])).toBe(
			"素白长袍",
		);
		expect(
			readLedger(store, "n-commit", ["character", "林雪", "injuries"]),
		).toEqual(["轻伤"]);
		expect(store.listMemoryRejections("s1", 50)).toHaveLength(
			beforeRejections + 1,
		);
	});
});
