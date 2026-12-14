import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	StoryStore,
	applyDisplayTextTransforms,
	assembleContext,
	compileChatTurn,
	createDefaultContextTemplate,
	createHistorySlotProvider,
	createLoreConstantSlotProvider,
	createLoreDynamicSlotProvider,
} from "../src/index.js";

function openTempStore(prefix: string): StoryStore {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

function makeLibraryEntry(
	overrides: Partial<
		Parameters<StoryStore["createLoreLibrary"]>[0]["entries"] extends
			| readonly (infer E)[]
			| undefined
			? E
			: never
	> & {
		readonly id: string;
		readonly name: string;
		readonly content: string;
	},
) {
	return {
		enabled: true,
		keywords: [] as string[],
		secondaryKeywords: [] as string[],
		keywordLogic: "any" as const,
		position: "before" as const,
		depth: 4,
		role: "system" as const,
		probability: 100,
		scanDepth: null,
		caseSensitive: false,
		wholeWord: false,
		useRecursion: false,
		preventRecursion: false,
		delayScanRecursion: false,
		sticky: null,
		cooldown: 0,
		delay: 0,
		inclusionGroup: null,
		groupWeight: 100,
		priority: 10,
		characterFilter: [] as string[],
		vectorized: false,
		ext: {},
		...overrides,
	};
}

describe("活线接线：text_transforms 与 lore_libraries 编译载荷断言（I4 / I8）", () => {
	it("text_transforms 全局与故事绑定规则在下一轮 CompiledTurnIR / messages 中 100% 生效，不改 node.raw 且豁免原生 system 槽位", async () => {
		const store = openTempStore(".tmp-live-wire-transforms-");
		const storyA = store.createStory({ title: "雾港故事 A" });
		const storyB = store.createStory({ title: "霜城故事 B" });

		const rawUserA = "请把旧暗号交给守塔人。";
		const rawAssistantA =
			"<scratch>内部草稿</scratch>旧暗号已转交，[标记]完成。";
		const rawUserA2 = "继续向灯塔顶层走去。";

		const u1 = store.appendNode({
			storyId: storyA.id,
			parentId: null,
			role: "user",
			raw: rawUserA,
		});
		const a1 = store.appendNode({
			storyId: storyA.id,
			parentId: u1.id,
			role: "assistant",
			raw: rawAssistantA,
		});
		const u2 = store.appendNode({
			storyId: storyA.id,
			parentId: a1.id,
			role: "user",
			raw: rawUserA2,
		});
		const uB = store.appendNode({
			storyId: storyB.id,
			parentId: null,
			role: "user",
			raw: "旧暗号在霜城出现。",
		});

		// 1) 全局 prompt+display 规则：剥离 <scratch>...</scratch>
		store.createTextTransform({
			id: "tx-strip-scratch",
			name: "剥离草稿标签",
			findRegex: "<scratch>[\\s\\S]*?</scratch>",
			replaceString: "",
			sortOrder: 1,
		});
		// 2) 仅绑定 storyA 的 promptOnly 规则：将 旧暗号 -> 新密语
		store.createTextTransform({
			id: "tx-story-a-prompt",
			name: "故事A密语替换",
			findRegex: "旧暗号",
			replaceString: "新密语",
			promptOnly: true,
			placement: ["prompt"],
			sortOrder: 2,
			ext: { storyIds: [storyA.id] },
		});
		// 3) 仅 displayOnly 规则（不应进入 prompt 编译，但应在显示视图生效）
		store.createTextTransform({
			id: "tx-display-only",
			name: "展示美化标记",
			findRegex: "\\[标记\\]",
			replaceString: "【已展示】",
			displayOnly: true,
			placement: ["display"],
			sortOrder: 3,
		});

		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const systemLedgerContent =
			"台账事实：旧暗号与<scratch>系统保留</scratch>必须原样保留。";
		const systemMemoryContent =
			"回忆事实：旧暗号与<scratch>记忆保留</scratch>必须原样保留。";
		const systemDirectorContent = "导演提示：旧暗号属于核心伏笔。";

		const assembledA = await assembleContext({
			template,
			storyId: storyA.id,
			nodeId: u2.id,
			budgetTokens: 8_000,
			providers: {
				character: {
					provide: () => ({
						messages: [{ role: "system", content: "角色设定：旧暗号守密人。" }],
						source: "character",
					}),
				},
				situation: {
					provide: () => ({
						messages: [{ role: "system", content: systemLedgerContent }],
						source: "situation",
					}),
				},
				memory: {
					provide: () => ({
						messages: [{ role: "system", content: systemMemoryContent }],
						source: "memory",
					}),
				},
				director: {
					provide: () => ({
						messages: [{ role: "system", content: systemDirectorContent }],
						source: "director",
					}),
				},
				history: createHistorySlotProvider(store, { storyId: storyA.id }),
			},
		});

		const compiledA = compileChatTurn({
			store,
			storyId: storyA.id,
			userNodeId: u2.id,
			assembled: assembledA,
			budgetTokens: 8_000,
			writesLedger: true,
			includeDirectorNotes: false,
			planPreparationText: null,
			deepChecklistText: null,
			deepWorkspaceGuideText: null,
			rerollReason: null,
		});

		// 历史消息在 CompiledTurnIR 与最终 messages 中 100% 应用了全局+storyA 的 prompt 规则
		const historyTextA = compiledA.messages
			.filter((m) => m.role === "user" || m.role === "assistant")
			.map((m) => m.content)
			.join("\n");
		expect(historyTextA).toContain("新密语");
		expect(historyTextA).not.toContain("旧暗号");
		expect(historyTextA).not.toContain("<scratch>内部草稿</scratch>");
		// displayOnly 规则不得污染 prompt 编译视图
		expect(historyTextA).toContain("[标记]");
		expect(historyTextA).not.toContain("【已展示】");

		// 严禁作用于原生 system 记忆/台账/导演/角色槽位
		const systemTextA = compiledA.messages
			.filter((m) => m.role === "system")
			.map((m) => m.content)
			.join("\n");
		expect(systemTextA).toContain(systemLedgerContent);
		expect(systemTextA).toContain(systemMemoryContent);
		expect(systemTextA).toContain(systemDirectorContent);
		expect(systemTextA).toContain("旧暗号守密人");

		// storyB 不得触发仅绑定到 storyA 的规则
		const assembledB = await assembleContext({
			template,
			storyId: storyB.id,
			nodeId: uB.id,
			budgetTokens: 8_000,
			providers: {
				history: createHistorySlotProvider(store, { storyId: storyB.id }),
			},
		});
		const compiledB = compileChatTurn({
			store,
			storyId: storyB.id,
			userNodeId: uB.id,
			assembled: assembledB,
			budgetTokens: 8_000,
			writesLedger: true,
			includeDirectorNotes: false,
			planPreparationText: null,
			deepChecklistText: null,
			deepWorkspaceGuideText: null,
			rerollReason: null,
		});
		const historyTextB = compiledB.messages
			.filter((m) => m.role === "user")
			.map((m) => m.content)
			.join("\n");
		expect(historyTextB).toContain("旧暗号在霜城出现");
		expect(historyTextB).not.toContain("新密语");

		// 显示视图管线：displayOnly 与通用规则生效，promptOnly 规则不生效
		const displayA = applyDisplayTextTransforms(
			store,
			storyA.id,
			rawAssistantA,
			{
				role: "assistant",
				depth: 1,
			},
		);
		expect(displayA).toBe("旧暗号已转交，【已展示】完成。");

		// I4 绝对不变量：数据库中 node.raw 一字未改
		expect(store.getNode(u1.id)?.raw).toBe(rawUserA);
		expect(store.getNode(a1.id)?.raw).toBe(rawAssistantA);
		expect(store.getNode(u2.id)?.raw).toBe(rawUserA2);
	});

	it("lore_libraries 绑定到故事的世界书库真实进入 lore_constant 与 lore_dynamic 编译槽位，且未绑定/已禁用库不泄漏", async () => {
		const store = openTempStore(".tmp-live-wire-lore-");
		const story = store.createStory({ title: "雾港设定验证" });
		const userRaw = "她拿出青铜钥匙，指向雾港钟楼。";
		const userNode = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: userRaw,
		});

		const boundLib = store.createLoreLibrary({
			id: "lib-fog-harbor",
			name: "雾港核心设定库",
			entries: [
				makeLibraryEntry({
					id: "const-1",
					name: "雾港铁律",
					keywords: [],
					content: "雾港每逢午夜钟声必起白雾。",
					ext: { constant: true },
				}),
				makeLibraryEntry({
					id: "dyn-1",
					name: "青铜钥匙密文",
					keywords: ["青铜钥匙"],
					secondaryKeywords: ["钟楼"],
					keywordLogic: "and",
					useRecursion: true,
					content: "青铜钥匙可开启钟楼地窖中的星象仪。",
				}),
				makeLibraryEntry({
					id: "rec-1",
					name: "星象仪守秘",
					keywords: ["星象仪"],
					content: "星象仪指向沉没的旧灯塔坐标。",
				}),
			],
		});
		const disabledLib = store.createLoreLibrary({
			id: "lib-disabled",
			name: "已停用设定库",
			entries: [
				makeLibraryEntry({
					id: "dis-1",
					name: "停用秘闻",
					keywords: ["青铜钥匙"],
					content: "这条已停用设定绝不能出现在编译载荷中。",
					ext: { constant: true },
				}),
			],
		});
		store.createLoreLibrary({
			id: "lib-unbound",
			name: "未绑定设定库",
			entries: [
				makeLibraryEntry({
					id: "unb-1",
					name: "未绑定秘闻",
					keywords: ["青铜钥匙"],
					content: "这条未绑定设定绝不能出现在编译载荷中。",
					ext: { constant: true },
				}),
			],
		});

		store.setLoreLibraryLink({
			storyId: story.id,
			libraryId: boundLib.id,
			enabled: true,
			priority: 20,
			updatedAt: new Date().toISOString(),
		});
		store.setLoreLibraryLink({
			storyId: story.id,
			libraryId: disabledLib.id,
			enabled: false,
			priority: 10,
			updatedAt: new Date().toISOString(),
		});

		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const assembled = await assembleContext({
			template,
			storyId: story.id,
			nodeId: userNode.id,
			budgetTokens: 8_000,
			providers: {
				lore_constant: createLoreConstantSlotProvider(store),
				lore_dynamic: createLoreDynamicSlotProvider(store),
				history: createHistorySlotProvider(store, { storyId: story.id }),
			},
		});
		const compiled = compileChatTurn({
			store,
			storyId: story.id,
			userNodeId: userNode.id,
			assembled,
			budgetTokens: 8_000,
			writesLedger: true,
			includeDirectorNotes: false,
			planPreparationText: null,
			deepChecklistText: null,
			deepWorkspaceGuideText: null,
			rerollReason: null,
		});

		const coldText = compiled.ir.coldPrefix.map((m) => m.content).join("\n");
		const hotText = compiled.ir.hotSuffix.map((m) => m.content).join("\n");
		const allText = compiled.messages.map((m) => m.content).join("\n");

		// 常驻条目进冷前缀
		expect(coldText).toContain("雾港每逢午夜钟声必起白雾");
		// 动态主/次关键词命中条目 + 递归命中条目进热尾缀
		expect(hotText).toContain("青铜钥匙可开启钟楼地窖中的星象仪");
		expect(hotText).toContain("星象仪指向沉没的旧灯塔坐标");
		// 禁用库与未绑定库绝不泄漏
		expect(allText).not.toContain("停用秘闻");
		expect(allText).not.toContain("未绑定秘闻");
		// I4 原文不可变
		expect(store.getNode(userNode.id)?.raw).toBe(userRaw);
	});
});
