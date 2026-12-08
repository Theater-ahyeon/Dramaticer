import { StoryStore } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { buildStCardUiScript } from "../src/st-renderer/shim.js";
import {
	ST_WORLDBOOKS_ARCHIVE_KV_KEY,
	readArchivedWorldBooks,
} from "../src/subplugins/importer.js";
import { resolveStoryUserName } from "../src/subplugins/persona-name.js";
import { createStWorldbookPluginFactory } from "../src/subplugins/worldbook.js";

describe("Phase 2b：ST 生态 Persona 名字解析、世界书缓存与 EJS 真实消息角色", () => {
	it("resolveStoryUserName 优先命中已绑定人设库名称，其次解析自定义姓名，否则安全回退", () => {
		const store = StoryStore.open(":memory:");
		try {
			const story = store.createStory({ title: "测试" });
			expect(resolveStoryUserName(store, story.id, "玩家")).toBe("玩家");

			const persona = store.createPersona({
				name: "沈墨",
				description: "沉默寡言的古籍修复师",
			});
			store.updateStorySettings(story.id, { persona: persona.description });
			expect(resolveStoryUserName(store, story.id, "玩家")).toBe("沈墨");

			store.updateStorySettings(story.id, {
				persona: "姓名：顾清辞\n身份：旅人",
			});
			expect(resolveStoryUserName(store, story.id, "玩家")).toBe("顾清辞");

			store.updateStorySettings(story.id, { persona: "普通的自由描述文本" });
			expect(resolveStoryUserName(store, story.id, "你")).toBe("你");
		} finally {
			store.close();
		}
	});

	it("buildStCardUiScript 将解析后的 userName 注入沙箱 boot，替换 {{user}} 与 name1", () => {
		const script = buildStCardUiScript({
			storyId: "s1",
			nodeId: "n1",
			characterName: "林疏",
			userName: "沈墨",
			raw: "你好",
			mvu: {},
			scripts: [],
			events: {},
		});
		expect(script).toContain('"userName":"沈墨"');
		expect(script).toContain("boot.userName");
	});

	it("readArchivedWorldBooks 命中内容缓存且对更新后的 worldbooks 立即失效", () => {
		const store = StoryStore.open(":memory:");
		try {
			const story = store.createStory({ title: "世界书缓存测试" });
			store.setStoryValue(story.id, ST_WORLDBOOKS_ARCHIVE_KV_KEY, [
				{
					name: "主世界",
					raw: {
						entries: {
							"0": {
								uid: 0,
								key: ["钟楼"],
								comment: "钟楼设定",
								content: "欢迎 {{user}}",
								constant: true,
							},
						},
					},
				},
			]);
			const first = readArchivedWorldBooks(store, story.id);
			const second = readArchivedWorldBooks(store, story.id);
			expect(first).toBe(second);
			expect(first[0]?.entries[0]?.content).toBe("欢迎 {{user}}");

			store.setStoryValue(story.id, ST_WORLDBOOKS_ARCHIVE_KV_KEY, [
				{
					name: "主世界v2",
					raw: {
						entries: {
							"0": {
								uid: 0,
								key: ["钟楼"],
								comment: "钟楼设定",
								content: "新版 {{user}}",
								constant: true,
							},
						},
					},
				},
			]);
			const third = readArchivedWorldBooks(store, story.id);
			expect(third).not.toBe(first);
			expect(third[0]?.name).toBe("主世界v2");
		} finally {
			store.close();
		}
	});

	it("兼容世界书 EJS 模板收到按时间顺序且携带真实 node.role 的消息并替换绑定人设名 {{user}}", async () => {
		const store = StoryStore.open(":memory:");
		try {
			const story = store.createStory({ title: "EJS 角色测试" });
			const persona = store.createPersona({
				name: "沈墨",
				description: "钟楼守夜人",
			});
			store.updateStorySettings(story.id, {
				cardName: "林疏",
				persona: persona.description,
			});
			// 首楼为 assistant 开场白，第二楼为 user 回复
			const n0 = store.appendNode({
				storyId: story.id,
				parentId: null,
				role: "assistant",
				raw: "开场白内容",
			});
			const n1 = store.appendNode({
				storyId: story.id,
				parentId: n0.id,
				role: "user",
				raw: "玩家发言触发钟楼",
			});
			store.setHead(story.id, n1.id);
			store.setStoryValue(story.id, ST_WORLDBOOKS_ARCHIVE_KV_KEY, [
				{
					name: "测试书",
					raw: {
						entries: {
							"0": {
								uid: 0,
								key: ["钟楼"],
								comment: "角色校验",
								content:
									"访客={{user}} 首条角色=<%= getChatMessage(0, 'assistant') %> 末条用户=<%= getChatMessage(-1, 'user') %>",
								constant: true,
								position: 0,
							},
						},
					},
				},
			]);

			const factory = createStWorldbookPluginFactory();
			let slotProvider:
				| ((req: { storyId: string; nodeId: string | null }) => Promise<{
						messages: readonly { content: string }[];
				  } | null>)
				| null = null;
			factory.apply({
				store,
				storyId: story.id,
				registerSlot(name: string, spec: { provide: typeof slotProvider }) {
					if (name === "lore_constant") {
						slotProvider = spec.provide;
					}
				},
				registerTransportRewriter() {},
				registerTurnHook() {},
				registerAfterTurnHook() {},
				registerBackgroundJob() {},
				registerDirectionContributor() {},
				onDispose() {},
			} as never);

			if (slotProvider === null) {
				throw new Error("未注册 lore_constant 槽位");
			}
			const invokeSlot = slotProvider as (req: {
				storyId: string;
				nodeId: string | null;
			}) => Promise<{ messages: readonly { content: string }[] } | null>;
			const result = await invokeSlot({
				storyId: story.id,
				nodeId: n1.id,
			});
			const rendered = result?.messages[0]?.content ?? "";
			expect(rendered).toContain("访客=沈墨");
			expect(rendered).toContain("首条角色=开场白内容");
			expect(rendered).toContain("末条用户=玩家发言触发钟楼");
		} finally {
			store.close();
		}
	});
});
