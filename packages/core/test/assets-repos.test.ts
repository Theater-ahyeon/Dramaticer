import { describe, expect, it } from "vitest";
import type { GlobalLorebookEntry } from "../src/domain/assets.js";
import { openTempStore } from "./temp-store.js";

function entry(id = "entry-1"): GlobalLorebookEntry {
	return {
		id,
		name: "条目",
		enabled: true,
		keywords: ["钥匙"],
		secondaryKeywords: [],
		keywordLogic: "any",
		content: "内容",
		position: "before",
		depth: null,
		role: "system",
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
		groupWeight: 0,
		priority: 0,
		characterFilter: [],
		vectorized: false,
		ext: {},
	};
}

describe("资产仓储", () => {
	it("角色卡通过 StoryStore 完成 CRUD 并校验载荷与格式", () => {
		const { store } = openTempStore();
		const card = store.createCharacterCard({
			id: "card-1",
			name: "角色",
			payloadJson: "{}",
			tags: ["奇幻"],
			format: "ext-card-v3",
		});
		expect(store.getCharacterCard("card-1")).toMatchObject({
			name: "角色",
			tags: ["奇幻"],
			favorite: false,
		});
		expect(
			store.updateCharacterCard("card-1", { name: "新角色", favorite: true })
				.favorite,
		).toBe(true);
		expect(store.listCharacterCards()).toHaveLength(1);
		expect(() =>
			store.createCharacterCard({ name: "坏", payloadJson: "[]" }),
		).toThrow();
		expect(() =>
			store.updateCharacterCard("card-1", { format: "bad" as never }),
		).toThrow();
		expect(store.deleteCharacterCard("card-1")).toBe(true);
		expect(store.getCharacterCard("card-1")).toBeNull();
	});

	it("设定书条目校验、故事绑定与删除级联", () => {
		const { store } = openTempStore();
		const story = store.createStory({ title: "故事" });
		const book = store.createGlobalLorebook({
			id: "book-1",
			name: "设定",
			entries: [entry()],
			ext: { source: "test" },
		});
		expect(store.getGlobalLorebook(book.id)?.entries[0]?.keywords).toEqual([
			"钥匙",
		]);
		store.setStoryLorebookLink({
			storyId: story.id,
			lorebookId: book.id,
			enabled: true,
			priority: -2,
			updatedAt: "now",
		});
		store.setStoryLorebookLink({
			storyId: story.id,
			lorebookId: book.id,
			enabled: false,
			priority: 3,
			updatedAt: "later",
		});
		expect(store.listStoryLorebookLinks(story.id)[0]).toMatchObject({
			enabled: false,
			priority: 3,
		});
		expect(() =>
			store.updateGlobalLorebook(book.id, {
				entries: [{ ...entry(), probability: 101 }],
			}),
		).toThrow();
		expect(store.deleteGlobalLorebook(book.id)).toBe(true);
		expect(store.listStoryLorebookLinks(story.id)).toEqual([]);
	});

	it("正则脚本 CRUD 与范围校验", () => {
		const { store } = openTempStore();
		const script = store.createGlobalRegexScript({
			id: "regex-1",
			name: "清理",
			findRegex: "\\s+",
			replaceString: " ",
			trimStrings: [" "],
			placement: ["display"],
			minDepth: 1,
		});
		expect(
			store.updateGlobalRegexScript(script.id, {
				maxDepth: 4,
				promptOnly: true,
			}),
		).toMatchObject({ minDepth: 1, maxDepth: 4, promptOnly: true });
		expect(store.listGlobalRegexScripts()).toHaveLength(1);
		expect(() =>
			store.updateGlobalRegexScript(script.id, { maxDepth: 0 }),
		).toThrow();
		expect(() =>
			store.createGlobalRegexScript({
				name: "坏",
				findRegex: "[",
				replaceString: "",
			}),
		).toThrow();
		expect(store.deleteGlobalRegexScript(script.id)).toBe(true);
	});

	it("人设新字段与故事角色卡读写、按卡列表", () => {
		const { store } = openTempStore();
		const persona = store.createPersona({
			name: "玩家",
			description: "描述",
			avatarMediaId: "media",
			injectPosition: "after",
			injectDepth: 2,
			injectRole: "user",
			defaultCardId: "card",
		});
		expect(store.updatePersona(persona.id, { injectDepth: 3 })).toMatchObject({
			avatarMediaId: "media",
			injectDepth: 3,
			defaultCardId: "card",
		});
		expect(
			store.updatePersona(persona.id, { injectDepth: null }).injectDepth,
		).toBeNull();
		expect(() =>
			store.updatePersona(persona.id, { injectDepth: -1 }),
		).toThrow();
		const first = store.createStory({ title: "第一", cardId: "card" });
		store.createStory({ title: "第二" });
		expect(store.getStoryCardId(first.id)).toBe("card");
		expect(store.listStoriesByCard("card").map((story) => story.id)).toEqual([
			first.id,
		]);
		store.updateStoryCardId(first.id, null);
		expect(store.getStory(first.id)?.cardId).toBeUndefined();
	});
});
