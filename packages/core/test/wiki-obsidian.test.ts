import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { compileWikiPages, exportStoryWikiObsidianZip } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("Obsidian 友好 Markdown 记忆百科 ZIP 导出与只读来源/认知字段", () => {
	it("导出带 YAML frontmatter、[[双向链接]] 与 INDEX.md 的标准目录 ZIP，严守 I2 无私有路径", () => {
		const { store } = openTempStore();
		store.createStory({ id: "wiki-s1", title: "星港纪事" });
		const f1 = store.appendNode({
			storyId: "wiki-s1",
			parentId: null,
			role: "assistant",
			raw: "林雪在星港钟楼见到了铁锚会的使者，并拾得一枚铜钥匙。",
		});
		const f2 = store.appendNode({
			storyId: "wiki-s1",
			parentId: f1.id,
			role: "assistant",
			raw: "林雪把铜钥匙藏在袖中，只有阿宁目击了这一幕。",
		});

		const lin = store.upsertEntity({
			storyId: "wiki-s1",
			kind: "character",
			name: "林雪",
			description: "长期驻守星港钟楼的调查员，与铁锚会周旋。",
			source: "card",
			aliases: ["雪姐"],
		});
		const tower = store.upsertEntity({
			storyId: "wiki-s1",
			kind: "location",
			name: "星港钟楼",
			description: "俯瞰整座港口的高塔。",
			source: "card",
		});
		const guild = store.upsertEntity({
			storyId: "wiki-s1",
			kind: "faction",
			name: "铁锚会",
			description: "掌控暗港航道的秘密组织。",
			source: "worldbook",
		});
		store.upsertEntity({
			storyId: "wiki-s1",
			kind: "item",
			name: "铜钥匙",
			description: "刻着星港钟楼徽记的旧钥匙。",
			source: "events",
		});

		store.upsertEntityRelation({
			storyId: "wiki-s1",
			sourceEntityId: lin.id,
			relationType: "暗中调查",
			targetEntityId: guild.id,
			note: "在星港钟楼外围收集铁锚会密函",
			anchorNodeId: f1.id,
		});
		store.upsertOpenThread({
			storyId: "wiki-s1",
			title: "查明铜钥匙对应的密室",
			status: "open",
			entityIds: [lin.id],
			locationEntityId: tower.id,
			sourceNodeId: f1.id,
		});
		store.appendStateDiffs([
			{
				storyId: "wiki-s1",
				nodeId: f1.id,
				path: ["character", "林雪", "location"],
				op: "set",
				value: "星港钟楼",
				source: "settler",
				confidence: 0.92,
			},
			{
				storyId: "wiki-s1",
				nodeId: f1.id,
				path: ["clue", "c-key", "text"],
				op: "set",
				value: "铜钥匙属于铁锚会密库",
				source: "settler",
			},
		]);
		store.insertMemoryEvents([
			{
				id: "ev-1",
				storyId: "wiki-s1",
				sourceNodeId: f2.id,
				ordinal: 0,
				location: "星港钟楼",
				participants: ["林雪"],
				importance: 0.9,
				knowers: ["林雪", "阿宁"],
				text: "林雪在星港钟楼藏起了铜钥匙。",
				source: "events",
			},
		]);
		store.saveMemoryEventQuotes("wiki-s1", [
			{ eventId: "ev-1", quote: "林雪把铜钥匙藏在袖中" },
		]);

		// 先验证 compileWikiPages 透传只读来源/置信度/认知字段（0-LLM）
		const pages = compileWikiPages(store, "wiki-s1");
		const linPage = pages.find((p) => p.name === "林雪");
		expect(linPage).toBeDefined();
		const allStatements =
			linPage?.sections.flatMap((section) => section.statements) ?? [];
		const stateSt = allStatements.find((st) => st.text.includes("星港钟楼"));
		expect(stateSt?.origin).toBe("settler");
		expect(stateSt?.confidence).toBe(0.92);
		const eventSt = allStatements.find((st) => st.recordId === "ev-1");
		expect(eventSt?.origin).toBe("events");
		expect(eventSt?.epistemic).toBe("restricted");

		// 执行 ZIP 导出并解包校验
		const exported = exportStoryWikiObsidianZip(store, "wiki-s1", {
			exportedAt: "2026-12-06T12:00:00Z",
		});
		expect(exported.mediaType).toBe("application/zip");
		expect(exported.fileName).toBe("星港纪事-wiki-obsidian.zip");

		const unzipped = unzipSync(exported.bytes);
		const entryPaths = Object.keys(unzipped).sort();
		expect(entryPaths).toContain("INDEX.md");
		expect(entryPaths).toContain("人物/林雪.md");
		expect(entryPaths).toContain("地点/星港钟楼.md");
		expect(entryPaths).toContain("势力/铁锚会.md");
		expect(entryPaths).toContain("物品/铜钥匙.md");
		expect(entryPaths).toContain("关系/关系总览.md");
		expect(entryPaths).toContain("线索/线索与伏笔.md");
		expect(entryPaths).toContain("事件/事件时间线.md");

		// I2：不含任何绝对盘符或越界路径
		for (const p of entryPaths) {
			expect(p).not.toMatch(/^[A-Za-z]:|^\//);
			expect(p).not.toContain("..");
		}

		const indexMd = strFromU8(unzipped["INDEX.md"] ?? new Uint8Array());
		expect(indexMd).toContain('---\ntitle: "星港纪事 · 记忆百科"');
		expect(indexMd).toContain("[[林雪]]");
		expect(indexMd).toContain("[[星港钟楼]]");
		expect(indexMd).toContain("[[铁锚会]]");
		expect(indexMd).toContain("[[铜钥匙]]");
		expect(indexMd).toContain("[[关系总览]]");

		const linMd = strFromU8(unzipped["人物/林雪.md"] ?? new Uint8Array());
		expect(linMd).toContain('type: "character"');
		expect(linMd).toContain('- "雪姐"');
		expect(linMd).toContain("[[星港钟楼]]");
		expect(linMd).toContain("[[铁锚会]]");
		expect(linMd).toContain("[[铜钥匙]]");
		expect(linMd).toContain("置信 92%");
		expect(linMd).toContain("局部知情");
		expect(linMd).toContain("## 相关关系");

		const relMd = strFromU8(unzipped["关系/关系总览.md"] ?? new Uint8Array());
		expect(relMd).toContain("[[林雪]]");
		expect(relMd).toContain("[[铁锚会]]");
		expect(relMd).toContain("暗中调查");

		const cluesMd = strFromU8(
			unzipped["线索/线索与伏笔.md"] ?? new Uint8Array(),
		);
		expect(cluesMd).toContain("查明[[铜钥匙]]对应的密室");
		expect(cluesMd).toContain("[[星港钟楼]]");

		const eventsMd = strFromU8(
			unzipped["事件/事件时间线.md"] ?? new Uint8Array(),
		);
		expect(eventsMd).toContain("[[林雪]]");
		expect(eventsMd).toContain("林雪把铜钥匙藏在袖中");
	});
});
