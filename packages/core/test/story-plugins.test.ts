import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { StoryStore } from "../src/index.js";

function openStore(): {
	store: StoryStore;
	path: string;
	close: () => void;
} {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-story-plugins-"));
	const path = join(dir, "story.db");
	const store = StoryStore.open(path);
	let open = true;
	const close = () => {
		if (!open) return;
		store.close();
		open = false;
	};
	onTestFinished(() => {
		close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return { store, path, close };
}

describe("故事级插件状态", () => {
	it("覆盖与开关保存后重新打开仍然保留，分支切换不改变", () => {
		const { store, path, close } = openStore();
		store.createStory({ id: "s1", title: "山门" });
		const root = store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "开始",
		});
		const first = store.appendNode({
			storyId: "s1",
			parentId: root.id,
			role: "assistant",
			raw: "甲",
		});
		const second = store.appendNode({
			storyId: "s1",
			parentId: root.id,
			role: "assistant",
			raw: "乙",
		});
		const overrides = {
			config: {
				"slot.memory": { limit: 8, nested: { a: 3 } },
				"xianxia.core": { tone: "故事覆盖" },
			},
			switches: { "xianxia.extra": false, "slot.summary": false },
		};
		store.updateStorySettings("s1", { pluginOverrides: overrides });

		close();
		const reopened = StoryStore.open(path);
		try {
			for (const head of [first, second]) {
				reopened.setHead("s1", head.id);
				const settings = reopened.getStorySettings("s1");
				expect(settings.pluginOverrides).toEqual(overrides);
			}
		} finally {
			reopened.close();
		}
	});

	it("不同故事各自保存，未覆盖的故事使用空覆盖", () => {
		const { store } = openStore();
		store.createStory({ id: "s1", title: "山门" });
		store.createStory({ id: "s2", title: "海港" });
		store.updateStorySettings("s1", {
			pluginOverrides: {
				config: {},
				switches: { "slot.summary": false },
			},
		});
		expect(store.getStorySettings("s1").pluginOverrides).toEqual({
			config: {},
			switches: { "slot.summary": false },
		});
		expect(store.getStorySettings("s2").pluginOverrides).toEqual({
			config: {},
			switches: {},
		});
	});
});
