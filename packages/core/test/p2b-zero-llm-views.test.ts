import { describe, expect, it } from "vitest";
import {
	StoryStore,
	readDirectionView,
	readEvidenceView,
	readKnowledgeView,
	readMemoryTimeline,
	readRelationHistory,
	readStructuralCompare,
	translateLedgerDisplayValue,
	translateLedgerField,
} from "../src/index.js";

describe("Phase 2b 零 LLM 记忆深化投影（知情/事证/关系演变/结构对照/场次脊柱/线龄）", () => {
	it("覆盖人物认知边界、状态事证链、关系演变、双分支结构对照与 SSOT 标签", () => {
		const store = StoryStore.open(":memory:");
		const story = store.createStory({ title: "长夜迷案" });
		const n1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "我走进书房。",
		});
		const n2 = store.appendNode({
			storyId: story.id,
			parentId: n1.id,
			role: "assistant",
			raw: "林疏把密信塞进了袖口。",
		});
		const n3a = store.appendNode({
			storyId: story.id,
			parentId: n2.id,
			role: "assistant",
			raw: "林疏把真相告诉了陈墨，好感提升。",
		});
		const n3b = store.appendNode({
			storyId: story.id,
			parentId: n2.id,
			role: "assistant",
			raw: "林疏隐瞒了密信，独自离开。",
		});

		// 写入实体、受限事件、状态与关系 diff
		store.upsertEntity({
			storyId: story.id,
			kind: "character",
			name: "林疏",
			aliases: [],
			source: "test",
		});
		store.upsertEntity({
			storyId: story.id,
			kind: "character",
			name: "陈墨",
			aliases: [],
			source: "test",
		});

		store.insertMemoryEvents([
			{
				storyId: story.id,
				sourceNodeId: n1.id,
				ordinal: 0,
				text: "陈墨与林疏在书房门口打了个照面",
				participants: ["林疏", "陈墨"],
				knowers: ["*"],
				importance: 0.5,
				source: "extract",
			},
			{
				storyId: story.id,
				sourceNodeId: n2.id,
				ordinal: 0,
				text: "林疏藏起了密信",
				participants: ["林疏"],
				knowers: ["林疏"],
				importance: 0.8,
				source: "extract",
			},
		]);

		store.appendStateDiffs([
			{
				storyId: story.id,
				nodeId: n2.id,
				op: "set",
				path: ["character", "林疏", "mood"],
				value: "anxious",
				reason: "藏信时紧张",
				source: "extract",
			},
			{
				storyId: story.id,
				nodeId: n3a.id,
				op: "set",
				path: ["character", "林疏", "mood"],
				value: "calm",
				reason: "向陈墨坦白后安心",
				source: "extract",
			},
			{
				storyId: story.id,
				nodeId: n3a.id,
				op: "set",
				path: ["relation", "林疏", "陈墨", "affectionInner"],
				value: 65,
				reason: "彼此信任",
				source: "extract",
			},
			{
				storyId: story.id,
				nodeId: n3a.id,
				op: "set",
				path: ["knowledge", "陈墨", "k-letter"],
				value: { factId: "ev-letter", text: "密信内容" },
				reason: "当面告知",
				source: "extract",
			},
			{
				storyId: story.id,
				nodeId: n3b.id,
				op: "set",
				path: ["character", "林疏", "mood"],
				value: "wary",
				reason: "独自隐瞒",
				source: "extract",
			},
		]);

		// 1. 事证链：完整历史 + 当前值
		const evidence = readEvidenceView(
			store,
			story.id,
			n3a.id,
			"character/林疏/mood",
		);
		expect(evidence.items.length).toBeGreaterThan(0);
		expect(evidence.selected?.current.value).toBe("calm");
		expect(evidence.selected?.history).toHaveLength(2);
		expect(evidence.selected?.history[0]?.value).toBe("anxious");
		expect(evidence.selected?.history[1]?.value).toBe("calm");

		// 2. 知情边界
		const knowledge = readKnowledgeView(store, story.id, n3a.id, "林疏");
		expect(knowledge.cast.some((c) => c.who === "林疏")).toBe(true);
		expect(knowledge.selected?.known.some((k) => k.text.includes("密信"))).toBe(
			true,
		);

		// 3. 关系演变
		const relations = readRelationHistory(store, story.id, n3a.id, {
			from: "林疏",
			to: "陈墨",
		});
		expect(relations.pairs).toHaveLength(1);
		expect(relations.selected?.changes).toHaveLength(1);
		expect(relations.selected?.changes[0]?.to).toBe(65);

		// 4. 结构化双分支后果对照（n3a vs n3b）
		const compare = readStructuralCompare(store, story.id, n3a.id, n3b.id);
		expect(compare.ancestor?.nodeId).toBe(n2.id);
		expect(
			compare.state.some(
				(diff) =>
					diff.path.join("/") === "character/林疏/mood" &&
					diff.a === "calm" &&
					diff.b === "wary",
			),
		).toBe(true);

		// 5. SSOT 标签校验
		expect(translateLedgerField("loyalty")).toBe("忠诚度");
		expect(translateLedgerDisplayValue("wary")).toBe("戒备");

		// 6. 场次脊柱与走向线龄字段齐全
		const timeline = readMemoryTimeline(store, story.id, n3a.id);
		expect(Array.isArray(timeline)).toBe(true);
		const dir = readDirectionView(store, story.id);
		expect(Array.isArray(dir.opens)).toBe(true);

		store.close();
	});
});
