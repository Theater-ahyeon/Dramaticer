import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
	BACKGROUND_BUDGET_PER_FLOOR,
	LATEST_SCHEMA_VERSION,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	OFFSCREEN_TICK_JOB_KIND,
	OFFSCREEN_TICK_JOB_PLUGIN,
	type StoryStore,
	createDefaultBackgroundJobRegistry,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createStateSlotProvider,
	createStaticSlotProvider,
	drainBackgroundJobs,
	evaluateStoryRhythmLock,
	isLivingWorldPaused,
	offscreenTickNeedsRun,
	parseBlocks,
	resolveBackgroundJobPriority,
	runChatTurn,
	runOffscreenTickJob,
	selectReleasableWorldBeats,
	setLivingWorldPaused,
	tickOffscreenAgendaClock,
	writeWritingEntries,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 20,
	completionTokens: 15,
	totalTokens: 35,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function makeClient(replies: readonly string[]): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			const idx = requests.length;
			requests.push(request);
			const text = replies[idx] ?? "{}";
			return {
				text,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-bg",
				channel: "fake-ch",
				usage: USAGE,
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: null,
			};
		},
		stream(request) {
			const idx = requests.length;
			requests.push(request);
			const text = replies[idx] ?? "正文展开。";
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: text });
				return {
					text,
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "fake-bg",
					channel: "fake-ch",
					usage: USAGE,
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
			});
		},
	};
	return { client, requests };
}

function providers(store: StoryStore) {
	return {
		character: createStaticSlotProvider(
			[{ role: "system", content: "你扮演主角与环境叙事。" }],
			"card:世界",
		),
		history: createHistorySlotProvider(store, { limit: 20 }),
		state: createStateSlotProvider(store),
	};
}

describe("Ticket 04 Part B: native.living-world 活体世界三层与节奏锁", () => {
	it("迁移 v93 扩展 npc_agendas 时钟列并创建 pending_world_beats STRICT 表", () => {
		const { store, path } = openTempStore();
		expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);

		const db = new Database(path, { readonly: true });
		try {
			const agendaCols = (
				db.prepare("PRAGMA table_info(npc_agendas)").all() as {
					readonly name: string;
				}[]
			).map((c) => c.name);
			expect(agendaCols).toEqual(
				expect.arrayContaining([
					"due_at_story_time",
					"trigger_location",
					"trigger_event_tag",
					"clock_ticks",
					"last_tick_node_id",
				]),
			);
			const beatTable = db
				.prepare(
					"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pending_world_beats'",
				)
				.get() as { readonly sql: string } | undefined;
			expect(beatTable?.sql).toContain("STRICT");
		} finally {
			db.close();
		}
	});

	it("第一层 0-LLM 确定性时钟：按时间序/地点/标签精准命中并保持单楼幂等", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-clock", title: "时钟测试" });
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-clock",
			parentId: null,
			role: "user",
			raw: "我赶往渡口。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-clock",
			parentId: u1.id,
			role: "assistant",
			raw: "第2天黄昏时分，我到达北门渡口。",
		});
		store.appendStateDiffs([
			{
				storyId: "s-clock",
				nodeId: a1.id,
				path: ["time", "current"],
				op: "set",
				value: "第3天 傍晚",
				source: "ledger",
				reason: "时间推进",
			},
			{
				storyId: "s-clock",
				nodeId: a1.id,
				path: ["location", "current"],
				op: "set",
				value: "北门渡口",
				source: "ledger",
				reason: "地点移动",
			},
		]);
		const e1 = store.upsertEntity({
			storyId: "s-clock",
			kind: "character",
			name: "周管家",
			description: "管家",
			source: "manual",
		});
		const e2 = store.upsertEntity({
			storyId: "s-clock",
			kind: "character",
			name: "码头商",
			description: "商贩",
			source: "manual",
		});
		const e3 = store.upsertEntity({
			storyId: "s-clock",
			kind: "character",
			name: "远方使者",
			description: "使者",
			source: "manual",
		});
		store.upsertNpcAgendas([
			{
				storyId: "s-clock",
				entityId: e1.id,
				goal: "趁夜调换密信",
				dueAtStoryTime: "第2天 黎明",
			},
			{
				storyId: "s-clock",
				entityId: e2.id,
				goal: "按约交付货物",
				triggerLocation: "北门渡口",
			},
			{
				storyId: "s-clock",
				entityId: e3.id,
				goal: "月底再进京",
				dueAtStoryTime: "第9天 午后",
			},
		]);

		const first = tickOffscreenAgendaClock(store, "s-clock", a1.id);
		expect(first.tickedCount).toBe(3);
		expect(first.hits.map((h) => h.agenda.entityId)).toEqual(
			expect.arrayContaining([e1.id, e2.id]),
		);
		expect(first.hits.some((h) => h.agenda.entityId === e3.id)).toBe(false);

		// 同一 nodeId 重复调用幂等，不重复累加 clockTicks
		tickOffscreenAgendaClock(store, "s-clock", a1.id);
		const agendas = store.listNpcAgendas("s-clock");
		expect(
			agendas.every((a) => a.clockTicks === 1 && a.lastTickNodeId === a1.id),
		).toBe(true);
	});

	it("第二层 offscreen_tick：未命中时 0 次调用，命中时单次调用+硬认知掩码防剧透 (I11/I8)", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-tick", title: "离场推演" });
		store.updateStorySettings("s-tick", { viewpoint: "主角林晚" });
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-tick",
			parentId: null,
			role: "assistant",
			raw: "山雨欲来。",
		});
		const spyEntity = store.upsertEntity({
			storyId: "s-tick",
			kind: "character",
			name: "密探",
			description: "眼线",
			source: "manual",
		});
		store.upsertNpcAgendas([
			{
				storyId: "s-tick",
				entityId: spyEntity.id,
				goal: "暗中传递消息",
				dueAtStoryTime: "第5天",
			},
		]);
		store.appendStateDiffs([
			{
				storyId: "s-tick",
				nodeId: a1.id,
				path: ["time", "current"],
				op: "set",
				value: "第1天",
				source: "ledger",
				reason: "开局时间",
			},
		]);

		// 未命中 -> 0 次 LLM 调用
		const { client: idleClient, requests: idleReqs } = makeClient([]);
		const idleRes = await runOffscreenTickJob({
			store,
			client: idleClient,
			storyId: "s-tick",
			nodeId: a1.id,
		});
		expect(idleRes.hitCount).toBe(0);
		expect(idleRes.llmCalls).toBe(0);
		expect(idleReqs).toHaveLength(0);

		// 写入仅反派知晓的秘密（不得泄给视角主角的幕后/传闻提案）
		store.appendStateDiffs([
			{
				storyId: "s-tick",
				nodeId: a1.id,
				path: ["secret", "secret-key"],
				op: "set",
				value: {
					text: "反派首领是主角生父且藏有玉玺密诏",
					knowers: ["反派首领"],
					hiddenFrom: ["主角林晚"],
				},
				source: "ledger",
				reason: "背景秘密",
			},
		]);

		const a2 = store.appendNode({
			id: "a2",
			storyId: "s-tick",
			parentId: a1.id,
			role: "assistant",
			raw: "五天后的清晨。",
		});
		store.appendStateDiffs([
			{
				storyId: "s-tick",
				nodeId: a2.id,
				path: ["time", "current"],
				op: "set",
				value: "第6天",
				source: "ledger",
				reason: "五日后",
			},
		]);

		// 模拟模型在一条 beat 里泄漏被掩码的秘密，另一条 beat 安全
		const { client: hitClient, requests: hitReqs } = makeClient([
			JSON.stringify({
				advances: [
					{
						entityId: spyEntity.id,
						progress: "已潜入城南茶馆等候",
						beat: {
							title: "城南茶馆异动",
							summary: "有人看见穿着灰袍的客人在茶馆留下一枚铜钱。",
							suggestedHook: "路过茶馆时听见掌柜议论",
							visibility: "rumor",
						},
					},
					{
						entityId: "npc:泄漏测试",
						progress: "反派首领是主角生父且藏有玉玺密诏",
					},
				],
			}),
		]);

		const hitRes = await runOffscreenTickJob({
			store,
			client: hitClient,
			storyId: "s-tick",
			nodeId: a2.id,
		});
		expect(hitRes.llmCalls).toBe(1);
		expect(hitReqs).toHaveLength(1);
		expect(
			(hitReqs[0]?.messages ?? []).map((m) => m.content).join("\n"),
		).not.toContain("反派首领是主角生父且藏有玉玺密诏");
		expect(hitRes.advancedEntityIds).toEqual([spyEntity.id]);
		expect(hitRes.createdBeatIds).toHaveLength(1);
		const beats = store.listPendingWorldBeats("s-tick", { status: "pending" });
		expect(beats).toHaveLength(1);
		expect(beats[0]?.title).toBe("城南茶馆异动");

		// 检查插件优先权与 I11 2N 预算兼容
		expect(OFFSCREEN_TICK_JOB_KIND).toBe("offscreen_tick");
		expect(OFFSCREEN_TICK_JOB_PLUGIN).toBe("background.offscreen-tick");
		expect(BACKGROUND_BUDGET_PER_FLOOR).toBe(2);
		const registry = createDefaultBackgroundJobRegistry();
		const offscreenTick = registry.get(OFFSCREEN_TICK_JOB_KIND);
		if (offscreenTick === undefined) {
			throw new Error("缺少 offscreen_tick 后台任务类型");
		}
		expect(
			resolveBackgroundJobPriority(OFFSCREEN_TICK_JOB_KIND, offscreenTick),
		).toBe(50);
		expect(drainBackgroundJobs).toBeTypeOf("function");
	});

	it("第三层节奏锁与 <background> drop 块：高潮/亲密缓行，常规/收尾注入 hotSuffix 并从 historyBlocks 剥离", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-rhythm", title: "节奏锁" });
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-rhythm",
			parentId: null,
			role: "user",
			raw: "我走入正堂。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-rhythm",
			parentId: u1.id,
			role: "assistant",
			raw: "堂内气氛剑拔弩张。<background>远处的巡防营换防了。</background>",
		});
		store.insertPendingWorldBeats([
			{
				id: "beat-1",
				storyId: "s-rhythm",
				sourceNodeId: a1.id,
				title: "北郊马队逼近",
				summary: "一队快马正沿官道向镇口驰来。",
				suggestedHook: "远方隐约传来马蹄声",
				visibility: "approach",
			},
		]);

		// 高潮场记节拍 -> 节奏锁 throttled=true，不释放提案
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-rhythm",
			sceneCard: {
				present: [{ who: "主角", want: "守住正堂" }],
				change: "生死对峙与决战爆发",
			},
			beat: "高潮对峙",
			present: ["主角"],
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
			sceneEnds: false,
		});
		const locked = evaluateStoryRhythmLock(store, "s-rhythm", a1.id);
		expect(locked.throttled).toBe(true);
		expect(locked.phase).toBe("climax");
		expect(
			selectReleasableWorldBeats(store, "s-rhythm", a1.id).beats,
		).toHaveLength(0);

		// 场次收尾 (sceneEnds=true) -> 解除节流，在 compileChatTurn 中注入 hotSuffix 并标记 surfaced
		const a2 = store.appendNode({
			id: "a2",
			storyId: "s-rhythm",
			parentId: a1.id,
			role: "assistant",
			raw: "剑拔弩张的对峙终于散场。",
		});
		store.saveSceneLog({
			nodeId: a2.id,
			storyId: "s-rhythm",
			sceneCard: {
				present: [{ who: "主角", want: "离开正堂" }],
				change: "众人各自散去",
			},
			beat: "收束",
			present: ["主角"],
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
			sceneEnds: true,
		});

		const { client, requests } = makeClient([
			"我推门出去，听见镇口方向马蹄声渐近。",
		]);
		const turnRes = await runChatTurn({
			store,
			client,
			storyId: "s-rhythm",
			userText: "我推门走出正堂。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});

		const worldSeg = turnRes.trace.context.entries.find(
			(s) => s.segmentId === "world:幕后动态",
		);
		expect(worldSeg?.status).toBe("included");
		expect(worldSeg?.zone).toBe("hotSuffix");
		const cache = turnRes.trace.cache;
		if (cache === undefined) throw new Error("回合 Trace 缺少缓存统计");
		expect(cache.zoneTokens?.hotSuffix ?? 0).toBeLessThanOrEqual(800);

		const reqMessages = requests[0]?.messages ?? [];
		expect(reqMessages.map((m) => m.content).join("\n")).toContain(
			"北郊马队逼近",
		);

		// historyBlocks 已丢弃 <background> 块
		const historyText = reqMessages
			.filter((m) => !m.content.includes("北郊马队逼近"))
			.map((m) => m.content)
			.join("\n");
		expect(historyText).toContain("堂内气氛剑拔弩张。");
		expect(historyText).not.toContain("远处的巡防营换防了");

		// <background> 默认注册 drop 策略
		const parsed = parseBlocks("<background>幕后注记</background>");
		const bgBlock = parsed.find((b) => b.kind === "block");
		expect(bgBlock?.kind === "block" && bgBlock.type.context?.kind).toBe(
			"drop",
		);
	});

	it("hotSuffix 超预算被 budget-dropped 时不标记 surfaced；推到台前(queued)优先释放且可穿透节流", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-queue", title: "排队与预算" });
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-queue",
			parentId: null,
			role: "user",
			raw: "我走入暗巷。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-queue",
			parentId: u1.id,
			role: "assistant",
			raw: "暗巷无风。",
		});
		const npc = store.upsertEntity({
			storyId: "s-queue",
			kind: "character",
			name: "灰袍客",
			description: "暗哨",
			source: "manual",
		});
		store.upsertNpcAgendas([
			{
				storyId: "s-queue",
				entityId: npc.id,
				goal: "暗中截信",
				triggerLocation: "暗巷",
			},
		]);
		store.appendStateDiffs([
			{
				storyId: "s-queue",
				nodeId: a1.id,
				path: ["location", "current"],
				op: "set",
				value: "暗巷",
				source: "ledger",
				reason: "地点",
			},
		]);

		store.insertPendingWorldBeats([
			{
				id: "beat-pending",
				storyId: "s-queue",
				sourceNodeId: a1.id,
				entityId: npc.id,
				title: "常规传闻",
				summary: "远处的茶楼似乎在盘点账目。",
				visibility: "rumor",
			},
			{
				id: "beat-queued",
				storyId: "s-queue",
				sourceNodeId: a1.id,
				title: "玩家推到台前的消息",
				summary: "一封火漆密信被悄悄塞进门缝。",
				visibility: "approach",
			},
		]);
		store.updatePendingWorldBeatStatus(
			"s-queue",
			"beat-queued",
			"queued",
			null,
		);

		// 即使在节流状态，queued 提案也会优先释放，pending 仍被节流
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-queue",
			sceneCard: {
				present: [{ who: "主角", want: "查探" }],
				change: "高潮冲突爆发",
			},
			beat: "高潮",
			present: ["主角"],
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
			sceneEnds: false,
		});
		const throttledSel = selectReleasableWorldBeats(store, "s-queue", a1.id, 2);
		expect(throttledSel.lock.throttled).toBe(true);
		expect(throttledSel.beats.map((b) => b.id)).toEqual(["beat-queued"]);

		// 注入高优先级 after-history 写作条目占满 800t hotSuffix 预算（即使按 40t 比例保底仍超 800t），迫使 world:幕后动态(priority 84) 被 budget-dropped
		writeWritingEntries(
			store,
			"s-queue",
			Array.from({ length: 21 }, (_, idx) => ({
				id: `fill-hot-${idx + 1}`,
				name: `占满热后缀${idx + 1}`,
				enabled: true,
				placement: "after-history" as const,
				depth: 0,
				order: idx,
				role: "system" as const,
				scope: "turn" as const,
				content:
					`背景补充规则 ${idx + 1}：保持冷静克制的镜头语言与细节描写。`.repeat(
						4,
					),
			})),
		);
		const { client } = makeClient(["我拾起脚边的碎瓦。"]);
		const droppedTurn = await runChatTurn({
			store,
			client,
			storyId: "s-queue",
			userText: "我蹲下身查看地面痕迹，仔细辨认泥印朝向。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});
		const droppedEntry = droppedTurn.trace.context.entries.find(
			(e) => e.segmentId === "world:幕后动态",
		);
		expect(droppedEntry?.status).toBe("budget-dropped");
		const allAfterDrop = store.listPendingWorldBeats("s-queue", {
			status: "all",
		});
		expect(allAfterDrop.find((b) => b.id === "beat-queued")?.status).toBe(
			"queued",
		);
		expect(
			allAfterDrop.find((b) => b.id === "beat-queued")?.surfacedNodeId,
		).toBeNull();

		// 清空占位写作条目并解除节流后，queued 优先于 pending 一起进入并转 surfaced
		writeWritingEntries(store, "s-queue", []);
		store.saveSceneLog({
			nodeId: droppedTurn.node.id,
			storyId: "s-queue",
			sceneCard: {
				present: [{ who: "主角", want: "离开" }],
				change: "人群散去",
			},
			beat: "收尾",
			present: ["主角"],
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
			sceneEnds: true,
		});
		const okTurn = await runChatTurn({
			store,
			client,
			storyId: "s-queue",
			userText: "我转身走出巷口。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});
		const okEntry = okTurn.trace.context.entries.find(
			(e) => e.segmentId === "world:幕后动态",
		);
		expect(okEntry?.status).toBe("included");
		const allAfterOk = store.listPendingWorldBeats("s-queue", {
			status: "all",
		});
		expect(allAfterOk.find((b) => b.id === "beat-queued")?.status).toBe(
			"surfaced",
		);
		expect(allAfterOk.find((b) => b.id === "beat-queued")?.surfacedNodeId).toBe(
			okTurn.node.id,
		);
	});

	it("手动暂停幕后事件（story_kv）会锁定节奏、拦截自动 pending 提案并让 offscreen_tick 消耗 0 次模型调用", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-pause", title: "暂停幕后测试" });
		const a0 = store.appendNode({
			id: "a0",
			storyId: "s-pause",
			parentId: null,
			role: "assistant",
			raw: "前夜无事。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-pause",
			parentId: a0.id,
			role: "assistant",
			raw: "街巷安静。",
		});
		const npc = store.upsertEntity({
			storyId: "s-pause",
			kind: "character",
			name: "沈掌柜",
			description: "掌柜",
			source: "manual",
		});
		store.upsertNpcAgendas([
			{
				storyId: "s-pause",
				entityId: npc.id,
				goal: "核对账本",
				triggerEventTag: "街巷",
			},
		]);
		store.insertPendingWorldBeats([
			{
				id: "beat-pending",
				storyId: "s-pause",
				sourceNodeId: a0.id,
				entityId: npc.id,
				title: "茶寮动静",
				summary: "门外有脚步声。",
				visibility: "rumor",
			},
			{
				id: "beat-queued",
				storyId: "s-pause",
				sourceNodeId: a0.id,
				entityId: npc.id,
				title: "玩家指定推进",
				summary: "沈掌柜敲了门。",
				visibility: "approach",
			},
		]);
		store.updatePendingWorldBeatStatus("s-pause", "beat-queued", "queued");

		expect(isLivingWorldPaused(store, "s-pause")).toBe(false);
		expect(offscreenTickNeedsRun(store, "s-pause")).toBe(true);

		setLivingWorldPaused(store, "s-pause", true);
		expect(isLivingWorldPaused(store, "s-pause")).toBe(true);
		const pausedLock = evaluateStoryRhythmLock(store, "s-pause", a1.id);
		expect(pausedLock.throttled).toBe(true);
		expect(pausedLock.paused).toBe(true);

		const releasable = selectReleasableWorldBeats(store, "s-pause", a1.id, 4);
		expect(releasable.beats.map((b) => b.id)).toEqual(["beat-queued"]);
		expect(offscreenTickNeedsRun(store, "s-pause")).toBe(false);

		const { client, requests } = makeClient([]);
		const tickRes = await runOffscreenTickJob({
			store,
			client,
			storyId: "s-pause",
			nodeId: a1.id,
		});
		expect(tickRes.llmCalls).toBe(0);
		expect(tickRes.hitCount).toBe(0);
		expect(requests).toHaveLength(0);

		setLivingWorldPaused(store, "s-pause", false);
		expect(isLivingWorldPaused(store, "s-pause")).toBe(false);
		expect(evaluateStoryRhythmLock(store, "s-pause", a1.id).paused).toBeFalsy();
		expect(offscreenTickNeedsRun(store, "s-pause")).toBe(true);
	});
});
