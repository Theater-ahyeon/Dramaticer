import { describe, expect, it } from "vitest";
import { buildSafeGlobalFtsPlan, globalSearch } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("跨故事全局全文检索（globalSearch）", () => {
	it("复用双 FTS5（trigram + 中文二字词）并聚合故事正文 / 记忆百科 / 世界设定，自动排除已归档故事", () => {
		const { store } = openTempStore();

		store.createStory({ id: "s-fog", title: "雾港旧案" });
		const f1 = store.appendNode({
			storyId: "s-fog",
			parentId: null,
			role: "assistant",
			raw: "深夜潮雾漫过码头，林雪提着铜灯走下石阶。",
		});
		const f2 = store.appendNode({
			storyId: "s-fog",
			parentId: f1.id,
			role: "user",
			raw: "我喊住林雪，把旧怀表递到她手里。",
		});
		const f3 = store.appendNode({
			storyId: "s-fog",
			parentId: f2.id,
			role: "assistant",
			raw: "<thinking>检查线索</thinking>林雪指着远处的雾港灯塔说道：子夜敲钟前不能出海。",
		});
		const linxue = store.upsertEntity({
			storyId: "s-fog",
			kind: "character",
			name: "林雪",
			description: "雾港灯塔的守夜人",
			source: "card",
			aliases: ["守夜人"],
		});
		store.upsertEntityProfile({
			entityId: linxue.id,
			storyId: "s-fog",
			roleInStory: "main",
			summary: "常年驻守雾港灯塔的冷静女性",
			publicProfile: "熟悉潮汐规律与灯塔信号",
		});
		const axiom = store.upsertWorldAxiom({
			storyId: "s-fog",
			title: "雾港子夜潮规",
			content: "每日子夜雾港灯塔熄灯三分钟，所有船只必须靠泊。",
			sortOrder: 1,
			enabled: true,
		});
		store.insertLoreEntries([
			{
				storyId: "s-fog",
				entityId: linxue.id,
				name: "雾港灯塔结构",
				content: "雾港灯塔建于礁石之巅，内藏旧钟楼。",
				constant: false,
				keywords: ["灯塔", "钟楼"],
				source: "lore:lighthouse",
			},
		]);

		store.createStory({ id: "s-inn", title: "青霜客栈" });
		const inn1 = store.appendNode({
			storyId: "s-inn",
			parentId: null,
			role: "assistant",
			raw: "青霜客栈门前风雪交加，沈砚将佩剑搁在柜台上，提及江南旧案与灯塔暗号。",
		});

		// 已归档故事（正文、实体、公理、设定都必须被排除）
		store.createStory({ id: "s-arch", title: "已归档雾港" });
		store.appendNode({
			storyId: "s-arch",
			parentId: null,
			role: "assistant",
			raw: "归档故事里的林雪与雾港灯塔不应出现在结果里。",
		});
		store.upsertEntity({
			storyId: "s-arch",
			kind: "character",
			name: "林雪（归档）",
			description: "归档人物",
			source: "card",
		});
		store.upsertWorldAxiom({
			storyId: "s-arch",
			title: "归档灯塔公理",
			content: "雾港灯塔归档规则。",
			sortOrder: 1,
			enabled: true,
		});
		store.insertLoreEntries([
			{
				storyId: "s-arch",
				entityId: null,
				name: "归档灯塔设定",
				content: "雾港灯塔归档条目。",
				constant: false,
				keywords: ["灯塔"],
				source: "lore:arch",
			},
		]);
		store.archiveStory("s-arch");

		// 1. 2 字中文名走 chunks_fts_bigram 精确命中正文与百科，排除归档故事
		const twoChar = globalSearch(store, "林雪");
		expect(twoChar.query).toBe("林雪");
		expect(twoChar.total).toBeGreaterThanOrEqual(4);
		expect(twoChar.groups.map((g) => g.label)).toEqual([
			"故事正文",
			"记忆百科",
		]);
		const allStoryIds = twoChar.groups.flatMap((g) =>
			g.hits.map((h) => h.storyId),
		);
		expect(allStoryIds).not.toContain("s-arch");

		const proseGroup = twoChar.groups.find((g) => g.key === "prose");
		expect(proseGroup?.hits).toHaveLength(3);
		const floorByNode = new Map(
			(proseGroup?.hits ?? []).map((h) => [h.nodeId, h.floorNo]),
		);
		expect(floorByNode.get(f1.id)).toBe(1);
		expect(floorByNode.get(f2.id)).toBe(2);
		expect(floorByNode.get(f3.id)).toBe(3);
		// 非正文 thinking 块已被剥离
		const f3Hit = proseGroup?.hits.find((h) => h.nodeId === f3.id);
		expect(f3Hit?.snippet).not.toContain("检查线索");
		expect(f3Hit?.snippet).toContain("林雪");

		const memGroup = twoChar.groups.find((g) => g.key === "memory");
		expect(memGroup?.hits[0]).toMatchObject({
			kind: "entity",
			storyId: "s-fog",
			storyTitle: "雾港旧案",
			entityId: linxue.id,
			nodeId: null,
			floorNo: null,
		});

		// 2. 跨两部活跃故事同时命中「故事正文 / 记忆百科 / 世界设定」三组
		const multi = globalSearch(store, "灯塔");
		expect(multi.groups.map((g) => g.label)).toEqual([
			"故事正文",
			"记忆百科",
			"世界设定",
		]);
		const multiProseStories = new Set(
			(multi.groups.find((g) => g.key === "prose")?.hits ?? []).map(
				(h) => h.storyId,
			),
		);
		expect(multiProseStories).toEqual(new Set(["s-fog", "s-inn"]));
		expect(
			multi.groups
				.find((g) => g.key === "prose")
				?.hits.some((h) => h.nodeId === inn1.id && h.floorNo === 1),
		).toBe(true);

		const worldGroup = multi.groups.find((g) => g.key === "world");
		expect(
			worldGroup?.hits.some(
				(h) => h.kind === "world_axiom" && h.entryId === axiom.id,
			),
		).toBe(true);
		expect(worldGroup?.hits.some((h) => h.kind === "lore")).toBe(true);

		// 3. 别名检索命中实体
		const aliasHit = globalSearch(store, "守夜人");
		expect(
			aliasHit.groups
				.find((g) => g.key === "memory")
				?.hits.some((h) => h.entityId === linxue.id),
		).toBe(true);
	});

	it("对 FTS5 特殊符号、SQL 通配符与空/短查询安全转义，绝不抛出 SQL 报错", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-safe", title: "边界测试" });
		store.appendNode({
			storyId: "s-safe",
			parentId: null,
			role: "assistant",
			raw: '铁门上刻着 HP 100% 与神秘符号 "OR" (NOT) * ^ : - ; DROP TABLE nodes;--',
		});

		expect(globalSearch(store, "   ")).toEqual({
			query: "",
			total: 0,
			groups: [],
		});

		const nastyQueries = [
			'"""***() OR NOT AND NEAR : ^ -',
			"'; DROP TABLE nodes; --",
			'"林雪"* OR (test:1)',
			"100% _test_ \\slash",
			"(((",
			"HP",
			"铁",
		];
		for (const q of nastyQueries) {
			expect(() => globalSearch(store, q)).not.toThrow();
		}

		// 短 2 字英文与单字中文回退可命中正文
		expect(globalSearch(store, "HP").total).toBeGreaterThanOrEqual(1);
		expect(globalSearch(store, "铁").total).toBeGreaterThanOrEqual(1);
		// buildSafeGlobalFtsPlan 严格对词元加双引号
		const plan = buildSafeGlobalFtsPlan('OR "AND" * (NEAR)');
		expect(plan?.trigramQuery).toContain('"AND"');
		expect(plan?.trigramQuery).not.toMatch(/[*():^-]/);

		// 非法 limit 抛清晰错误
		expect(() => globalSearch(store, "铁", { limit: 0 })).toThrow(/1 到 100/);
		expect(() => globalSearch(store, "铁", { limit: 101 })).toThrow(/1 到 100/);
	});

	it("支持 storyId 过滤与分组配额上限控制", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-a", title: "故事甲" });
		store.createStory({ id: "s-b", title: "故事乙" });
		for (let i = 0; i < 6; i += 1) {
			store.appendNode({
				storyId: "s-a",
				parentId: null,
				role: "assistant",
				raw: `故事甲第 ${i + 1} 段关于青铜罗盘的记录。`,
			});
			store.appendNode({
				storyId: "s-b",
				parentId: null,
				role: "assistant",
				raw: `故事乙第 ${i + 1} 段关于青铜罗盘的记录。`,
			});
		}

		const scoped = globalSearch(store, "青铜罗盘", {
			storyId: "s-a",
			limit: 4,
		});
		expect(scoped.total).toBe(4);
		for (const group of scoped.groups) {
			for (const hit of group.hits) {
				expect(hit.storyId).toBe("s-a");
			}
		}
	});
});
