import {
	StoryStore,
	saveStoryGreetings,
	writeStyleExemplars,
} from "@dramaticer/core";
import { decode as decodeText } from "png-chunk-text";
import extractChunks from "png-chunks-extract";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	buildDefaultCardPng,
	createStCardContentCodec,
	exportStoryCharacterCard,
	injectPngCharacterCardChunks,
	parseCharacterCardCharx,
	parseCharacterCardPng,
} from "../src/index.js";

function openStore(): StoryStore {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	return store;
}

function seedRichNativeStory(store: StoryStore): string {
	const story = store.createStory({
		id: "story-native-export",
		title: "雾港守灯人",
	});
	store.updateStorySettings(story.id, {
		cardName: "林晚",
		characterPrompt: "你扮演雾港灯塔的守灯人林晚，沉默克制但心怀旧约。",
	});

	const lead = store.upsertEntity({
		storyId: story.id,
		name: "林晚",
		kind: "character",
		aliases: ["守灯人", "阿晚"],
		source: "native",
	});
	const companion = store.upsertEntity({
		storyId: story.id,
		name: "沈渡",
		kind: "character",
		aliases: ["老船长"],
		source: "native",
	});

	store.upsertEntityProfile({
		entityId: lead.id,
		storyId: story.id,
		roleInStory: "protagonist",
		summary: "在雾港守灯七年的年轻女子",
		publicProfile: "总提着一盏防风黄铜灯，披深灰油布斗篷",
		deepProfile: "仍在等待七年前失联的哥哥归港",
		habits: ["检查煤油刻度", "记潮汐日志"],
	});
	store.upsertEntityProfile({
		entityId: companion.id,
		storyId: story.id,
		roleInStory: "supporting",
		summary: "退休驳船船长，熟知雾港暗礁",
		publicProfile: "说话粗声粗气，左腕戴旧铜指南针",
		deepProfile: "曾亲眼目睹七年前海难现场",
		habits: ["擦拭指南针"],
	});

	store.upsertWorldAxiom({
		storyId: story.id,
		title: "浓雾宵禁",
		content: "每逢朔夜大雾，港口钟声敲响三下后所有渔船不得出航。",
		sortOrder: 0,
		enabled: true,
	});
	store.upsertWorldAxiom({
		storyId: story.id,
		title: "已停用草案",
		content: "这条停用的世界公理不应导出。",
		sortOrder: 1,
		enabled: false,
	});

	const insertedLore = store.insertLoreEntries([
		{
			storyId: story.id,
			entityId: null,
			name: "黄铜信号灯",
			content: "三短一长表示港口内礁暗流改道。",
			constant: false,
			keywords: ["信号灯", "暗流"],
			source: "native:lore:1",
		},
		{
			storyId: story.id,
			entityId: null,
			name: "废弃密道",
			content: "已被封死的旧码头水道。",
			constant: false,
			keywords: ["密道"],
			source: "native:lore:2",
		},
	]);
	const disabledLore = insertedLore.find((entry) => entry.name === "废弃密道");
	if (disabledLore !== undefined) {
		store.savePlayerEdit({
			storyId: story.id,
			nodeId: null,
			kind: "lore",
			target: disabledLore.id,
			value: null,
			disabled: true,
			source: "player",
			note: "测试停用条目",
		});
	}

	store.replaceStoryRules({
		storyId: story.id,
		rules: [
			{
				id: "rule-1",
				label: "雾海引航检定",
				target: "航海直觉",
				difficulty: 12,
				resource: null,
			},
		],
	});
	writeStyleExemplars(store, story.id, [
		"「潮水退了三分，灯油还够撑过黎明。」她低头拨了拨灯芯。",
	]);
	saveStoryGreetings(store, story.id, [
		"石阶尽头的雾气被黄铜灯撕开一道暖黄缺口，林晚抬眼看向来人。",
		"码头钟楼敲响第三声，灯塔铁门吱呀一声从内推开。",
	]);

	return story.id;
}

describe("ST 角色卡双向导出（.png / .charx）与往返无损解析", () => {
	it("无封面故事导出 .png 使用内置有效 PNG 并双写 chara (CCv2) 与 ccv3 (CCv3)，可经现有导入器无损往返", () => {
		const store = openStore();
		const storyId = seedRichNativeStory(store);
		const codec = createStCardContentCodec();
		expect(typeof codec.exportCard).toBe("function");

		const exported = codec.exportCard?.(store, storyId, { format: "png" });
		expect(exported).toBeDefined();
		if (exported === undefined) return;
		expect(exported.format).toBe("png");
		expect(exported.mediaType).toBe("image/png");
		expect(exported.fileName).toBe("林晚.png");

		// 校验 PNG 同时包含合法 chara (CCv2) 与 ccv3 (CCv3) 两个 tEXt 块
		const chunks = extractChunks(exported.bytes);
		const textChunks = new Map<string, string>();
		for (const chunk of chunks) {
			if (chunk.name !== "tEXt") continue;
			const decoded = decodeText(chunk);
			textChunks.set(decoded.keyword, decoded.text);
		}
		expect(textChunks.has("chara")).toBe(true);
		expect(textChunks.has("ccv3")).toBe(true);

		const v2Payload = JSON.parse(
			Buffer.from(textChunks.get("chara") ?? "", "base64").toString("utf8"),
		) as { spec: string; spec_version: string; data: { name: string } };
		const v3Payload = JSON.parse(
			Buffer.from(textChunks.get("ccv3") ?? "", "base64").toString("utf8"),
		) as { spec: string; spec_version: string; data: { name: string } };
		expect(v2Payload.spec).toBe("chara_card_v2");
		expect(v2Payload.spec_version).toBe("2.0");
		expect(v2Payload.data.name).toBe("林晚");
		expect(v3Payload.spec).toBe("chara_card_v3");
		expect(v3Payload.spec_version).toBe("3.0");
		expect(v3Payload.data.name).toBe("林晚");

		// 直接经已有 PNG 解析器解析
		const parsedCard = parseCharacterCardPng(exported.bytes);
		expect(parsedCard.name).toBe("林晚");
		expect(parsedCard.description).toContain("守灯人林晚");
		expect(parsedCard.personality).toContain("检查煤油刻度");
		expect(parsedCard.scenario).toContain("浓雾宵禁");
		expect(parsedCard.scenario).not.toContain("已停用草案");
		expect(parsedCard.systemPrompt).toContain("雾海引航检定");
		expect(parsedCard.systemPrompt).toContain("航海直觉");
		expect(parsedCard.messageExample).toContain("潮水退了三分");
		expect(parsedCard.firstMessage).toContain("黄铜灯撕开一道暖黄缺口");
		expect(parsedCard.alternateGreetings).toEqual([
			"码头钟楼敲响第三声，灯塔铁门吱呀一声从内推开。",
		]);
		expect(parsedCard.characterBook).not.toBeNull();

		// 完整往返导入到新故事，验证条目与停用状态保留
		const store2 = openStore();
		const targetStory = store2.createStory({
			id: "story-reimport-png",
			title: "回导测试",
		});
		const handle = codec.parseCard({ format: "png", data: exported.bytes });
		expect(handle.name).toBe("林晚");
		expect(handle.greetings).toHaveLength(2);
		expect(handle.hasEmbeddedWorld).toBe(true);

		const previews = codec.listEmbeddedWorldEntries(handle);
		expect(previews.some((e) => e.name === "浓雾宵禁" && e.constant)).toBe(
			true,
		);
		expect(previews.some((e) => e.name === "已停用草案")).toBe(false);
		expect(previews.some((e) => e.name === "沈渡")).toBe(true);
		expect(previews.some((e) => e.name === "黄铜信号灯" && !e.disabled)).toBe(
			true,
		);
		expect(previews.some((e) => e.name === "废弃密道" && e.disabled)).toBe(
			true,
		);

		const imported = codec.importContent(store2, targetStory.id, {
			card: handle,
		});
		expect(imported.cardName).toBe("林晚");
		expect(imported.lore.inserted).toBeGreaterThanOrEqual(4);
		expect(imported.dependencies.satisfied).toBe(true);
	});

	it("已有带旧 chara 块的封面 PNG 注入时会先剥离旧块，避免重复 tEXt 冲突", () => {
		const stalePng = injectPngCharacterCardChunks(
			buildDefaultCardPng(),
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: { name: "旧卡名" },
			}),
			JSON.stringify({
				spec: "chara_card_v3",
				spec_version: "3.0",
				data: { name: "旧卡名" },
			}),
		);
		const store = openStore();
		const storyId = seedRichNativeStory(store);
		const exported = exportStoryCharacterCard(store, storyId, {
			format: "png",
			cover: { mediaType: "image/png", bytes: stalePng },
		});
		const chunks = extractChunks(exported.bytes);
		const charaCount = chunks.filter(
			(c) => c.name === "tEXt" && decodeText(c).keyword === "chara",
		).length;
		const ccv3Count = chunks.filter(
			(c) => c.name === "tEXt" && decodeText(c).keyword === "ccv3",
		).length;
		expect(charaCount).toBe(1);
		expect(ccv3Count).toBe(1);
		expect(parseCharacterCardPng(exported.bytes).name).toBe("林晚");
	});

	it("导出 .charx 打包 card.json、封面与中文名人物立绘，经 parseCharacterCardCharx 与导入器无损往返", () => {
		const store = openStore();
		const storyId = seedRichNativeStory(store);
		const coverBytes = buildDefaultCardPng();
		const portraitA = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb, 0xcc, 0xdd,
		]);
		const portraitB = new Uint8Array([
			0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
		]);

		const codec = createStCardContentCodec();
		const exported = codec.exportCard?.(store, storyId, {
			format: "charx",
			cover: { mediaType: "image/png", bytes: coverBytes },
			portraits: [
				{ name: "沈渡", mediaType: "image/png", bytes: portraitA },
				{ name: "码头夜景", mediaType: "image/jpeg", bytes: portraitB },
			],
		});
		expect(exported).toBeDefined();
		if (exported === undefined) return;
		expect(exported.format).toBe("charx");
		expect(exported.mediaType).toBe("application/zip");
		expect(exported.fileName).toBe("林晚.charx");

		const parsedCharx = parseCharacterCardCharx(exported.bytes);
		expect(parsedCharx.card.spec).toBe("chara_card_v3");
		expect(parsedCharx.card.name).toBe("林晚");
		expect(parsedCharx.card.firstMessage).toContain("黄铜灯撕开一道暖黄缺口");
		expect(parsedCharx.cover).not.toBeNull();
		expect(parsedCharx.cover?.bytes).toEqual(coverBytes);

		const portraitAssetA = parsedCharx.assets.find((a) => a.name === "沈渡");
		const portraitAssetB = parsedCharx.assets.find(
			(a) => a.name === "码头夜景",
		);
		expect(portraitAssetA?.bytes).toEqual(portraitA);
		expect(portraitAssetB?.bytes).toEqual(portraitB);
		expect(portraitAssetB?.mediaType).toBe("image/jpeg");

		// 通过统一 CardContentCodec.parseCard("charx") + importContent 往返校验
		const handle = codec.parseCard({ format: "charx", data: exported.bytes });
		expect(handle.name).toBe("林晚");
		expect(handle.coverMedia?.bytes).toEqual(coverBytes);
		expect(handle.embeddedAssets?.length).toBeGreaterThanOrEqual(3);

		const store2 = openStore();
		const targetStory = store2.createStory({
			id: "story-reimport-charx",
			title: "CharX 回导",
		});
		const imported = codec.importContent(store2, targetStory.id, {
			card: handle,
		});
		expect(imported.cardName).toBe("林晚");
		expect(imported.lore.inserted).toBeGreaterThanOrEqual(4);
	});
});
