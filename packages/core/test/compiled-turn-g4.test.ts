import { describe, expect, it } from "vitest";
import {
	prepareTurnContextReuse,
	resolveTurnAssembledContext,
} from "../src/chat/turn-cache.js";
import {
	type ContextSlotProviders,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	PromptViewCache,
	type StoryStore,
	WRITING_CONTRACT,
	assembleContext,
	compileTurnContext,
	computePromptViewCacheKey,
	createCompiledTurnIR,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createLoreConstantSlotProvider,
	createLoreDynamicSlotProvider,
	createStandardChatSlots,
	createStaticSlotProvider,
	isCompiledTurnIR,
	readLoreRevision,
	readPluginsScopeRevision,
	readWritingRevision,
	regenerateAssistantTurn,
	renderCachedNodePromptView,
	resolveAdaptiveMaxTokens,
	runChatTurn,
	serializeCompiledTurnIR,
	updateStoryPluginScope,
	writeStoryCustomStripTags,
	writeWritingEntries,
	writeWritingOverrides,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 100,
	completionTokens: 40,
	totalTokens: 140,
	reasoningTokens: 0,
	cachedTokens: 90,
};

function createRecordingClient(): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete() {
			throw new Error("本测试不使用 complete");
		},
		stream(request) {
			const turnNo = requests.length + 1;
			requests.push(request);
			const text = `第 ${turnNo} 轮正文：风过青石阶。`;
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

function seedBaseStory(store: StoryStore): void {
	store.createStory({ id: "s1", title: "G4 缓存主干" });
	store.appendNode({
		id: "a0",
		storyId: "s1",
		parentId: null,
		role: "assistant",
		raw: "古镇暮色四合，灯笼初亮。",
	});
	store.insertLoreEntries([
		{
			id: "lore-const-1",
			storyId: "s1",
			name: "世界常识",
			content: "青石镇逢雨必起雾，子时闭市。",
			constant: true,
			source: "g4:const-1",
		},
		{
			id: "lore-dyn-harbor",
			storyId: "s1",
			name: "码头",
			content: "码头停着三艘黑帆商船。",
			constant: false,
			keywords: ["码头", "黑帆"],
			source: "g4:dyn-harbor",
		},
		{
			id: "lore-dyn-temple",
			storyId: "s1",
			name: "古庙",
			content: "古庙钟楼每逢朔夜自鸣。",
			constant: false,
			keywords: ["古庙", "钟楼"],
			source: "g4:dyn-temple",
		},
	]);
}

describe("G4：CompiledTurnIR 品牌冻结、多角色 hotSuffix 与尾预填充", () => {
	it("保留有序多角色 hotSuffix、纯 WRITING_CONTRACT 定位与 assistantPrefill 透传/回落", () => {
		const ir = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色设定" }],
			chapterArchives: [
				{
					id: "ch-1",
					startNodeId: "n1",
					endNodeId: "n5",
					content: "第一章摘要",
				},
			],
			historyBlocks: [{ nodeId: "a0", role: "assistant", content: "开场正文" }],
			hotSuffix: [
				{ role: "system", content: "动态世界书命中" },
				{ role: "assistant", content: "示例风格段落" },
				{ role: "user", content: "本轮最终输入指引" },
			],
			contract: { role: "system", content: WRITING_CONTRACT },
			assistantPrefill: "暮色渐沉，",
		});

		expect(isCompiledTurnIR(ir)).toBe(true);
		expect(isCompiledTurnIR({ ...ir })).toBe(false);
		expect(Object.isFrozen(ir)).toBe(true);

		const nativePrefill = serializeCompiledTurnIR(ir, {
			supportsPrefill: true,
		});
		expect(nativePrefill.map((m) => m.role)).toEqual([
			"system",
			"system",
			"assistant",
			"system",
			"assistant",
			"system",
			"user",
			"assistant",
		]);
		// WRITING_CONTRACT 位于最终 user 消息之前且不被覆盖
		expect(nativePrefill[5]?.content).toBe(WRITING_CONTRACT);
		expect(nativePrefill[6]?.content).toBe("本轮最终输入指引");
		// assistantPrefill 位于最终 user 消息之后
		expect(nativePrefill[7]).toEqual({
			role: "assistant",
			content: "暮色渐沉，",
		});

		const nudgeFallback = serializeCompiledTurnIR(ir, {
			supportsPrefill: false,
			prefillFallback: "nudge",
		});
		expect(nudgeFallback.at(-1)?.role).toBe("system");
		expect(nudgeFallback.at(-1)?.content).toContain("暮色渐沉，");

		const omitFallback = serializeCompiledTurnIR(ir, {
			supportsPrefill: false,
			prefillFallback: "omit",
		});
		expect(omitFallback.at(-1)?.content).toBe("本轮最终输入指引");
	});

	it("默认原生模板协议段为纯净 WRITING_CONTRACT（零默认结构化标签诱导），自适应 maxTokens 遵循 8K/16K/32K", () => {
		const tplText = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const tplFc = createDefaultContextTemplate({
			structuredOutput: "function-call",
		});
		const protocolText = tplText.segments.at(-1);
		const protocolFc = tplFc.segments.at(-1);
		expect(protocolText?.kind === "static" ? protocolText.text : "").toBe(
			WRITING_CONTRACT,
		);
		expect(protocolFc?.kind === "static" ? protocolFc.text : "").toBe(
			WRITING_CONTRACT,
		);
		expect(
			protocolText?.kind === "static" ? protocolText.text : "",
		).not.toContain("<state_update>");
		expect(protocolFc?.kind === "static" ? protocolFc.text : "").not.toContain(
			"plot_note",
		);

		expect(resolveAdaptiveMaxTokens(65_536, "off")).toBe(8_192);
		expect(resolveAdaptiveMaxTokens(65_536, "low")).toBe(16_384);
		expect(resolveAdaptiveMaxTokens(65_536, "high")).toBe(32_768);
		expect(resolveAdaptiveMaxTokens(4_096, "high")).toBe(4_096);
	});
});

describe("G4：15 轮合成对话冷前缀 100% 字节稳定 + 动态世界书零击穿", () => {
	it("15 轮交替触发动态世界书与动态局面时，冷前缀与历史前缀字节 100% 一致", async () => {
		const { store } = openTempStore();
		seedBaseStory(store);
		const { client, requests } = createRecordingClient();
		let situationVariant = 0;

		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "你扮演青石镇掌灯人。" }],
				"card:掌灯人",
			),
			lore_constant: createLoreConstantSlotProvider(store),
			lore_dynamic: createLoreDynamicSlotProvider(store),
			history: createHistorySlotProvider(store, { limit: 40 }),
			situation: {
				provide() {
					return {
						messages: [
							{
								role: "system" as const,
								content: `此刻局面版本：${situationVariant}`,
							},
						],
						source: "situation:test",
					};
				},
			},
		};

		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});

		const inputs = [
			"我沿街走向码头。",
			"我抬头望向古庙钟楼。",
			"我在茶馆坐下听雨。",
			"黑帆商船靠岸了吗？",
			"古庙里还有僧人吗？",
			"我买了一盏油纸灯。",
			"回到码头看潮水。",
			"沿着石阶绕过古庙。",
			"向老掌柜打听旧账。",
			"再看一眼码头黑帆。",
			"听着钟楼的风铃声。",
			"走进巷口避雨。",
			"码头上传来号子声。",
			"古庙石碑上的字模糊了。",
			"我推开客栈木门。",
		];

		let previousPrefixMessages: readonly { role: string; content: string }[] =
			[];
		let previousColdCount = 0;

		for (let i = 0; i < inputs.length; i += 1) {
			situationVariant = i + 1;
			// 第 8 轮动态新增一条非恒常世界书条目，验证冷前缀 0 字节变动
			if (i === 7) {
				store.insertLoreEntries([
					{
						id: "lore-dyn-alley",
						storyId: "s1",
						name: "雨巷",
						content: "雨巷深处藏着旧书铺。",
						constant: false,
						keywords: ["巷口", "避雨"],
						source: "g4:dyn-alley",
					},
				]);
			}

			const result = await runChatTurn({
				store,
				client,
				storyId: "s1",
				userText: inputs[i] as string,
				template,
				providers,
				budgetTokens: 32_000,
				structuredOutput: "text-tags",
				model: "fake",
			});

			expect(result.trace.cache.degraded).toBe(false);
			expect(result.trace.cache.breakFloor).toBeNull();

			const sent = requests[i]?.messages ?? [];
			// 定位热尾缀起点（lore_dynamic 或 situation）
			const hotStart = sent.findIndex(
				(m) =>
					m.role === "system" &&
					(m.content.startsWith("动态命中世界书条目：") ||
						m.content.startsWith("此刻局面版本：")),
			);
			expect(hotStart).toBeGreaterThan(2);

			// character + lore_constant 在 history 之前；lore_dynamic 在 history 之后
			expect(sent[0]?.content).toBe("你扮演青石镇掌灯人。");
			expect(sent[1]?.content).toContain("常驻世界书条目：");
			expect(sent[1]?.content).toContain("世界常识");
			expect(sent[1]?.content).not.toContain("黑帆商船");
			expect(sent[1]?.content).not.toContain("旧书铺");

			const currentColdAndHistory = sent
				.slice(0, hotStart)
				.map((m) => ({ role: m.role, content: m.content }));

			if (i > 0) {
				// 上一轮的所有冷前缀 + 历史前缀消息（除最后 1 楼刚从 recentRaw 进入旧楼桶外）
				// 均应与本轮对应前缀逐字节完全一致（这里原文无显示类块，连最后一楼也 100% 一致）
				expect(currentColdAndHistory.slice(0, previousColdCount)).toEqual(
					previousPrefixMessages,
				);
			}
			previousPrefixMessages = currentColdAndHistory;
			previousColdCount = currentColdAndHistory.length;
		}
	});
});

describe("G4：节点级 prompt 视图缓存（含 customStripTags）与 pack.ts O(1) 版本号失效", () => {
	it("节点派生 prompt 视图按 parserVersion + customStripTagsHash + regexFingerprint 缓存命中与失效", () => {
		const cache = new PromptViewCache(64);
		const raw =
			"正文开始。\n<scratch>内部草稿不应进上下文</scratch>\n```\n<scratch>代码块内原样保留</scratch>\n```\n正文结束。";

		const first = renderCachedNodePromptView({
			nodeId: "n1",
			raw,
			depth: 2,
			customStripTags: ["scratch"],
			regexFingerprint: "rx-v1",
			cache,
		});
		expect(first.text).toContain("正文开始。");
		expect(first.text).not.toContain("内部草稿不应进上下文");
		expect(first.text).toContain("<scratch>代码块内原样保留</scratch>");
		expect(cache.misses).toBe(1);
		expect(cache.hits).toBe(0);

		const second = renderCachedNodePromptView({
			nodeId: "n1",
			raw,
			depth: 5, // 同属 depth >= recentRawFloors 旧楼桶，缓存键稳定命中
			customStripTags: ["SCRATCH"],
			regexFingerprint: "rx-v1",
			cache,
		});
		expect(second.viewCacheKey).toBe(first.viewCacheKey);
		expect(second.text).toBe(first.text);
		expect(cache.hits).toBe(1);

		const keyOtherRegex = computePromptViewCacheKey({
			omitDisplayBlocks: true,
			customStripTags: ["scratch"],
			regexFingerprint: "rx-v2",
		});
		expect(keyOtherRegex).not.toBe(first.viewCacheKey);

		const keyOtherParser = computePromptViewCacheKey({
			parserVersion: 99,
			omitDisplayBlocks: true,
			customStripTags: ["scratch"],
			regexFingerprint: "rx-v1",
		});
		expect(keyOtherParser).not.toBe(first.viewCacheKey);
	});

	it("改世界书正文或写作选项时递增 story_kv 版本号，同楼重 roll 100% O(1) 触发 context_pack 重建", async () => {
		const { store } = openTempStore();
		seedBaseStory(store);
		const slots = await createStandardChatSlots({
			store,
			characterPrompt: "你扮演青石镇掌灯人。",
		});
		const { client, requests } = createRecordingClient();
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});

		const loreRev0 = readLoreRevision(store, "s1");
		const writingRev0 = readWritingRevision(store, "s1");

		const first = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我走到街口。",
			template,
			providers: slots.providers,
			budgetTokens: 16_000,
			structuredOutput: "text-tags",
			model: "fake",
		});
		const fp1 = store.getContextPack(first.userNode.id)?.payload.fingerprint;
		expect(fp1).toBeTruthy();

		// 1) 修改世界书正文 → lore_revision 递增 → 同楼重 roll 100% 失效重建
		store.updateLoreEntry({
			storyId: "s1",
			id: "lore-const-1",
			content: "青石镇逢雨必起雾，亥时便闭市。",
		});
		expect(readLoreRevision(store, "s1")).toBe(loreRev0 + 1);

		const second = await regenerateAssistantTurn({
			store,
			client,
			storyId: "s1",
			assistantNodeId: first.node.id,
			template,
			providers: slots.providers,
			budgetTokens: 16_000,
			structuredOutput: "text-tags",
			model: "fake",
		});
		const fp2 = store.getContextPack(first.userNode.id)?.payload.fingerprint;
		expect(fp2).not.toBe(fp1);
		expect(
			requests[1]?.messages.some((m) => m.content.includes("亥时便闭市")),
		).toBe(true);

		// 2) 修改写作拨盘与自定义剥离标签 → writing_revision 递增 → 同楼重 roll 100% 失效重建
		writeWritingOverrides(store, "s1", { length: "long" });
		writeStoryCustomStripTags(store, "s1", ["hidden_note"]);
		expect(readWritingRevision(store, "s1")).toBeGreaterThan(writingRev0);

		await regenerateAssistantTurn({
			store,
			client,
			storyId: "s1",
			assistantNodeId: second.node.id,
			template,
			providers: slots.providers,
			budgetTokens: 16_000,
			structuredOutput: "text-tags",
			model: "fake",
		});
		const fp3 = store.getContextPack(first.userNode.id)?.payload.fingerprint;
		expect(fp3).not.toBe(fp2);
		expect(requests[2]?.messages.some((m) => m.content.includes("写长"))).toBe(
			true,
		);

		await slots.kernel.dispose();
	});

	it("原样历史中插写作条目与预算裁剪统一经主编译器，标 cache-degraded 并记 budget-dropped", async () => {
		const { store } = openTempStore();
		seedBaseStory(store);
		writeWritingEntries(store, "s1", [
			{
				id: "mid",
				name: "历史中插",
				content: "插在倒数第一楼之前的提醒。",
				role: "system",
				placement: "in-history",
				depth: 1,
				order: 0,
				enabled: true,
				scope: "turn",
			},
		]);
		const { client, requests } = createRecordingClient();
		const turn = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我走进雨里。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "角色设定" }],
					"card:角色",
				),
				history: createHistorySlotProvider(store, { limit: 10 }),
			},
			budgetTokens: 16_000,
			structuredOutput: "text-tags",
			model: "fake",
		});
		expect(turn.trace.cache.degraded).toBe(true);
		expect(turn.trace.cache.breakFloor).toBe(1);
		// P1-A：writing:写作选项位于 coldPrefix；当前用户楼层分离到 hotSuffix 尾，已完成历史仅 1 楼故 depth:1 位于第 1 楼前
		expect(
			turn.trace.context.entries.find(
				(entry) => entry.segmentId === "writing:写作选项",
			)?.zone,
		).toBe("coldPrefix");
		expect(requests[0]?.cacheBreakpoints).toEqual({
			bp1MessageIndex: null,
			bp2MessageIndex: null,
			bp3MessageIndex: null,
		});

		// 极窄预算下，回合补充项也受统一预算管理并在 trace.entries 记为 budget-dropped
		const assembled = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 500,
			storyId: "s1",
			nodeId: turn.userNode.id,
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "角色设定" }],
					"card:角色",
				),
			},
		});
		const compiled = compileTurnContext({
			assembled,
			budgetTokens: assembled.trace.totalTokens + 5,
			supplements: [
				{
					id: "oversized-note",
					source: "deep:超长手记",
					zone: "hotSuffix",
					priority: 50,
					messages: [{ role: "system", content: "很长的补充内容".repeat(40) }],
				},
			],
		});
		const dropped = compiled.trace.entries.find(
			(e) => e.segmentId === "oversized-note",
		);
		expect(dropped?.status).toBe("budget-dropped");
		expect(
			compiled.messages.some((m) => m.content.includes("很长的补充内容")),
		).toBe(false);
	});
});

describe("Ticket 03：SceneAnchorBlock 三级单调缓存、hotSuffix 800t 预算与 zoneTokens", () => {
	it("Scene 1 无锚点块；切场后在首条非空楼层前插入不可变 SceneAnchorBlock 且受滚动归档自然驱逐", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-anchor", title: "锚点测试" });
		store.appendNode({
			id: "a1",
			storyId: "s-anchor",
			parentId: null,
			role: "assistant",
			raw: "第一场开场。",
		});
		store.appendNode({
			id: "u1",
			storyId: "s-anchor",
			parentId: "a1",
			role: "user",
			raw: "告别离开。",
		});
		store.appendNode({
			id: "a2",
			storyId: "s-anchor",
			parentId: "u1",
			role: "assistant",
			raw: "第一场尾声。",
		});
		store.saveSceneLog({
			nodeId: "a2",
			storyId: "s-anchor",
			beat: "收束",
			present: ["凛"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.saveSceneArchive({
			endNodeId: "a2",
			storyId: "s-anchor",
			startNodeId: "a1",
			floorCount: 2,
			boundary: "scene-ends",
			summary: "第一场在雨夜收尾。",
			present: ["凛"],
			profiles: [],
			informed: [],
			stateChanges: [],
			cluesOpened: [],
			cluesClosed: [],
		});
		store.appendNode({
			id: "u2",
			storyId: "s-anchor",
			parentId: "a2",
			role: "user",
			raw: "次日来到钟楼。",
		});
		store.appendNode({
			id: "a3",
			storyId: "s-anchor",
			parentId: "u2",
			role: "assistant",
			raw: "第二场开始。",
		});

		const provider = createHistorySlotProvider(store, { limit: 10 });
		const beforeCut = await provider.provide({
			slot: "history",
			storyId: "s-anchor",
			nodeId: "a2",
			switches: {},
			state: undefined,
		});
		expect(
			beforeCut?.historyBlocks?.some((b) => b.kind === "scene-anchor"),
		).toBe(false);

		const afterCut = await provider.provide({
			slot: "history",
			storyId: "s-anchor",
			nodeId: "a3",
			switches: {},
			state: undefined,
		});
		const blocks = afterCut?.historyBlocks ?? [];
		const anchorIdx = blocks.findIndex((b) => b.kind === "scene-anchor");
		expect(anchorIdx).toBeGreaterThan(0);
		const anchorBlock = blocks[anchorIdx];
		expect(anchorBlock?.kind).toBe("scene-anchor");
		if (anchorBlock?.kind === "scene-anchor") {
			expect(anchorBlock.nodeId).toBe("scene-anchor:u2");
			expect(anchorBlock.sceneStartNodeId).toBe("u2");
			expect(anchorBlock.role).toBe("system");
			expect(anchorBlock.content).toContain("第 2 场");
		}
		// 第一场前缀字节与切场前完全一致（零破坏缓存）
		expect(blocks.slice(0, anchorIdx).map((b) => b.content)).toEqual(
			(beforeCut?.historyBlocks ?? []).map((b) => b.content),
		);

		// 默认原生 hotSuffix <= 800t 门控裁掉超限的非强制项并记录 zoneTokens
		const compiled = compileTurnContext({
			assembled: {
				messages: [{ role: "system", content: "COLD" }],
				segments: [],
				trace: { totalTokens: 10, budgetTokens: 16_000, entries: [] },
				zones: {
					coldPrefix: [{ role: "system", content: "COLD" }],
					chapterArchives: [],
					historyBlocks: blocks,
					hotSuffix: [
						{ role: "system", content: "HOT_IMPORTANT" },
						{ role: "system", content: "HOT_NOISE_".repeat(140) },
					],
					contract: { role: "system", content: WRITING_CONTRACT },
					assistantPrefill: null,
					degraded: false,
					degradationReason: null,
					breakFloor: null,
				},
			},
			budgetTokens: 16_000,
			hotSuffixBudgetTokens: 800,
			supplements: [
				{
					id: "low-prio-extra",
					source: "deep:低优补充",
					zone: "hotSuffix",
					priority: 5,
					messages: [{ role: "system", content: "补充碎片".repeat(450) }],
				},
			],
		});
		expect(compiled.ir.cache.zoneTokens).toBeDefined();
		expect(compiled.ir.cache.zoneTokens?.hotSuffix ?? 9999).toBeLessThanOrEqual(
			800,
		);
		const extraTrace = compiled.trace.entries.find(
			(e) => e.segmentId === "low-prio-extra",
		);
		expect(extraTrace?.status).toBe("included");
		expect(extraTrace?.tokens ?? 9999).toBeLessThanOrEqual(800);

		// 当高优强制项耗尽热后缀预算时，超出预算的低优补充项被记为 budget-dropped
		const tightCompiled = compileTurnContext({
			assembled: {
				messages: [{ role: "system", content: "COLD" }],
				segments: [],
				trace: { totalTokens: 10, budgetTokens: 16_000, entries: [] },
			},
			budgetTokens: 16_000,
			hotSuffixBudgetTokens: 800,
			forceIncludeSegmentIds: ["forced-hot"],
			supplements: [
				{
					id: "forced-hot",
					source: "hot:强制补充",
					zone: "hotSuffix",
					priority: 95,
					messages: [{ role: "system", content: "强制".repeat(1250) }],
				},
				{
					id: "low-prio-extra",
					source: "deep:低优补充",
					zone: "hotSuffix",
					priority: 5,
					messages: [{ role: "system", content: "补充碎片".repeat(450) }],
				},
			],
		});
		expect(
			tightCompiled.trace.entries.find((e) => e.segmentId === "low-prio-extra")
				?.status,
		).toBe("budget-dropped");
	});

	it("updateStoryPluginScope 原子递增 plugins.scope_revision 并使 prepareTurnContextReuse 的 context_pack O(1) 立即失效", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-scope-pack", title: "插件作用域缓存失效" });
		const userNode = store.appendNode({
			id: "u-scope-1",
			storyId: "s-scope-pack",
			parentId: null,
			role: "user",
			raw: "推开档案室门。",
		});
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "角色设定" }],
				"card:scope",
			),
		};

		const rev0 = readPluginsScopeRevision(store, "s-scope-pack");
		expect(rev0).toBe(0);

		const beforeReuse = prepareTurnContextReuse({
			store,
			storyId: "s-scope-pack",
			userNodeId: userNode.id,
			template,
			budgetTokens: 16_000,
			profile: "native",
			providers,
		});
		expect(beforeReuse.cached).toBeNull();

		await resolveTurnAssembledContext({
			store,
			storyId: "s-scope-pack",
			userNodeId: userNode.id,
			template,
			budgetTokens: 16_000,
			profile: "native",
			providers,
		});

		const hit = prepareTurnContextReuse({
			store,
			storyId: "s-scope-pack",
			userNodeId: userNode.id,
			template,
			budgetTokens: 16_000,
			profile: "native",
			providers,
		});
		expect(hit.cached).not.toBeNull();
		expect(hit.fingerprint).toBe(beforeReuse.fingerprint);

		const updated = updateStoryPluginScope(store, "s-scope-pack", {
			switches: { "native.visual-stage": true },
		});
		expect(updated.ok).toBe(true);
		const rev1 = readPluginsScopeRevision(store, "s-scope-pack");
		expect(rev1).toBe(rev0 + 1);

		const afterToggle = prepareTurnContextReuse({
			store,
			storyId: "s-scope-pack",
			userNodeId: userNode.id,
			template,
			budgetTokens: 16_000,
			profile: "native",
			providers,
		});
		expect(afterToggle.fingerprint).not.toBe(beforeReuse.fingerprint);
		expect(afterToggle.cached).toBeNull();
		store.close();
	});

	it("compileTurnContext 保留 hotSuffix 补充消息的 attachments 且不改变 coldPrefix 指纹", async () => {
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const assembled = await assembleContext({
			template,
			budgetTokens: 16_000,
			storyId: "s-supp-att",
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "角色设定" }],
					"card:supp-att",
				),
			},
		});
		const baseline = compileTurnContext({
			assembled,
			budgetTokens: 16_000,
		});
		const attachment = {
			mediaId: "blob-1",
			sha256: "a".repeat(64),
			mimeType: "image/png",
			filename: "clue.png",
		} as const;
		const withHotAttachment = compileTurnContext({
			assembled,
			budgetTokens: 16_000,
			supplements: [
				{
					id: "supp:hot-image",
					source: "test:supplement",
					zone: "hotSuffix",
					priority: 90,
					messages: [
						{
							role: "user",
							content: "补充附图",
							attachments: [attachment],
						},
					],
				},
			],
		});
		expect(withHotAttachment.ir.coldPrefix).toEqual(baseline.ir.coldPrefix);
		expect(withHotAttachment.ir.cache.prefixZones?.coldHash).toBe(
			baseline.ir.cache.prefixZones?.coldHash,
		);
		const hotMsg = withHotAttachment.ir.hotSuffix.find(
			(m) => m.content === "补充附图",
		);
		expect(hotMsg?.attachments).toEqual([attachment]);
	});
});
