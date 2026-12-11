import { describe, expect, it } from "vitest";
import type { StoryStore } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function createStoryWithNode(store: StoryStore) {
	const story = store.createStory({ title: "沙箱作用域" });
	const node = store.appendNode({
		storyId: story.id,
		parentId: null,
		role: "user",
		raw: "开场",
	});
	return { story, node };
}

describe("沙箱存储五作用域", () => {
	it("写入并返回五种作用域及节点、脚本归属", () => {
		const { store } = openTempStore();
		const { story, node } = createStoryWithNode(store);

		store.setSandboxStorageItem(story.id, "local", "theme", "dark");
		store.setSandboxStorageItem(story.id, "session", "draft", "保存");
		store.setSandboxStorageItem(story.id, "chat", "summary", "摘要");
		store.setSandboxStorageItem(story.id, "message", "note", "批注", {
			nodeId: node.id,
		});
		store.setSandboxStorageItem(story.id, "script", "cache", "结果", {
			nodeId: node.id,
			scriptId: "script-1",
		});

		expect(store.listSandboxStorage(story.id)).toEqual([
			expect.objectContaining({
				scopeKind: "chat",
				scope: "chat",
				nodeId: null,
				scriptId: null,
			}),
			expect.objectContaining({
				scopeKind: "local",
				scope: "local",
				nodeId: null,
				scriptId: null,
			}),
			expect.objectContaining({
				scopeKind: "message",
				scope: "message",
				nodeId: node.id,
				scriptId: null,
			}),
			expect.objectContaining({
				scopeKind: "script",
				scope: "script",
				nodeId: node.id,
				scriptId: "script-1",
			}),
			expect.objectContaining({
				scopeKind: "session",
				scope: "session",
				nodeId: null,
				scriptId: null,
			}),
		]);
		expect(store.listSandboxStorage(story.id, "message")).toEqual([
			expect.objectContaining({ key: "note", value: "批注" }),
		]);

		store.setSandboxStorageItem(story.id, "message", "note", "新批注", {
			nodeId: node.id,
		});
		expect(store.listSandboxStorage(story.id, "message")[0]).toMatchObject({
			value: "新批注",
			nodeId: node.id,
		});
		store.removeSandboxStorageItem(story.id, "message", "note");
		expect(store.listSandboxStorage(story.id, "message")).toEqual([]);
	});

	it("拒绝不完整归属、混合作用域与跨故事节点", () => {
		const { store } = openTempStore();
		const first = createStoryWithNode(store);
		const second = createStoryWithNode(store);

		expect(() =>
			store.setSandboxStorageItem(first.story.id, "local", "key", "值", {
				nodeId: first.node.id,
			}),
		).toThrow(/local/);
		expect(() =>
			store.setSandboxStorageItem(first.story.id, "session", "key", "值", {
				scriptId: "script-1",
			}),
		).toThrow(/session/);
		expect(() =>
			store.setSandboxStorageItem(first.story.id, "message", "key", "值"),
		).toThrow(/nodeId/);
		expect(() =>
			store.setSandboxStorageItem(first.story.id, "script", "key", "值"),
		).toThrow(/scriptId/);
		expect(() =>
			store.setSandboxStorageItem(first.story.id, "chat", "key", "值", {
				scopeKind: "local",
			}),
		).toThrow(/scopeKind/);
		expect(() =>
			store.setSandboxStorageItem(first.story.id, "message", "key", "值", {
				nodeId: second.node.id,
			}),
		).toThrow(/story_id/);
		expect(() =>
			store.setSandboxStorageItem(first.story.id, "chat", "key", "值", {
				nodeId: second.node.id,
			}),
		).toThrow(/story_id/);
		expect(() =>
			store.setSandboxStorageItem(first.story.id, "script", "key", "值", {
				nodeId: second.node.id,
				scriptId: "script-1",
			}),
		).toThrow(/story_id/);

		store.setSandboxStorageItem(first.story.id, "chat", "key", "值", {
			nodeId: first.node.id,
		});
		expect(() =>
			store.extensionDb
				.prepare("UPDATE sandbox_storage SET node_id = ? WHERE story_id = ?")
				.run(second.node.id, first.story.id),
		).toThrow(/story_id/);
	});

	it("按作用域清空并保留旧调用兼容性", () => {
		const { store } = openTempStore();
		const { story, node } = createStoryWithNode(store);
		store.setSandboxStorageItem(story.id, "local", "key", "值");
		store.setSandboxStorageItem(story.id, "session", "key", "值");
		store.setSandboxStorageItem(story.id, "message", "key", "值", {
			nodeId: node.id,
		});

		store.clearSandboxStorage(story.id, "local");
		expect(store.listSandboxStorage(story.id, "local")).toEqual([]);
		expect(store.listSandboxStorage(story.id, "session")).toHaveLength(1);
		store.clearSandboxStorage(story.id);
		expect(store.listSandboxStorage(story.id)).toEqual([]);
		expect(store.getSandboxStorageUsageBytes(story.id)).toBe(0);
	});
});
