import { describe, expect, it } from "vitest";
import {
	deleteStoryCheckpoint,
	forkStoryAtNode,
	readLedger,
	readStoryCheckpoints,
	readStoryForkOrigin,
	readStoryLedgerNumericBounds,
	upsertStoryCheckpoint,
	writeStoryLedgerNumericBounds,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("R10 核心分叉事务（forkStoryAtNode）与命名存档点（checkpoints）", () => {
	it("支持命名存档点的增删改查、保留首次创建时间与严格输入校验", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-cp", title: "测试故事" });
		const root = store.appendNode({
			storyId: "s-cp",
			parentId: null,
			role: "assistant",
			raw: "开场白正文",
		});
		const second = store.appendNode({
			storyId: "s-cp",
			parentId: root.id,
			role: "user",
			raw: "推开铁门",
		});

		expect(readStoryCheckpoints(store, "s-cp")).toEqual({});

		const created = upsertStoryCheckpoint(
			store,
			"s-cp",
			root.id,
			"  城门初遇  ",
			"2026-12-06T10:00:00.000Z",
		);
		expect(created.checkpoint).toEqual({
			label: "城门初遇",
			createdAt: "2026-12-06T10:00:00.000Z",
		});
		expect(readStoryCheckpoints(store, "s-cp")[root.id]).toEqual(
			created.checkpoint,
		);

		// 重命名保留原 createdAt
		const renamed = upsertStoryCheckpoint(
			store,
			"s-cp",
			root.id,
			"城门决裂前",
			"2026-12-06T12:00:00.000Z",
		);
		expect(renamed.checkpoint).toEqual({
			label: "城门决裂前",
			createdAt: "2026-12-06T10:00:00.000Z",
		});

		upsertStoryCheckpoint(
			store,
			"s-cp",
			second.id,
			"推门瞬间",
			"2026-12-06T12:05:00.000Z",
		);
		expect(Object.keys(readStoryCheckpoints(store, "s-cp"))).toHaveLength(2);

		const removed = deleteStoryCheckpoint(store, "s-cp", root.id);
		expect(removed.deleted).toBe(true);
		expect(readStoryCheckpoints(store, "s-cp")[root.id]).toBeUndefined();
		expect(readStoryCheckpoints(store, "s-cp")[second.id]?.label).toBe(
			"推门瞬间",
		);

		expect(deleteStoryCheckpoint(store, "s-cp", root.id).deleted).toBe(false);
		expect(() =>
			upsertStoryCheckpoint(store, "s-cp", second.id, "   "),
		).toThrow(/不能为空/);
		expect(() =>
			upsertStoryCheckpoint(store, "s-cp", "missing-node", "有效名"),
		).toThrow(/不存在/);
	});

	it("单事务从指定楼层分叉为独立故事：仅克隆有效主路径、逐楼保留原文 I4、克隆设定/实体/台账并写入父故事回链", () => {
		const { store } = openTempStore();
		store.createStory({ id: "src-story", title: "雾港旧案" });
		store.updateStorySettings("src-story", {
			cardName: "雾港侦探",
			characterPrompt: "冷静克制的港口调查员。",
			persona: "随行记录员",
		});
		const entity = store.upsertEntity({
			storyId: "src-story",
			kind: "character",
			name: "林雪",
			description: "雾港灯塔守夜人",
			source: "card",
			aliases: ["守夜人"],
		});
		store.insertLoreEntries([
			{
				storyId: "src-story",
				entityId: entity.id,
				name: "雾港夜禁",
				content: "子夜之后灯塔关闭。",
				constant: true,
				keywords: ["灯塔"],
				source: "lore:1",
			},
		]);
		writeStoryLedgerNumericBounds(store, "src-story", {
			"character.*.affection": { min: 0, max: 100, maxDeltaPerTurn: 15 },
		});

		// 构造带分叉与后续节点的树：root -> f2 -> f3（主路径）以及 root -> sibling（旁支）
		const root = store.appendNode({
			storyId: "src-story",
			parentId: null,
			role: "assistant",
			raw: "【第1楼原文】灯塔在浓雾中闪烁。",
		});
		const f2 = store.appendNode({
			storyId: "src-story",
			parentId: root.id,
			role: "user",
			raw: "【第2楼原文】我递给她一盏油灯。",
		});
		const f3 = store.appendNode({
			storyId: "src-story",
			parentId: f2.id,
			role: "assistant",
			raw: "【第3楼原文】后续楼层不应被带入第2楼分叉。",
		});
		const sibling = store.appendNode({
			storyId: "src-story",
			parentId: root.id,
			role: "user",
			raw: "【旁支原文】转身离开港口。",
		});

		store.appendStateDiffs([
			{
				storyId: "src-story",
				nodeId: root.id,
				path: ["character", "林雪", "location"],
				op: "set",
				value: "灯塔门厅",
				source: "model",
			},
			{
				storyId: "src-story",
				nodeId: f2.id,
				path: ["character", "林雪", "affection"],
				op: "set",
				value: 60,
				source: "settler",
			},
			{
				storyId: "src-story",
				nodeId: f3.id,
				path: ["character", "林雪", "affection"],
				op: "set",
				value: 95,
				source: "settler",
			},
			{
				storyId: "src-story",
				nodeId: sibling.id,
				path: ["character", "林雪", "location"],
				op: "set",
				value: "废弃码头",
				source: "settler",
			},
		]);

		upsertStoryCheckpoint(
			store,
			"src-story",
			root.id,
			"灯塔开场",
			"2026-12-06T09:00:00.000Z",
		);
		upsertStoryCheckpoint(
			store,
			"src-story",
			f3.id,
			"第3楼节点（不应克隆）",
			"2026-12-06T09:05:00.000Z",
		);

		const forked = forkStoryAtNode(store, {
			storyId: "src-story",
			nodeId: f2.id,
			forkedAt: "2026-12-06T11:30:00.000Z",
		});

		expect(forked.story.id).not.toBe("src-story");
		expect(forked.story.title).toBe("雾港旧案（第 2 楼分支）");
		expect(forked.nodeCount).toBe(2);
		expect(forked.origin).toEqual({
			storyId: "src-story",
			storyTitle: "雾港旧案",
			nodeId: f2.id,
			floor: 2,
			forkedAt: "2026-12-06T11:30:00.000Z",
		});

		// 校验 story_kv["story.fork_origin"] 回链
		expect(readStoryForkOrigin(store, forked.story.id)).toEqual(forked.origin);

		// 校验仅克隆 root -> f2 主路径，且新节点 ID 全新、raw 逐字不变（I4）
		const forkedNodes = store.listStoryNodes(forked.story.id);
		expect(forkedNodes).toHaveLength(2);
		const forkedPath = store.getPathToHead(forked.story.id);
		expect(forkedPath.map((n) => n.raw)).toEqual([root.raw, f2.raw]);
		expect(forkedPath[0]?.id).not.toBe(root.id);
		expect(forkedPath[1]?.id).not.toBe(f2.id);
		expect(forkedPath[1]?.parentId).toBe(forkedPath[0]?.id);
		expect(forked.story.headNodeId).toBe(forkedPath[1]?.id);

		// 校验配置、实体、世界书、数值护栏与台账快照精确停在 f2（不含 f3 / sibling 泄漏）
		const settings = store.getStorySettings(forked.story.id);
		expect(settings.cardName).toBe("雾港侦探");
		expect(settings.persona).toBe("随行记录员");
		expect(store.listEntities(forked.story.id)).toHaveLength(1);
		expect(store.listEntities(forked.story.id)[0]?.aliases).toContain("守夜人");
		expect(store.listLoreEntries(forked.story.id)).toHaveLength(1);
		expect(readStoryLedgerNumericBounds(store, forked.story.id)).toEqual({
			"character.*.affection": { min: 0, max: 100, maxDeltaPerTurn: 15 },
		});
		const forkedHeadId = forked.story.headNodeId;
		expect(forkedHeadId).not.toBeNull();
		if (forkedHeadId !== null) {
			expect(
				readLedger(store, forkedHeadId, ["character", "林雪", "location"]),
			).toBe("灯塔门厅");
			expect(
				readLedger(store, forkedHeadId, ["character", "林雪", "affection"]),
			).toBe(60);
		}

		// 校验路径上的存档点已重映射到新节点，路径外存档点已剔除
		const forkedCheckpoints = readStoryCheckpoints(store, forked.story.id);
		const newRootId = forked.remappedNodeIds[root.id];
		expect(newRootId).toBeDefined();
		expect(Object.keys(forkedCheckpoints)).toEqual([newRootId]);
		expect(forkedCheckpoints[newRootId ?? ""]?.label).toBe("灯塔开场");

		// 原故事完整不受影响
		expect(store.listStoryNodes("src-story")).toHaveLength(4);
		expect(readStoryForkOrigin(store, "src-story")).toBeNull();
	});

	it("支持自定义新故事标题并拒绝不存在的故事或跨故事节点", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "故事一" });
		store.createStory({ id: "s2", title: "故事二" });
		const n1 = store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开篇",
		});

		const custom = forkStoryAtNode(store, {
			storyId: "s1",
			nodeId: n1.id,
			title: "  平行世界线 A  ",
		});
		expect(custom.story.title).toBe("平行世界线 A");

		expect(() =>
			forkStoryAtNode(store, { storyId: "missing", nodeId: n1.id }),
		).toThrow(/不存在/);
		expect(() =>
			forkStoryAtNode(store, { storyId: "s2", nodeId: n1.id }),
		).toThrow(/不属于/);
	});

	it("含 opening_packs 与 opening_candidates 的故事分叉零报错，正确重映射或清空 source_node_id 并完整保留开场候选", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-open", title: "开局包回归" });
		const n1 = store.appendNode({
			storyId: "s-open",
			parentId: null,
			role: "assistant",
			raw: "雾港钟声响起。",
		});
		const n2 = store.appendNode({
			storyId: "s-open",
			parentId: n1.id,
			role: "user",
			raw: "推开铁门。",
		});
		const n3 = store.appendNode({
			storyId: "s-open",
			parentId: n2.id,
			role: "assistant",
			raw: "门后是一盏未熄的煤油灯。",
		});
		store.setHead("s-open", n3.id);

		store.saveOpeningPack({
			storyId: "s-open",
			payload: { scene: "灯塔前厅", hooks: ["铁门", "煤油灯"] },
			inputHash: "hash-open-fork-1",
			sourceNodeId: n2.id,
			createdAt: "2026-12-06T12:00:00.000Z",
		});
		const srcCands = store.appendOpeningCandidates({
			storyId: "s-open",
			raws: ["候选开场甲：浓雾笼罩码头。", "候选开场乙：钟楼传来脚步声。"],
			createdAt: "2026-12-06T12:01:00.000Z",
		});

		// 1. 分叉在 n3（sourceNodeId=n2 在路径内）：opening_packs.sourceNodeId 重映射到新节点
		const forkedOnPath = forkStoryAtNode(store, {
			storyId: "s-open",
			nodeId: n3.id,
		});
		const packOnPath = store.getOpeningPack(forkedOnPath.story.id);
		expect(packOnPath).not.toBeNull();
		expect(packOnPath?.payload).toEqual({
			scene: "灯塔前厅",
			hooks: ["铁门", "煤油灯"],
		});
		expect(packOnPath?.inputHash).toBe("hash-open-fork-1");
		expect(packOnPath?.sourceNodeId).toBe(forkedOnPath.remappedNodeIds[n2.id]);
		expect(packOnPath?.sourceNodeId).not.toBe(n2.id);

		const candsOnPath = store.listOpeningCandidates(forkedOnPath.story.id);
		expect(candsOnPath.map((c) => [c.ordinal, c.raw, c.status])).toEqual([
			[0, "候选开场甲：浓雾笼罩码头。", "pending"],
			[1, "候选开场乙：钟楼传来脚步声。", "pending"],
		]);
		expect(candsOnPath[0]?.id).not.toBe(srcCands[0]?.id);
		expect(candsOnPath[0]?.storyId).toBe(forkedOnPath.story.id);

		// 2. 分叉在 n1（sourceNodeId=n2 不在路径内）：sourceNodeId 安全置空，不触犯外键/触发器约束
		const forkedEarlier = forkStoryAtNode(store, {
			storyId: "s-open",
			nodeId: n1.id,
		});
		const packEarlier = store.getOpeningPack(forkedEarlier.story.id);
		expect(packEarlier).not.toBeNull();
		expect(packEarlier?.sourceNodeId).toBeNull();
		expect(
			store.listOpeningCandidates(forkedEarlier.story.id).map((c) => c.raw),
		).toEqual(["候选开场甲：浓雾笼罩码头。", "候选开场乙：钟楼传来脚步声。"]);
	});
});
