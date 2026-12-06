import { describe, expect, it } from "vitest";
import { explainLoreEntryMatch, simulateStoryLore } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("世界书/设定 0-LLM 测试触发模拟器", () => {
	it("explainLoreEntryMatch 返回命中的关键词、关联实体别名与精确分数", () => {
		const entry = {
			id: "e1",
			storyId: "s1",
			entityId: "ent1",
			name: "北境关隘",
			content: "北境风雪常年不断。",
			constant: false,
			keywords: ["北境", "关隘", "雪原"],
			source: "card:1",
			createdAt: "2026-12-06T00:00:00.000Z",
		};
		const detail = explainLoreEntryMatch(
			entry,
			"我们穿过北境，在雪原见到守夜人",
			["守夜人", "巡逻队"],
		);
		expect(detail.matchedKeywords).toEqual(["北境", "雪原"]);
		expect(detail.matchedAliases).toEqual(["守夜人"]);
		expect(detail.score).toBe(4);
	});

	it("simulateStoryLore 纯 0-LLM 干跑：区分常驻、关键词命中、实体别名命中、停用、正则排除、最近楼层与预算裁切", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "世界书试测" });
		const entity = store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "林雪",
			aliases: ["守夜人", "雪姐"],
			source: "import",
		});
		const [constantEntry, keywordEntry, aliasEntry, disabledEntry] =
			store.insertLoreEntries([
				{
					storyId: "s1",
					name: "旧宅常识",
					content: "旧宅位于山脚，每晚子时熄灯。",
					constant: true,
					keywords: [],
					source: "card:const",
				},
				{
					storyId: "s1",
					name: "门厅机关",
					content: "门厅的地砖下藏着通往酒窖的暗门，推开铜环即可开启。",
					constant: false,
					keywords: ["门厅", "暗门"],
					source: "card:door",
				},
				{
					storyId: "s1",
					entityId: entity.id,
					name: "林雪档案",
					content: "林雪随身带着煤油灯与旧钥匙。",
					constant: false,
					keywords: ["林雪"],
					source: "card:linxue",
				},
				{
					storyId: "s1",
					name: "已停用设定",
					content: "这条已停用。",
					constant: false,
					keywords: ["门厅"],
					source: "card:disabled",
				},
				{
					storyId: "s1",
					name: "排除测试条目",
					content: "包含 SKIP_ME 的内部条目。",
					constant: false,
					keywords: ["门厅"],
					source: "card:excluded",
				},
			]);
		if (
			constantEntry === undefined ||
			keywordEntry === undefined ||
			aliasEntry === undefined ||
			disabledEntry === undefined
		) {
			throw new Error("expected inserted lore entries");
		}
		store.savePlayerEdit({
			storyId: "s1",
			nodeId: null,
			kind: "lore",
			target: disabledEntry.id,
			value: null,
			disabled: true,
		});
		store.updateStorySettings("s1", {
			excludedLorePatterns: ["SKIP_ME"],
		});

		// 1. 仅输入测试句：命中常驻 + 门厅关键词 + 守夜人别名
		const sim1 = simulateStoryLore(store, "s1", {
			text: "我走到门厅，向守夜人借了火柴。",
		});
		expect(sim1.totalEntries).toBe(5);
		expect(sim1.disabledEntries).toBe(1);
		expect(sim1.excludedEntries).toBe(1);
		expect(sim1.activeEntries).toBe(3);
		expect(sim1.scannedRecentFloors).toBe(0);
		expect(sim1.hits.map((h) => h.id)).toEqual([
			constantEntry.id,
			aliasEntry.id,
			keywordEntry.id,
		]);
		expect(sim1.hits[0]).toMatchObject({
			matchKind: "constant",
			budgetDropped: false,
		});
		expect(sim1.hits[1]).toMatchObject({
			matchKind: "entity",
			matchedAliases: ["守夜人"],
		});
		expect(sim1.hits[2]).toMatchObject({
			matchKind: "keyword",
			matchedKeywords: ["门厅"],
		});
		expect(sim1.keptTokens).toBeGreaterThan(0);
		expect(sim1.droppedCount).toBe(0);

		// 2. 极小 token 预算触发预算裁切标记（动态条目优先被裁切）
		const simTight = simulateStoryLore(store, "s1", {
			text: "我走到门厅，向守夜人借了火柴。",
			tokenLimit: 30,
		});
		expect(simTight.droppedCount).toBeGreaterThan(0);
		expect(
			simTight.hits.some(
				(hit) => hit.budgetDropped && hit.reason.includes("预算"),
			),
		).toBe(true);

		// 3. 结合最近楼层正文
		store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "上一楼提到了门厅里的铜环。",
		});
		const simNoRecent = simulateStoryLore(store, "s1", {
			text: "继续往前走。",
			includeRecentFloors: false,
		});
		expect(simNoRecent.hits.some((h) => h.id === keywordEntry.id)).toBe(false);

		const simWithRecent = simulateStoryLore(store, "s1", {
			text: "继续往前走。",
			includeRecentFloors: true,
		});
		expect(simWithRecent.scannedRecentFloors).toBe(1);
		expect(simWithRecent.hits.some((h) => h.id === keywordEntry.id)).toBe(true);
	});
});
