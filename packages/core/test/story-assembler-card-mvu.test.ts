import { describe, expect, it } from "vitest";
import { StoryPluginAssembler, updateStoryPluginScope } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("故事装配器的原卡 MVU 变量槽位", () => {
	it("酒馆全兼容下存在原卡 MVU 变量时必须装配 situation 并带入卡的变量", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "回澜夜邮" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: "a1",
				path: ["mvu", "回澜邮局", "书签"],
				op: "set",
				value: "听潮钟",
				source: "settler",
			},
		]);
		updateStoryPluginScope(store, "s1", { profileId: "full-st-verbatim" });
		const scope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是邮局掌柜。",
		});
		expect(scope.providers.situation).toBeDefined();
		const content = await scope.providers.situation?.provide({
			slot: "situation",
			storyId: "s1",
			nodeId: "a1",
			switches: {},
			state: undefined,
		});
		expect(JSON.stringify(content)).toContain("卡的变量");
		expect(JSON.stringify(content)).toContain("听潮钟");
		await scope.dispose();
	});

	it("原生记忆模式下行为不变：仍装配 situation 并保留局面行", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "旧宅" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "门厅里只剩一盏灯。",
		});
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: "a1",
				path: ["time", "current"],
				op: "set",
				value: "雨夜",
				source: "model",
			},
		]);
		const scope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是守夜人。",
		});
		expect(scope.providers.situation).toBeDefined();
		const content = await scope.providers.situation?.provide({
			slot: "situation",
			storyId: "s1",
			nodeId: "a1",
			switches: {},
			state: undefined,
		});
		expect(JSON.stringify(content)).toContain("此刻局面");
		expect(JSON.stringify(content)).toContain("时间地点：雨夜");
		await scope.dispose();
	});

	it("无原卡 MVU 能力时不装配 situation", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "旧宅" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		updateStoryPluginScope(store, "s1", {
			profileId: "full-st-verbatim",
			switches: { "compat.st-mvu": false },
		});
		const scope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是守夜人。",
		});
		expect(scope.providers.situation).toBeUndefined();
		await scope.dispose();
	});

	it("scope 先装配、原卡变量后写入时，仍能带入卡的变量", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "回澜夜邮" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		updateStoryPluginScope(store, "s1", { profileId: "full-st-verbatim" });
		const scope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是邮局掌柜。",
		});
		const before = await scope.providers.situation?.provide({
			slot: "situation",
			storyId: "s1",
			nodeId: "a1",
			switches: {},
			state: undefined,
		});
		expect(before ?? null).toBeNull();
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: "a1",
				path: ["mvu", "回澜邮局", "书签"],
				op: "set",
				value: "听潮钟",
				source: "settler",
			},
		]);
		const after = await scope.providers.situation?.provide({
			slot: "situation",
			storyId: "s1",
			nodeId: "a1",
			switches: {},
			state: undefined,
		});
		expect(JSON.stringify(after)).toContain("卡的变量");
		expect(JSON.stringify(after)).toContain("听潮钟");
		await scope.dispose();
	});
});
