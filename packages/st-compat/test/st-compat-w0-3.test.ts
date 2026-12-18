import {
	type CompiledTurnIR,
	type StoryExtensionPluginContext,
	type StoryExtensionPluginFactory,
	type StorySlotProvider,
	StoryStore,
	type StoryTransportRewriterContribution,
	createCompiledTurnIR,
	editState,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { parseCharacterCardJson } from "../src/character-card.js";
import { parsePresetJson } from "../src/preset.js";
import {
	ST_REGEX_PLACEMENT,
	parseStRegexScript,
} from "../src/st-content/regex.js";
import {
	applyPromptOrderAndSPreset,
	parseSPresetConfig,
} from "../src/st-content/spreset.js";
import {
	ST_WORLD_INFO_POSITION,
	activateStWorldInfo,
	parseStWorldInfoKeyRegex,
} from "../src/st-content/world-info-activation.js";
import {
	applyStDisplayRegexes,
	createStCardFloorRenderer,
	importStCardUi,
	readStCardUiConfig,
	toStDisplayRegexes,
} from "../src/st-renderer/index.js";

import {
	ST_CARD_ASSETS_KV_KEY,
	ST_PRESET_RAW_KV_KEY,
	ST_WORLDBOOKS_ARCHIVE_KV_KEY,
} from "../src/subplugins/importer.js";
import { createStPresetPluginFactory } from "../src/subplugins/preset.js";
import {
	createStStoryMacroRuntime,
	readStStoryMacroState,
	writeStStoryMacroState,
} from "../src/subplugins/story-macros.js";
import { createStWorldbookPluginFactory } from "../src/subplugins/worldbook.js";
import { parseWorldInfoJson } from "../src/world-info.js";

function openStore(storyId = "story-1"): StoryStore {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	store.createStory({ id: storyId, title: "W0-3 契约测试" });
	return store;
}

function installPlugin(
	factory: StoryExtensionPluginFactory<StoryStore>,
	store: StoryStore,
	storyId: string,
	activePluginIds: readonly string[] = [factory.pluginId],
) {
	const rewriters = new Map<
		number,
		StoryTransportRewriterContribution["rewriter"]
	>();
	const slots = new Map<string, StorySlotProvider>();
	const context = {
		store,
		storyId,
		activePluginIds: new Set(activePluginIds),
		characterPrompt: "角色定义",
		persona: null,
		pluginOptions: {},
		registerSlot(name: string, provider: StorySlotProvider) {
			slots.set(name, provider);
		},
		registerTransportRewriter(
			contribution: StoryTransportRewriterContribution,
		) {
			rewriters.set(contribution.order, contribution.rewriter);
		},
		registerAfterTurnHook() {},
		onDispose() {},
	} as unknown as StoryExtensionPluginContext<StoryStore>;
	factory.apply(context);
	return { rewriters, slots };
}

function compiledIR(
	history: readonly {
		readonly nodeId: string;
		readonly role: "user" | "assistant";
		readonly content: string;
	}[] = [{ nodeId: "u1", role: "user", content: "历史消息" }],
	coldPrefix: readonly {
		readonly role: "system";
		readonly content: string;
	}[] = [{ role: "system", content: "角色定义" }],
): CompiledTurnIR {
	return createCompiledTurnIR({
		coldPrefix: [...coldPrefix],
		historyBlocks: [...history],
		hotSuffix: [],
	});
}

function slotRequest(storyId: string, nodeId: string) {
	return {
		slot: "lore" as const,
		storyId,
		nodeId,
		switches: {},
		state: null,
	};
}

describe("W0-3 显示正则与故事宏", () => {
	it("markdownDisplay 位置的正则在显示链中独立生效", () => {
		const script = parseStRegexScript({
			id: "markdown",
			scriptName: "Markdown 显示",
			findRegex: "/原文/g",
			replaceString: "显示文本",
			trimStrings: [],
			placement: [ST_REGEX_PLACEMENT.markdownDisplay],
		});
		if (script === null) throw new Error("显示正则解析失败");
		const result = applyStDisplayRegexes(
			"原文",
			toStDisplayRegexes([script]),
			"艾莉丝",
		);
		expect(result.text).toBe("显示文本");
		expect(result.applied).toBe(true);
	});

	it("markdownOnly 与 aiOutput（placement: [2]）组合正常生效，worldInfo 仍被过滤", () => {
		const aiDisplay = parseStRegexScript({
			id: "ai-md",
			scriptName: "双开门封面",
			findRegex: "/<封面>/g",
			replaceString: "<div>封面HTML</div>",
			trimStrings: [],
			placement: [ST_REGEX_PLACEMENT.aiOutput],
			markdownOnly: true,
			promptOnly: false,
		});
		const worldOnly = parseStRegexScript({
			id: "wi-md",
			scriptName: "世界书仅限",
			findRegex: "/<封面>/g",
			replaceString: "错误替换",
			trimStrings: [],
			placement: [ST_REGEX_PLACEMENT.worldInfo],
			markdownOnly: true,
			promptOnly: false,
		});
		if (aiDisplay === null || worldOnly === null) {
			throw new Error("测试正则解析失败");
		}
		const collected = toStDisplayRegexes([aiDisplay, worldOnly]);
		expect(collected.map((e) => e.id)).toEqual(["ai-md"]);
		const result = applyStDisplayRegexes("<封面>", collected, "艾莉丝");
		expect(result.text).toBe("<div>封面HTML</div>");
		expect(result.applied).toBe(true);
	});

	it("maxDepth: 0 只渲染最新楼层，placement 过滤与故事宏同时生效", async () => {
		const store = openStore();
		store.appendNode({
			id: "old",
			storyId: "story-1",
			parentId: null,
			role: "assistant",
			raw: "<stat>旧状态</stat>",
		});
		store.appendNode({
			id: "head",
			storyId: "story-1",
			parentId: "old",
			role: "assistant",
			raw: "<stat>{{user}}/{{getvar::hp}}</stat>",
		});
		store.setHead("story-1", "head");
		const runtime = createStStoryMacroRuntime(store, "story-1", "head");
		runtime.engine.substitute("{{setvar::hp::7}}");
		runtime.persist();

		const card = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				data: {
					name: "艾莉丝",
					extensions: {
						regex_scripts: [
							{
								id: "status",
								scriptName: "状态栏",
								findRegex: "/<stat>([\\s\\S]*?)<\\/stat>/g",
								replaceString: "<div>$1</div>",
								trimStrings: [],
								placement: [ST_REGEX_PLACEMENT.aiOutput],
								maxDepth: 0,
							},
							{
								id: "world-only",
								scriptName: "世界书专用",
								findRegex: "/旧状态/g",
								replaceString: "错误替换",
								trimStrings: [],
								placement: [ST_REGEX_PLACEMENT.worldInfo],
							},
						],
					},
				},
			}),
		);
		importStCardUi(store, "story-1", card);
		const config = readStCardUiConfig(store, "story-1");
		expect(config?.regexes.map((entry) => entry.id)).toEqual(["status"]);
		expect(config?.regexes[0]?.maxDepth).toBe(0);

		const renderer = createStCardFloorRenderer(config, {
			userName: "玩家",
			depthForNode: (nodeId) => (nodeId === "head" ? 0 : 1),
			createSubstitute: (nodeId) =>
				createStStoryMacroRuntime(store, "story-1", nodeId).engine.substitute,
		});
		if (renderer === null) throw new Error("显示渲染器未创建");
		expect(
			renderer.render({
				nodeId: "old",
				raw: "<stat>旧状态</stat>",
				blocks: [],
				state: null,
			}),
		).toBeNull();
		const rendered = await renderer.render({
			nodeId: "head",
			raw: "<stat>{{user}}/{{getvar::hp}}</stat>",
			blocks: [],
			state: null,
		});
		expect(rendered?.html).toContain("<div>玩家/7</div>");
		expect(store.getNode("head")?.raw).toBe(
			"<stat>{{user}}/{{getvar::hp}}</stat>",
		);
	});
});

describe("W0-3 世界信息激活", () => {
	it("单条 caseSensitive 区分 true、false、null，并支持转义斜杠", () => {
		const store = openStore();
		const world = parseWorldInfoJson(
			JSON.stringify({
				entries: {
					true: { key: ["Dragon"], content: "真", caseSensitive: true },
					false: { key: ["Dragon"], content: "假", caseSensitive: false },
					null: { key: ["Dragon"], content: "继承" },
				},
			}),
		);
		const sensitive = activateStWorldInfo({
			worlds: [world],
			messages: ["dragon"],
			chatLength: 1,
			settings: { caseSensitive: true },
		});
		expect(sensitive.before).toEqual(["假"]);
		const insensitive = activateStWorldInfo({
			worlds: [world],
			messages: ["dragon"],
			chatLength: 1,
			settings: { caseSensitive: false },
		});
		expect(insensitive.before).toEqual(["继承", "假"]);

		expect(parseStWorldInfoKeyRegex("/a\\/b\\/c/i")?.test("A/B/C")).toBe(true);
		expect(parseStWorldInfoKeyRegex("/a/b/i")?.test("A/B")).toBe(true);
	});

	it("八个位置名称完整解析，outlet 单独分组", () => {
		const world = parseWorldInfoJson(
			JSON.stringify({
				entries: {
					before: {
						content: "角色前",
						constant: true,
						position: "before_char",
					},
					after: { content: "角色后", constant: true, position: "after_char" },
					beforeNote: {
						content: "注释前",
						constant: true,
						position: "before_an",
					},
					afterNote: {
						content: "注释后",
						constant: true,
						position: "after_an",
					},
					depth: {
						content: "深度",
						constant: true,
						position: "at_depth",
						depth: 2,
					},
					extensionTop: {
						content: "扩展上",
						constant: true,
						position: "extension_top",
					},
					extensionBottom: {
						content: "扩展下",
						constant: true,
						position: "extension_bottom",
					},
					outlet: {
						content: "状态栏",
						constant: true,
						position: "outlet",
						outlet_name: "status",
					},
				},
			}),
		);
		const activation = activateStWorldInfo({
			worlds: [world],
			messages: [],
			chatLength: 0,
		});
		expect(activation.before).toEqual(["角色前"]);
		expect(activation.after).toEqual(["角色后"]);
		expect(activation.authorNoteTop).toEqual(["注释前"]);
		expect(activation.authorNoteBottom).toEqual(["注释后"]);
		expect(activation.depth).toEqual([
			{ depth: 2, role: "system", contents: ["深度"] },
		]);
		expect(activation.extensionTop).toEqual(["扩展上"]);
		expect(activation.extensionBottom).toEqual(["扩展下"]);
		expect(activation.outlets).toEqual({ status: ["状态栏"] });
		expect(activation.entries.map((entry) => entry.position)).toEqual(
			expect.arrayContaining([
				ST_WORLD_INFO_POSITION.before,
				ST_WORLD_INFO_POSITION.after,
				ST_WORLD_INFO_POSITION.authorNoteTop,
				ST_WORLD_INFO_POSITION.authorNoteBottom,
				ST_WORLD_INFO_POSITION.atDepth,
				ST_WORLD_INFO_POSITION.extensionTop,
				ST_WORLD_INFO_POSITION.extensionBottom,
				ST_WORLD_INFO_POSITION.outlet,
			]),
		);
	});
});

describe("W0-3 世界书锚点与 outlets", () => {
	it("深度世界书展开 getwi 取回的玩家名和本分支状态，原文和显式 raw 读取不变", async () => {
		const store = openStore();
		store.updateStorySettings("story-1", { persona: "姓名：归舟" });
		store.appendNode({
			id: "u1",
			storyId: "story-1",
			parentId: null,
			role: "user",
			raw: "保留 {{user}}",
		});
		store.setHead("story-1", "u1");
		editState(store, "story-1", "u1", ["mvu", "power"], 27);
		store.setStoryValue("story-1", ST_WORLDBOOKS_ARCHIVE_KV_KEY, [
			{
				name: "灯塔",
				raw: {
					entries: {
						part: {
							uid: 1,
							comment: "称呼",
							disable: true,
							content: "来者 {{user}}",
						},
						call: {
							uid: 2,
							constant: true,
							position: 4,
							depth: 0,
							role: 2,
							content: "<%- await getwi('称呼') %>",
						},
						raw: {
							uid: 3,
							constant: true,
							position: 4,
							depth: 0,
							content: "原样 <%- await getwi('称呼',{raw:true}) %>",
						},
						status: {
							uid: 4,
							constant: true,
							position: 4,
							depth: 0,
							content:
								"记录 {{format_message_variable::stat_data}} / {{get_message_variable::stat_data.power}}",
						},
					},
				},
			},
		]);
		const plugin = installPlugin(
			createStWorldbookPluginFactory(),
			store,
			"story-1",
		);
		const provider = plugin.slots.get("lore");
		const rewrite = plugin.rewriters.get(200);
		if (!provider || !rewrite) throw new Error("世界书未注册");
		await provider.provide(slotRequest("story-1", "u1"));
		const out = rewrite(
			compiledIR([{ nodeId: "u1", role: "user", content: "保留 {{user}}" }]),
		)
			.messages.map((m) => m.content)
			.join("\n");
		expect(out).toContain("来者 归舟");
		expect(out).toContain("原样 来者 {{user}}");
		expect(out).toContain("记录 power: 27 / 27");
		expect(out).toContain("保留 {{user}}");
		expect(store.getNode("u1")?.raw).toBe("保留 {{user}}");
	});

	it("角色深度指令只展开指定插入项，保留同名玩家原文与其他扩展插入项", () => {
		const store = openStore();
		store.updateStorySettings("story-1", {
			cardName: "岚",
			persona: "姓名：归舟",
		});
		store.setStoryValue("story-1", ST_PRESET_RAW_KV_KEY, {
			name: "叙事",
			prompts: [],
		});
		store.setStoryValue("story-1", "card.depthPrompt", {
			prompt: "{{char}} 问 {{user}}",
			depth: 1,
		});
		const plugin = installPlugin(
			createStPresetPluginFactory(),
			store,
			"story-1",
		);
		const rewrite = plugin.rewriters.get(100);
		if (!rewrite) throw new Error("预设未注册");
		const out = rewrite(
			createCompiledTurnIR({
				coldPrefix: [],
				hotSuffix: [],
				historyBlocks: [
					{
						kind: "insertion",
						nodeId: "insertion:character:depth",
						role: "system",
						content: "{{char}} 问 {{user}}",
					},
					{
						kind: "insertion",
						nodeId: "insertion:other",
						role: "system",
						content: "{{user}}",
					},
					{ nodeId: "u1", role: "user", content: "{{char}} 问 {{user}}" },
				],
			}),
		);
		expect(out.messages.map((m) => m.content)).toEqual([
			"岚 问 归舟",
			"{{user}}",
			"{{char}} 问 {{user}}",
		]);
	});

	it("作者注释与扩展位置按锚点注入，outlet 可被预设宏读取", async () => {
		const store = openStore();
		store.appendNode({
			id: "u1",
			storyId: "story-1",
			parentId: null,
			role: "user",
			raw: "触发",
		});
		store.setHead("story-1", "u1");
		store.setStoryValue("story-1", "compat.st.chat_header", {
			note_prompt: "作者注释",
		});
		store.setStoryValue("story-1", ST_WORLDBOOKS_ARCHIVE_KV_KEY, [
			{
				name: "锚点书",
				raw: {
					entries: {
						afterChar: { content: "角色后", constant: true, position: 1 },
						beforeNote: { content: "注释前", constant: true, position: 2 },
						afterNote: { content: "注释后", constant: true, position: 3 },
						extensionTop: { content: "扩展上", constant: true, position: 5 },
						extensionBottom: { content: "扩展下", constant: true, position: 6 },
						outlet: {
							content: "状态：{{user}}",
							constant: true,
							position: 7,
							outlet_name: "status",
						},
					},
				},
			},
		]);
		store.setStoryValue("story-1", ST_PRESET_RAW_KV_KEY, {
			name: "Outlet 预设",
			prompts: [
				{
					identifier: "outlet",
					name: "状态栏",
					content: "{{outlet::status}}",
					role: "system",
					enabled: true,
				},
			],
		});

		const worldbook = installPlugin(
			createStWorldbookPluginFactory(),
			store,
			"story-1",
		);
		await worldbook.slots.get("lore")?.provide(slotRequest("story-1", "u1"));
		const worldbookRewriter = worldbook.rewriters.get(200);
		if (worldbookRewriter === undefined) throw new Error("世界书改写器未注册");
		const injected = worldbookRewriter(
			compiledIR(undefined, [
				{ role: "system", content: "角色定义" },
				{ role: "system", content: "作者注释" },
			]),
		);
		expect(injected.messages.map((message) => message.content)).toEqual([
			"扩展上",
			"角色定义",
			"角色后",
			"注释前",
			"作者注释",
			"注释后",
			"扩展下",
			"历史消息",
		]);

		const preset = installPlugin(
			createStPresetPluginFactory(),
			store,
			"story-1",
		);
		const presetRewriter = preset.rewriters.get(100);
		if (presetRewriter === undefined) throw new Error("预设改写器未注册");
		const rewritten = presetRewriter(compiledIR());
		expect(
			rewritten.messages.map((message) => message.content).join("\n"),
		).toContain("状态：玩家");
	});
});

describe("W0-3 预设宏状态与输出后处理", () => {
	it("setvar/getvar 跨轮保留，并沿分支路径隔离", () => {
		const store = openStore();
		store.appendNode({
			id: "u1",
			storyId: "story-1",
			parentId: null,
			role: "user",
			raw: "第一轮",
		});
		store.setHead("story-1", "u1");
		store.setStoryValue("story-1", ST_PRESET_RAW_KV_KEY, {
			name: "变量预设",
			prompts: [
				{
					identifier: "counter",
					name: "计数器",
					content: "{{getvar::hp}}{{incvar::hp}}",
					role: "system",
					enabled: true,
				},
			],
		});
		const preset = installPlugin(
			createStPresetPluginFactory(),
			store,
			"story-1",
		);
		const rewriter = preset.rewriters.get(100);
		if (rewriter === undefined) throw new Error("预设改写器未注册");
		const first = rewriter(compiledIR());
		expect(
			first.messages.map((message) => message.content).join("\n"),
		).toContain("11");

		store.appendNode({
			id: "a1",
			storyId: "story-1",
			parentId: "u1",
			role: "assistant",
			raw: "回复",
		});
		store.appendNode({
			id: "u2",
			storyId: "story-1",
			parentId: "a1",
			role: "user",
			raw: "第二轮",
		});
		store.setHead("story-1", "u2");
		const second = rewriter(
			compiledIR([
				{ nodeId: "u1", role: "user", content: "第一轮" },
				{ nodeId: "a1", role: "assistant", content: "回复" },
				{ nodeId: "u2", role: "user", content: "第二轮" },
			]),
		);
		expect(
			second.messages.map((message) => message.content).join("\n"),
		).toContain("22");

		store.appendNode({
			id: "branch-b",
			storyId: "story-1",
			parentId: "u1",
			role: "user",
			raw: "分支",
		});
		expect(
			readStStoryMacroState(store, "story-1", "u2").variables.local.hp,
		).toBe(2);
		expect(
			readStStoryMacroState(store, "story-1", "branch-b").variables.local.hp,
		).toBe(1);
		writeStStoryMacroState(store, "story-1", "branch-b", {
			...readStStoryMacroState(store, "story-1", "branch-b"),
			outlets: { status: "分支状态" },
		});
		expect(readStStoryMacroState(store, "story-1", "u2").outlets).toEqual({});
		expect(readStStoryMacroState(store, "story-1", "branch-b").outlets).toEqual(
			{
				status: "分支状态",
			},
		);
	});

	it("OutputPreprocessing 只处理助手回复侧并应用 trimStrings", () => {
		const preset = parsePresetJson(
			JSON.stringify({
				prompts: [],
				extensions: {
					SPreset: {
						OutputPreprocessing: [
							{
								name: "清理标签",
								findRegex: "/\\[([^\\]]+)\\]/g",
								replaceString: "$1",
								trimStrings: ["坏词"],
							},
						],
					},
				},
			}),
		);
		const result = applyPromptOrderAndSPreset({
			baseIR: compiledIR([
				{ nodeId: "u1", role: "user", content: "[坏词用户]" },
				{ nodeId: "a1", role: "assistant", content: "[坏词助手]" },
			]),
			preset,
			spreset: parseSPresetConfig(preset),
			substitute: (text) => text,
		});
		expect(result.messages.map((message) => message.content)).toEqual([
			"角色定义",
			"[坏词用户]",
			"助手",
		]);
	});
});
