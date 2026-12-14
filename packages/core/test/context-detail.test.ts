import { describe, expect, it } from "vitest";
import {
	type ContextSlotProviders,
	type LlmRequest,
	type LlmResult,
	type LlmStreamEvent,
	type LlmStreamingClient,
	type StoryStore,
	type TurnTrace,
	assembleContext,
	clearQueuedContextReinjects,
	compileTurnContext,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createLoreConstantSlotProvider,
	createLoreDynamicSlotProvider,
	createStaticSlotProvider,
	enqueueContextReinject,
	readContextBreakdown,
	readNodeContextDetail,
	readQueuedContextReinjects,
	regenerateAssistantTurn,
	removeContextReinject,
	runChatTurn,
	saveContextPack,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 120,
	completionTokens: 30,
	totalTokens: 150,
	reasoningTokens: 0,
	cachedTokens: 80,
};

function createRecordingClient(options?: {
	readonly failOnTurn?: number;
}): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	let attempts = 0;
	const client: LlmStreamingClient = {
		async complete() {
			throw new Error("本测试不使用 complete");
		},
		stream(request) {
			attempts += 1;
			if (options?.failOnTurn === attempts) {
				return createEventStream(async () => {
					throw new Error("模拟网络中断");
				});
			}
			const turnNo = requests.length + 1;
			requests.push(request);
			const text = `第 ${turnNo} 轮正文：雾气漫过石阶。`;
			const result: LlmResult = {
				text,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-model",
				channel: "fake-channel",
				usage: USAGE,
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: { text, reasoning: "" },
			};
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: text });
				return result;
			});
		},
	};
	return { client, requests };
}

function seedStoryWithLore(store: StoryStore): {
	readonly rootId: string;
	readonly userId: string;
	readonly assistantId: string;
} {
	store.createStory({ id: "s1", title: "上下文详情测试" });
	const root = store.appendNode({
		id: "a0",
		storyId: "s1",
		parentId: null,
		role: "assistant",
		raw: "青石镇钟楼敲响第一声。",
	});
	const user = store.appendNode({
		id: "u1",
		storyId: "s1",
		parentId: root.id,
		role: "user",
		raw: "我走近钟楼，查看门上的旧徽记。",
	});
	const assistant = store.appendNode({
		id: "a1",
		storyId: "s1",
		parentId: user.id,
		role: "assistant",
		raw: "徽记在月光下泛着微弱铜光。",
	});
	store.insertLoreEntries([
		{
			id: "lore-const",
			storyId: "s1",
			name: "青石镇规矩",
			content: "午夜后禁止靠近钟楼三丈之内。",
			constant: true,
			source: "card:const",
		},
		{
			id: "lore-dyn",
			storyId: "s1",
			name: "旧徽记",
			content: "旧徽记属于十年前失踪的守夜人公会。",
			constant: false,
			keywords: ["徽记"],
			source: "card:dyn",
		},
	]);
	return { rootId: root.id, userId: user.id, assistantId: assistant.id };
}

describe("统一上下文全文、dropped 视图与一次性再注入", () => {
	it("lore_constant 与 lore_dynamic 均归属「设定」，并合并 context_packs 与 dropped/missing/conditionFalse", async () => {
		const { store } = openTempStore();
		const { userId, assistantId } = seedStoryWithLore(store);

		const template = {
			id: "detail-tpl",
			segments: [
				{
					id: "character",
					kind: "slot" as const,
					slot: "character" as const,
					priority: 95,
				},
				{
					id: "lore_constant",
					kind: "slot" as const,
					slot: "lore_constant" as const,
					priority: 90,
				},
				{
					id: "summary",
					kind: "slot" as const,
					slot: "summary" as const,
					priority: 88,
				},
				{
					id: "history",
					kind: "slot" as const,
					slot: "history" as const,
					priority: 100,
				},
				{
					id: "lore_dynamic",
					kind: "slot" as const,
					slot: "lore_dynamic" as const,
					priority: 80,
				},
				{
					id: "memory",
					kind: "slot" as const,
					slot: "memory" as const,
					priority: 10,
				},
				{
					id: "director",
					kind: "slot" as const,
					slot: "director" as const,
					priority: 50,
					when: { kind: "switch" as const, name: "director" },
				},
				{
					id: "protocol",
					kind: "static" as const,
					text: "写作契约：按角色人设推进剧情。",
					priority: 95,
				},
			],
		};

		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "主角：沈砚" }],
				"card:主角",
			),
			lore_constant: createLoreConstantSlotProvider(store),
			history: createHistorySlotProvider(store, { limit: 10 }),
			lore_dynamic: createLoreDynamicSlotProvider(store),
			memory: createStaticSlotProvider(
				[{ role: "system", content: "超长记忆片段".repeat(50) }],
				"memory:长片段",
			),
		};

		const assembled = await assembleContext({
			template,
			budgetTokens: 200,
			storyId: "s1",
			nodeId: userId,
			switches: { director: false },
			providers,
			tokenEstimator: (text) => text.length,
		});

		saveContextPack(store, {
			storyId: "s1",
			nodeId: userId,
			fingerprint: "fp-1",
			assembled,
		});

		const trace: TurnTrace = {
			storyId: "s1",
			nodeId: assistantId,
			parentNodeId: userId,
			templateId: template.id,
			turnMode: "fast",
			profile: "native",
			createdAt: "2026-12-03T00:00:00.000Z",
			context: assembled.trace,
			llm: {
				role: "writer",
				model: "fake-model",
				channel: null,
				stopReason: "stop",
				finishReason: "stop",
				truncations: [],
				usage: USAGE,
				attempts: 1,
				rounds: 1,
				cached: false,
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
			timing: { firstTokenMs: 10, durationMs: 50 },
			deep: null,
			run: null,
		};
		store.saveTurnTrace(trace);

		// readContextBreakdown 归类检查
		const breakdown = readContextBreakdown(store, assistantId);
		expect(breakdown).not.toBeNull();
		const loreCat = breakdown?.categories.find((c) => c.id === "lore");
		expect(loreCat?.label).toBe("设定");
		const loreLabels = (loreCat?.items ?? []).map((i) => i.label);
		expect(loreLabels.some((l) => l.includes("青石镇规矩"))).toBe(true);
		expect(loreLabels.some((l) => l.includes("旧徽记"))).toBe(true);
		expect(breakdown?.categories.find((c) => c.id === "other")).toBeDefined();

		// readNodeContextDetail 合并检查
		expect(readNodeContextDetail(store, "missing-node")).toBeNull();
		const detail = readNodeContextDetail(store, assistantId);
		expect(detail).not.toBeNull();
		if (detail === null) throw new Error("预期返回 detail");

		expect(detail.hasTrace).toBe(true);
		expect(detail.blocks.map((b) => b.zoneLabel)).toEqual([
			"冷前缀",
			"冷前缀",
			"对话历史",
			"热后缀",
			"写作要求",
		]);
		expect(
			detail.blocks.find((b) => b.segmentId === "lore_constant")?.messages[0]
				?.content,
		).toContain("青石镇规矩");
		expect(
			detail.blocks.find((b) => b.segmentId === "lore_dynamic")?.messages[0]
				?.content,
		).toContain("旧徽记");

		expect(detail.dropped).toHaveLength(1);
		expect(detail.dropped[0]).toMatchObject({
			segmentId: "memory",
			reason: "超出预算",
		});
		expect(detail.dropped[0]?.preview).toContain("超长记忆片段");
		expect(detail.missingSlots.map((m) => m.segmentId)).toEqual(["summary"]);
		expect(detail.missingSlots[0]?.reason).toBe("本轮无内容");
		expect(detail.conditionFalse.map((c) => c.segmentId)).toEqual(["director"]);
		expect(detail.conditionFalse[0]?.reason).toBe("条件未触发");
	});

	it("兼容历史无 preview、无 context_packs 的 Trace 与无 Trace 的楼层", () => {
		const { store } = openTempStore();
		const { rootId, userId, assistantId } = seedStoryWithLore(store);

		// 无 Trace 的开场节点优雅返回
		const noTrace = readNodeContextDetail(store, rootId);
		expect(noTrace).toMatchObject({
			nodeId: rootId,
			hasTrace: false,
			blocks: [],
			dropped: [],
		});

		// 历史 Trace（无 preview 字段、无 context_packs）
		store.saveTurnTrace({
			storyId: "s1",
			nodeId: assistantId,
			parentNodeId: userId,
			templateId: "legacy",
			turnMode: "fast",
			profile: "native",
			createdAt: "2026-12-01T00:00:00.000Z",
			context: {
				budgetTokens: 200,
				totalTokens: 50,
				entries: [
					{
						segmentId: "lore_dynamic",
						kind: "slot",
						slot: "lore_dynamic",
						source: "lore:1 条触发",
						priority: 78,
						tokens: 50,
						status: "included",
						items: [
							{
								label: "旧徽记",
								tokens: 50,
								source: { kind: "lore", id: "lore-dyn", name: "旧徽记" },
							},
						],
					},
					{
						segmentId: "memory",
						kind: "slot",
						slot: "memory",
						source: "memory:检索",
						priority: 40,
						tokens: 90,
						status: "budget-dropped",
					},
				],
			},
			llm: {
				role: "writer",
				model: "fake",
				channel: null,
				stopReason: "stop",
				finishReason: "stop",
				truncations: [],
				usage: USAGE,
				attempts: 1,
				rounds: 1,
				cached: false,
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
			timing: { firstTokenMs: 10, durationMs: 20 },
			deep: null,
			run: null,
		});

		const legacyDetail = readNodeContextDetail(store, assistantId);
		expect(legacyDetail?.hasTrace).toBe(true);
		expect(legacyDetail?.categories[0]?.id).toBe("lore");
		expect(legacyDetail?.blocks[0]?.messages[0]?.content).toBe("旧徽记");
		expect(legacyDetail?.dropped[0]?.preview).toBeNull();
		expect(legacyDetail?.dropped[0]?.reason).toBe("超出预算");
	});

	it("forceIncludeSegmentIds 在 selectWithinBudget 中优先选中已丢弃分段", async () => {
		const template = {
			id: "force-test",
			segments: [
				{
					id: "character",
					kind: "static" as const,
					text: "A".repeat(40),
					priority: 90,
				},
				{
					id: "situation",
					kind: "static" as const,
					text: "B".repeat(50),
					priority: 80,
				},
				{
					id: "memory",
					kind: "static" as const,
					text: "C".repeat(50),
					priority: 40,
				},
			],
		};

		const normal = await assembleContext({
			template,
			budgetTokens: 100,
			storyId: "s1",
			tokenEstimator: (t) => t.length,
		});
		expect(
			normal.trace.entries.find((e) => e.segmentId === "memory")?.status,
		).toBe("budget-dropped");

		const forced = await assembleContext({
			template,
			budgetTokens: 100,
			storyId: "s1",
			tokenEstimator: (t) => t.length,
			forceIncludeSegmentIds: ["memory"],
		});
		expect(
			forced.trace.entries.find((e) => e.segmentId === "memory")?.status,
		).toBe("included");
		expect(
			forced.trace.entries.find((e) => e.segmentId === "situation")?.status,
		).toBe("budget-dropped");
		expect(
			forced.trace.entries.find((e) => e.segmentId === "character")?.status,
		).toBe("included");
	});

	it("一次性再注入进入 hotSuffix、保持 G4 冷前缀字节不变，并在下轮提交后原子清空", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "G4 再注入" });
		store.appendNode({
			id: "root",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场白：雾气渐浓。",
		});
		const { client, requests } = createRecordingClient({ failOnTurn: 2 });
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "角色设定：沈砚" }],
				"card:沈砚",
			),
			history: createHistorySlotProvider(store, { limit: 10 }),
		};

		// 第 1 轮正常生成
		const turn1 = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我推开木门。",
			template,
			providers,
			budgetTokens: 16_000,
			structuredOutput: "text-tags",
			model: "fake-model",
		});
		const coldHash1 = turn1.trace.cache?.coldPrefixHash;
		const coldBytes1 = turn1.trace.cache?.prefixZones?.coldBytes;
		expect(coldHash1).toBeTruthy();

		// 排队一条补充内容再注入与一条不存在分段再注入
		enqueueContextReinject(store, "s1", {
			id: "custom-1",
			label: "门后线索",
			content: "门后木箱上刻着守夜人编号 07。",
		});
		expect(readQueuedContextReinjects(store, "s1")).toHaveLength(1);

		// 第 2 轮失败（模拟网络中断）：队列不能被清空！
		await expect(
			runChatTurn({
				store,
				client,
				storyId: "s1",
				userText: "再看一眼木箱。",
				template,
				providers,
				budgetTokens: 16_000,
				structuredOutput: "text-tags",
				model: "fake-model",
			}),
		).rejects.toThrow("模拟网络中断");
		expect(readQueuedContextReinjects(store, "s1")).toHaveLength(1);

		// 第 3 轮成功（在刚刚写入的 user 节点基础上或新回合）：生效且冷前缀字节不变
		const turn2 = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我拿起手电筒。",
			template,
			providers,
			budgetTokens: 16_000,
			structuredOutput: "text-tags",
			model: "fake-model",
		});

		// 队列已原子清空
		expect(readQueuedContextReinjects(store, "s1")).toEqual([]);
		// 第 3 轮模型请求中带入了再注入文本
		const req2 = requests[1];
		expect(
			req2?.messages.some((m) => m.content.includes("守夜人编号 07")),
		).toBe(true);
		// G4：coldPrefixHash 与 coldBytes 完全不变
		expect(turn2.trace.cache?.prefixZones?.coldHash).toBe(
			turn1.trace.cache?.prefixZones?.coldHash,
		);
		expect(turn2.trace.cache?.prefixZones?.coldBytes).toBe(coldBytes1);
		expect(turn2.trace.cache?.prefixRebuildReason).toBeNull();
		expect(turn2.trace.cache?.prefixStable).toBe(true);

		// 详情视图可看到 hotSuffix 里的该再注入段落
		const detail2 = readNodeContextDetail(store, turn2.node.id);
		const reinjectBlock = detail2?.blocks.find((b) =>
			b.segmentId.startsWith("reinject:"),
		);
		expect(reinjectBlock?.zone).toBe("hotSuffix");
		expect(reinjectBlock?.zoneLabel).toBe("热后缀");
		expect(reinjectBlock?.messages[0]?.content).toContain("守夜人编号 07");

		// 第 4 轮不再带入上一轮的一次性再注入
		const turn3 = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "继续往前走。",
			template,
			providers,
			budgetTokens: 16_000,
			structuredOutput: "text-tags",
			model: "fake-model",
		});
		const req3 = requests[2];
		expect(
			req3?.messages.some((m) => m.content.includes("守夜人编号 07")),
		).toBe(false);
		expect(turn3.trace.cache?.prefixZones?.coldHash).toBe(
			turn1.trace.cache?.prefixZones?.coldHash,
		);
	});

	it("同楼层重生成时也能让 queued segmentId 绕过旧 context_pack 生效并清空队列", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "重生成强制带入" });
		store.appendNode({
			id: "root",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		const { client, requests } = createRecordingClient();
		const template = {
			id: "tight-tpl",
			segments: [
				{
					id: "character",
					kind: "slot" as const,
					slot: "character" as const,
					priority: 95,
				},
				{
					id: "history",
					kind: "slot" as const,
					slot: "history" as const,
					priority: 100,
				},
				{
					id: "situation",
					kind: "slot" as const,
					slot: "situation" as const,
					priority: 80,
				},
				{
					id: "memory",
					kind: "slot" as const,
					slot: "memory" as const,
					priority: 20,
				},
				{ id: "protocol", kind: "static" as const, text: "契约", priority: 95 },
			],
		};
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "角色设定" }],
				"card:角色",
			),
			history: createHistorySlotProvider(store, { limit: 10 }),
			situation: createStaticSlotProvider(
				[
					{
						role: "system",
						content: "此刻局面内容：钟楼大门紧锁，雨声不断。".repeat(30),
					},
				],
				"situation:台账",
			),
			memory: createStaticSlotProvider(
				[
					{
						role: "system",
						content: "关键回忆：旧钥匙在井底的石砖缝隙中。".repeat(12),
					},
				],
				"memory:井底",
			),
		};

		// 预算只容得下 character + history + protocol + situation（或 memory 其一）
		const first = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我望向井口。",
			template,
			providers,
			budgetTokens: 450,
			structuredOutput: "text-tags",
			model: "fake-model",
		});
		// 校验第一轮中 memory 被丢弃
		const firstMem = first.trace.context.entries.find(
			(e) => e.segmentId === "memory",
		);
		expect(firstMem?.status).toBe("budget-dropped");
		expect(
			requests[0]?.messages.some((m) => m.content.includes("旧钥匙在井底")),
		).toBe(false);

		enqueueContextReinject(store, "s1", {
			segmentId: "memory",
			label: "记忆检索",
		});

		const regenerated = await regenerateAssistantTurn({
			store,
			client,
			storyId: "s1",
			assistantNodeId: first.node.id,
			template,
			providers,
			budgetTokens: 450,
			structuredOutput: "text-tags",
			model: "fake-model",
		});

		expect(
			regenerated.trace.context.entries.find((e) => e.segmentId === "memory")
				?.status,
		).toBe("included");
		expect(
			requests[1]?.messages.some((m) => m.content.includes("旧钥匙在井底")),
		).toBe(true);
		expect(readQueuedContextReinjects(store, "s1")).toEqual([]);
	});

	it("removeContextReinject 支持按 id 删除与清空全部", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "队列增删" });
		enqueueContextReinject(store, "s1", {
			id: "r1",
			label: "条目一",
			content: "甲",
		});
		enqueueContextReinject(store, "s1", {
			id: "r2",
			label: "条目二",
			segmentId: "memory",
		});
		expect(readQueuedContextReinjects(store, "s1")).toHaveLength(2);

		const left = removeContextReinject(store, "s1", "r1");
		expect(left.map((x) => x.id)).toEqual(["r2"]);

		const empty = removeContextReinject(store, "s1");
		expect(empty).toEqual([]);

		enqueueContextReinject(store, "s1", {
			id: "r3",
			label: "条目三",
			content: "丙",
		});
		clearQueuedContextReinjects(store, "s1");
		expect(readQueuedContextReinjects(store, "s1")).toEqual([]);
	});

	it("窄预算下强制带入 memory 不挤出冷前缀（G4 coldHash/coldBytes 恒定），且保留上下文包正文并在下次重生成时绕过复用", async () => {
		const { store } = openTempStore();
		const { userId } = seedStoryWithLore(store);
		const { client, requests } = createRecordingClient();
		const template = {
			id: "tight-cold-tpl",
			segments: [
				{
					id: "character",
					kind: "slot" as const,
					slot: "character" as const,
					priority: 95,
				},
				{
					id: "lore_constant",
					kind: "slot" as const,
					slot: "lore_constant" as const,
					priority: 90,
				},
				{
					id: "history",
					kind: "slot" as const,
					slot: "history" as const,
					priority: 100,
				},
				{
					id: "memory",
					kind: "slot" as const,
					slot: "memory" as const,
					priority: 20,
				},
				{
					id: "protocol",
					kind: "static" as const,
					text: "契约",
					priority: 95,
				},
			],
		};
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "角色设定：".repeat(25) }],
				"card:主角",
			),
			lore_constant: createLoreConstantSlotProvider(store),
			history: createHistorySlotProvider(store, { limit: 10 }),
			memory: createStaticSlotProvider(
				[
					{
						role: "system",
						content: "关键记忆：井底机关开启方式。".repeat(30),
					},
				],
				"memory:井底",
			),
		};

		// 先在刚好装下 character + lore_constant + history + protocol（含两轮新增历史余量）、但装不下 memory 的预算下运行第 1 轮
		const baseline = await assembleContext({
			template,
			budgetTokens: 20_000,
			storyId: "s1",
			nodeId: userId,
			providers,
		});
		const tightBudget =
			(baseline.trace.entries.find((e) => e.segmentId === "character")
				?.tokens ?? 0) +
			(baseline.trace.entries.find((e) => e.segmentId === "lore_constant")
				?.tokens ?? 0) +
			(baseline.trace.entries.find((e) => e.segmentId === "history")?.tokens ??
				0) +
			(baseline.trace.entries.find((e) => e.segmentId === "protocol")?.tokens ??
				0) +
			120;

		const turn1 = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我走向石井。",
			template,
			providers,
			budgetTokens: tightBudget,
			structuredOutput: "text-tags",
			model: "fake-model",
		});
		expect(
			turn1.trace.context.entries.find((e) => e.segmentId === "character")
				?.status,
		).toBe("included");
		expect(
			turn1.trace.context.entries.find((e) => e.segmentId === "lore_constant")
				?.status,
		).toBe("included");
		expect(
			turn1.trace.context.entries.find((e) => e.segmentId === "memory")?.status,
		).toBe("budget-dropped");

		const coldHash1 = turn1.trace.cache?.prefixZones?.coldHash;
		const coldBytes1 = turn1.trace.cache?.prefixZones?.coldBytes;
		expect(coldHash1).toBeTruthy();
		expect(coldBytes1).toBeGreaterThan(0);

		// 排队强制带入已被丢弃的 memory 分段（无显式 content）
		enqueueContextReinject(store, "s1", {
			segmentId: "memory",
			label: "记忆检索",
		});

		const turn2 = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我试着转动石环。",
			template,
			providers,
			budgetTokens: tightBudget,
			structuredOutput: "text-tags",
			model: "fake-model",
		});

		// G4：coldHash 与 coldBytes 严格不变，character/lore_constant 未被挤出
		expect(turn2.trace.cache?.prefixZones?.coldHash).toBe(coldHash1);
		expect(turn2.trace.cache?.prefixZones?.coldBytes).toBe(coldBytes1);
		expect(turn2.trace.cache?.prefixRebuildReason).not.toBe(
			"cold_prefix_changed",
		);
		expect(
			turn2.trace.context.entries.find((e) => e.segmentId === "character")
				?.status,
		).toBe("included");
		expect(
			turn2.trace.context.entries.find((e) => e.segmentId === "lore_constant")
				?.status,
		).toBe("included");
		expect(
			turn2.trace.context.entries.find((e) => e.segmentId === "memory")?.status,
		).toBe("included");
		expect(
			requests[1]?.messages.some((m) => m.content.includes("井底机关开启方式")),
		).toBe(true);

		// 上下文包应已落盘并标记 reinjected: true，readNodeContextDetail 保留全部区块正文
		const savedPack = store.getContextPack(turn2.userNode.id);
		expect(savedPack?.payload.reinjected).toBe(true);
		const detail2 = readNodeContextDetail(store, turn2.node.id);
		expect(detail2).not.toBeNull();
		for (const segId of [
			"character",
			"lore_constant",
			"history",
			"memory",
			"protocol",
		]) {
			const block = detail2?.blocks.find((b) => b.segmentId === segId);
			expect(block?.messages.length ?? 0).toBeGreaterThan(0);
		}
		expect(detail2?.blocks.find((b) => b.segmentId === "memory")?.zone).toBe(
			"hotSuffix",
		);

		// 队列已清空后对该楼重新生成：不得复用带 reinjected: true 的上下文包
		expect(readQueuedContextReinjects(store, "s1")).toEqual([]);
		const regen = await regenerateAssistantTurn({
			store,
			client,
			storyId: "s1",
			assistantNodeId: turn2.node.id,
			template,
			providers,
			budgetTokens: tightBudget,
			structuredOutput: "text-tags",
			model: "fake-model",
		});
		expect(
			regen.trace.context.entries.find((e) => e.segmentId === "memory")?.status,
		).toBe("budget-dropped");
		expect(
			requests[2]?.messages.some((m) => m.content.includes("井底机关开启方式")),
		).toBe(false);
		expect(store.getContextPack(turn2.userNode.id)?.payload.reinjected).toBe(
			undefined,
		);
	});

	it("曾被丢弃的冷前缀分段 lore_constant 被强制带入时落入 hotSuffix，不改动 coldHash/coldBytes", async () => {
		const { store } = openTempStore();
		const { userId } = seedStoryWithLore(store);
		const template = {
			id: "cold-drop-tpl",
			segments: [
				{
					id: "character",
					kind: "slot" as const,
					slot: "character" as const,
					priority: 95,
				},
				{
					id: "lore_constant",
					kind: "slot" as const,
					slot: "lore_constant" as const,
					priority: 30,
				},
				{
					id: "history",
					kind: "slot" as const,
					slot: "history" as const,
					priority: 100,
				},
				{
					id: "protocol",
					kind: "static" as const,
					text: "契约",
					priority: 95,
				},
			],
		};
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "角色设定：沈砚" }],
				"card:主角",
			),
			lore_constant: createLoreConstantSlotProvider(store),
			history: createHistorySlotProvider(store, { limit: 10 }),
		};

		const full = await assembleContext({
			template,
			budgetTokens: 20_000,
			storyId: "s1",
			nodeId: userId,
			providers,
		});
		const noLoreBudget =
			(full.trace.entries.find((e) => e.segmentId === "character")?.tokens ??
				0) +
			(full.trace.entries.find((e) => e.segmentId === "history")?.tokens ?? 0) +
			(full.trace.entries.find((e) => e.segmentId === "protocol")?.tokens ?? 0);

		const normalAssembled = await assembleContext({
			template,
			budgetTokens: noLoreBudget,
			storyId: "s1",
			nodeId: userId,
			providers,
		});
		expect(
			normalAssembled.trace.entries.find((e) => e.segmentId === "lore_constant")
				?.status,
		).toBe("budget-dropped");
		const baseCompiled = compileTurnContext({
			assembled: normalAssembled,
			budgetTokens: noLoreBudget,
		});

		const forcedAssembled = await assembleContext({
			template,
			budgetTokens: noLoreBudget,
			storyId: "s1",
			nodeId: userId,
			providers,
			forceIncludeSegmentIds: ["lore_constant"],
		});
		const forcedCompiled = compileTurnContext({
			assembled: forcedAssembled,
			budgetTokens: noLoreBudget,
			forceIncludeSegmentIds: ["lore_constant"],
		});
		expect(forcedCompiled.ir.cache.prefixZones?.coldHash).toBe(
			baseCompiled.ir.cache.prefixZones?.coldHash,
		);
		expect(forcedCompiled.ir.cache.prefixZones?.coldBytes).toBe(
			baseCompiled.ir.cache.prefixZones?.coldBytes,
		);
		expect(
			forcedCompiled.ir.hotSuffix.some((m) => m.content.includes("青石镇规矩")),
		).toBe(true);
		expect(
			forcedCompiled.trace.entries.find((e) => e.segmentId === "lore_constant"),
		).toMatchObject({ status: "included", zone: "hotSuffix" });
	});

	it("remainingBudget === 0 时强制带入的 TurnContextSupplement 仍进入 hotSuffix 且不修改 coldPrefix", async () => {
		const { store } = openTempStore();
		const { userId } = seedStoryWithLore(store);
		const template = {
			id: "sup-tight-tpl",
			segments: [
				{
					id: "character",
					kind: "slot" as const,
					slot: "character" as const,
					priority: 95,
				},
				{
					id: "history",
					kind: "slot" as const,
					slot: "history" as const,
					priority: 100,
				},
				{
					id: "protocol",
					kind: "static" as const,
					text: "契约",
					priority: 95,
				},
			],
		};
		const assembled = await assembleContext({
			template,
			budgetTokens: 2_000,
			storyId: "s1",
			nodeId: userId,
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "角色设定：沈砚" }],
					"card:主角",
				),
				history: createHistorySlotProvider(store, { limit: 10 }),
			},
		});
		const exactBudget = assembled.trace.totalTokens;

		const baseline = compileTurnContext({
			assembled,
			budgetTokens: exactBudget,
			supplements: [
				{
					id: "deep:导演手记",
					source: "deep:导演手记",
					zone: "hotSuffix",
					priority: 88,
					messages: [{ role: "system", content: "未强制导演手记" }],
				},
				{
					id: "writing:条目 补丁",
					source: "writing:条目 补丁",
					zone: "hotSuffix",
					priority: 50,
					messages: [{ role: "system", content: "强制热后缀补充" }],
				},
				{
					id: "writing:条目 前置",
					source: "writing:条目 前置",
					zone: "coldPrefix",
					priority: 40,
					messages: [{ role: "system", content: "强制原前置补充" }],
				},
			],
		});
		expect(
			baseline.trace.entries.find((e) => e.segmentId === "writing:条目 补丁")
				?.status,
		).toBe("budget-dropped");

		const forced = compileTurnContext({
			assembled,
			budgetTokens: exactBudget,
			forceIncludeSegmentIds: ["writing:条目 补丁", "writing:条目 前置"],
			supplements: [
				{
					id: "deep:导演手记",
					source: "deep:导演手记",
					zone: "hotSuffix",
					priority: 88,
					messages: [{ role: "system", content: "未强制导演手记" }],
				},
				{
					id: "writing:条目 补丁",
					source: "writing:条目 补丁",
					zone: "hotSuffix",
					priority: 50,
					messages: [{ role: "system", content: "强制热后缀补充" }],
				},
				{
					id: "writing:条目 前置",
					source: "writing:条目 前置",
					zone: "coldPrefix",
					priority: 40,
					messages: [{ role: "system", content: "强制原前置补充" }],
				},
			],
		});

		expect(forced.ir.cache.prefixZones?.coldHash).toBe(
			baseline.ir.cache.prefixZones?.coldHash,
		);
		expect(forced.ir.cache.prefixZones?.coldBytes).toBe(
			baseline.ir.cache.prefixZones?.coldBytes,
		);
		expect(
			forced.trace.entries.find((e) => e.segmentId === "deep:导演手记")?.status,
		).toBe("budget-dropped");
		expect(
			forced.trace.entries.find((e) => e.segmentId === "writing:条目 补丁"),
		).toMatchObject({ status: "included", zone: "hotSuffix" });
		expect(
			forced.trace.entries.find((e) => e.segmentId === "writing:条目 前置"),
		).toMatchObject({ status: "included", zone: "hotSuffix" });
		expect(
			forced.messages.some((m) => m.content.includes("强制热后缀补充")),
		).toBe(true);
		expect(
			forced.messages.some((m) => m.content.includes("强制原前置补充")),
		).toBe(true);
		expect(
			forced.messages.some((m) => m.content.includes("未强制导演手记")),
		).toBe(false);
	});

	it("persistAbortedTurn 中止保存部分正文时保留 context.reinject_once，直至下一轮成功提交才清空", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "中止保留队列" });
		store.appendNode({
			id: "root",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场白。",
		});
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "角色设定" }],
				"card:角色",
			),
			history: createHistorySlotProvider(store, { limit: 10 }),
		};

		enqueueContextReinject(store, "s1", {
			label: "关键线索",
			content: "铁匣密码为 419。",
		});

		const controller = new AbortController();
		const emitted = Promise.withResolvers<void>();
		const abortingClient: LlmStreamingClient = {
			async complete() {
				throw new Error("不使用 complete");
			},
			stream() {
				return createEventStream<LlmStreamEvent, LlmResult>(async (emit) => {
					emit({ type: "text_delta", delta: "刚摸到铁匣" });
					emitted.resolve();
					const aborted = Promise.withResolvers<never>();
					controller.signal.addEventListener(
						"abort",
						() => aborted.reject(controller.signal.reason),
						{ once: true },
					);
					return aborted.promise;
				});
			},
		};

		const pending = runChatTurn({
			store,
			client: abortingClient,
			storyId: "s1",
			userText: "我打开抽屉。",
			template,
			providers,
			budgetTokens: 8_000,
			structuredOutput: "text-tags",
			model: "fake-model",
			signal: controller.signal,
		});
		await emitted.promise;
		controller.abort(new Error("用户中止"));
		const abortedResult = await pending;
		expect(abortedResult.trace.llm.stopReason).toBe("aborted");
		expect(readQueuedContextReinjects(store, "s1")).toHaveLength(1);

		// 下一轮成功提交后原子清空
		const { client, requests } = createRecordingClient();
		await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "继续查看铁匣。",
			template,
			providers,
			budgetTokens: 8_000,
			structuredOutput: "text-tags",
			model: "fake-model",
		});
		expect(
			requests[0]?.messages.some((m) => m.content.includes("铁匣密码为 419")),
		).toBe(true);
		expect(readQueuedContextReinjects(store, "s1")).toEqual([]);
	});

	it("enqueueContextReinject 对 { segmentId, content } 按 seg:<segmentId> 去重覆盖", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "去重测试" });
		enqueueContextReinject(store, "s1", {
			segmentId: "memory",
			label: "记忆 v1",
			content: "第一版内容",
		});
		const afterSecond = enqueueContextReinject(store, "s1", {
			segmentId: "memory",
			label: "记忆 v2",
			content: "第二版内容",
		});
		expect(afterSecond).toHaveLength(1);
		expect(afterSecond[0]).toMatchObject({
			id: "seg:memory",
			segmentId: "memory",
			label: "记忆 v2",
			content: "第二版内容",
		});
		expect(readQueuedContextReinjects(store, "s1")).toHaveLength(1);
	});
});
