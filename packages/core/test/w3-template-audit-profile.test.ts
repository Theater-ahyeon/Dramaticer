import { describe, expect, it, onTestFinished } from "vitest";
import {
	DEFAULT_RUNTIME_COMPUTE_PROFILE,
	StoryStore,
	editState,
	evaluatePlotBeats,
	exportStoryTemplate,
	isTurnAuditEnabled,
	listTurnAuditRecords,
	readBackgroundBudgetSnapshot,
	readRuntimeComputeProfile,
	runTurnAuditJob,
	scanTemplateForI2Poison,
	setRuntimeComputeProfile,
	setTurnAuditEnabled,
	unzipEntriesSync,
} from "../src/index.js";
import type { LlmClient, LlmResult } from "../src/llm/types.js";

function openTestStore(): StoryStore {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	return store;
}

function createFakeClient(replyText: string): {
	readonly client: LlmClient;
	readonly calls: number[];
} {
	const calls: number[] = [];
	const client: LlmClient = {
		async complete() {
			calls.push(Date.now());
			const result: LlmResult = {
				text: replyText,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-audit-model",
				channel: "fake",
				attempts: 1,
				raw: null,
				cached: false,
				rounds: 1,
				truncation: null,
				continuation: null,
				usage: {
					promptTokens: 50,
					completionTokens: 40,
					totalTokens: 90,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
			};
			return result;
		},
	};
	return { client, calls };
}

describe("W3-B 模板 I2 毒药门禁、算力档位（D18）、TurnAuditJob 与 0-LLM plot-beat", () => {
	it("I2 毒药测试：注入私有路径/密钥/.env/私人聊天正文后导出 .dramaticer 模板 0 命中", () => {
		const store = openTestStore();
		const PRIVATE_DIR = ["eval", "private"].join("-");
		const POISON_EVAL = `${PRIVATE_DIR}/secret.json`;
		const POISON_KEY = "sk-test-poison-99999";
		const POISON_ENV = "C:\\Users\\alice\\.env";
		const POISON_UNIX = "/Users/bob/private-notes.txt";
		const POISON_PRIVATE_PROSE = "这是绝密私人续写正文-PRIVATE-CHAT-8821";

		const story = store.createStory({
			title: `雾港模板 ${POISON_KEY}`,
		});
		store.updateStorySettings(story.id, {
			characterPrompt: `请参考 ${POISON_EVAL} 与 ${POISON_ENV}`,
			persona: `角色来自 ${POISON_UNIX}`,
		});
		store.upsertWorldAxiom({
			storyId: story.id,
			title: "公理",
			content: `禁止泄露 ${POISON_KEY} 和 ${POISON_EVAL}`,
		});
		store.insertLoreEntries([
			{
				storyId: story.id,
				name: "港口密钥",
				content: `位于 ${POISON_ENV} 的线索，附带 ${POISON_KEY}`,
				constant: true,
				keywords: ["港口"],
				source: "card:1",
			},
		]);
		store.setStoryValue(story.id, "panel.hud", {
			note: `面板测试 ${POISON_KEY}`,
		});
		// 写入非白名单私有 kv，应直接丢弃
		store.setStoryValue(story.id, "private.secret_token", POISON_KEY);

		// 第 0 楼开场白 + 后续私人聊天楼层
		const opening = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: `雨夜灯塔亮起，路径提示 ${POISON_ENV}`,
		});
		const userFloor = store.appendNode({
			storyId: story.id,
			parentId: opening.id,
			role: "user",
			raw: POISON_PRIVATE_PROSE,
		});
		const assistantFloor = store.appendNode({
			storyId: story.id,
			parentId: userFloor.id,
			role: "assistant",
			raw: `回应私人剧情：${POISON_PRIVATE_PROSE} (${POISON_EVAL})`,
		});
		store.setHead(story.id, assistantFloor.id);

		const exported = exportStoryTemplate(store, story.id);
		const unzipped = unzipEntriesSync(exported.zipBytes);
		const decoder = new TextDecoder("utf-8");
		const zipTexts = Object.values(unzipped)
			.map((bytes) => decoder.decode(bytes))
			.join("\n");
		const allPayload = `${exported.json}\n${zipTexts}`;

		expect(scanTemplateForI2Poison(allPayload)).toEqual([]);
		for (const poison of [
			POISON_EVAL,
			PRIVATE_DIR,
			POISON_KEY,
			POISON_ENV,
			".env",
			POISON_UNIX,
			POISON_PRIVATE_PROSE,
		]) {
			expect(allPayload).not.toContain(poison);
		}
		expect(exported.template.format).toBe("dramaticer-template");
		expect(exported.template.panels["private.secret_token"]).toBeUndefined();
		expect(exported.template.story.opening).toContain("雨夜灯塔亮起");
	});

	it("RuntimeComputeProfile 默认 lean ≤ 2N，禁止自动升档，仅手动切换放宽到 rich(6N)/abundant(无上限)", () => {
		const store = openTestStore();
		const story = store.createStory({ title: "算力档位测试" });
		const n1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "开场",
		});
		const n2 = store.appendNode({
			storyId: story.id,
			parentId: n1.id,
			role: "assistant",
			raw: "第一楼",
		});
		const n3 = store.appendNode({
			storyId: story.id,
			parentId: n2.id,
			role: "user",
			raw: "继续",
		});
		store.setHead(story.id, n3.id);

		// 默认严格 lean ≤ 2N（2 确认楼层 => regularLimit = 4）
		expect(readRuntimeComputeProfile(store, story.id)).toBe(
			DEFAULT_RUNTIME_COMPUTE_PROFILE,
		);
		const leanBudget = readBackgroundBudgetSnapshot(store, story.id);
		expect(leanBudget.computeProfile).toBe("lean");
		expect(leanBudget.uncapped).toBe(false);
		expect(leanBudget.budgetFloors).toBe(2);
		expect(leanBudget.regularLimit).toBe(4);

		// 程序尝试非手动切换必须报错拒绝
		expect(() =>
			setRuntimeComputeProfile(store, story.id, "rich", {
				manualByPlayer: false,
			}),
		).toThrow(/I11/);
		expect(readRuntimeComputeProfile(store, story.id)).toBe("lean");

		// 玩家手动切到 rich => 6N = 12
		setRuntimeComputeProfile(store, story.id, "rich", {
			manualByPlayer: true,
		});
		const richBudget = readBackgroundBudgetSnapshot(store, story.id);
		expect(richBudget.computeProfile).toBe("rich");
		expect(richBudget.regularLimit).toBe(12);

		// 玩家手动切到 abundant => 无上限
		setRuntimeComputeProfile(store, story.id, "abundant", {
			manualByPlayer: true,
		});
		const abundantBudget = readBackgroundBudgetSnapshot(store, story.id);
		expect(abundantBudget.computeProfile).toBe("abundant");
		expect(abundantBudget.uncapped).toBe(true);
		expect(abundantBudget.regularLimit).toBe(Number.MAX_SAFE_INTEGER);

		// 切回 lean 恢复 2N
		setRuntimeComputeProfile(store, story.id, "lean", {
			manualByPlayer: true,
		});
		expect(readBackgroundBudgetSnapshot(store, story.id).regularLimit).toBe(4);
	});

	it("TurnAuditJob 默认关闭（0 LLM）；开启后单次审稿并仅写入不可变兄弟楼层（I4/I6/I7）", async () => {
		const store = openTestStore();
		const story = store.createStory({ title: "审稿门禁测试" });
		const userNode = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "她推开铁门。",
		});
		const originalProse = "她右手举起早已遗失的佩剑。";
		const assistantNode = store.appendNode({
			storyId: story.id,
			parentId: userNode.id,
			role: "assistant",
			raw: originalProse,
		});
		store.setHead(story.id, assistantNode.id);
		editState(
			store,
			story.id,
			assistantNode.id,
			["characters", "林晚", "weapon"],
			"无",
		);
		const turnModeBefore = store.getStorySettings(story.id).turnMode;

		// 1. 默认关闭，0 LLM 调用
		expect(isTurnAuditEnabled(store, story.id)).toBe(false);
		const fakeDisabled = createFakeClient("{}");
		const skipped = await runTurnAuditJob({
			store,
			client: fakeDisabled.client,
			storyId: story.id,
			nodeId: assistantNode.id,
		});
		expect(skipped.ran).toBe(false);
		expect(skipped.skippedReason).toBe("disabled");
		expect(skipped.llmCalls).toBe(0);
		expect(fakeDisabled.calls).toHaveLength(0);

		// 2. 玩家显式启用：恰好 1 次 LLM 调用（I7），修订稿写为不可变兄弟节点（I4），不改写 turnMode（I6/G8）
		setTurnAuditEnabled(store, story.id, true);
		const fakeAudit = createFakeClient(
			JSON.stringify({
				consistent: false,
				violations: [
					{
						kind: "locked_fact",
						detail: "角色林晚的武器已锁定为无，不应凭空拔剑",
					},
				],
				revisedProse: "她徒手推开铁门，警惕地扫视空荡的走廊。",
			}),
		);
		const audited = await runTurnAuditJob({
			store,
			client: fakeAudit.client,
			storyId: story.id,
			nodeId: assistantNode.id,
		});

		expect(audited.ran).toBe(true);
		expect(audited.llmCalls).toBe(1);
		expect(fakeAudit.calls).toHaveLength(1);
		expect(audited.consistent).toBe(false);
		expect(audited.revisionNodeId).not.toBeNull();
		expect(audited.revisionNodeId).not.toBe(assistantNode.id);
		expect(audited.revisionNode?.parentId).toBe(assistantNode.parentId);
		expect(audited.revisionNode?.raw).toBe(
			"她徒手推开铁门，警惕地扫视空荡的走廊。",
		);
		// 原楼层原文绝对不可变（I4）
		expect(store.getNode(assistantNode.id)?.raw).toBe(originalProse);
		expect(
			store.getNodeMetadata(audited.revisionNodeId as string)
				?.rewriteSourceNodeId,
		).toBe(assistantNode.id);
		// turnMode 绝不自动切换（I6/G8）
		expect(store.getStorySettings(story.id).turnMode).toBe(turnModeBefore);
		expect(listTurnAuditRecords(store, story.id)).toHaveLength(1);
	});

	it("0-LLM plot-beat 基于台账、时钟日偏移与场记基调确定性触发候选方向，且验证 v107 新列与触发器", () => {
		const store = openTestStore();
		const storyA = store.createStory({ title: "节拍测试" });
		const storyB = store.createStory({ title: "跨故事隔离" });

		const n1 = store.appendNode({
			storyId: storyA.id,
			parentId: null,
			role: "user",
			raw: "第三日清晨。",
		});
		const n2 = store.appendNode({
			storyId: storyA.id,
			parentId: n1.id,
			role: "assistant",
			raw: "警报在港口拉响。",
		});
		store.setHead(storyA.id, n2.id);

		const foreignNode = store.appendNode({
			storyId: storyB.id,
			parentId: null,
			role: "user",
			raw: "其他故事楼层",
		});

		// v107 新列验证：scene_logs.scene_tone / story_day_offset
		store.saveSceneLog({
			nodeId: n2.id,
			storyId: storyA.id,
			beat: "港口警报骤起",
			present: ["林晚"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
			sceneTone: "tense",
			storyDayOffset: 3,
		});
		expect(store.getSceneLog(n2.id)).toMatchObject({
			sceneTone: "tense",
			storyDayOffset: 3,
		});

		// v107 新列验证：memory_events.is_flashback 写入即不可变
		const [fb] = store.insertMemoryEvents([
			{
				id: "ev-fb-1",
				storyId: storyA.id,
				sourceNodeId: n2.id,
				ordinal: 0,
				participants: ["林晚"],
				importance: 0.7,
				knowers: ["*"],
				text: "三年前码头的旧忆",
				isFlashback: true,
			},
		]);
		expect(fb?.isFlashback).toBe(true);

		// v107 新列与触发器验证：entity_relations.superseded_at_node_id 跨故事触发器拦截
		const e1 = store.upsertEntity({
			storyId: storyA.id,
			kind: "character",
			name: "林晚",
			source: "card",
		});
		const e2 = store.upsertEntity({
			storyId: storyA.id,
			kind: "character",
			name: "沈青",
			source: "card",
		});
		const rel = store.upsertEntityRelation({
			storyId: storyA.id,
			sourceEntityId: e1.id,
			relationType: "盟友",
			targetEntityId: e2.id,
			anchorNodeId: n1.id,
			supersededAtNodeId: n2.id,
		});
		expect(rel.supersededAtNodeId).toBe(n2.id);
		expect(() =>
			store.upsertEntityRelation({
				storyId: storyA.id,
				sourceEntityId: e1.id,
				relationType: "敌对",
				targetEntityId: e2.id,
				supersededAtNodeId: foreignNode.id,
			}),
		).toThrow();

		// 写入台账警戒值，测试 0-LLM plot-beat
		editState(store, storyA.id, n2.id, ["world", "alertLevel"], 80);

		const rules = [
			{
				id: "beat-harbor-lockdown",
				title: "港口封锁",
				suggestionText: "港务巡逻队即将封锁栈桥，可趁机混入货船或直面盘查",
				kind: "scene_change" as const,
				priority: 10,
				once: true,
				conditions: [
					{
						kind: "ledger_gte" as const,
						path: ["world", "alertLevel"],
						value: 75,
					},
					{ kind: "clock_day_gte" as const, value: 3 },
					{ kind: "scene_tone_in" as const, tones: ["tense", "urgent"] },
				],
			},
			{
				id: "beat-unmatched",
				title: "未命中节拍",
				suggestionText: "不应触发",
				conditions: [{ kind: "clock_day_gte" as const, value: 10 }],
			},
		];

		const firstRun = evaluatePlotBeats(store, storyA.id, rules, {
			persistCandidates: true,
		});
		expect(firstRun.llmCalls).toBe(0);
		expect(firstRun.currentDayOffset).toBe(3);
		expect(firstRun.currentSceneTone).toBe("tense");
		expect(firstRun.triggered).toHaveLength(1);
		expect(firstRun.triggered[0]).toMatchObject({
			beatId: "beat-harbor-lockdown",
			advisoryOnly: true,
			kind: "scene_change",
		});
		expect(store.listDirectorCandidateActions(n2.id)).toHaveLength(1);

		// once=true 节拍二次求值不重复触发
		const secondRun = evaluatePlotBeats(store, storyA.id, rules);
		expect(secondRun.triggered).toHaveLength(0);
	});
});
