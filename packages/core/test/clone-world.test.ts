import { describe, expect, it } from "vitest";
import {
	STORY_WORLD_ORIGIN_KV_KEY,
	cloneStoryWorldTemplate,
	readStoryCheckpoints,
	readStoryForkOrigin,
	readStoryWorldOrigin,
	upsertStoryCheckpoint,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("跨故事共享世界图谱复用：同世界开新局（cloneStoryWorldTemplate）", () => {
	it("清空全部楼层与 node_id 锚定表，完整克隆世界公理/实体/档案/关系/封面立绘/开场包/设定并写入 story.world_origin", () => {
		const { store } = openTempStore();
		store.createStory({ id: "src-world", title: "雾港旧案" });
		store.updateStorySettings("src-world", {
			cardName: "雾港侦探",
			characterPrompt: "冷静克制的港口调查员。",
			persona: "随行记录员",
		});
		store.setStoryValue("src-world", "story.library_meta", {
			pinned: true,
			tags: ["悬疑"],
		});

		const axiom = store.upsertWorldAxiom({
			storyId: "src-world",
			title: "潮汐戒严",
			content: "子夜潮雾降临时灯塔熄灭三分钟。",
			sortOrder: 1,
			enabled: true,
		});
		const linxue = store.upsertEntity({
			storyId: "src-world",
			kind: "character",
			name: "林雪",
			description: "雾港灯塔守夜人",
			source: "card",
			aliases: ["守夜人"],
		});
		const shenyan = store.upsertEntity({
			storyId: "src-world",
			kind: "character",
			name: "沈砚",
			description: "港口巡夜官",
			source: "card",
		});
		store.upsertEntityProfile({
			entityId: linxue.id,
			storyId: "src-world",
			roleInStory: "protagonist",
			summary: "灯塔守夜人",
			publicProfile: "寡言冷静",
			deepProfile: "守护旧钟楼秘密",
			habits: ["子夜检查铜灯"],
		});

		// 写入开场候选并选中首条作为旧局第 1 楼，再追加第 2 楼、台账、事件、存档点与锚定楼层的关系
		const cands = store.appendOpeningCandidates({
			storyId: "src-world",
			raws: ["开场一：潮雾漫港。", "开场二：旧钟突鸣。"],
			createdAt: "2026-12-06T10:01:00.000Z",
		});
		const chosen =
			cands[0] === undefined ? null : store.chooseOpeningCandidate(cands[0].id);
		const n1 =
			chosen?.node ??
			store.appendNode({
				storyId: "src-world",
				parentId: null,
				role: "assistant",
				raw: "旧局第 1 楼正文。",
			});
		const n2 = store.appendNode({
			storyId: "src-world",
			parentId: n1.id,
			role: "user",
			raw: "旧局第 2 楼正文。",
		});
		store.setHead("src-world", n2.id);
		store.appendStateDiffs([
			{
				storyId: "src-world",
				nodeId: n1.id,
				path: ["character", "林雪", "location"],
				op: "set",
				value: "灯塔顶层",
				source: "model",
			},
		]);
		store.insertMemoryEvents([
			{
				storyId: "src-world",
				sourceNodeId: n1.id,
				ordinal: 0,
				storyTime: "第一夜",
				location: "灯塔",
				participants: ["林雪"],
				importance: 0.8,
				knowers: ["林雪"],
				text: "旧局已发生的事件，不应带入新局。",
			},
		]);
		upsertStoryCheckpoint(store, "src-world", n1.id, "旧局存档点");

		store.upsertEntityRelation({
			storyId: "src-world",
			sourceEntityId: linxue.id,
			relationType: "搭档",
			targetEntityId: shenyan.id,
			note: "共同调查雾港失踪案",
			anchorNodeId: n1.id,
		});
		store.upsertOpenThread({
			storyId: "src-world",
			title: "世界观初始悬念：沉钟之谜",
			status: "open",
			entityIds: [linxue.id],
			sourceNodeId: null,
		});
		store.upsertOpenThread({
			storyId: "src-world",
			title: "旧局运行时伏笔：失落的怀表",
			status: "open",
			entityIds: [linxue.id],
			sourceNodeId: n2.id,
		});
		store.insertLoreEntries([
			{
				storyId: "src-world",
				entityId: linxue.id,
				name: "雾港夜禁令",
				content: "子夜之后禁止渔船离港。",
				constant: true,
				keywords: ["夜禁"],
				source: "lore:curfew",
			},
		]);
		store.insertStoryMedia("src-world", {
			slot: "cover",
			name: "cover",
			fileName: "story-media/abc123/cover.png",
			mediaType: "image/png",
			byteSize: 1024,
		});
		store.insertStoryMedia("src-world", {
			slot: "portrait",
			name: "林雪",
			fileName: "story-media/abc123/linxue.png",
			mediaType: "image/png",
			byteSize: 2048,
		});
		store.saveOpeningPack({
			storyId: "src-world",
			payload: { scene: "灯塔码头", hooks: ["雾气", "钟声"] },
			inputHash: "hash-world-open-1",
			sourceNodeId: n1.id,
			createdAt: "2026-12-06T10:00:00.000Z",
		});

		// 执行同世界开新局（默认 includeLore = true）
		const cloned = cloneStoryWorldTemplate(store, {
			sourceStoryId: "src-world",
			title: "雾港第二季",
			clonedAt: "2026-12-06T14:00:00.000Z",
		});

		expect(cloned.story.id).not.toBe("src-world");
		expect(cloned.story.title).toBe("雾港第二季");
		expect(cloned.story.headNodeId).toBeNull();
		expect(cloned.story.headRevision).toBe(0);
		expect(cloned.origin).toEqual({
			storyId: "src-world",
			storyTitle: "雾港旧案",
			clonedAt: "2026-12-06T14:00:00.000Z",
			includeLore: true,
		});
		expect(cloned.summary).toMatchObject({
			axioms: 1,
			entities: 2,
			profiles: 1,
			relations: 1,
			loreEntries: 1,
			mediaFiles: 2,
			openingCandidates: 2,
		});

		// 校验 story.world_origin 回链写入，且不残留 fork_origin / checkpoints / pinned
		expect(readStoryWorldOrigin(store, cloned.story.id)).toEqual(cloned.origin);
		expect(
			store.getStoryValue(cloned.story.id, STORY_WORLD_ORIGIN_KV_KEY),
		).not.toBeNull();
		expect(readStoryForkOrigin(store, cloned.story.id)).toBeNull();
		expect(readStoryCheckpoints(store, cloned.story.id)).toEqual({});
		expect(
			store.getStoryValue(cloned.story.id, "story.library_meta"),
		).toBeNull();

		// 校验楼层完全清空
		expect(store.listStoryNodes(cloned.story.id)).toEqual([]);

		// 校验世界公理、实体与别名、档案、重映射关系（anchorNodeId 置空）完整保留
		const newAxioms = store.listWorldAxioms(cloned.story.id);
		expect(newAxioms).toHaveLength(1);
		expect(newAxioms[0]?.title).toBe(axiom.title);
		expect(newAxioms[0]?.id).not.toBe(axiom.id);

		const newEntities = store.listEntities(cloned.story.id);
		expect(newEntities).toHaveLength(2);
		const newLinxueId = cloned.remappedEntityIds[linxue.id];
		const newShenyanId = cloned.remappedEntityIds[shenyan.id];
		expect(newLinxueId).toBeDefined();
		expect(newLinxueId).not.toBe(linxue.id);
		expect(newEntities.find((e) => e.id === newLinxueId)?.aliases).toContain(
			"守夜人",
		);

		const newProfile = store.getEntityProfile(newLinxueId ?? "");
		expect(newProfile?.summary).toBe("灯塔守夜人");
		expect(newProfile?.habits).toEqual(["子夜检查铜灯"]);

		const newRelations = store.listEntityRelations(cloned.story.id);
		expect(newRelations).toHaveLength(1);
		expect(newRelations[0]?.sourceEntityId).toBe(newLinxueId);
		expect(newRelations[0]?.targetEntityId).toBe(newShenyanId);
		expect(newRelations[0]?.anchorNodeId).toBeNull();

		// 仅保留世界观初始未锚定伏笔，丢弃旧局运行时伏笔
		const newThreads = store.listOpenThreads(cloned.story.id);
		expect(newThreads).toHaveLength(1);
		expect(newThreads[0]?.title).toBe("世界观初始悬念：沉钟之谜");
		expect(newThreads[0]?.entityIds).toEqual([newLinxueId]);

		// 校验世界设定、封面立绘与开场包（sourceNodeId 置空、候选重置 pending）
		const newLore = store.listLoreEntries(cloned.story.id);
		expect(newLore).toHaveLength(1);
		expect(newLore[0]?.entityId).toBe(newLinxueId);

		expect(
			store.getStoryMedia(cloned.story.id, "cover", "cover")?.fileName,
		).toBe("story-media/abc123/cover.png");
		expect(
			store.getStoryMedia(cloned.story.id, "portrait", "林雪")?.fileName,
		).toBe("story-media/abc123/linxue.png");

		const newPack = store.getOpeningPack(cloned.story.id);
		expect(newPack?.sourceNodeId).toBeNull();
		expect(newPack?.payload).toEqual({
			scene: "灯塔码头",
			hooks: ["雾气", "钟声"],
		});
		const newCands = store.listOpeningCandidates(cloned.story.id);
		expect(newCands.map((c) => [c.ordinal, c.status])).toEqual([
			[0, "pending"],
			[1, "pending"],
		]);

		// 校验源故事丝毫未受影响
		expect(store.listStoryNodes("src-world")).toHaveLength(2);
		expect(readStoryWorldOrigin(store, "src-world")).toBeNull();
	});

	it("支持 includeLore=false 跳过世界书条目，且默认标题为「<原名>（新局）」", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-world-2", title: "青霜客栈" });
		store.upsertWorldAxiom({
			storyId: "s-world-2",
			title: "江湖规矩",
			content: "客栈内禁动刀兵。",
			sortOrder: 0,
			enabled: true,
		});
		store.insertLoreEntries([
			{
				storyId: "s-world-2",
				entityId: null,
				name: "客栈菜单",
				content: "阳春面与烧酒。",
				constant: false,
				keywords: ["菜单"],
				source: "lore:menu",
			},
		]);

		const cloned = cloneStoryWorldTemplate(store, {
			sourceStoryId: "s-world-2",
			includeLore: false,
		});
		expect(cloned.story.title).toBe("青霜客栈（新局）");
		expect(cloned.origin.includeLore).toBe(false);
		expect(cloned.summary.axioms).toBe(1);
		expect(cloned.summary.loreEntries).toBe(0);
		expect(store.listWorldAxioms(cloned.story.id)).toHaveLength(1);
		expect(store.listLoreEntries(cloned.story.id)).toEqual([]);

		expect(() =>
			cloneStoryWorldTemplate(store, { sourceStoryId: "missing-story" }),
		).toThrow(/不存在/);
	});
});
