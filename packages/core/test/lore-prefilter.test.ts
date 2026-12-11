import { describe, expect, it } from "vitest";
import {
	LATEST_SCHEMA_VERSION,
	type StoryStore,
	createLoreSlotProvider,
	rankLoreEntriesByBm25,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function append(
	store: StoryStore,
	id: string,
	parentId: string | null,
	role: "system" | "user" | "assistant",
	raw: string,
): void {
	store.appendNode({ id, storyId: "s1", parentId, role, raw });
}

function seedLore(store: StoryStore): void {
	store.insertLoreEntries([
		{
			id: "constant",
			storyId: "s1",
			name: "世界规则",
			content: "常驻规则。",
			constant: true,
			source: "test:constant",
		},
		{
			id: "harbor",
			storyId: "s1",
			name: "海港",
			content: "海港终年下雨。",
			keywords: ["码头", "渔夫"],
			source: "test:harbor",
		},
		{
			id: "shanmen",
			storyId: "s1",
			name: "山门",
			content: "山门由山神看守。",
			keywords: ["山门"],
			source: "test:shanmen",
		},
	]);
}

function seedTurn(store: StoryStore): void {
	store.createStory({ id: "s1", title: "测试故事" });
	append(store, "a1", null, "assistant", "开场");
	append(store, "u1", "a1", "user", "我想去码头找老渔夫，也想看看山门");
	append(store, "a2", "u1", "assistant", "你走到码头。");
}

describe("世界书 BM25 预筛排序", () => {
	it("按二字窗口给命中的非恒常条目打分，分数相同时保持输入顺序", () => {
		const { store } = openTempStore();
		seedTurn(store);
		seedLore(store);
		const entries = store
			.listLoreEntries("s1")
			.filter((entry) => !entry.constant);
		const ranked = rankLoreEntriesByBm25(
			entries,
			"我想去码头找老渔夫，也想看看山门",
			20,
		);
		expect(ranked.map((match) => match.entry.id)).toEqual([
			"harbor",
			"shanmen",
		]);
		expect(ranked[0]?.score ?? 0).toBeGreaterThan(ranked[1]?.score ?? 0);
	});

	it("查询没有可用二字窗口时返回空数组", () => {
		const { store } = openTempStore();
		seedTurn(store);
		seedLore(store);
		const entries = store
			.listLoreEntries("s1")
			.filter((entry) => !entry.constant);
		expect(rankLoreEntriesByBm25(entries, "啊", 20)).toEqual([]);
	});
});

describe("世界书槽位读取预筛结果", () => {
	it("有预筛记录时只注入常驻条目与预筛选中的条目", async () => {
		const { store } = openTempStore();
		seedTurn(store);
		seedLore(store);
		store.saveLorePrefilter({
			nodeId: "a1",
			storyId: "s1",
			entryIds: ["harbor"],
		});
		const provider = createLoreSlotProvider(store);
		const content = await provider.provide({
			slot: "lore",
			storyId: "s1",
			nodeId: "u1",
			switches: {},
			state: undefined,
		});
		expect(content?.source).toBe("lore:常驻 1 条、检索 1 条");
		expect(content?.messages[0]?.content).toContain("世界规则：常驻规则。");
		expect(content?.messages[0]?.content).toContain("海港：海港终年下雨。");
		expect(content?.messages[0]?.content).not.toContain("山门由山神看守。");
	});

	it("没有预筛记录时退回关键词与实体命中", async () => {
		const { store } = openTempStore();
		seedTurn(store);
		seedLore(store);
		const provider = createLoreSlotProvider(store);
		const content = await provider.provide({
			slot: "lore",
			storyId: "s1",
			nodeId: "u1",
			switches: {},
			state: undefined,
		});
		expect(content?.messages[0]?.content).toContain("山门由山神看守。");
		expect(content?.messages[0]?.content).toContain("海港终年下雨。");
	});

	it("只读取参照楼层路径上的预筛记录，其他分支不参与", async () => {
		const { store } = openTempStore();
		seedTurn(store);
		seedLore(store);
		append(store, "a2b", "u1", "assistant", "另一条分支。");
		append(store, "u2", "a2", "user", "我继续留在码头。");
		append(store, "u1b", "a2b", "user", "我走向山门。");
		store.saveLorePrefilter({
			nodeId: "a2",
			storyId: "s1",
			entryIds: ["harbor"],
		});
		store.saveLorePrefilter({
			nodeId: "a2b",
			storyId: "s1",
			entryIds: ["shanmen"],
		});
		store.setHead("s1", "a2b");
		const provider = createLoreSlotProvider(store);

		const main = await provider.provide({
			slot: "lore",
			storyId: "s1",
			nodeId: "u2",
			switches: {},
			state: undefined,
		});
		expect(main?.messages[0]?.content).toContain("海港终年下雨。");
		expect(main?.messages[0]?.content).not.toContain("山门由山神看守。");

		const branch = await provider.provide({
			slot: "lore",
			storyId: "s1",
			nodeId: "u1b",
			switches: {},
			state: undefined,
		});
		expect(branch?.messages[0]?.content).toContain("山门由山神看守。");
		expect(branch?.messages[0]?.content).not.toContain("海港终年下雨。");
	});
});

describe("世界书预筛存储与任务注册", () => {
	it("迁移到 v37，重复写入覆盖同一行，跨故事写入被拒绝", () => {
		const { store } = openTempStore();
		seedTurn(store);
		store.createStory({ id: "s2", title: "另一个故事" });
		expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
		store.saveLorePrefilter({
			nodeId: "a2",
			storyId: "s1",
			entryIds: ["harbor"],
		});
		store.saveLorePrefilter({
			nodeId: "a2",
			storyId: "s1",
			entryIds: ["harbor", "shanmen"],
		});
		expect(store.getLorePrefilter("a2")?.entryIds).toEqual([
			"harbor",
			"shanmen",
		]);
		expect(() =>
			store.saveLorePrefilter({
				nodeId: "a2",
				storyId: "s2",
				entryIds: [],
			}),
		).toThrow("与楼层所属故事不一致");
		expect(() =>
			store.saveLorePrefilter({
				nodeId: "a2",
				storyId: "s1",
				entryIds: ["harbor", "harbor"],
			}),
		).toThrow("重复");
	});
});
