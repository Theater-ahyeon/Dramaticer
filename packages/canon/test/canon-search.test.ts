import {
	StoryPluginAssembler,
	assembleContext,
	createDefaultContextTemplate,
	emptyHostExtensions,
} from "@dramaticer/core";
import {
	CANON_PACKAGE_FORMAT,
	CANON_PACKAGE_VERSION,
	type CanonPackage,
} from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	buildCanonWindow,
	canonStore,
	formatCanonParagraphCitation,
	importCanonPackage,
	searchCanonParagraphs,
	searchStoryCanonParagraphs,
	selectWholeParagraphs,
	startCanonStory,
	withCanonHostExtensions,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const SECRET_CH5 = "守门人其实暗中效忠北境旧部。";

function makeLongParagraph(prefix: string): string {
	const unit = "石阶上的积水倒映着檐下孤灯，风声穿过松林时带着潮湿的松脂气味。";
	return `${prefix}${unit.repeat(90)}最后灯火在雨声里稳稳亮着。`;
}

function makeChapter(
	ordinal: number,
	title: string,
	paragraphs: readonly string[],
): CanonPackage["chapters"][number] {
	return {
		ordinal,
		volumeTitle: null,
		title,
		kind: "chapter",
		charCount: paragraphs.join("").length,
		paragraphCount: paragraphs.length,
		paragraphs,
	};
}

function aliasCanonPackage(): CanonPackage {
	const longPara = makeLongParagraph(
		"雨夜里守门人提着旧灯笼站在石门内侧，目光一直落在雾色深处。",
	);
	return {
		format: CANON_PACKAGE_FORMAT,
		version: CANON_PACKAGE_VERSION,
		exportedAt: "2026-12-07T00:00:00.000Z",
		book: {
			title: "雾渡记",
			filename: "wudu.txt",
			encoding: "utf-8",
			charCount: longPara.length + 600,
			chapterCount: 5,
			hasText: true,
		},
		chapters: [
			makeChapter(1, "雨夜叩门", [
				longPara,
				"少年把湿透的包袱放在门廊，低声谢过老人。",
			]),
			makeChapter(2, "雾起渡口", [
				"清晨的旧渡口笼在厚雾里，只有摆渡船的木桨偶尔拍打水面。",
				"镇上人都叫老门房半生没下过山，今天却有人看见他在渡头停过脚。",
			]),
			makeChapter(3, "青石栈道", [
				"栈道旁的旧碑上刻着古渡旧名，字迹已经被苔藓盖住大半。",
			]),
			makeChapter(4, "山中来信", ["一封没有署名的信在午后送到偏院。"]),
			makeChapter(5, "雪夜揭底", [
				`守门人合上账册，承认${SECRET_CH5}`,
				"院外的雪一直落到天明。",
			]),
		],
		entities: [
			{
				name: "守门人",
				aliases: ["老门房", "陈伯"],
				kind: "人物",
				lead: "看守山门多年的老者。",
				base: `第1章 守门人在雨夜放少年进山。\n第5章 ${SECRET_CH5}`,
				baseEntries: [
					{ chapterOrdinal: 1, text: "守门人在雨夜放少年进山。" },
					{ chapterOrdinal: 5, text: SECRET_CH5 },
				],
				firstChapterOrdinal: 1,
				lastChapterOrdinal: 5,
			},
			{
				name: "旧渡口",
				aliases: ["古渡", "渡头"],
				kind: "地点",
				lead: "山脚雾气最重的渡口。",
				base: "第2章 旧渡口清晨多雾。",
				baseEntries: [{ chapterOrdinal: 2, text: "旧渡口清晨多雾。" }],
				firstChapterOrdinal: 2,
				lastChapterOrdinal: 3,
			},
		],
		events: [
			{
				chapterOrdinal: 1,
				seq: 1,
				title: "雨夜入门",
				summary: "守门人在雨夜提灯放少年进山。",
				digest: "雨夜里守门人放少年进山门。",
				participants: ["守门人", "少年"],
				location: "山门",
				timeText: "雨夜",
				paragraphStart: 1,
				paragraphEnd: 2,
				isInterlude: false,
				timelineOrder: 1,
				isTurningPoint: false,
			},
			{
				chapterOrdinal: 2,
				seq: 1,
				title: "渡口现身",
				summary: "有人在旧渡口看见老门房停留。",
				digest: "清晨旧渡口起雾，老门房曾在渡头驻足。",
				participants: ["守门人"],
				location: "旧渡口",
				timeText: "清晨",
				paragraphStart: 1,
				paragraphEnd: 2,
				isInterlude: false,
				timelineOrder: 2,
				isTurningPoint: false,
			},
		],
		voices: [],
		facts: [
			{
				chapterOrdinal: 5,
				entityName: "守门人",
				aliases: ["老门房"],
				entityKind: "人物",
				fact: SECRET_CH5,
			},
		],
	};
}

describe("原著别名感知整段检索与文风示范基础能力", () => {
	it("按人物与地点别名双向召回完整不截断自然段并附章节/段落出处", () => {
		const { store } = openTempStore();
		const pkg = aliasCanonPackage();
		const imported = importCanonPackage(store, pkg);
		const longPara = pkg.chapters?.[0]?.paragraphs?.[0] ?? "";
		expect(longPara.length).toBeGreaterThan(2_000);

		// 搜别名「老门房」应命中正文只出现规范名「守门人」的第 1 章超长自然段，且绝不截断
		const byAlias = searchCanonParagraphs(store, imported.book.id, "老门房", {
			upToChapter: 3,
		});
		expect(byAlias.expandedTerms).toContain("守门人");
		expect(byAlias.hits.length).toBeGreaterThanOrEqual(2);
		const ch1Hit = byAlias.hits.find(
			(hit) => hit.chapterOrdinal === 1 && hit.paragraphIndex === 1,
		);
		expect(ch1Hit).toBeDefined();
		expect(ch1Hit?.paragraph).toBe(longPara);
		expect(ch1Hit?.paragraph.endsWith("最后灯火在雨声里稳稳亮着。")).toBe(true);
		expect(ch1Hit?.citation).toBe(
			formatCanonParagraphCitation(1, "雨夜叩门", 1),
		);
		expect(ch1Hit?.matchedEntities.map((item) => item.name)).toContain(
			"守门人",
		);

		// 搜规范名「守门人」也能召回正文仅提及别名「老门房」的第 2 章第 2 段
		const byCanonical = searchCanonParagraphs(
			store,
			imported.book.id,
			"守门人",
			{ upToChapter: 3 },
		);
		expect(byCanonical.expandedTerms).toContain("老门房");
		const ch2AliasHit = byCanonical.hits.find(
			(hit) => hit.chapterOrdinal === 2 && hit.paragraphIndex === 2,
		);
		expect(ch2AliasHit).toBeDefined();
		expect(ch2AliasHit?.paragraph).toContain("老门房");
		expect(ch2AliasHit?.citation).toBe("第 2 章《雾起渡口》第 2 段");

		// 搜地点别名「古渡」可同时命中「旧渡口」与「古渡」两处自然段
		const byPlaceAlias = searchCanonParagraphs(
			store,
			imported.book.id,
			"古渡",
			{ upToChapter: 3 },
		);
		expect(byPlaceAlias.expandedTerms).toContain("旧渡口");
		expect(byPlaceAlias.hits.some((hit) => hit.chapterOrdinal === 2)).toBe(
			true,
		);
		expect(byPlaceAlias.hits.some((hit) => hit.chapterOrdinal === 3)).toBe(
			true,
		);
	});

	it("故事级原著检索严格遵守进度剧透边界，开启全书开关后放行后续章节", () => {
		const { store } = openTempStore();
		const imported = importCanonPackage(store, aliasCanonPackage());
		const events = canonStore(store).listCanonEvents(imported.book.id);
		const ch2Event = events.find((event) => event.chapterOrdinal === 2);
		expect(ch2Event).toBeDefined();
		const started = startCanonStory(store, {
			bookId: imported.book.id,
			startEventId: ch2Event?.id,
			identity: { kind: "custom", name: "旅人", persona: "借宿山门的旅人。" },
			allowFullBookSpoilers: false,
		});

		const bounded = searchStoryCanonParagraphs(store, started.story.id, "陈伯");
		expect(bounded).not.toBeNull();
		expect(bounded?.hits.every((hit) => hit.chapterOrdinal <= 2)).toBe(true);
		expect(
			bounded?.hits.some((hit) => hit.paragraph.includes(SECRET_CH5)),
		).toBe(false);

		canonStore(store).updateStoryCanonSettings(started.story.id, {
			allowFullBookSpoilers: true,
		});
		const unrestricted = searchStoryCanonParagraphs(
			store,
			started.story.id,
			"陈伯",
		);
		expect(unrestricted?.hits.some((hit) => hit.chapterOrdinal === 5)).toBe(
			true,
		);
	});

	it("selectWholeParagraphs 与原著窗口均保留完整自然段而不半句截断，并标注章节段落出处", () => {
		const { store } = openTempStore();
		const pkg = aliasCanonPackage();
		const imported = importCanonPackage(store, pkg);
		const longPara = pkg.chapters?.[0]?.paragraphs?.[0] ?? "";
		const selected = selectWholeParagraphs([longPara, "短段落。"], 200);
		// 即使首段超出软预算，也完整保留整段不截断
		expect(selected).toEqual([longPara]);

		const started = startCanonStory(store, {
			bookId: imported.book.id,
			identity: { kind: "custom", name: "旅人", persona: "借宿山门的旅人。" },
		});
		canonStore(store).updateStoryCanonSettings(started.story.id, {
			windowMode: "full_text",
		});
		const window = buildCanonWindow(
			store,
			started.story.id,
			started.openingNode.id,
			{ upcoming: 0 },
		);
		expect(window).not.toBeNull();
		expect(window?.text).toContain("原文（第 1 章 · 第 1–2 段）：");
		expect(window?.text).toContain(longPara);
		expect(window?.text).toContain("最后灯火在雨声里稳稳亮着。");
	});

	it("上下文槽位在玩家仅提及别名时自动召回原著规范档案，严守剧透边界且不重复输出", async () => {
		const { store } = openTempStore();
		const imported = importCanonPackage(store, aliasCanonPackage());
		const events = canonStore(store).listCanonEvents(imported.book.id);
		const ch2Event = events.find((event) => event.chapterOrdinal === 2);
		expect(ch2Event).toBeDefined();
		const started = startCanonStory(store, {
			bookId: imported.book.id,
			startEventId: ch2Event?.id,
			identity: { kind: "custom", name: "旅人", persona: "借宿山门的旅人。" },
			allowFullBookSpoilers: false,
		});
		const userNode = store.appendNode({
			storyId: started.story.id,
			parentId: started.openingNode.id,
			role: "user",
			raw: "我想先去古渡打听老门房和守门人夜里巡山的事。",
		});

		const settings = store.getStorySettings(started.story.id);
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: started.story.id,
			characterPrompt: null,
			persona: settings.persona,
			extensions: withCanonHostExtensions(emptyHostExtensions()),
		});
		try {
			const result = await assembleContext({
				template: createDefaultContextTemplate({
					structuredOutput: "text-tags",
				}),
				budgetTokens: 20_000,
				storyId: started.story.id,
				nodeId: userNode.id,
				providers: scope.providers,
				directorPush: null,
			});
			const joined = result.messages.map((m) => m.content).join("\n");
			// 仅提别名「古渡」也能召回「旧渡口」原著页面
			expect(joined).toContain("相关页面：");
			expect(joined).toContain("旧渡口：");
			expect(joined).toContain("旧渡口清晨多雾");
			// 提到别名「老门房」与规范名「守门人」，页面只渲染一次且不泄漏第 5 章秘密
			expect(joined).toContain("守门人：");
			expect(joined).toContain("守门人在雨夜放少年进山");
			expect(joined).not.toContain(SECRET_CH5);
			const keeperPageHeaders = joined.match(/^守门人：$/gm) ?? [];
			expect(keeperPageHeaders).toHaveLength(1);
		} finally {
			await scope.dispose();
		}
	});
});
