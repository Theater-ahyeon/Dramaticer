import { describe, expect, it } from "vitest";
import type { LoreLibraryEntry } from "../src/domain/assets.js";
import { openTempStore } from "./temp-store.js";

function entry(id = "entry-1"): LoreLibraryEntry {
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
	it("角色档案通过 StoryStore 完成 CRUD 并校验载荷、源媒体与扩展字段", () => {
		const { store } = openTempStore();
		const sourceBlob = store.putMediaBlob({
			content: new Uint8Array([1, 2, 3, 4]),
			mimeType: "application/octet-stream",
			kind: "source_archive",
			filename: "origin.png",
		});
		const profile = store.createCharacterProfile({
			id: "profile-1",
			name: "角色",
			sourceBlobId: sourceBlob.id,
			payloadJson: "{}",
			ext: { vendor: "compat-v3" },
			tags: ["奇幻"],
			format: "ext-card-v3",
		});
		expect(store.getCharacterProfile("profile-1")).toMatchObject({
			name: "角色",
			sourceBlobId: sourceBlob.id,
			ext: { vendor: "compat-v3" },
			tags: ["奇幻"],
			favorite: false,
		});
		expect(
			store.updateCharacterProfile("profile-1", {
				name: "新角色",
				favorite: true,
				ext: { vendor: "compat-v3", revised: true },
			}),
		).toMatchObject({
			name: "新角色",
			favorite: true,
			ext: { vendor: "compat-v3", revised: true },
		});
		expect(store.listCharacterProfiles()).toHaveLength(1);
		expect(() =>
			store.createCharacterProfile({ name: "坏", payloadJson: "[]" }),
		).toThrow();
		expect(() =>
			store.updateCharacterProfile("profile-1", { format: "bad" as never }),
		).toThrow();
		expect(store.deleteCharacterProfile("profile-1")).toBe(true);
		expect(store.getCharacterProfile("profile-1")).toBeNull();
	});

	it("设定库条目校验与故事绑定", () => {
		const { store } = openTempStore();
		const story = store.createStory({ title: "故事" });
		const library = store.createLoreLibrary({
			id: "lib-1",
			name: "设定",
			entries: [entry()],
			ext: { source: "test" },
		});
		expect(store.getLoreLibrary(library.id)?.entries[0]?.keywords).toEqual([
			"钥匙",
		]);
		store.setLoreLibraryLink({
			storyId: story.id,
			libraryId: library.id,
			enabled: true,
			priority: -2,
			updatedAt: "now",
		});
		store.setLoreLibraryLink({
			storyId: story.id,
			libraryId: library.id,
			enabled: false,
			priority: 3,
			updatedAt: "later",
		});
		expect(store.listLoreLibraryLinks(story.id)[0]).toMatchObject({
			enabled: false,
			priority: 3,
		});
		expect(() =>
			store.updateLoreLibrary(library.id, {
				entries: [{ ...entry(), probability: 101 }],
			}),
		).toThrow();
		expect(store.deleteLoreLibrary(library.id)).toBe(true);
		expect(store.getLoreLibrary(library.id)).toBeNull();
		expect(store.removeLoreLibraryLink(story.id, library.id)).toBe(true);
		expect(store.listLoreLibraryLinks(story.id)).toEqual([]);
	});

	it("资产软删除幂等且绑定可以复活", () => {
		const { store } = openTempStore();
		const story = store.createStory({ title: "软删除" });
		const profile = store.createCharacterProfile({
			id: "profile-deleted",
			name: "角色",
			payloadJson: "{}",
		});
		const library = store.createLoreLibrary({
			id: "lib-deleted",
			name: "设定",
		});
		const transform = store.createTextTransform({
			id: "transform-deleted",
			name: "文本变换",
			findRegex: "a",
			replaceString: "b",
		});
		store.setLoreLibraryLink({
			storyId: story.id,
			libraryId: library.id,
			enabled: true,
			priority: 0,
			updatedAt: "now",
		});

		expect(store.deleteCharacterProfile(profile.id)).toBe(true);
		expect(store.deleteCharacterProfile(profile.id)).toBe(false);
		expect(store.deleteLoreLibrary(library.id)).toBe(true);
		expect(store.deleteLoreLibrary(library.id)).toBe(false);
		expect(store.deleteTextTransform(transform.id)).toBe(true);
		expect(store.deleteTextTransform(transform.id)).toBe(false);
		expect(store.listCharacterProfiles()).toEqual([]);
		expect(store.listLoreLibraries()).toEqual([]);
		expect(store.listTextTransforms()).toEqual([]);
		expect(store.getCharacterProfile(profile.id)).toBeNull();
		expect(store.getLoreLibrary(library.id)).toBeNull();
		expect(store.getTextTransform(transform.id)).toBeNull();
		expect(() =>
			store.updateCharacterProfile(profile.id, { name: "改写" }),
		).toThrow();
		expect(() =>
			store.updateLoreLibrary(library.id, { name: "改写" }),
		).toThrow();
		expect(() =>
			store.updateTextTransform(transform.id, { name: "改写" }),
		).toThrow();

		expect(store.removeLoreLibraryLink(story.id, library.id)).toBe(true);
		expect(store.removeLoreLibraryLink(story.id, library.id)).toBe(false);
		expect(store.listLoreLibraryLinks(story.id)).toEqual([]);
		const activeLibrary = store.createLoreLibrary({
			id: "lib-active",
			name: "可用设定",
		});
		store.setLoreLibraryLink({
			storyId: story.id,
			libraryId: activeLibrary.id,
			enabled: true,
			priority: 0,
			updatedAt: "now",
		});
		expect(store.removeLoreLibraryLink(story.id, activeLibrary.id)).toBe(true);
		store.setLoreLibraryLink({
			storyId: story.id,
			libraryId: activeLibrary.id,
			enabled: false,
			priority: 4,
			updatedAt: "revived",
		});
		expect(store.listLoreLibraryLinks(story.id)).toEqual([
			expect.objectContaining({
				libraryId: activeLibrary.id,
				enabled: false,
				priority: 4,
			}),
		]);
	});

	it("文本变换 CRUD、扩展字段与范围校验", () => {
		const { store } = openTempStore();
		const transform = store.createTextTransform({
			id: "transform-1",
			name: "清理",
			findRegex: "\\s+",
			replaceString: " ",
			trimStrings: [" "],
			placement: ["display"],
			minDepth: 1,
			ext: { origin: "native" },
		});
		expect(
			store.updateTextTransform(transform.id, {
				maxDepth: 4,
				promptOnly: true,
				ext: { origin: "native", version: 2 },
			}),
		).toMatchObject({
			minDepth: 1,
			maxDepth: 4,
			promptOnly: true,
			ext: { origin: "native", version: 2 },
		});
		expect(store.listTextTransforms()).toHaveLength(1);
		expect(() =>
			store.updateTextTransform(transform.id, { maxDepth: 0 }),
		).toThrow();
		expect(() =>
			store.createTextTransform({
				name: "坏",
				findRegex: "[",
				replaceString: "",
			}),
		).toThrow();
		expect(store.deleteTextTransform(transform.id)).toBe(true);
	});

	it("故事演职员绑定支持实体关联、软删复活，并强制同故事实体触发器", () => {
		const { store } = openTempStore();
		const storyA = store.createStory({ title: "故事 A" });
		const storyB = store.createStory({ title: "故事 B" });
		const profile = store.createCharacterProfile({
			id: "cast-profile-1",
			name: "林岚",
			payloadJson: "{}",
		});
		const entityA = store.upsertEntity({
			storyId: storyA.id,
			kind: "character",
			name: "林岚",
			description: "旅伴",
			source: "player",
		});
		const entityB = store.upsertEntity({
			storyId: storyB.id,
			kind: "character",
			name: "外客",
			description: "别的故事",
			source: "player",
		});

		const member = store.upsertStoryCastMember({
			storyId: storyA.id,
			profileId: profile.id,
			entityId: entityA.id,
			talkativeness: 0.75,
			muted: false,
			sortOrder: 2,
			triggerKeywords: ["林岚", "队长"],
		});
		expect(member).toMatchObject({
			storyId: storyA.id,
			profileId: profile.id,
			entityId: entityA.id,
			talkativeness: 0.75,
			muted: false,
			sortOrder: 2,
			triggerKeywords: ["林岚", "队长"],
		});
		expect(store.listStoryCastMembers(storyA.id)).toEqual([member]);

		// 跨故事绑定实体必须被触发器拦截
		expect(() =>
			store.upsertStoryCastMember({
				storyId: storyA.id,
				profileId: profile.id,
				entityId: entityB.id,
			}),
		).toThrow(/同一个故事|其他故事实体/);

		// 软删除并复活
		expect(store.removeStoryCastMember(storyA.id, profile.id)).toBe(true);
		expect(store.removeStoryCastMember(storyA.id, profile.id)).toBe(false);
		expect(store.listStoryCastMembers(storyA.id)).toEqual([]);
		const revived = store.upsertStoryCastMember({
			storyId: storyA.id,
			profileId: profile.id,
			entityId: null,
			muted: true,
		});
		expect(revived).toMatchObject({ entityId: null, muted: true });
	});

	it("state_diffs 持久化出处锚点支持读写与边界校验", () => {
		const { store } = openTempStore();
		const story = store.createStory({ title: "锚点故事" });
		const node = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "她推开木门，拿起桌上的铜钥匙。",
		});
		const anchored = store.appendStateDiff({
			storyId: story.id,
			nodeId: node.id,
			path: ["character", "她", "item"],
			op: "set",
			value: "铜钥匙",
			source: "settler",
			anchor: { start: 6, end: 14 },
		});
		expect(anchored.anchor).toEqual({ start: 6, end: 14 });
		const unanchored = store.appendStateDiff({
			storyId: story.id,
			nodeId: node.id,
			path: ["scene", "door"],
			op: "set",
			value: "open",
			source: "settler",
			anchor: null,
		});
		expect(unanchored.anchor).toBeUndefined();
		const loaded = store.getStateDiffs(node.id);
		expect(loaded[0]?.anchor).toEqual({ start: 6, end: 14 });
		expect(loaded[1]?.anchor).toBeUndefined();
		expect(() =>
			store.appendStateDiff({
				storyId: story.id,
				nodeId: node.id,
				path: ["scene", "bad"],
				op: "set",
				value: 1,
				source: "settler",
				anchor: { start: 10, end: 5 },
			}),
		).toThrow(/start\/end/);
	});

	it("人设新字段与故事角色绑定读写、按卡列表", () => {
		const { store } = openTempStore();
		const persona = store.createPersona({
			name: "玩家",
			description: "描述",
			avatarMediaId: "media",
			injectPosition: "after",
			injectDepth: 2,
			injectRole: "user",
			defaultCardId: "profile-1",
		});
		expect(store.updatePersona(persona.id, { injectDepth: 3 })).toMatchObject({
			avatarMediaId: "media",
			injectDepth: 3,
			defaultCardId: "profile-1",
		});
		expect(
			store.updatePersona(persona.id, { injectDepth: null }).injectDepth,
		).toBeNull();
		expect(() =>
			store.updatePersona(persona.id, { injectDepth: -1 }),
		).toThrow();
		const first = store.createStory({ title: "第一", cardId: "profile-1" });
		store.createStory({ title: "第二" });
		expect(store.getStoryCardId(first.id)).toBe("profile-1");
		expect(
			store.listStoriesByCard("profile-1").map((story) => story.id),
		).toEqual([first.id]);
		store.updateStoryCardId(first.id, null);
		expect(store.getStory(first.id)?.cardId).toBeUndefined();
	});
});
