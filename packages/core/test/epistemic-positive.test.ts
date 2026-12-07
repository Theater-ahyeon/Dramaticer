import { describe, expect, it } from "vitest";
import { runPlanPhases } from "../src/background/plan-prepare.js";
import { buildSelfCheckList } from "../src/background/plan-review.js";
import {
	CODEX_LOOKUP_TOOL_NAME,
	SECRET_ACQUISITIONS,
	SECRET_ACQUISITION_LABELS,
	createProfileSlotProvider,
	executeReadTool,
	executeWorkspaceReadTool,
	formatKnowerOnlySecretLine,
	isSecretAcquisition,
	parseSecretAcquisition,
	readMemorySecrets,
	readMemoryTimeline,
	renderCodexSceneL1,
	renderSituationCard,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function assertZeroNegativeEpistemic(text: string): void {
	expect(text).not.toContain("不知道");
	expect(text).not.toContain("不知情");
	expect(text.toLowerCase()).not.toContain("unaware");
	expect(text.toLowerCase()).not.toContain("uninformed");
}

describe("正向认知建模：零粉红大象与知情解锁", () => {
	it("secrets_json 局部认知取代负向表述，且知情后自动消解误解", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "秘密" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "他们站在钟楼门口。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: n1.id,
			role: "assistant",
			raw: "凛把真钥匙藏进怀里。",
		});
		const n2 = store.appendNode({
			id: "n2",
			storyId: "s1",
			parentId: a1.id,
			role: "user",
			raw: "卫宫问起了钥匙。",
		});
		const a2 = store.appendNode({
			id: "a2",
			storyId: "s1",
			parentId: n2.id,
			role: "assistant",
			raw: "凛告诉卫宫钥匙在自己手里。",
		});

		const lin = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "凛",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s1",
			roleInStory: "main",
			summary: "持钥者",
			publicProfile: "手里握着半截断链。",
			secrets: [
				{
					id: "sec-key",
					fact: "真钥匙一直贴身藏在凛的袖袋里",
					knownBy: ["凛"],
					mistakenBeliefs: {
						卫宫: "深信钥匙已被黑影丢进河底",
						远坂: "以为门房锁匠还留着备用钥匙",
					},
					unlockWhen: "凛当众取出钥匙",
				},
			],
		});

		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s1",
			beat: "隐瞒",
			present: ["凛", "卫宫"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});

		const beforeSecrets = readMemorySecrets(store, "s1", a1.id);
		expect(beforeSecrets).toHaveLength(1);
		expect(beforeSecrets[0]?.knowers).toEqual(["凛"]);
		expect(beforeSecrets[0]?.mistakenBeliefs).toEqual({
			卫宫: "深信钥匙已被黑影丢进河底",
			远坂: "以为门房锁匠还留着备用钥匙",
		});

		// L1 场景渲染只含在场角色卫宫的局部认知与仅知情者（凛），绝不出现任何“不知道”
		const l1 = renderCodexSceneL1(store, "s1", a1.id);
		expect(l1?.text).toContain("卫宫 当前认为：「深信钥匙已被黑影丢进河底」");
		expect(l1?.text).toContain(
			"私密事实（仅知情者：凛）：「真钥匙一直贴身藏在凛的袖袋里」",
		);
		assertZeroNegativeEpistemic(l1?.text ?? "");

		// 局面卡同样满足正向认知约束，且只包含私密事实与局部认知
		const card = renderSituationCard(store, "s1", a1.id);
		expect(card?.text).toContain("私密事实（仅知情者：凛）");
		expect(card?.text).toContain("卫宫 当前认为：「深信钥匙已被黑影丢进河底」");
		assertZeroNegativeEpistemic(card?.text ?? "");

		// 卫宫知情后，自动消解卫宫的错误认知，不再出现在 mistakenBeliefs 中
		store.appendStateDiff({
			storyId: "s1",
			nodeId: a2.id,
			source: "model",
			path: ["knowledge", "卫宫", "k1"],
			op: "set",
			value: { factId: "sec-key", text: "凛亲手把真钥匙交给了卫宫" },
		});
		const afterSecrets = readMemorySecrets(store, "s1", a2.id);
		expect(afterSecrets[0]?.knowers).toEqual(["凛", "卫宫"]);
		expect(afterSecrets[0]?.mistakenBeliefs).toEqual({
			远坂: "以为门房锁匠还留着备用钥匙",
		});
	});

	it("全链路模块（自查、工作区文件、人物档案槽位、codex_lookup、plan-prepare）均无负向认知措辞", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "全链路检查" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "开始夜谈。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: n1.id,
			role: "assistant",
			raw: "阿宁推开木门，阿宁对房间里的毒酒毫不知觉。",
		});
		const lin = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "凛",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s1",
			roleInStory: "main",
			publicProfile: "端着托盘。",
			secrets: [
				{
					id: "sec-wine",
					fact: "红酒杯里下了无色安眠药",
					knownBy: ["凛"],
					mistakenBeliefs: { 阿宁: "以为那只是陈年红酒" },
				},
			],
		});
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s1",
			beat: "入座",
			present: ["凛", "阿宁"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.saveSceneArchive({
			endNodeId: a1.id,
			storyId: "s1",
			startNodeId: a1.id,
			floorCount: 1,
			boundary: "scene-ends",
			present: ["凛"],
			summary: "凛独自端酒进门",
			profiles: [],
			informed: [],
			stateChanges: [],
			cluesOpened: [],
			cluesClosed: [],
		});

		// 1. 自查清单
		const selfCheck = buildSelfCheckList(store, "s1", a1.id);
		assertZeroNegativeEpistemic(selfCheck.join("\n"));
		expect(selfCheck.join("\n")).toContain("仅凛知晓");

		// 2. 深回合工作区 故事/秘密.md
		const wsFile = executeWorkspaceReadTool(
			"file_read",
			{ path: "故事/秘密.md" },
			{ store, storyId: "s1", beforeNodeId: a1.id },
		);
		assertZeroNegativeEpistemic(wsFile.content);
		expect(wsFile.content).toContain("仅知情者：凛");
		expect(wsFile.content).toContain("局部认知（阿宁）：以为那只是陈年红酒");

		// 3. 人物档案槽位（知情标注）
		store.updateStorySettings("s1", {});
		const profileProvider = createProfileSlotProvider(store);
		const profileContent = await profileProvider.provide({
			slot: "profile",
			storyId: "s1",
			nodeId: a1.id,
			switches: { knows: true },
			state: undefined,
		});
		assertZeroNegativeEpistemic(
			profileContent?.messages.map((m) => m.content).join("\n") ?? "",
		);

		// 4. codex_lookup 视角过滤（传 viewpoint=阿宁 时，不透出仅凛知情的私密事实）
		const asAning = await executeReadTool(
			CODEX_LOOKUP_TOOL_NAME,
			{ query: "凛" },
			{ store, storyId: "s1", beforeNodeId: a1.id, viewpoint: "阿宁" },
		);
		expect(asAning).not.toContain("无色安眠药");
		assertZeroNegativeEpistemic(asAning);

		// 5. plan-prepare 提示词
		const capturedPrompts: string[] = [];
		await runPlanPhases({
			store,
			storyId: "s1",
			anchorNodeId: a1.id,
			playerMessage: "举杯",
			push: null,
			client: {
				async complete(req) {
					capturedPrompts.push(req.messages.map((m) => m.content).join("\n"));
					return {
						text: "[]",
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "fake",
						channel: "fake",
						usage: {
							promptTokens: 5,
							completionTokens: 5,
							totalTokens: 10,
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
				},
				stream() {
					throw new Error("no stream");
				},
			},
		});
		const combined = capturedPrompts.join("\n");
		expect(combined.length).toBeGreaterThan(0);
		assertZeroNegativeEpistemic(combined);
	});

	it("秘密获知途径（direct/witnessed/hearsay/inferred）零 LLM 透传并兼容无字段旧数据", () => {
		expect(SECRET_ACQUISITIONS).toEqual([
			"direct",
			"witnessed",
			"hearsay",
			"inferred",
		]);
		expect(SECRET_ACQUISITION_LABELS).toEqual({
			direct: "亲历",
			witnessed: "目击",
			hearsay: "转述",
			inferred: "推测",
		});
		expect(isSecretAcquisition("witnessed")).toBe(true);
		expect(isSecretAcquisition("guessed")).toBe(false);
		expect(parseSecretAcquisition(" hearsay ")).toBe("hearsay");
		expect(parseSecretAcquisition("unknown")).toBeUndefined();

		const { store } = openTempStore();
		store.createStory({ id: "s-acq", title: "获知途径测试" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s-acq",
			parentId: null,
			role: "user",
			raw: "推开阁楼木门。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-acq",
			parentId: n1.id,
			role: "assistant",
			raw: "林雪听见门后传来低语。",
		});

		// 手动写入带 acquisition 的秘密、无 acquisition 的旧格式秘密、非法值秘密
		store.savePlayerEdit({
			storyId: "s-acq",
			nodeId: a1.id,
			kind: "secret",
			target: "manual-1",
			value: {
				text: "阁楼暗格藏着旧账本",
				knowers: ["林雪"],
				mistakenBeliefs: { 陈默: "以为账本早已烧毁" },
				acquisition: "witnessed",
			},
			locked: true,
		});
		store.savePlayerEdit({
			storyId: "s-acq",
			nodeId: a1.id,
			kind: "secret",
			target: "manual-legacy",
			value: {
				text: "门锁曾被撬动过",
				knowers: ["陈默"],
				mistakenBeliefs: {},
			},
			locked: true,
		});
		store.savePlayerEdit({
			storyId: "s-acq",
			nodeId: a1.id,
			kind: "secret",
			target: "manual-invalid",
			value: {
				text: "非法途径值应静默忽略",
				knowers: ["林雪"],
				acquisition: "telepathy",
			},
			locked: true,
		});

		const secrets = readMemorySecrets(store, "s-acq", a1.id);
		const s1 = secrets.find((item) => item.id === "manual-1");
		const sLegacy = secrets.find((item) => item.id === "manual-legacy");
		const sInvalid = secrets.find((item) => item.id === "manual-invalid");

		expect(s1?.acquisition).toBe("witnessed");
		expect(sLegacy?.acquisition).toBeUndefined();
		expect(sInvalid?.acquisition).toBeUndefined();

		const lineWithAcq = formatKnowerOnlySecretLine({
			text: "阁楼暗格藏着旧账本",
			knowers: ["林雪"],
			acquisition: "witnessed",
		});
		expect(lineWithAcq).toBe(
			"私密事实（仅知情者：林雪 · 途径：目击）：「阁楼暗格藏着旧账本」",
		);
		assertZeroNegativeEpistemic(lineWithAcq);

		const lineLegacy = formatKnowerOnlySecretLine({
			text: "门锁曾被撬动过",
			knowers: ["陈默"],
		});
		expect(lineLegacy).toBe("私密事实（仅知情者：陈默）：「门锁曾被撬动过」");
	});

	it("readMemoryTimeline 透传每场的起止楼层号与章节号", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-tl", title: "时间线楼层" });
		const f1 = store.appendNode({
			id: "f1",
			storyId: "s-tl",
			parentId: null,
			role: "user",
			raw: "一",
		});
		const f2 = store.appendNode({
			id: "f2",
			storyId: "s-tl",
			parentId: f1.id,
			role: "assistant",
			raw: "二",
		});
		const f3 = store.appendNode({
			id: "f3",
			storyId: "s-tl",
			parentId: f2.id,
			role: "user",
			raw: "三",
		});
		const f4 = store.appendNode({
			id: "f4",
			storyId: "s-tl",
			parentId: f3.id,
			role: "assistant",
			raw: "四",
		});
		store.saveSceneArchive({
			endNodeId: f2.id,
			storyId: "s-tl",
			startNodeId: f2.id,
			floorCount: 1,
			boundary: "scene-ends",
			present: ["林雪"],
			summary: "第一场结束",
			profiles: [],
			informed: [],
			stateChanges: [],
			cluesOpened: [],
			cluesClosed: [],
		});
		store.saveSceneArchive({
			endNodeId: f4.id,
			storyId: "s-tl",
			startNodeId: f4.id,
			floorCount: 1,
			boundary: "scene-ends",
			present: ["林雪", "陈默"],
			summary: "第二场结束",
			profiles: [],
			informed: [],
			stateChanges: [],
			cluesOpened: [],
			cluesClosed: [],
		});

		const timeline = readMemoryTimeline(store, "s-tl", f4.id);
		expect(timeline).toHaveLength(2);
		expect(timeline[0]?.startFloorNo).toBe(2);
		expect(timeline[0]?.endFloorNo).toBe(2);
		expect(timeline[0]?.chapterNo).toBe(1);
		expect(timeline[1]?.startFloorNo).toBe(4);
		expect(timeline[1]?.endFloorNo).toBe(4);
	});
});
