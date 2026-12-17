import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
	CORE_BUS_SERVICES,
	type CompiledTurnIR,
	KV_EXEMPLARS,
	type LlmCallOptions,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryPluginAssembler,
	StoryStore,
	assembleContext,
	compileTurnContext,
	createCompiledTurnIR,
	createDefaultContextTemplate,
	createEventStream,
	editState,
	explainNode,
	migrateLoreEntriesToNative,
	readImportAuditWarnings,
	readLedger,
	regenerateAssistantTurn,
	renderCodexConstantL0,
	renderExplainReport,
	runChatTurn,
	updateGlobalPluginSettings,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCharacterCardJson } from "../src/character-card.js";
import { createStCompatHostExtensions } from "../src/host-extensions.js";
import { importWorldInfoLore } from "../src/lore-import.js";
import { parsePresetJson } from "../src/preset.js";
import { createStEjsContentPipeline } from "../src/st-content/ejs-pipeline.js";
import { createStMacroEngine } from "../src/st-content/macros.js";
import {
	applyPromptOrderAndSPreset,
	parseSPresetConfig,
} from "../src/st-content/spreset.js";
import { activateStWorldInfo } from "../src/st-content/world-info-activation.js";
import { buildStCardUiScript } from "../src/st-renderer/shim.js";
import {
	ST_CARD_ASSETS_KV_KEY,
	ST_PRESET_COMPAT_REPORT_KV_KEY,
	ST_PRESET_RAW_KV_KEY,
	ST_WORLDBOOKS_ARCHIVE_KV_KEY,
} from "../src/subplugins/importer.js";
import { ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY } from "../src/subplugins/worldbook.js";
import { parseWorldInfoJson } from "../src/world-info.js";

const createdDirs: string[] = [];
const openedStores: StoryStore[] = [];

afterEach(() => {
	for (const store of openedStores.splice(0)) {
		try {
			store.close();
		} catch {
			// 已关闭的库忽略
		}
	}
	for (const dir of createdDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
});

function openStore(): StoryStore {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-t06-"));
	createdDirs.push(dir);
	const store = StoryStore.open(join(dir, "story.db"));
	openedStores.push(store);
	return store;
}

function createFakeClient(replies: readonly string[]): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			const text = replies[requests.length - 1] ?? "默认回复。";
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
				continuation: { text, reasoning: "" },
			};
		},
		stream(request: LlmRequest, _options?: LlmCallOptions) {
			requests.push(request);
			const text = replies[requests.length - 1] ?? "默认回复。";
			const result: LlmResult = {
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

describe("Ticket 06: 4 个正交 ST 兼容子插件", () => {
	it("compat.st-importer：全局开关门控、默认原生拆包（跳 state/抽秘密关系/保留助手资产/xiaobaix-tasks 体检警告）", () => {
		const store = openStore();
		store.createStory({ id: "s1", title: "拆包测试" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		if (cardCodec === undefined || cardCodec === null) {
			throw new Error("card codec missing");
		}

		const cardJson = JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "沈清晏",
				description: "大理寺卿。",
				first_mes: "夜雪封门。",
				extensions: {
					xiaobaix_tasks: [{ id: "xb-1", name: "每日签到定时任务" }],
					tavern_helper: {
						scripts: [
							{
								id: "sc-enabled",
								name: "状态脚本",
								content: "console.log('on')",
								enabled: true,
								type: "script",
							},
							{
								id: "sc-disabled",
								name: "停用脚本",
								content: "console.log('off')",
								enabled: false,
								type: "script",
							},
						],
					},
					regex_scripts: [
						{
							id: "rx-disabled",
							scriptName: "禁用正则",
							findRegex: "/a/g",
							replaceString: "b",
							trimStrings: [],
							placement: [2],
							disabled: true,
							markdownOnly: true,
							promptOnly: false,
							runOnEdit: false,
						},
					],
				},
				character_book: {
					name: "京城志",
					entries: [
						{
							id: 1,
							keys: ["谢云"],
							comment: "谢云",
							content:
								"姓名：谢云\n身份：刑部主事。\n与沈清晏的关系：同僚\n<secret>暗中调查旧案</secret>",
							enabled: true,
							constant: false,
						},
						{
							id: 2,
							keys: ["银两", "变量"],
							comment: "变量列表",
							content: "[initvar]\n银两: 50\n体力: 100",
							enabled: true,
							constant: false,
						},
						{
							id: 3,
							keys: [],
							comment: "天条",
							content: "子时全城宵禁。",
							enabled: true,
							constant: true,
						},
					],
				},
			},
		});

		// 关闭全局开关 -> 拒绝导入
		updateGlobalPluginSettings(store, { "compat.st-importer": false });
		const parsedCard = cardCodec.parseCard({ format: "json", data: cardJson });
		expect(() =>
			cardCodec.importContent(store, "s1", { card: parsedCard }),
		).toThrow(/compat\.st-importer|已停用/);

		// 恢复全局开关 -> 默认原生拆包升级
		updateGlobalPluginSettings(store, { "compat.st-importer": true });
		cardCodec.importContent(store, "s1", { card: parsedCard });

		// 归档完整世界书与无损卡片资产（含停用脚本与停用正则）
		const archivedBooks = store.getStoryValue(
			"s1",
			ST_WORLDBOOKS_ARCHIVE_KV_KEY,
		);
		expect(Array.isArray(archivedBooks)).toBe(true);
		const assets = store.getStoryValue("s1", ST_CARD_ASSETS_KV_KEY);
		expect(assets).toMatchObject({
			version: 1,
		});
		expect(JSON.stringify(assets)).toContain("sc-disabled");
		expect(JSON.stringify(assets)).toContain("rx-disabled");

		// 体检警告记录 xiaobaix-tasks
		const warnings = readImportAuditWarnings(store, "s1");
		expect(warnings.some((w) => w.code === "xiaobaix-tasks-not-executed")).toBe(
			true,
		);

		// 拆包结果：跳过 state 进 world_axioms，抽出 CodexSecret 与 entity_relations
		const axioms = store.listWorldAxioms("s1");
		expect(axioms.some((a) => a.title === "天条")).toBe(true);
		expect(axioms.some((a) => a.content.includes("银两: 50"))).toBe(false);

		const xie = store.findEntityByName("s1", "谢云");
		expect(xie).not.toBeNull();
		if (xie !== null) {
			const profile = store.getEntityProfile(xie.id);
			expect(
				profile?.secrets.some((s) => s.fact.includes("暗中调查旧案")),
			).toBe(true);
		}
		const relations = store.listEntityRelations("s1");
		expect(relations.some((r) => r.relationType.includes("同僚"))).toBe(true);
	});

	it("compat.st-importer：preset 导入映射新档位、采样参数、KV_EXEMPLARS、SPreset 与 CompatReport", () => {
		const store = openStore();
		store.createStory({ id: "s1", title: "预设测试" });
		const ext = createStCompatHostExtensions();
		const presetCodec = ext.content.preset;
		if (presetCodec === undefined || presetCodec === null) {
			throw new Error("preset codec missing");
		}

		const presetJson = JSON.stringify({
			name: "古风叙事预设",
			temperature: 0.72,
			openai_max_tokens: 1800,
			reasoning_effort: "high",
			squash_system_messages: true,
			prompts: [
				{
					identifier: "p-protag",
					name: "主角人称",
					role: "system",
					content: "使用第一人称视角",
					enabled: true,
				},
				{
					identifier: "p-anti-grease",
					name: "去油腻规范",
					role: "system",
					content: "禁止去油腻和AI味套话",
					enabled: true,
				},
				{
					identifier: "p-cot",
					name: "思维链",
					role: "system",
					content: "先思考再输出 <thinking>",
					enabled: true,
				},
				{
					identifier: "p-exemplar",
					name: "文风示例",
					role: "system",
					content: "雪落无声，廊下灯笼微微一晃。",
					enabled: true,
				},
				{
					identifier: "p-macro",
					name: "动态宏条",
					role: "system",
					content: "当前角色：{{char}}，未定义：{{unknown_macro_x}}",
					injection_position: 1,
					injection_depth: 3,
					enabled: true,
				},
			],
			extensions: {
				SPreset: {
					ChatSquash: { enabled: true },
					MacroNest: { enabled: true },
					MessageInjections: [
						{
							identifier: "inj-1",
							role: "system",
							content: "尾注提醒",
							position: "bottom",
						},
					],
				},
			},
		});

		const imported = presetCodec.importPreset(store, "s1", {
			preset: presetJson,
			name: "古风",
		});
		expect(imported.report).toHaveProperty("inHistory");
		expect(imported.report).toHaveProperty("unresolvedMacros");
		expect(imported.report).toHaveProperty("dropped");
		expect(imported.view.dials.protagonistPerson).toBe("first");
		expect(imported.view.dials.antiGrease).toBe(true);
		expect(imported.view.dials.thinking).toBe("high");

		const settings = store.getStorySettings("s1");
		expect(settings.temperature).toBeCloseTo(0.72);
		expect(settings.maxTokens).toBe(1800);
		expect(settings.reasoning).toBe("high");

		const exemplars = store.getStoryValue("s1", KV_EXEMPLARS);
		expect(JSON.stringify(exemplars)).toContain("雪落无声");

		expect(store.getStoryValue("s1", ST_PRESET_RAW_KV_KEY)).not.toBeNull();
		const report = store.getStoryValue("s1", ST_PRESET_COMPAT_REPORT_KV_KEY);
		expect(report).toMatchObject({
			spresetDetected: true,
			directives: { chatSquash: true, macroNest: true, messageInjections: 1 },
		});
		expect(JSON.stringify(report)).toContain("unknown_macro_x");
	});

	it("compat.st-worldbook + compat.st-preset：正交共存、合成单一 TRANSPORT_REWRITER、breakFloor、分支定时状态与 I17 超时熔断", async () => {
		const store = openStore();
		store.createStory({ id: "s1", title: "组合运行" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		const presetCodec = ext.content.preset;
		if (!cardCodec || !presetCodec) throw new Error("codecs missing");

		const parsedCard = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "林雪",
					description: "客栈老板娘。",
					first_mes: "请进。",
					character_book: {
						name: "客栈世界",
						entries: [
							{
								id: 10,
								keys: ["暗号"],
								comment: "密室入口",
								content: "EJS结果=<%= 1 + 2 %>，深插信息。",
								enabled: true,
								extensions: {
									position: 4,
									depth: 2,
									sticky: 3,
								},
							},
						],
					},
				},
			}),
		});
		cardCodec.importContent(store, "s1", { card: parsedCard });
		store.updateStorySettings("s1", { cardName: "林雪" });
		presetCodec.importPreset(store, "s1", {
			preset: JSON.stringify({
				name: "编排预设",
				squash_system_messages: true,
				prompts: [
					{
						identifier: "sys-top",
						name: "顶层规则",
						role: "system",
						content: "主角={{char}}，时间={{idle_duration}}",
						enabled: true,
					},
					{
						identifier: "chatHistory",
						name: "Chat History",
						marker: true,
						enabled: true,
					},
				],
			}),
		});

		// 验证正交性：compat.st-worldbook 只与 native.world-codex 互斥，可与 memory-scene / narrative-craft / living-world / st-preset / st-mvu 自由混搭
		const conflict = updateStoryPluginScope(store, "s1", {
			switches: { "compat.st-worldbook": true },
		});
		expect(conflict.ok).toBe(false);

		const mixMatch = updateStoryPluginScope(store, "s1", {
			switches: {
				"native.world-codex": false,
				"compat.st-worldbook": true,
				"compat.st-preset": true,
				"compat.st-mvu": true,
				"native.memory-scene": true,
				"native.narrative-craft": true,
				"native.living-world": true,
			},
		});
		expect(mixMatch.ok).toBe(true);

		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "客栈老板娘。",
			extensions: ext,
		});
		expect(scope.transportRewriter).not.toBeNull();
		expect(scope.kernel.service(CORE_BUS_SERVICES.TRANSPORT_REWRITER)).toBe(
			scope.transportRewriter,
		);
		expect(scope.worldGuards).toHaveLength(1);

		const { client, requests } = createFakeClient([
			'她推开木门。\n<UpdateVariable>\n<JSONPatch>[{"op":"replace","path":"/mood","value":"警觉"}]</JSONPatch>\n</UpdateVariable>',
		]);
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const res = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我低声说出暗号。",
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			worldGuards: scope.worldGuards,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});

		expect(res.trace.cache?.degraded).toBe(true);
		expect(res.trace.cache?.breakFloor).not.toBeNull();
		const compiledTexts =
			requests[0]?.messages.map((m) => m.content).join("\n") ?? "";
		expect(compiledTexts).toContain("EJS结果=3");
		expect(compiledTexts).toContain("主角=林雪");
		// compat.st-preset 启用时抑制原生 writing:写作选项
		expect(
			res.trace.context.entries.some((e) => e.segmentId === "writing:写作选项"),
		).toBe(false);

		// sticky timedEffects 按助手 nodeId 落盘
		const timedSaved = store.getStoryValue(
			"s1",
			ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY,
		);
		expect(timedSaved).toBeTruthy();
		expect(JSON.stringify(timedSaved)).toContain(res.node.id);

		// 关闭 compat.st-preset 后原生写作选项立刻恢复
		const offPreset = updateStoryPluginScope(store, "s1", {
			switches: { "compat.st-preset": false },
		});
		expect(offPreset.ok).toBe(true);
		const scopeAfterOff = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "客栈老板娘。",
			extensions: ext,
		});
		const resOff = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "继续对话。",
			template,
			providers: scopeAfterOff.providers,
			transportRewriter: scopeAfterOff.transportRewriter,
			worldGuards: scopeAfterOff.worldGuards,
			afterTurnHooks: scopeAfterOff.afterTurnHooks,
			activePluginIds: scopeAfterOff.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(
			resOff.trace.context.entries.some(
				(e) => e.segmentId === "writing:写作选项",
			),
		).toBe(true);

		// I17 同步传输改写器超时/异常熔断回退 + explain 可见
		const failingRes = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "触发超时保护。",
			template,
			providers: scopeAfterOff.providers,
			transportRewriter: () => {
				throw new Error("模拟改写器超时熔断");
			},
			transportRewriterPlugin: "compat.st-worldbook",
			activePluginIds: scopeAfterOff.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(failingRes.node.raw).toContain("默认回复");
		expect(
			failingRes.trace.hooks?.some(
				(h) =>
					h.extension === "transport.rewriter" &&
					h.plugin === "compat.st-worldbook" &&
					h.outcome === "timeout",
			),
		).toBe(true);
		const explain = explainNode(store, failingRes.node.id);
		expect(renderExplainReport(explain)).toContain("compat.st-worldbook");

		await scope.dispose();
		await scopeAfterOff.dispose();
	});

	it("macros 双燃料上限 + activateStWorldInfo 递归上限不死循环", () => {
		const warnings: string[] = [];
		const engine = createStMacroEngine({
			char: "林雪",
			variables: {
				local: { loop: "步-{{getvar::loop}}" },
				global: {},
			},
			maxMacroRecursionDepth: 3,
			maxMacroExpansions: 5,
			onFuelExhausted: (kind) => warnings.push(kind),
		});
		const out = engine.substitute("{{getvar::loop}}");
		expect(out).toContain("步-");
		expect(engine.getFuelStats().recursionLimitHits).toBe(1);
		expect(warnings).toContain("recursion");

		const manyOut = engine.substitute(
			"{{char}} {{char}} {{char}} {{char}} {{char}} {{char}} {{char}}",
		);
		expect(manyOut).toContain("{{char}}");
		expect(engine.getFuelStats().expansionLimitHits).toBe(1);

		// 世界书最大递归步数封顶（settings.maxRecursionSteps=0 且持续递归）
		const entries = Array.from({ length: 20 }, (_, i) => ({
			sourceKey: String(i),
			uid: i,
			keys: i === 0 ? ["起点"] : [`词${i - 1}`],
			secondaryKeys: [],
			comment: `条目${i}`,
			content: `触发 词${i}`,
			constant: false,
			selective: false,
			selectiveLogic: 0,
			insertionOrder: 100,
			position: 0,
			depth: 4,
			probability: 100,
			useProbability: false,
			disabled: false,
			excludeRecursion: false,
			preventRecursion: false,
			delayUntilRecursion: false,
			group: null,
			groupOverride: null,
			groupWeight: null,
			scanDepth: null,
			caseSensitive: false,
			matchWholeWords: false,
			useGroupScoring: false,
			automationId: null,
			role: 0,
			sticky: null,
			cooldown: null,
			delay: null,
			displayIndex: i,
			vectorized: false,
			ignoreBudget: false,
			outletName: null,
			triggers: null,
			matchPersonaDescription: false,
			matchCharacterDescription: false,
			matchCharacterPersonality: false,
			matchCharacterDepthPrompt: false,
			matchScenario: false,
			matchCreatorNotes: false,
			extensions: null,
			raw: {},
		}));
		const wi = activateStWorldInfo({
			worlds: [{ name: "递归测试", entries, originalData: null, raw: {} }],
			messages: ["起点"],
			chatLength: 1,
			settings: { recursive: true, maxRecursionSteps: 0 },
		});
		expect(wi.steps).toBeLessThanOrEqual(16);
		expect(wi.issues.some((i) => i.code === "recursion-cap-exceeded")).toBe(
			true,
		);
	});

	it("compat.st-mvu：写域锁定 mvu.*、祖先 player_edits 锁保护、I4 原文不变与只读 $native 单向投影", async () => {
		const store = openStore();
		store.createStory({ id: "s1", title: "MVU 测试" });
		const user0 = store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "开始",
		});
		const asst0 = store.appendNode({
			storyId: "s1",
			parentId: user0.id,
			role: "assistant",
			raw: "初始场景。",
		});
		// 写入原生台账与玩家锁（锁定 mvu.locked）
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: asst0.id,
				path: ["character", "林雪", "outfit"],
				op: "set",
				value: "白衣",
				source: "model",
			},
			{
				storyId: "s1",
				nodeId: asst0.id,
				path: ["mvu", "hp"],
				op: "set",
				value: 100,
				source: "settler",
			},
		]);
		editState(store, "s1", asst0.id, ["mvu", "locked"], 99);

		updateStoryPluginScope(store, "s1", {
			switches: { "compat.st-mvu": true },
		});
		const ext = createStCompatHostExtensions();
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "测试",
			extensions: ext,
		});

		const mvuPayload = [
			"她提起灯笼。",
			"<UpdateVariable>",
			"<JSONPatch>[",
			'{"op":"replace","path":"/hp","value":85},',
			'{"op":"replace","path":"/locked","value":1},',
			'{"op":"replace","path":"/character/林雪/outfit","value":"黑袍"}',
			"]</JSONPatch>",
			"</UpdateVariable>",
		].join("\n");
		const { client } = createFakeClient([mvuPayload]);
		const res = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "继续",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: scope.providers,
			worldGuards: scope.worldGuards,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});

		// I4: 原文逐字节未改
		expect(res.node.raw).toBe(mvuPayload);
		// mvu.hp 更新成功；mvu.locked 受玩家锁保护未变；character.林雪.outfit 未被覆写
		expect(readLedger(store, res.node.id, ["mvu", "hp"])).toBe(85);
		expect(readLedger(store, res.node.id, ["mvu", "locked"])).toBe(99);
		expect(
			readLedger(store, res.node.id, ["character", "林雪", "outfit"]),
		).toBe("白衣");
		expect(store.listMemoryRejections("s1").length).toBeGreaterThanOrEqual(2);
		expect(res.trace.hooks?.some((h) => h.plugin === "compat.st-mvu")).toBe(
			true,
		);

		// 验证前端沙箱垫片只读 $native 投影 + 拒绝写回 + replaceVariables 剥离 $native
		const script = buildStCardUiScript({
			nodeId: res.node.id,
			characterName: "林雪",
			raw: "正文",
			mvu: { hp: 85 },
			nativeState: { character: { 林雪: { outfit: "白衣" } } },
			scripts: [],
			events: { MESSAGE_RECEIVED: "msg_rx" },
		});
		const writes: unknown[] = [];
		const sandboxGlobal = {
			window: {} as Record<string, unknown>,
			dramaticerBridge: {
				writeState: (...args: unknown[]) => {
					writes.push(args);
					return Promise.resolve();
				},
			},
		};
		(sandboxGlobal.window as Record<string, unknown>).dramaticerBridge =
			sandboxGlobal.dramaticerBridge;
		vm.runInNewContext(script, sandboxGlobal);
		const api = sandboxGlobal.window.TavernHelper as {
			getVariable(path: string): unknown;
			getNativeVariable(path: string): unknown;
			insertOrAssignVariable(path: string, v: unknown): void;
			replaceVariables(v: Record<string, unknown>): void;
		};
		expect(api.getNativeVariable("character.林雪.outfit")).toBe("白衣");
		expect(api.getVariable("$native.character.林雪.outfit")).toBe("白衣");
		expect(() => api.insertOrAssignVariable("$native.x", 1)).toThrow(/只读/);
		api.replaceVariables({ hp: 90, $native: { hacked: true } });
		expect(writes.some((w) => JSON.stringify(w).includes("$native"))).toBe(
			false,
		);
		expect(writes.some((w) => JSON.stringify(w).includes('"hp"'))).toBe(true);

		await scope.dispose();
	});

	it("compileTurnContext I17 同步超时熔断保护", () => {
		const baseIR = compileTurnContext({
			assembled: {
				messages: [{ role: "user", content: "测试" }],
				segments: [],
				trace: { budgetTokens: 1000, totalTokens: 5, entries: [] },
				references: {
					loreEntryIds: [],
					sceneAnalysisNodeId: null,
					retrievalNodeIds: [],
				},
			},
			budgetTokens: 1000,
		}).ir;

		const result = compileTurnContext({
			assembled: {
				messages: [{ role: "user", content: "测试" }],
				segments: [],
				trace: { budgetTokens: 1000, totalTokens: 5, entries: [] },
				references: {
					loreEntryIds: [],
					sceneAnalysisNodeId: null,
					retrievalNodeIds: [],
				},
			},
			budgetTokens: 1000,
			rewriterBudgetMs: 1,
			transportRewriterPlugin: "compat.st-worldbook",
			transportRewriter: (ir: CompiledTurnIR) => {
				const start = Date.now();
				while (Date.now() - start < 10) {
					// 模拟耗时超过 1ms
				}
				return {
					messages: [
						{ role: "system", content: "never-used" },
						...ir.hotSuffix,
					],
					degraded: true,
					degradationReason: "should-timeout",
					breakFloor: 1,
				};
			},
		});
		expect(result.hookTrace?.outcome).toBe("timeout");
		expect(result.hookTrace?.plugin).toBe("compat.st-worldbook");
		expect(result.messages.some((m) => m.content === "never-used")).toBe(false);
	});

	it("回归(A2)：compat.st-importer 原生拆包与 world-codex 不把 [initvar] 与世界公理泄漏进世界花名册目录", () => {
		const store = openStore();
		store.createStory({ id: "s-a2", title: "L0 去重与去状态泄漏" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		if (!cardCodec) throw new Error("card codec missing");

		const parsed = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "苏清",
					description: "主角。",
					first_mes: "开场。",
					character_book: {
						name: "设定集",
						entries: [
							{
								id: 1,
								keys: [],
								comment: "世界公理条目",
								content: "世界观：魔力枯竭时代不可施法。",
								enabled: true,
								constant: true,
							},
							{
								id: 2,
								keys: ["状态初始化"],
								comment: "状态初始化",
								content: "[initvar]\nmana: 0",
								enabled: true,
								constant: true,
							},
							{
								id: 3,
								keys: ["沈墨"],
								comment: "沈墨",
								content: "姓名：沈墨\n身份：剑客。",
								enabled: true,
								constant: false,
							},
						],
					},
				},
			}),
		});
		cardCodec.importContent(store, "s-a2", { card: parsed });

		// 无损归档仍完整保留 [initvar] 与世界公理条目，供 compat.st-worldbook/mvu 使用
		const archived = store.getStoryValue("s-a2", ST_WORLDBOOKS_ARCHIVE_KV_KEY);
		expect(JSON.stringify(archived)).toContain("[initvar]");
		expect(JSON.stringify(archived)).toContain("世界公理条目");

		const codexL0 = renderCodexConstantL0(store, "s-a2", null);
		expect(codexL0?.text).toContain("世界公理条目");
		const rosterPart = codexL0?.text.split("世界花名册目录：")[1] ?? "";
		expect(rosterPart).toContain("苏清");
		expect(rosterPart).toContain("沈墨");
		expect(rosterPart).not.toContain("[initvar]");
		expect(rosterPart).not.toContain("mana: 0");
		expect(rosterPart).not.toContain("状态初始化");
		expect(rosterPart).not.toContain("世界公理条目");

		// 即使历史数据通过旧路径 importWorldInfoLore(entitiesMode="all") 建过 lore 实体再迁移，L0 也不会泄漏
		store.createStory({ id: "s-a2-legacy", title: "存量迁移过滤" });
		importWorldInfoLore(
			store,
			"s-a2-legacy",
			parseWorldInfoJson(
				JSON.stringify({
					entries: {
						"0": {
							uid: 0,
							key: [],
							comment: "旧公理",
							content: "世界观：白昼禁行。",
							constant: true,
						},
						"1": {
							uid: 1,
							key: ["旧变量"],
							comment: "旧变量",
							content: "[initvar]\nhp: 10",
							constant: true,
						},
					},
				}),
			),
		);
		migrateLoreEntriesToNative(store, "s-a2-legacy");
		const legacyL0 = renderCodexConstantL0(store, "s-a2-legacy", null);
		const legacyRoster = legacyL0?.text.split("世界花名册目录：")[1] ?? "";
		expect(legacyL0?.text).toContain("旧公理");
		expect(legacyRoster).not.toContain("旧公理");
		expect(legacyRoster).not.toContain("旧变量");
		expect(legacyRoster).not.toContain("[initvar]");
	});

	it("回归(A2-对抗)：comment=[initvar] 短/长 YAML 与混合字段 [initvar] 均不泄漏到 entities/world_axioms/L0 且无损归档", () => {
		const store = openStore();
		store.createStory({
			id: "s-a2-adv",
			title: "A2 对抗性 [initvar] 回归",
		});
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		if (!cardCodec) throw new Error("card codec missing");

		const longYaml = [
			"$meta:",
			"  extensible: true",
			"hp: 100",
			"mp: 50",
			"stamina: 100",
			"luck: 10",
			"bag:",
			"  gold: 100",
			"  potions: 5",
			"  weapon: iron_sword",
			"  armor: leather_vest",
			"  extra_description: long_yaml_payload_strictly_over_160_characters_for_keyed_fallback_test",
		].join("\n");
		expect(longYaml.length).toBeGreaterThan(160);

		const parsed = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "苏清",
					description: "主角。",
					first_mes: "开场。",
					character_book: {
						name: "MVU对抗集",
						entries: [
							{
								id: 1,
								keys: ["init"],
								comment: "[initvar]",
								content:
									"$meta:\n  extensible: true\nhp: 100\nmp: 50\nbag:\n  gold: 10\n  potions: 2",
								enabled: true,
								constant: true,
							},
							{
								id: 2,
								keys: ["init"],
								comment: "[initvar]",
								content: longYaml,
								enabled: true,
								constant: false,
							},
							{
								id: 3,
								keys: ["苏清"],
								comment: "角色初始属性",
								content: "[initvar]\n姓名: 苏清\n年龄: 18\nHP: 100",
								enabled: true,
								constant: false,
							},
						],
					},
				},
			}),
		});
		cardCodec.importContent(store, "s-a2-adv", { card: parsed });

		const axioms = store.listWorldAxioms("s-a2-adv");
		expect(JSON.stringify(axioms)).not.toContain("[initvar]");
		expect(JSON.stringify(axioms)).not.toContain("$meta");
		expect(JSON.stringify(axioms)).not.toContain("角色初始属性");

		const entities = store.listEntities("s-a2-adv");
		expect(entities.map((e) => e.name)).toEqual(["苏清"]);
		expect(JSON.stringify(entities)).not.toContain("[initvar]");
		expect(JSON.stringify(entities)).not.toContain("角色初始属性");

		const codexL0 = renderCodexConstantL0(store, "s-a2-adv", null);
		const l0Text = codexL0?.text ?? "";
		expect(l0Text).toContain("苏清");
		expect(l0Text).not.toContain("[initvar]");
		expect(l0Text).not.toContain("$meta");
		expect(l0Text).not.toContain("角色初始属性");
		expect(l0Text).not.toContain("HP: 100");

		const archived = store.getStoryValue(
			"s-a2-adv",
			ST_WORLDBOOKS_ARCHIVE_KV_KEY,
		);
		const archivedJson = JSON.stringify(archived);
		expect(archivedJson).toContain("[initvar]");
		expect(archivedJson).toContain("potions: 2");
		expect(archivedJson).toContain("long_yaml_payload_strictly_over_160");
		expect(archivedJson).toContain("角色初始属性");
	});

	it("回归(B1/B2/B3)：compat.st-worldbook 并发去重、禁止跨轮 latestPrepared 泄漏、对齐 stageIR 并上报 timeout", async () => {
		const store = openStore();
		store.createStory({ id: "s-wb", title: "世界书回归" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		const presetCodec = ext.content.preset;
		if (!cardCodec || !presetCodec) throw new Error("codecs missing");

		const parsedCard = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "林雪",
					description: "掌柜。",
					first_mes: "欢迎。",
					character_book: {
						name: "客栈",
						entries: [
							{
								id: 1,
								keys: ["密道"],
								comment: "概率常驻条",
								content: "客栈正门朝南。",
								enabled: true,
								constant: true,
								extensions: {
									position: 0,
									probability: 50,
									useProbability: true,
								},
							},
							{
								id: 2,
								keys: ["密道"],
								comment: "深插触发条",
								content: "密道就在石阶下。",
								enabled: true,
								constant: false,
								extensions: {
									position: 4,
									depth: 1,
									probability: 100,
									useProbability: false,
								},
							},
							{
								id: 3,
								keys: ["密道"],
								comment: "概率触发条",
								content: "石阶旁有火把。",
								enabled: true,
								constant: false,
								extensions: {
									position: 0,
									probability: 50,
									useProbability: true,
								},
							},
						],
					},
				},
			}),
		});
		cardCodec.importContent(store, "s-wb", { card: parsedCard });
		const attached = cardCodec.parseWorld(
			JSON.stringify({
				name: "地道图",
				entries: {
					"1": {
						uid: 1,
						key: ["密道"],
						constant: false,
						position: 0,
						comment: "出口",
						content: "出口在枯井内。",
					},
				},
			}),
		);
		cardCodec.importContent(store, "s-wb", { worlds: [attached] });
		presetCodec.importPreset(store, "s-wb", {
			preset: JSON.stringify({
				name: "测试对齐预设",
				squash_system_messages: true,
				prompts: [
					{
						identifier: "sys-depth",
						name: "深度系统提示",
						role: "system",
						content: "预设深插提示",
						injection_position: 1,
						injection_depth: 1,
						enabled: true,
					},
					{
						identifier: "chatHistory",
						name: "Chat History",
						marker: true,
						enabled: true,
					},
				],
			}),
		});

		updateStoryPluginScope(store, "s-wb", {
			switches: {
				"native.world-codex": false,
				"compat.st-worldbook": true,
				"compat.st-preset": true,
			},
		});

		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s-wb",
			characterPrompt: "掌柜。",
			extensions: ext,
		});

		// 1) Promise.all(lore_constant + lore_dynamic) 仅执行一次概率求值
		const u1 = store.appendNode({
			storyId: "s-wb",
			parentId: null,
			role: "user",
			raw: "我寻找密道。",
		});
		let randomCalls = 0;
		const randomSpy = vi.spyOn(Math, "random").mockImplementation(() => {
			randomCalls += 1;
			return randomCalls === 1 ? 0.1 : 0.99;
		});
		try {
			const assembled = await assembleContext({
				template: createDefaultContextTemplate({
					structuredOutput: "text-tags",
				}),
				budgetTokens: 4000,
				storyId: "s-wb",
				nodeId: u1.id,
				providers: scope.providers,
			});
			const loreConst = assembled.segments.find(
				(s) => s.segmentId === "lore_constant",
			);
			expect(loreConst?.messages[0]?.content).toContain("客栈正门朝南");
			expect(loreConst?.messages[0]?.content).not.toContain("出口在枯井内");
			expect(
				assembled.segments.find((s) => s.segmentId === "lore_dynamic")
					?.messages[0]?.content,
			).toContain("出口在枯井内");
			// 仅 2 条概率条目各抽 1 次，不会因为 lore_constant + lore_dynamic 并发跑两遍变成 4 次
			expect(randomCalls).toBe(2);
		} finally {
			randomSpy.mockRestore();
		}

		// 2) Turn 1 同时启用 compat.st-preset (含 depth 注入 + ChatSquash) 与 compat.st-worldbook，验证 stageIR nodeId 对齐并注入 atDepth
		const { client, requests } = createFakeClient([
			"第一回合回复。",
			"第二回合回复。",
		]);
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const t1 = await runChatTurn({
			store,
			client,
			storyId: "s-wb",
			userText: "检查石阶与密道。",
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(requests[0]?.messages.map((m) => m.content).join("\n")).toContain(
			"密道就在石阶下。",
		);
		expect(requests[0]?.messages.map((m) => m.content).join("\n")).toContain(
			"预设深插提示",
		);

		// 3) Turn 2 触发异步/短预算超时：不得泄漏 Turn 1 的 "密道就在石阶下。"，且 Trace.hooks 必须记 outcome: "timeout"
		const u2 = store.appendNode({
			storyId: "s-wb",
			parentId: t1.node.id,
			role: "user",
			raw: "普通问候。",
		});
		// 用极短 budgetMs 触发 TurnHookBudget 剩余时间不足（remainingMs <= 0）
		const timeoutAssembled = await assembleContext({
			template,
			budgetTokens: 4000,
			storyId: "s-wb",
			nodeId: u2.id,
			providers: scope.providers,
			hookBudgetMs: 1,
		});
		expect(
			timeoutAssembled.hooks?.some(
				(h) => h.plugin === "compat.st-worldbook" && h.outcome === "timeout",
			),
		).toBe(true);
		const compiledAfterTimeout = compileTurnContext({
			assembled: timeoutAssembled,
			budgetTokens: 4000,
			transportRewriter: scope.transportRewriter,
		});
		expect(
			compiledAfterTimeout.messages.map((m) => m.content).join("\n"),
		).not.toContain("密道就在石阶下。");

		// 4) 新 scope 命中 context_pack（未重跑 runLorePrep）也能为当前 userNode 对齐应用 atDepth，绝不依赖跨轮 latestPrepared
		const scopeFresh = await assembler.assemble({
			store,
			storyId: "s-wb",
			characterPrompt: "掌柜。",
			extensions: ext,
		});
		await runChatTurn({
			store,
			client,
			storyId: "s-wb",
			userText: "普通问候再试一次。",
			template,
			providers: scopeFresh.providers,
			transportRewriter: scopeFresh.transportRewriter,
			afterTurnHooks: scopeFresh.afterTurnHooks,
			activePluginIds: scopeFresh.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		// Turn 3 输入不含 "密道"，即使刚换新 scope 也不应注入 Turn 1 的 atDepth
		expect(
			requests[1]?.messages.map((m) => m.content).join("\n"),
		).not.toContain("密道就在石阶下。");

		// 5) 含 EJS 死循环的条目在短预算下记录 template timeout 不崩溃回合
		const storeEjs = openStore();
		storeEjs.createStory({ id: "s-wb-ejs", title: "EJS超时" });
		const ejsCard = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "林雪",
					description: "掌柜。",
					first_mes: "欢迎。",
					character_book: {
						name: "死循环世界书",
						entries: [
							{
								id: 1,
								keys: ["触发"],
								comment: "慢模板",
								content: "<% while (true) {} %>不会输出",
								enabled: true,
								constant: true,
							},
						],
					},
				},
			}),
		});
		cardCodec.importContent(storeEjs, "s-wb-ejs", { card: ejsCard });
		updateStoryPluginScope(storeEjs, "s-wb-ejs", {
			switches: {
				"native.world-codex": false,
				"compat.st-worldbook": true,
			},
		});
		const scopeEjs = await assembler.assemble({
			store: storeEjs,
			storyId: "s-wb-ejs",
			characterPrompt: "掌柜。",
			extensions: ext,
		});
		const ejsTurn = await runChatTurn({
			store: storeEjs,
			client: createFakeClient(["超时后依然安全回复。"]).client,
			storyId: "s-wb-ejs",
			userText: "触发",
			template,
			providers: scopeEjs.providers,
			transportRewriter: scopeEjs.transportRewriter,
			afterTurnHooks: scopeEjs.afterTurnHooks,
			activePluginIds: scopeEjs.activePluginIds,
			budgetTokens: 4000,
			hookBudgetMs: 120,
			structuredOutput: "text-tags",
		});
		expect(ejsTurn.node.raw).toBe("超时后依然安全回复。");
		expect(
			ejsTurn.trace.hooks?.some(
				(h) =>
					h.outcome === "timeout" ||
					h.templates?.some((t) => t.outcome === "timeout"),
			),
		).toBe(true);

		await scope.dispose();
		await scopeFresh.dispose();
		await scopeEjs.dispose();
	});

	it("回归(2d)：同 userNode 兄弟 swipe 的 sticky/cooldown/delay timedEffects 严格隔离", async () => {
		const store = openStore();
		store.createStory({ id: "s-swipe", title: "Swipe 定时状态隔离" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		if (!cardCodec) throw new Error("card codec missing");

		const parsedCard = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "林雪",
					description: "掌柜。",
					first_mes: "开场。",
					character_book: {
						name: "定时书",
						entries: [
							{
								id: 1,
								keys: ["密令"],
								comment: "粘性条",
								content: "密令已生效：暗门敞开。",
								enabled: true,
								constant: false,
								extensions: {
									position: 0,
									sticky: 4,
									cooldown: 2,
									delay: 0,
								},
							},
						],
					},
				},
			}),
		});
		cardCodec.importContent(store, "s-swipe", { card: parsedCard });
		updateStoryPluginScope(store, "s-swipe", {
			switches: {
				"native.world-codex": false,
				"compat.st-worldbook": true,
			},
		});

		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s-swipe",
			characterPrompt: "掌柜。",
			extensions: ext,
		});
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const { client, requests } = createFakeClient([
			"分支A第1回复。",
			"分支A第2回复。",
			"分支B重生成回复。",
			"分支B第2回复。",
		]);

		// Turn 1: user1 触发 sticky: 4 -> asst1_a
		const turn1 = await runChatTurn({
			store,
			client,
			storyId: "s-swipe",
			userText: "说出密令。",
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		// Branch A 续写一轮推进 sticky 计时
		await runChatTurn({
			store,
			client,
			storyId: "s-swipe",
			userText: "继续观察。",
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});

		const effectsAfterA2 = store.getStoryValue(
			"s-swipe",
			ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY,
		) as Record<string, unknown>;
		const stickyOnA1 = JSON.stringify(effectsAfterA2[turn1.node.id]);
		expect(stickyOnA1).toBeTruthy();

		// 在同一 user1 上 swipe 重生成兄弟节点 asst1_b：不得沿用 A2 的已消耗计时
		const swipe1b = await regenerateAssistantTurn({
			store,
			client,
			storyId: "s-swipe",
			assistantNodeId: turn1.node.id,
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(swipe1b.userNode.id).toBe(turn1.userNode.id);
		expect(swipe1b.node.id).not.toBe(turn1.node.id);

		const effectsAfterSwipe = store.getStoryValue(
			"s-swipe",
			ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY,
		) as Record<string, unknown>;
		expect(effectsAfterSwipe[swipe1b.node.id]).toEqual(
			effectsAfterSwipe[turn1.node.id],
		);

		// 从兄弟节点 asst1_b 续写（不含“密令”关键词），仍应由 sticky: 4 保持激活
		await runChatTurn({
			store,
			client,
			storyId: "s-swipe",
			userText: "不提那两个字。",
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(requests[3]?.messages.map((m) => m.content).join("\n")).toContain(
			"密令已生效：暗门敞开。",
		);

		await scope.dispose();
	});

	it("回归(D1)：compat.st-mvu 合并部分预置 mvu 与 [initvar]、遵守玩家锁且不复活已删键；StEjsContentPipeline 暴露只读 $native", async () => {
		const store = openStore();
		store.createStory({ id: "s-mvu-partial", title: "部分预置 MVU" });
		const ext = createStCompatHostExtensions();
		const cardCodec = ext.content.card;
		if (!cardCodec) throw new Error("card codec missing");

		const rawCardJson = JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "林雪",
				description: "剑修。",
				first_mes: "请。",
				character_book: {
					name: "变量",
					entries: [
						{
							id: 1,
							keys: ["init"],
							comment: "[initvar]",
							content:
								"$meta:\n  extensible: true\nhp: 100\nmp: 50\nbag:\n  gold: 10\n  potions: 2",
							enabled: true,
							constant: true,
						},
					],
				},
			},
		});
		const parsedCard = cardCodec.parseCard({
			format: "json",
			data: rawCardJson,
		});
		cardCodec.importContent(store, "s-mvu-partial", { card: parsedCard });

		const u0 = store.appendNode({
			storyId: "s-mvu-partial",
			parentId: null,
			role: "user",
			raw: "准备",
		});
		const a0 = store.appendNode({
			storyId: "s-mvu-partial",
			parentId: u0.id,
			role: "assistant",
			raw: "初始",
		});
		// 回合前玩家已设置并锁定 mvu.hp=80，且设置 mvu.bag.gold=99（未写 mp 与 bag.potions）
		editState(store, "s-mvu-partial", a0.id, ["mvu", "hp"], 80);
		store.appendStateDiffs([
			{
				storyId: "s-mvu-partial",
				nodeId: a0.id,
				path: ["mvu", "bag", "gold"],
				op: "set",
				value: 99,
				source: "player",
			},
			{
				storyId: "s-mvu-partial",
				nodeId: a0.id,
				path: ["character", "林雪", "outfit"],
				op: "set",
				value: "青衫",
				source: "model",
			},
		]);

		updateStoryPluginScope(store, "s-mvu-partial", {
			switches: { "compat.st-mvu": true },
		});
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s-mvu-partial",
			characterPrompt: "剑修。",
			extensions: ext,
		});
		const { client } = createFakeClient([
			'回合1\n<UpdateVariable>\n<JSONPatch>[{"op":"replace","path":"/mp","value":40},{"op":"replace","path":"/hp","value":1},{"op":"replace","path":"/bag/potions","value":5}]</JSONPatch>\n</UpdateVariable>',
			'回合2\n<UpdateVariable>\n<JSONPatch>[{"op":"remove","path":"/mp"}]</JSONPatch>\n</UpdateVariable>',
			"回合3无变量块",
		]);
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});

		const r1 = await runChatTurn({
			store,
			client,
			storyId: "s-mvu-partial",
			userText: "施法",
			template,
			providers: scope.providers,
			worldGuards: scope.worldGuards,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(readLedger(store, r1.node.id, ["mvu", "hp"])).toBe(80);
		expect(readLedger(store, r1.node.id, ["mvu", "bag", "gold"])).toBe(99);
		expect(readLedger(store, r1.node.id, ["mvu", "mp"])).toBe(40);
		expect(readLedger(store, r1.node.id, ["mvu", "bag", "potions"])).toBe(5);

		// Turn 2 删除 /mp，Turn 3 不得从 [initvar] 复活 mp
		await runChatTurn({
			store,
			client,
			storyId: "s-mvu-partial",
			userText: "耗尽蓝量",
			template,
			providers: scope.providers,
			worldGuards: scope.worldGuards,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		const r3 = await runChatTurn({
			store,
			client,
			storyId: "s-mvu-partial",
			userText: "继续",
			template,
			providers: scope.providers,
			worldGuards: scope.worldGuards,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(readLedger(store, r3.node.id, ["mvu", "mp"])).toBeUndefined();

		// 验证 StEjsContentPipeline 注入只读 $native 投影
		const pipeline = createStEjsContentPipeline({
			store,
			storyId: "s-mvu-partial",
			card: parseCharacterCardJson(rawCardJson),
			preset: null,
		});
		try {
			const baseTemplate = createDefaultContextTemplate({
				structuredOutput: "text-tags",
			});
			const tplWithEjs = {
				...baseTemplate,
				segments: [
					{
						id: "ejs-native-probe",
						kind: "static" as const,
						role: "system" as const,
						text: "<%= JSON.stringify(getvar('$native') ?? null) %>",
						priority: 10,
					},
					...baseTemplate.segments,
				],
			};
			const renderedTpl = await pipeline.renderTemplate(tplWithEjs, {
				nodeId: r3.node.id,
			});
			const segText =
				renderedTpl.segments[0]?.kind === "static"
					? renderedTpl.segments[0].text
					: "";
			expect(segText).not.toBe("null");
			expect(segText).toContain("青衫");
		} finally {
			await pipeline.dispose();
		}

		await scope.dispose();
	});

	it("回归(C1)：compat.st-preset 执行 SPreset.OutputPreprocessing 且保持 I8 原文不变", async () => {
		const store = openStore();
		store.createStory({
			id: "s-spreset-out",
			title: "SPreset OutputPreprocessing",
		});
		const presetJson = JSON.stringify({
			name: "输出预处理预设",
			prompts: [
				{
					identifier: "chatHistory",
					name: "Chat History",
					marker: true,
					enabled: true,
				},
			],
			extensions: {
				SPreset: {
					RegexBinding: [
						{
							name: "bind-1",
							findRegex: "/REPLACE_ME/g",
							replaceString: "REPLACED_OK",
							promptOnly: true,
						},
					],
					OutputPreprocessing: [
						{
							name: "strip-badword",
							findRegex: "/BADWORD/g",
							replaceString: "[已净化]",
						},
						{
							name: "tag-score",
							findRegex: "/\\[score:(\\d+)\\]/g",
							replaceString: "[评分:$1-{{char}}]",
						},
						{
							name: "disabled-rule",
							findRegex: "/KEEP_ME/g",
							replaceString: "SHOULD_NOT_REPLACE",
							disabled: true,
						},
					],
				},
			},
		});

		const preset = parsePresetJson(presetJson);
		const spreset = parseSPresetConfig(preset);
		expect(spreset.outputPreprocessing).toHaveLength(3);

		const ext = createStCompatHostExtensions();
		const presetCodec = ext.content.preset;
		if (!presetCodec) throw new Error("preset codec missing");
		presetCodec.importPreset(store, "s-spreset-out", { preset: presetJson });
		store.updateStorySettings("s-spreset-out", { cardName: "林雪" });

		// 1) 直接测试 applyPromptOrderAndSPreset
		const baseIR = createCompiledTurnIR({
			coldPrefix: [],
			historyBlocks: [
				{ nodeId: "u1", role: "user", content: "REPLACE_ME" },
				{
					nodeId: "a1",
					role: "assistant",
					content: "BADWORD [score:95] KEEP_ME",
				},
				{ nodeId: "u2", role: "user", content: "继续" },
			],
			hotSuffix: [],
		});
		const engine = createStMacroEngine({ char: "林雪", user: "玩家" });
		const rewritten = applyPromptOrderAndSPreset({
			baseIR,
			preset,
			spreset,
			substitute: engine.substitute,
			characterName: "林雪",
		});
		const combined = rewritten.messages.map((m) => m.content).join("\n");
		expect(combined).toContain("REPLACED_OK");
		expect(combined).not.toContain("BADWORD");
		expect(combined).toContain("[已净化]");
		expect(combined).toContain("[评分:95-林雪]");
		expect(combined).toContain("KEEP_ME");

		// 2) 完整回合下运行 compat.st-preset：验证 I8 原文 nodes.raw 未被改写
		const u0 = store.appendNode({
			storyId: "s-spreset-out",
			parentId: null,
			role: "user",
			raw: "开始",
		});
		const a0 = store.appendNode({
			storyId: "s-spreset-out",
			parentId: u0.id,
			role: "assistant",
			raw: "历史包含 BADWORD [score:88]",
		});
		updateStoryPluginScope(store, "s-spreset-out", {
			switches: { "compat.st-preset": true },
		});
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s-spreset-out",
			characterPrompt: "测试",
			extensions: ext,
		});
		const { client, requests } = createFakeClient(["新回复。"]);
		await runChatTurn({
			store,
			client,
			storyId: "s-spreset-out",
			userText: "下一步",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		const sent = requests[0]?.messages.map((m) => m.content).join("\n") ?? "";
		expect(sent).not.toContain("BADWORD");
		expect(sent).toContain("[已净化]");
		expect(sent).toContain("[评分:88-林雪]");
		expect(store.getNode(a0.id)?.raw).toBe("历史包含 BADWORD [score:88]");

		await scope.dispose();
	});

	it("A1：compat.st-worldbook 未命中或仅静态追加时不标记 degraded: true", async () => {
		const store = openStore();
		store.createStory({ id: "s-wb-clean", title: "世界书冷前缀稳定" });
		store.appendNode({
			id: "n0",
			storyId: "s-wb-clean",
			parentId: null,
			role: "assistant",
			raw: "风平浪静。",
		});
		store.insertLoreEntries([
			{
				id: "wb-const",
				storyId: "s-wb-clean",
				name: "常驻背景",
				keywords: [],
				content: "常驻静态世界设定。",
				constant: true,
				source: "manual",
			},
			{
				id: "wb-kw-miss",
				storyId: "s-wb-clean",
				name: "未命中条目",
				keywords: ["绝不出现的触发词"],
				content: "未命中的内容。",
				constant: false,
				source: "manual",
			},
		]);
		updateStoryPluginScope(store, "s-wb-clean", {
			switches: { "compat.st-worldbook": true },
		});
		const ext = createStCompatHostExtensions();
		const scope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s-wb-clean",
			characterPrompt: "角色卡",
			extensions: ext,
		});
		const { client } = createFakeClient(["她点点头。"]);
		const res = await runChatTurn({
			store,
			client,
			storyId: "s-wb-clean",
			userText: "我喝了口茶。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});
		expect(res.trace.cache?.degraded).toBe(false);
		expect(res.trace.cache?.breakFloor).toBeNull();
		await scope.dispose();
	});
});
