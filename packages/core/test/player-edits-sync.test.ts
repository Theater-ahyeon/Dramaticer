import { describe, expect, it } from "vitest";
import { openTempStore } from "./temp-store.js";

describe("玩家修改同步标识", () => {
	it("新修改自动获得唯一 syncUid，并保持不可变约束", () => {
		const { store } = openTempStore();
		const story = store.createStory({ title: "同步标识" });
		const first = store.savePlayerEdit({
			storyId: story.id,
			kind: "state",
			target: "player.hp",
			value: 10,
			locked: true,
		});
		const second = store.savePlayerEdit({
			storyId: story.id,
			kind: "state",
			target: "player.hp",
			value: 12,
			locked: true,
		});
		expect(first.syncUid).toMatch(/^[0-9a-f-]{36}$/);
		expect(second.syncUid).toMatch(/^[0-9a-f-]{36}$/);
		expect(second.syncUid).not.toBe(first.syncUid);
		expect(store.listPlayerEdits(story.id).map((edit) => edit.syncUid)).toEqual(
			[first.syncUid, second.syncUid],
		);
		expect(() =>
			store.extensionDb
				.prepare("UPDATE player_edits SET note = ? WHERE id = ?")
				.run("改写", first.id),
		).toThrow("玩家的修改不可修改");
		expect(() =>
			store.extensionDb
				.prepare("DELETE FROM player_edits WHERE id = ?")
				.run(first.id),
		).toThrow("玩家的修改不可删除");
	});
});
