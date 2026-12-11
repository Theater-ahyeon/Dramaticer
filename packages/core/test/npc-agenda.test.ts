import { describe, expect, it } from "vitest";
import { NPC_AGENDA_EVENT_SOURCE, type StoryStore } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function append(
	store: StoryStore,
	id: string,
	parentId: string | null,
	role: "system" | "user" | "assistant",
): void {
	store.appendNode({
		id,
		storyId: "s1",
		parentId,
		role,
		raw: `[[${id}]]`,
	});
}

function buildFloors(store: StoryStore, count: number): void {
	let parent: string | null = null;
	for (let index = 1; index <= count; index += 1) {
		const assistant = `a${index}`;
		append(store, assistant, parent, "assistant");
		const user = `u${index}`;
		append(store, user, assistant, "user");
		parent = user;
	}
}

function seed(store: StoryStore, count: number): void {
	store.createStory({ id: "s1", title: "测试" });
	buildFloors(store, count);
}

function addEntity(
	store: StoryStore,
	id: string,
	name: string,
	aliases: readonly string[] = [],
): void {
	store.upsertEntity({
		id,
		storyId: "s1",
		kind: "character",
		name,
		source: "test",
		aliases,
	});
}

describe("NPC 议程存储", () => {
	it("推进进度并写入与此同时事件，事件序号接在已有事件之后", () => {
		const { store } = openTempStore();
		seed(store, 2);
		addEntity(store, "e-yun", "云裳");
		store.upsertNpcAgendas([
			{ storyId: "s1", entityId: "e-yun", goal: "寻找剑冢", importance: 0.8 },
		]);
		store.insertMemoryEvents([
			{
				storyId: "s1",
				sourceNodeId: "a2",
				ordinal: 0,
				text: "抽取事件",
				participants: [],
				knowers: [],
				importance: 0.2,
			},
		]);

		const created = store.advanceNpcAgendas({
			storyId: "s1",
			nodeId: "a2",
			advances: [{ entityId: "e-yun", progress: "暗中收买了守门人" }],
		});

		expect(created).toHaveLength(1);
		expect(created[0]).toMatchObject({
			sourceNodeId: "a2",
			ordinal: 1,
			participants: ["云裳"],
			knowers: ["云裳"],
			importance: 0.8,
			text: "与此同时：暗中收买了守门人",
			source: NPC_AGENDA_EVENT_SOURCE,
		});
		const agenda = store.listNpcAgendas("s1")[0];
		expect(agenda?.progress).toBe("暗中收买了守门人");
		expect(agenda?.lastAdvancedNodeId).toBe("a2");
		expect(store.countEventsForNode("a2")).toBe(2);
		expect(store.countEventsForNode("a2", "events")).toBe(1);
		expect(store.countEventsForNode("a2", NPC_AGENDA_EVENT_SOURCE)).toBe(1);
	});

	it("一条非法时整批回滚，进度与事件都不写入", () => {
		const { store } = openTempStore();
		seed(store, 2);
		addEntity(store, "e-yun", "云裳");
		addEntity(store, "e-lan", "岚音");
		store.upsertNpcAgendas([
			{ storyId: "s1", entityId: "e-yun", goal: "寻找剑冢" },
			{ storyId: "s1", entityId: "e-lan", goal: "守住山门" },
		]);

		expect(() =>
			store.advanceNpcAgendas({
				storyId: "s1",
				nodeId: "a2",
				advances: [
					{ entityId: "e-yun", progress: "合法进度" },
					{ entityId: "e-lan", progress: "   " },
				],
			}),
		).toThrow("progress 必须是非空字符串");
		expect(store.listNpcAgendas("s1").map((agenda) => agenda.progress)).toEqual(
			["", ""],
		);
		expect(store.countEventsForNode("a2")).toBe(0);

		expect(() =>
			store.advanceNpcAgendas({
				storyId: "s1",
				nodeId: "a2",
				advances: [{ entityId: "missing", progress: "进度" }],
			}),
		).toThrow("找不到 NPC 议程");
		expect(store.countEventsForNode("a2")).toBe(0);
	});
});
