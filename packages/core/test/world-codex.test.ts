import { describe, expect, it } from "vitest";
import { prepareTurnContextReuse } from "../src/chat/turn-cache.js";
import {
	CODEX_LOOKUP_TOOL_NAME,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryPluginAssembler,
	contextPackFingerprint,
	createCodexCharacterSlotProvider,
	createCodexConstantSlotProvider,
	createCodexDynamicSlotProvider,
	createDefaultContextTemplate,
	createEventStream,
	createLoreSlotProvider,
	executeReadTool,
	loadReusableContextPack,
	migrateLoreEntriesToNative,
	readCodexRevision,
	recallCodexL2Fallback,
	renderCodexCharacterL0,
	renderCodexConstantL0,
	renderCodexSceneL1,
	runChatTurn,
	updateStoryPluginScope,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 12,
	completionTokens: 18,
	totalTokens: 30,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function createFakeClient(reply = "新的楼层。"): {
	client: LlmStreamingClient;
	requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request): Promise<LlmResult> {
			requests.push(request);
			return {
				text: reply,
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
				continuation: null,
			};
		},
		stream(request: LlmRequest) {
			return createEventStream(async (emit) => {
				const result = await this.complete(request);
				emit({ type: "text_delta", delta: result.text });
				return result;
			});
		},
	};
	return { client, requests };
}

describe("原生世界图谱 v90 仓储、修订号与 UoW 事务", () => {
	it("CRUD 完整并在每次写入原子递进 codex_revision，异常时回滚", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "测试" });
		const r0 = readCodexRevision(store, "s1");
		expect(r0).toBe(0);

		const ax = store.upsertWorldAxiom({
			storyId: "s1",
			title: "重力学",
			content: "铁器会向下坠落。",
			sortOrder: 1,
			enabled: true,
		});
		expect(readCodexRevision(store, "s1")).toBe(1);
		expect(store.listWorldAxioms("s1")).toHaveLength(1);

		const entA = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "林雪",
			description: "守夜人",
			source: "manual",
		});
		const entB = store.upsertEntity({
			storyId: "s1",
			kind: "location",
			name: "钟楼",
			description: "山顶古楼",
			source: "manual",
		});
		const revBeforeProfile = readCodexRevision(store, "s1");

		const profile = store.upsertEntityProfile({
			entityId: entA.id,
			storyId: "s1",
			roleInStory: "protagonist",
			summary: "旧宅守夜人，冷静敏锐",
			publicProfile: "总提着一盏防风煤油灯。",
			deepProfile: "二十年前目睹过旧宅大火。",
			habits: ["擦拭灯罩", "夜半巡阶"],
		});
		expect(profile.roleInStory).toBe("protagonist");
		expect(readCodexRevision(store, "s1")).toBe(revBeforeProfile + 1);

		const rel = store.upsertEntityRelation({
			storyId: "s1",
			sourceEntityId: entA.id,
			relationType: "驻守",
			targetEntityId: entB.id,
			note: "每晚十点巡查",
		});
		expect(rel.relationType).toBe("驻守");

		const thread = store.upsertOpenThread({
			storyId: "s1",
			title: "钟楼顶层的铜锁从未打开过",
			status: "open",
			entityIds: [entA.id],
			locationEntityId: entB.id,
		});
		expect(thread.status).toBe("open");

		const revBeforeFail = readCodexRevision(store, "s1");
		// 事务内制造跨故事/外键冲突，验证原子回滚不泄漏新公理或递增版本
		store.createStory({ id: "s2", title: "另一个故事" });
		const foreignEnt = store.upsertEntity({
			storyId: "s2",
			kind: "character",
			name: "外客",
			source: "manual",
		});
		expect(() =>
			store.uow.run((ports) => {
				ports.worldCodex.upsertWorldAxiom({
					storyId: "s1",
					title: "应回滚的公理",
					content: "不该留存",
				});
				ports.worldCodex.upsertEntityProfile({
					entityId: foreignEnt.id,
					storyId: "s1",
					roleInStory: "supporting",
				});
			}),
		).toThrow();
		expect(
			store.listWorldAxioms("s1").some((item) => item.title === "应回滚的公理"),
		).toBe(false);
		expect(readCodexRevision(store, "s1")).toBe(revBeforeFail);

		expect(store.deleteWorldAxiom("s1", ax.id)).toBe(true);
		expect(store.deleteEntityRelation("s1", rel.id)).toBe(true);
		expect(store.deleteOpenThread("s1", thread.id)).toBe(true);
		expect(store.deleteEntityProfile(entA.id)).toBe(true);
	});

	it("codex_revision 绑定 ContextPack 指纹，修改设定即 O(1) 失效旧包", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "缓存失效" });
		store.appendNode({
			id: "n0",
			storyId: "s1",
			parentId: null,
			role: "system",
			raw: "开端",
		});
		store.upsertWorldAxiom({
			storyId: "s1",
			title: "法则一",
			content: "夜晚禁止点灯。",
		});

		const assembler = new StoryPluginAssembler();
		const scope1 = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: null,
		});
		const { client, requests } = createFakeClient();
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const turn1 = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我推开门。",
			template,
			providers: scope1.providers,
			budgetTokens: 8_000,
			structuredOutput: "text-tags",
			model: "fake",
			activePluginIds: scope1.activePluginIds,
		});
		const savedPack = store.getContextPack(turn1.userNode.id);
		expect(savedPack?.payload.fingerprint).toBeTruthy();
		expect(requests[0]?.messages.map((m) => m.content).join("\n")).toContain(
			"夜晚禁止点灯",
		);

		// 同一节点分支重算时未改 codex，先验证同指纹命中；改写世界法则后指纹立刻变化并立即失效旧包
		const reuseHit = prepareTurnContextReuse({
			store,
			storyId: "s1",
			userNodeId: turn1.userNode.id,
			template,
			budgetTokens: 8_000,
			profile: "native",
			providers: scope1.providers,
		});
		expect(reuseHit.fingerprint).toBe(savedPack?.payload.fingerprint);
		expect(reuseHit.cached).not.toBeNull();

		store.upsertWorldAxiom({
			storyId: "s1",
			title: "法则二",
			content: "子夜钟声敲响十二下。",
		});
		const reuseMiss = prepareTurnContextReuse({
			store,
			storyId: "s1",
			userNodeId: turn1.userNode.id,
			template,
			budgetTokens: 8_000,
			profile: "native",
			providers: scope1.providers,
		});
		expect(reuseMiss.fingerprint).not.toBe(reuseHit.fingerprint);
		expect(reuseMiss.cached).toBeNull();
		await scope1.dispose();
	});
});

describe("L0-L3 四级分层喂给与防双注入", () => {
	it("L0 常驻世界法则/名录与主角档案，且存在原生主角档案时抑制原始 characterPrompt", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "分层" });
		const root = store.appendNode({
			id: "n0",
			storyId: "s1",
			parentId: null,
			role: "system",
			raw: "开始",
		});
		const lin = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "林雪",
			description: "旧卡里的简陋描述",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s1",
			roleInStory: "protagonist",
			summary: "守夜人，提煤油灯",
			publicProfile: "原生长篇公开档案：旧宅守护者。",
			deepProfile: "深层动机：寻找失踪的兄长。",
		});
		const tower = store.upsertEntity({
			storyId: "s1",
			kind: "location",
			name: "钟楼",
			description: "村北的高塔",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: tower.id,
			storyId: "s1",
			roleInStory: "background",
			summary: "村北废弃高塔",
			publicProfile: "塔顶有一口生锈铜钟。",
			deepProfile: "地下室藏着密道机关，曾是守密人祭坛。",
		});
		store.upsertWorldAxiom({
			storyId: "s1",
			title: "雨夜规律",
			content: "暴雨夜里煤油灯火不会熄灭。",
		});
		store.upsertOpenThread({
			storyId: "s1",
			title: "密道机关的钥匙下落不明",
			status: "open",
			entityIds: [tower.id],
			locationEntityId: tower.id,
		});

		const charL0 = renderCodexCharacterL0(
			store,
			"s1",
			root.id,
			"LEGACY_RAW_CHARACTER_PROMPT_SHOULD_NOT_REPEAT",
		);
		expect(charL0?.text).toContain("原生长篇公开档案：旧宅守护者");
		expect(charL0?.text).not.toContain(
			"LEGACY_RAW_CHARACTER_PROMPT_SHOULD_NOT_REPEAT",
		);

		const constL0 = renderCodexConstantL0(store, "s1", root.id);
		expect(constL0?.text).toContain("雨夜规律");
		expect(constL0?.text).toContain("林雪");
		expect(constL0?.text).toContain("钟楼");
		expect(constL0?.text).toContain("密道机关的钥匙下落不明");

		// 验证 L0 provider 与 assembler 禁用 world-index 抑制重复
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "LEGACY_RAW_CHARACTER_PROMPT_SHOULD_NOT_REPEAT",
		});
		const worldIndexOut = await scope.providers.world_index?.provide({
			slot: "world_index",
			storyId: "s1",
			nodeId: root.id,
			switches: {},
			state: undefined,
		});
		expect(worldIndexOut ?? null).toBeNull();
		const charOut = await scope.providers.character?.provide({
			slot: "character",
			storyId: "s1",
			nodeId: root.id,
			switches: {},
			state: undefined,
		});
		expect(charOut?.messages[0]?.content).not.toContain(
			"LEGACY_RAW_CHARACTER_PROMPT_SHOULD_NOT_REPEAT",
		);
		await scope.dispose();
	});

	it("L1 确定性唤醒在场与 1-hop 关系，L2 排除 L1 并按查询召回非在场深层档案", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "L1L2" });
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "我站在门厅。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: u1.id,
			role: "assistant",
			raw: "阿宁走了过来。",
		});

		const aning = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "阿宁",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: aning.id,
			storyId: "s1",
			roleInStory: "supporting",
			summary: "邮差",
			publicProfile: "穿着湿漉漉的雨衣。",
			deepProfile: "阿宁其实是侦探。",
			habits: ["总爱扶眼镜"],
		});
		const mentor = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "陈伯",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: mentor.id,
			storyId: "s1",
			roleInStory: "supporting",
			summary: "退休铁匠",
			publicProfile: "住在南巷铺子里。",
			deepProfile: "陈伯掌握着锻造银钥匙的秘法。",
		});
		store.upsertEntityRelation({
			storyId: "s1",
			sourceEntityId: aning.id,
			relationType: "师承",
			targetEntityId: mentor.id,
			note: "常向陈伯请教机关",
		});
		const mo = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "莫先生",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: mo.id,
			storyId: "s1",
			roleInStory: "supporting",
			summary: "古董商",
			publicProfile: "住在城西当铺。",
			deepProfile: "莫先生藏着半张矿脉地图与铜钥匙的真正来历。",
		});

		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s1",
			beat: "试探",
			present: ["阿宁"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendStateDiff({
			storyId: "s1",
			nodeId: a1.id,
			source: "model",
			path: ["scene", "current", "place"],
			op: "set",
			value: "门厅",
		});

		const l1 = renderCodexSceneL1(store, "s1", a1.id);
		expect(l1?.text).toContain("穿着湿漉漉的雨衣");
		expect(l1?.text).toContain("总爱扶眼镜");
		expect(l1?.text).toContain("阿宁 —(师承)→ 陈伯");
		expect(l1?.coveredEntityIds).toContain(aning.id);
		expect(l1?.coveredEntityIds).toContain(mentor.id);

		const l2 = recallCodexL2Fallback(
			store,
			"s1",
			a1.id,
			"阿宁打听矿脉地图与铜钥匙的来历",
			{ excludedEntityIds: new Set(l1?.coveredEntityIds ?? []) },
		);
		expect(l2?.text).toContain("莫先生藏着半张矿脉地图与铜钥匙的真正来历");
		expect(l2?.text).not.toContain("阿宁其实是侦探");
		expect(l2?.text).not.toContain("锻造银钥匙的秘法");
	});

	it("L3 codex_lookup 工具随插件档案门控且返回正确档案，迁移后的 lore_entries 不再双注入", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "工具与防双注入" });
		const n0 = store.appendNode({
			id: "n0",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "门厅有什么？",
		});

		store.insertLoreEntries([
			{
				id: "lore-1",
				storyId: "s1",
				name: "铁律 · 银锁",
				content: "银锁只能被原主人开启。",
				constant: true,
				keywords: ["银锁"],
				source: "s-axiom",
			},
			{
				id: "lore-2",
				storyId: "s1",
				name: "沈青",
				content: "沈青是阁楼管理员。",
				constant: false,
				keywords: ["沈青"],
				source: "s-entity",
			},
		]);
		store.saveImportAuditEntries("s1", [
			{
				source: "s-axiom",
				title: "铁律 · 银锁",
				content: "银锁只能被原主人开启。",
				matches: [{ kind: "common", rules: ["r1"] }],
				rulePrimary: "common",
				constant: true,
			},
			{
				source: "s-entity",
				title: "沈青",
				content: "沈青是阁楼管理员。",
				matches: [{ kind: "entity", rules: ["r2"] }],
				rulePrimary: "entity",
				constant: false,
			},
		]);
		migrateLoreEntriesToNative(store, "s1");

		// 直接调用旧 lore provider 也跳过已迁移条目，绝不双注入
		const loreProvider = createLoreSlotProvider(store);
		const loreOut = await loreProvider.provide({
			slot: "lore",
			storyId: "s1",
			nodeId: n0.id,
			switches: {},
			state: undefined,
		});
		expect(loreOut).toBeNull();

		// L3 codex_lookup 查实体与公理
		const lookup = await executeReadTool(
			CODEX_LOOKUP_TOOL_NAME,
			{ query: "沈青" },
			{ store, storyId: "s1", beforeNodeId: n0.id },
		);
		expect(lookup).toContain("沈青");
		expect(lookup).toContain("阁楼管理员");

		// 切到 full-st-verbatim 档案时工具切换为 lore_lookup
		updateStoryPluginScope(store, "s1", { profileId: "full-st-verbatim" });
		const { client, requests } = createFakeClient();
		const assembler = new StoryPluginAssembler();
		const compatScope = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是守夜人。",
		});
		await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "测试工具",
			template: createDefaultContextTemplate({
				structuredOutput: "function-call",
			}),
			providers: compatScope.providers,
			budgetTokens: 4_000,
			structuredOutput: "function-call",
			model: "fake",
			activePluginIds: compatScope.activePluginIds,
		});
		const toolNames = requests[0]?.tools?.map((tool) => tool.name) ?? [];
		expect(toolNames).toContain("lore_lookup");
		expect(toolNames).not.toContain("codex_lookup");
		await compatScope.dispose();
	});

	it("存量无 entity_profiles 的故事惰性回退到 characterPrompt 与 entities.description", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "legacy", title: "存量" });
		const n0 = store.appendNode({
			id: "n0",
			storyId: "legacy",
			parentId: null,
			role: "user",
			raw: "开始",
		});
		store.upsertEntity({
			storyId: "legacy",
			kind: "character",
			name: "无档案旧角色",
			description: "来自旧卡的描写",
			source: "character-card",
		});

		const charSlot = createCodexCharacterSlotProvider(
			store,
			"LEGACY_CHARACTER_PROMPT",
		);
		const charOut = await charSlot.provide({
			slot: "character",
			storyId: "legacy",
			nodeId: n0.id,
			switches: {},
			state: undefined,
		});
		expect(charOut?.messages[0]?.content).toContain("LEGACY_CHARACTER_PROMPT");

		const constSlot = createCodexConstantSlotProvider(store);
		const constOut = await constSlot.provide({
			slot: "lore_constant",
			storyId: "legacy",
			nodeId: n0.id,
			switches: {},
			state: undefined,
		});
		expect(constOut?.messages[0]?.content).toContain("无档案旧角色");

		const dynSlot = createCodexDynamicSlotProvider(store);
		expect(dynSlot).toBeDefined();
	});

	it("lookupCodexEntries 叠加 secret 玩家编辑/禁用并发出 mistakenBeliefs，且 WRITING_CONTRACT 禁止打破第四面墙", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-sec", title: "秘密视图" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s-sec",
			parentId: null,
			role: "assistant",
			raw: "林雪把信放进抽屉。",
		});
		const lin = store.upsertEntity({
			storyId: "s-sec",
			kind: "character",
			name: "林雪",
			source: "character-card",
		});
		const shen = store.upsertEntity({
			storyId: "s-sec",
			kind: "character",
			name: "沈青",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-sec",
			roleInStory: "main",
			summary: "守夜人",
			publicProfile: "冷静克制",
			deepProfile: "藏着旧信",
			secrets: [
				{
					id: "sec-letter",
					fact: "旧信真正署名是林雪的母亲",
					knownBy: [lin.id],
					mistakenBeliefs: {
						[shen.id]: "以为旧信只是普通欠条",
					},
					unlockWhen: undefined,
				},
				{
					id: "sec-disabled",
					fact: "这条秘密将被玩家禁用",
					knownBy: [lin.id],
					mistakenBeliefs: {},
					unlockWhen: undefined,
				},
			],
		});
		store.savePlayerEdit({
			storyId: "s-sec",
			nodeId: n1.id,
			kind: "secret",
			target: "sec-disabled",
			value: { text: "禁用" },
			locked: true,
			disabled: true,
		});
		store.savePlayerEdit({
			storyId: "s-sec",
			nodeId: n1.id,
			kind: "secret",
			target: "sec-letter",
			value: {
				text: "旧信实际隐藏着当年火灾真相",
				knowers: [lin.id],
				mistakenBeliefs: {
					[shen.id]: "以为是林雪寄给老师的信",
				},
			},
			locked: true,
			disabled: false,
		});

		const omni = await executeReadTool(
			CODEX_LOOKUP_TOOL_NAME,
			{ query: "林雪" },
			{ store, storyId: "s-sec", beforeNodeId: n1.id },
		);
		expect(omni).toContain("旧信实际隐藏着当年火灾真相");
		expect(omni).toContain("局部认知（沈青误以为）：以为是林雪寄给老师的信");
		expect(omni).not.toContain("这条秘密将被玩家禁用");

		// 沈青视角只看到自己的误解，不看到林雪独占的真相
		store.updateStorySettings("s-sec", { viewpoint: "沈青" });
		const povShen = await executeReadTool(
			CODEX_LOOKUP_TOOL_NAME,
			{ query: "林雪" },
			{ store, storyId: "s-sec", beforeNodeId: n1.id },
		);
		expect(povShen).not.toContain("旧信实际隐藏着当年火灾真相");
		expect(povShen).toContain("局部认知（沈青误以为）：以为是林雪寄给老师的信");

		const { WRITING_CONTRACT } = await import("../src/index.js");
		expect(WRITING_CONTRACT).toContain("零破壁元叙事");
	});

	it("renderCodexSceneL1 基于故事内 storyTime / time.current 计算相对时间而非挂钟 createdAt", async () => {
		const { renderCodexSceneL1 } = await import("../src/index.js");
		const { store } = openTempStore();
		store.createStory({ id: "s-codex-time", title: "图谱时间" });
		const lin = store.upsertEntity({
			storyId: "s-codex-time",
			kind: "character",
			name: "林雪",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-codex-time",
			roleInStory: "supporting",
			summary: "守夜人",
			publicProfile: "冷静",
		});
		store.appendNode({
			id: "n1",
			storyId: "s-codex-time",
			parentId: null,
			role: "assistant",
			raw: "林雪在灯下整理旧信。",
			createdAt: "2026-12-05T00:00:00.000Z",
		});
		store.appendStateDiff({
			storyId: "s-codex-time",
			nodeId: "n1",
			path: ["time", "current"],
			op: "set",
			value: "2026-11-20T12:00:00.000Z",
			source: "settler",
		});
		store.appendNotebookVersion({
			storyId: "s-codex-time",
			entityId: lin.id,
			nodeId: "n1",
			base: "守夜人",
			now: "正在查找旧信线索。",
			past: [],
			locked: [],
			source: "compile",
			note: null,
		});
		store.appendNode({
			id: "n2",
			storyId: "s-codex-time",
			parentId: "n1",
			role: "assistant",
			raw: "半个月后，林雪再次出现。",
			createdAt: "2026-12-05T00:01:00.000Z",
		});
		store.appendStateDiff({
			storyId: "s-codex-time",
			nodeId: "n2",
			path: ["time", "current"],
			op: "set",
			value: "2026-12-04T12:00:00.000Z",
			source: "settler",
		});
		store.saveSceneLog({
			nodeId: "n2",
			storyId: "s-codex-time",
			beat: "重逢",
			present: ["林雪"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});

		const rendered = renderCodexSceneL1(store, "s-codex-time", "n2");
		expect(rendered?.text).toContain("当下（距今 14 天前 · 第 1 楼）");
	});
});
