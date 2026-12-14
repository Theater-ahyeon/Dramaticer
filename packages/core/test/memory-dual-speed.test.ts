import { describe, expect, it } from "vitest";
import {
	type BackgroundJob,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	SCENE_ARCHIVE_JOB_KIND,
	SCENE_LOG_JOB_KIND,
	type StoryStore,
	applySettlementProposals,
	createBackgroundJobPlugins,
	createBackgroundJobRegistryFromPlugins,
	createSceneArchiveHandler,
	createSceneLogHandler,
	drainBackgroundJobs,
	editNotebookSection,
	editWikiStatement,
	isEntityBaseProfileDirty,
	parseSceneLogResponse,
	prepareSettlementForNodes,
	readBackgroundBudgetSnapshot,
	readLedger,
	readNotebookPages,
	rebuildEntitySummaryCache,
	renderSituationCard,
	runScenePrefilter,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function okResult(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-ch",
		usage: {
			promptTokens: 80,
			completionTokens: 120,
			totalTokens: 200,
			reasoningTokens: 0,
			cachedTokens: 0,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: { text, reasoning: "" },
	};
}

function sceneLogJob(storyId: string, nodeId: string): BackgroundJob {
	return {
		id: 1,
		storyId,
		nodeId,
		kind: SCENE_LOG_JOB_KIND,
		status: "running",
		attempts: 1,
		lastError: null,
		createdAt: "2026-12-01T00:00:00.000Z",
		startedAt: "2026-12-01T00:00:00.000Z",
		finishedAt: null,
	};
}

describe("Track B-Fast（0-LLM 预筛、floor_facts 与禁写每楼情绪弧）", () => {
	it("低信号短回合 0-LLM 短路并沿用上楼在场表，记录 prefilter_skipped；含违禁词/OOC/未公开秘密触发角标提示", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "双速记忆" });
		const lin = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "林雪",
			source: "character-card",
		});
		const shen = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "沈青",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s1",
			roleInStory: "main",
			summary: "守夜人",
			publicProfile: "冷静",
			deepProfile: "守护密室钥匙",
			secrets: [
				{
					id: "sec-key",
					fact: "密室钥匙藏在银怀表夹层里",
					knownBy: [lin.id],
					mistakenBeliefs: {},
					unlockWhen: undefined,
				},
			],
		});
		store.setStoryValue("s1", "memory.banned_words", ["禁忌词X"]);

		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "林雪与沈青站在旧书店门口。",
		});
		store.saveSceneLog({
			nodeId: "a1",
			storyId: "s1",
			beat: "开场",
			present: ["林雪", "沈青"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: "a1",
			role: "user",
			raw: "我点了点头。",
		});
		store.appendNode({
			id: "a2",
			storyId: "s1",
			parentId: "u1",
			role: "assistant",
			raw: "两人微微点头，空气一时安静下来。",
		});

		let calls = 0;
		const client: LlmClient = {
			async complete() {
				calls += 1;
				return okResult("{}");
			},
		};
		await createSceneLogHandler()({
			store,
			client,
			job: sceneLogJob("s1", "a2"),
		});
		expect(calls).toBe(0);
		const skippedLog = store.getSceneLog("a2");
		expect(skippedLog?.beat).toBe("过渡");
		expect(skippedLog?.present).toEqual(["林雪", "沈青"]);
		expect(skippedLog?.sceneEnds).toBe(false);
		const snap = readBackgroundBudgetSnapshot(store, "s1");
		expect(snap.recentEvents.some((e) => e.code === "prefilter_skipped")).toBe(
			true,
		);

		// 违禁词 + OOC + 高熵秘密疑似泄密提示
		store.appendNode({
			id: "a3",
			storyId: "s1",
			parentId: "a2",
			role: "assistant",
			raw: "作为AI我提醒你：禁忌词X与银怀表夹层都在这里。",
		});
		const pre = runScenePrefilter({
			store,
			storyId: "s1",
			nodeId: "a3",
			raw: "作为AI我提醒你：禁忌词X与银怀表夹层都在这里。",
			sceneStarts: false,
			suppressZeroLlmSkip: false,
			lastPlayerRaw: null,
			parts: { options: false, events: false, will: false },
		});
		expect(pre.hints.map((h) => h.kind)).toEqual(
			expect.arrayContaining([
				"bannedWords",
				"suspectedOoc",
				"suspectedInfoLeak",
			]),
		);
		expect(pre.shouldSkipLlm).toBe(false);
		expect(shen.id).toBeTruthy();
	});

	it("每楼 floor_facts 与 settle 显式禁止写入 relation.*.(affectionInner|affectionOuter|inertia|turningPoint)", () => {
		const parsed = parseSceneLogResponse(
			JSON.stringify({
				beat: "试探",
				present: ["林雪"],
				sceneEnds: false,
				states: [
					{
						path: ["relation", "林雪", "主角", "affectionInner"],
						op: "set",
						value: "倾心",
						confidence: 0.9,
						sourceQuote: "林雪笑了",
					},
					{
						path: ["character", "林雪", "mood"],
						op: "set",
						value: "冷静",
						confidence: 0.9,
						sourceQuote: "林雪笑了",
					},
				],
			}),
			{
				nodeId: "a1",
				floorRaw: "林雪笑了。",
				sceneStarts: false,
				bits: [],
				conditions: [],
			},
		);
		expect(parsed.states).toHaveLength(1);
		expect(parsed.states[0]?.path).toEqual(["character", "林雪", "mood"]);
		expect(
			parsed.repairs.some(
				(r) => r.path.join(".") === "relation.林雪.主角.affectionInner",
			),
		).toBe(true);

		const { store } = openTempStore();
		store.createStory({ id: "s2", title: "结算护栏" });
		store.appendNode({
			id: "a1",
			storyId: "s2",
			parentId: null,
			role: "assistant",
			raw: "林雪把灯熄了。",
		});
		const win = prepareSettlementForNodes(store, "s2", ["a1"]);
		if (win === null) throw new Error("window missing");
		applySettlementProposals(
			store,
			win,
			new Map([
				[
					"a1",
					{
						diffs: [
							{
								path: ["relation", "林雪", "主角", "inertia"],
								op: "set",
								value: 0.8,
								confidence: 0.9,
								sourceQuote: "林雪把灯熄了。",
							},
						],
						conflicts: [],
						beatCompleted: null,
						beatCompletedError: null,
					},
				],
			]),
			{ writer: "settle" },
		);
		expect(readLedger(store, "a1", ["relation"])).toBeUndefined();
		const settlement = store.getLedgerSettlement("a1");
		expect(
			settlement?.repairs.some(
				(r) => r.path.join(".") === "relation.林雪.主角.inertia",
			),
		).toBe(true);
	});
});

describe("Track B-Deep（scene_review、强模型路由、WorldCodexUowPort 与 500 楼派生缓存）", () => {
	it("SCENE_ARCHIVE_JOB_PLUGIN 使用 plannerClient；写情绪弧、三维动机、未解线、双视角实况、base_profile_dirty，并支持 500 楼缓存重算", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-deep", title: "深线测试" });
		const lin = store.upsertEntity({
			storyId: "s-deep",
			kind: "character",
			name: "林雪",
			description: "表面冷淡的守夜人",
			source: "character-card",
		});
		store.appendNode({
			id: "a1",
			storyId: "s-deep",
			parentId: null,
			role: "assistant",
			raw: "林雪合上旧账本，沉默看着门口。",
		});
		store.saveSceneLog({
			nodeId: "a1",
			storyId: "s-deep",
			beat: "冲突",
			present: ["林雪"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u2",
			storyId: "s-deep",
			parentId: "a1",
			role: "user",
			raw: "我推门进去。",
		});
		store.appendNode({
			id: "a2",
			storyId: "s-deep",
			parentId: "u2",
			role: "assistant",
			raw: "第二场开场。",
		});

		let bgCalls = 0;
		let plannerCalls = 0;
		const bgClient: LlmClient = {
			async complete() {
				bgCalls += 1;
				return okResult("{}");
			},
		};
		const plannerClient: LlmClient = {
			async complete(req: LlmRequest) {
				plannerCalls += 1;
				expect(req.messages[0]?.content).toContain("scene_review");
				return okResult(
					JSON.stringify({
						summary: "林雪在门口交锋后勉强妥协。",
						present: ["林雪"],
						profiles: [
							{
								who: "林雪",
								want: "保住旧账本",
								hide: "账本缺失一页",
								speech: "「你来晚了。」",
								unresolved: "缺失的账页去向",
							},
						],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
						notebook: [
							{
								who: "林雪",
								now: "林雪暂时答应合作，但仍防备对方。",
								past: "在门口与主角交锋。",
								base: null,
							},
						],
						emotionArcs: [
							{
								from: "林雪",
								to: "主角",
								affectionInner: "亲近",
								affectionOuter: "冷淡",
								inertia: 0.65,
								turningPoint: "交出钥匙",
								reason: "嘴硬心软",
							},
						],
						motivations: [
							{
								who: "林雪",
								surfaceAttitude: "冷漠拒人",
								trueDesire: "确认对方是否可靠",
								hiding: "旧账本少了一页",
							},
						],
						openThreads: [
							{
								title: "查清旧账本失踪的一页",
								status: "open",
								entityNames: ["林雪"],
							},
						],
						entityStates: [
							{
								who: "林雪",
								selfReality: "实则已陷入孤立无援的境地",
								publicReputation: "令人敬畏的守夜人",
								baseProfileDirty: true,
							},
						],
					}),
				);
			},
		};

		const registry = createBackgroundJobRegistryFromPlugins(
			createBackgroundJobPlugins({ plannerClient }),
		);
		const sceneArchiveType = registry.get(SCENE_ARCHIVE_JOB_KIND);
		expect(sceneArchiveType?.client).toBe(plannerClient);

		await createSceneArchiveHandler()({
			store,
			client: plannerClient,
			job: {
				id: 9,
				storyId: "s-deep",
				nodeId: null,
				kind: SCENE_ARCHIVE_JOB_KIND,
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-01T00:00:00.000Z",
				startedAt: "2026-12-01T00:00:00.000Z",
				finishedAt: null,
			},
		});
		expect(plannerCalls).toBe(1);
		expect(bgCalls).toBe(0);

		const rel = readLedger(store, "a1", ["relation", "林雪", "主角"]) as Record<
			string,
			unknown
		>;
		expect(rel?.affectionInner).toBe("亲近");
		expect(rel?.affectionOuter).toBe("冷淡");
		expect(rel?.inertia).toBe(0.65);

		const profile = store.getEntityProfile(lin.id);
		expect(profile).toBeNull();
		const linPage = readNotebookPages(store, "s-deep", "a1").find(
			(p) => p.entityId === lin.id,
		);
		expect(linPage?.now).toContain("令人敬畏的守夜人");
		expect(linPage?.now).toContain("实则已陷入孤立无援的境地");
		expect(isEntityBaseProfileDirty(store, "s-deep", lin.id)).toBe(true);
		expect(store.listOpenThreads("s-deep").map((t) => t.title)).toContain(
			"查清旧账本失踪的一页",
		);

		// 局面卡注入三维动机（表面态度 / 真实诉求 / 正在隐瞒什么）
		store.saveSceneLog({
			nodeId: "a2",
			storyId: "s-deep",
			beat: "推进",
			present: ["林雪"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		const card = renderSituationCard(store, "s-deep", "a2");
		expect(card?.text).toContain("表面态度：冷漠拒人");
		expect(card?.text).toContain("真实诉求：确认对方是否可靠");
		expect(card?.text).toContain("正在隐瞒什么：旧账本少了一页");

		// 500 楼派生缓存：热路径不写 entity_summary_cache，可由 scene_archives 确定性重算且长度有界
		expect(store.listEntitySummaryCache("s-deep", "a1")).toEqual([]);
		const rebuilt = rebuildEntitySummaryCache(store, "s-deep", "a1");
		expect(rebuilt).toHaveLength(1);
		expect(rebuilt[0]?.selfReality).toBe("表面冷淡的守夜人");
		expect(rebuilt[0]?.mergedSummary).toContain("实则已陷入孤立无援的境地");
		expect(rebuilt[0]?.mergedSummary.length ?? 0).toBeLessThanOrEqual(365);
		const rebuiltAgain = rebuildEntitySummaryCache(store, "s-deep", "a1");
		expect(rebuiltAgain[0]?.mergedSummary).toBe(rebuilt[0]?.mergedSummary);

		// 验证 G8 多楼混合（低信号跳过 + 活跃楼跑 floor_facts + 场末跑 scene_review）：每楼平均 <= 2N 且落在 ~0.8-1.2 区间
		const g8Store = openTempStore().store;
		g8Store.createStory({ id: "s-g8", title: "双速G8" });
		let parent: string | null = null;
		for (let i = 1; i <= 10; i += 1) {
			const uid = `u${i}`;
			const aid = `a${i}`;
			g8Store.appendNode({
				id: uid,
				storyId: "s-g8",
				parentId: parent,
				role: "user",
				raw: "继续。",
			});
			g8Store.appendNode({
				id: aid,
				storyId: "s-g8",
				parentId: uid,
				role: "assistant",
				raw:
					i % 3 === 0
						? "他点点头，四周依然静悄悄的。"
						: `第 ${i} 楼，林雪走进教室并递来旧信。`,
			});
			parent = aid;
		}
		g8Store.updateStorySettings("s-g8", {
			sceneLogEnabled: true,
			featureSwitches: {
				scribe: true,
				archive: false,
				situation: false,
				notebook: false,
				reunion: false,
				search: false,
				director: "off",
				knows: false,
				prepare: false,
				review: false,
				choices: false,
			},
		});
		const drainClient: LlmClient = {
			async complete(req: LlmRequest) {
				const sys = req.messages[0]?.content ?? "";
				if (sys.includes("故事的档案员")) {
					return okResult(
						JSON.stringify({
							summary: "一段剧情结束。",
							present: ["林雪"],
							profiles: [],
							informed: [],
							stateChanges: [],
							cluesOpened: [],
							cluesClosed: [],
							notebook: [],
						}),
					);
				}
				return okResult(
					JSON.stringify({
						beat: "推进",
						present: ["林雪"],
						sceneEnds: false,
						states: [],
					}),
				);
			},
		};
		const g8Registry = createBackgroundJobRegistryFromPlugins(
			createBackgroundJobPlugins({
				plannerClient: drainClient,
			}),
		);
		const drainRes = await drainBackgroundJobs({
			store: g8Store,
			registry: g8Registry,
			client: drainClient,
			storyId: "s-g8",
			kinds: [SCENE_LOG_JOB_KIND, SCENE_ARCHIVE_JOB_KIND],
			sessionEnded: true,
			limit: 50,
		});
		const regularUsed = drainRes.budget?.regularUsed ?? 99;
		const regularLimit = drainRes.budget?.regularLimit ?? 0;
		expect(regularUsed).toBeLessThanOrEqual(regularLimit);
		// 10 助手楼层中有低信号短楼层被 0-LLM 预筛跳过，总调用 <= 10（<= 1.0/楼）
		expect(regularUsed).toBeLessThan(10);
		expect(bgClient).toBeDefined();
		expect(store).toBeDefined();
	});

	it("Track B-Deep 严格遵守 Wiki（|lead / 主题锁）与 Notebook（base/now）玩家锁，不覆写已锁定的 entity_profiles", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-lock", title: "锁保护" });
		const lin = store.upsertEntity({
			storyId: "s-lock",
			kind: "character",
			name: "林雪",
			description: "守夜人初始公开设定",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-lock",
			roleInStory: "main",
			summary: "守夜人",
			publicProfile: "玩家确认过的公开口碑",
			deepProfile: "玩家确认过的深层实况",
		});
		store.appendNode({
			id: "a1",
			storyId: "s-lock",
			parentId: null,
			role: "assistant",
			raw: "林雪站在窗边。",
		});
		store.saveSceneLog({
			nodeId: "a1",
			storyId: "s-lock",
			beat: "冲突",
			present: ["林雪"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u2",
			storyId: "s-lock",
			parentId: "a1",
			role: "user",
			raw: "继续。",
		});
		store.appendNode({
			id: "a2",
			storyId: "s-lock",
			parentId: "u2",
			role: "assistant",
			raw: "第二场。",
		});

		// 锁定 Wiki |lead 与 Notebook base
		editWikiStatement(store, "s-lock", {
			pageId: lin.id,
			statementId: "lead",
			text: "玩家锁定的公开简介",
			locked: true,
			nodeId: "a1",
		});
		editNotebookSection(store, "s-lock", {
			entityId: lin.id,
			section: "base",
			text: "玩家锁定的底色",
			locked: true,
			nodeId: "a1",
		});

		const plannerClient: LlmClient = {
			async complete() {
				return okResult(
					JSON.stringify({
						summary: "第一场。",
						present: ["林雪"],
						profiles: [],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
						notebook: [],
						entityStates: [
							{
								who: "林雪",
								selfReality: "企图覆写自身实况",
								publicReputation: "企图覆写公开口碑",
								baseProfileDirty: true,
							},
						],
					}),
				);
			},
		};

		await createSceneArchiveHandler()({
			store,
			client: plannerClient,
			job: {
				id: 10,
				storyId: "s-lock",
				nodeId: null,
				kind: SCENE_ARCHIVE_JOB_KIND,
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-01T00:00:00.000Z",
				startedAt: "2026-12-01T00:00:00.000Z",
				finishedAt: null,
			},
		});

		const profile = store.getEntityProfile(lin.id);
		expect(profile?.publicProfile).toBe("玩家确认过的公开口碑");
		expect(profile?.deepProfile).toBe("玩家确认过的深层实况");
		expect(isEntityBaseProfileDirty(store, "s-lock", lin.id)).toBe(false);

		// 仅锁定 Notebook now（未锁 |lead/base）时，deepProfile 受保护而 publicProfile 可更新
		const shen = store.upsertEntity({
			storyId: "s-lock",
			kind: "character",
			name: "沈青",
			description: "旧书店老板",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: shen.id,
			storyId: "s-lock",
			roleInStory: "supporting",
			summary: "老板",
			publicProfile: "普通老板",
			deepProfile: "锁定中的深层秘密",
		});
		editNotebookSection(store, "s-lock", {
			entityId: shen.id,
			section: "now",
			text: "沈青此刻按兵不动",
			locked: true,
			nodeId: "a2",
		});
		store.saveSceneLog({
			nodeId: "a2",
			storyId: "s-lock",
			beat: "交锋",
			present: ["沈青"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u3",
			storyId: "s-lock",
			parentId: "a2",
			role: "user",
			raw: "第三场。",
		});
		const shenClient: LlmClient = {
			async complete() {
				return okResult(
					JSON.stringify({
						summary: "第二场。",
						present: ["沈青"],
						profiles: [],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
						notebook: [],
						entityStates: [
							{
								who: "沈青",
								selfReality: "企图覆写深层秘密",
								publicReputation: "热心的旧书店老板",
							},
						],
					}),
				);
			},
		};
		await createSceneArchiveHandler()({
			store,
			client: shenClient,
			job: {
				id: 11,
				storyId: "s-lock",
				nodeId: null,
				kind: SCENE_ARCHIVE_JOB_KIND,
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-01T00:00:00.000Z",
				startedAt: "2026-12-01T00:00:00.000Z",
				finishedAt: null,
			},
		});
		const shenProfile = store.getEntityProfile(shen.id);
		expect(shenProfile?.publicProfile).toBe("普通老板");
		expect(shenProfile?.deepProfile).toBe("锁定中的深层秘密");
		const shenPage = readNotebookPages(store, "s-lock", "a2").find(
			(p) => p.entityId === shen.id,
		);
		expect(shenPage?.now).toBe("沈青此刻按兵不动");
	});

	it("Track B-Deep 跨场向 scene_review 传入既有 open_threads 并按 id/title 原位推进状态（open -> advancing -> resolved）不重复建行", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-threads", title: "伏笔推进" });
		store.appendNode({
			id: "a1",
			storyId: "s-threads",
			parentId: null,
			role: "assistant",
			raw: "第一场发现旧信线索。",
		});
		store.saveSceneLog({
			nodeId: "a1",
			storyId: "s-threads",
			beat: "线索",
			present: ["林雪"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u2",
			storyId: "s-threads",
			parentId: "a1",
			role: "user",
			raw: "追查旧信",
		});
		store.appendNode({
			id: "a2",
			storyId: "s-threads",
			parentId: "u2",
			role: "assistant",
			raw: "第二场追查旧信下落。",
		});
		store.saveSceneLog({
			nodeId: "a2",
			storyId: "s-threads",
			beat: "推进",
			present: ["林雪"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u3",
			storyId: "s-threads",
			parentId: "a2",
			role: "user",
			raw: "查清真相",
		});
		store.appendNode({
			id: "a3",
			storyId: "s-threads",
			parentId: "u3",
			role: "assistant",
			raw: "第三场揭晓旧信下落。",
		});
		store.saveSceneLog({
			nodeId: "a3",
			storyId: "s-threads",
			beat: "揭示",
			present: ["林雪"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u4",
			storyId: "s-threads",
			parentId: "a3",
			role: "user",
			raw: "收尾",
		});

		const prompts: string[] = [];
		let sceneIdx = 0;
		const statuses = ["open", "advancing", "resolved"] as const;
		const client: LlmClient = {
			async complete(req: LlmRequest) {
				prompts.push(req.messages[1]?.content ?? "");
				const status = statuses[sceneIdx] ?? "resolved";
				sceneIdx += 1;
				return okResult(
					JSON.stringify({
						summary: `第 ${sceneIdx} 场。`,
						present: ["林雪"],
						profiles: [],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
						notebook: [],
						openThreads: [
							{
								title: sceneIdx === 2 ? "旧信 下落" : "旧信下落",
								status,
							},
						],
					}),
				);
			},
		};

		const handler = createSceneArchiveHandler();
		for (let i = 1; i <= 3; i += 1) {
			await handler({
				store,
				client,
				job: {
					id: 20 + i,
					storyId: "s-threads",
					nodeId: null,
					kind: SCENE_ARCHIVE_JOB_KIND,
					status: "running",
					attempts: 1,
					lastError: null,
					createdAt: "2026-12-01T00:00:00.000Z",
					startedAt: "2026-12-01T00:00:00.000Z",
					finishedAt: null,
				},
			});
		}

		expect(prompts[1]).toContain("旧信下落");
		expect(prompts[2]).toContain("status=advancing");
		const threads = store.listOpenThreads("s-threads");
		expect(threads).toHaveLength(1);
		expect(threads[0]?.status).toBe("resolved");
		expect(threads[0]?.sourceNodeId).toBe("a1");
		expect(threads[0]?.resolvedNodeId).toBe("a3");
	});

	it("runScenePrefilter 的 LEARNING_VERB_RE 仅在同句/子句窗口抑制泄密误报，不被无关子句（发现茶凉了）旁路", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-prefilter", title: "子句作用域" });
		const lin = store.upsertEntity({
			storyId: "s-prefilter",
			kind: "character",
			name: "林雪",
			source: "character-card",
		});
		store.upsertEntity({
			storyId: "s-prefilter",
			kind: "character",
			name: "沈青",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-prefilter",
			roleInStory: "main",
			summary: "守夜人",
			publicProfile: "冷静",
			deepProfile: "守护暗门密道",
			secrets: [
				{
					id: "sec-door",
					fact: "书架后藏着暗门密道",
					knownBy: [lin.id],
					mistakenBeliefs: {},
					unlockWhen: undefined,
				},
			],
		});
		store.appendNode({
			id: "a1",
			storyId: "s-prefilter",
			parentId: null,
			role: "assistant",
			raw: "沈青发现茶凉了，林雪顺口提起暗门密道。",
		});

		const leakPre = runScenePrefilter({
			store,
			storyId: "s-prefilter",
			nodeId: "a1",
			raw: "沈青发现茶凉了，林雪顺口提起暗门密道。",
			sceneStarts: false,
			suppressZeroLlmSkip: false,
			lastPlayerRaw: null,
			parts: { options: false, events: false, will: false },
		});
		expect(leakPre.hints.map((h) => h.kind)).toContain("suspectedInfoLeak");

		const learnPre = runScenePrefilter({
			store,
			storyId: "s-prefilter",
			nodeId: "a1",
			raw: "沈青推开书架，发现暗门密道。",
			sceneStarts: false,
			suppressZeroLlmSkip: false,
			lastPlayerRaw: null,
			parts: { options: false, events: false, will: false },
		});
		expect(learnPre.hints.map((h) => h.kind)).not.toContain(
			"suspectedInfoLeak",
		);
	});
});
