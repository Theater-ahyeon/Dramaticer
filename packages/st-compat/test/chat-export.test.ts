import { mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	StoryStore,
	readWritingEntries,
	writeWritingEntries,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	ST_AUTHOR_NOTE_ENTRY_ID,
	exportChatDocument,
	exportChatFile,
	exportChatJsonl,
	importChatFileToStore,
	importChatToStore,
	parseChatDocument,
	parseChatDocumentFile,
	parseChatJsonl,
	serializeChatJsonl,
	writeChatJsonlFile,
} from "../src/index.js";
import { snapshotAt } from "./store-replay.js";

const samplePath = fileURLToPath(
	new URL("./fixtures/chat-sample.jsonl", import.meta.url),
);
const importPath = fileURLToPath(
	new URL("./fixtures/chat-import.jsonl", import.meta.url),
);

function openStore(): StoryStore {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	return store;
}

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(
		join(dirname(fileURLToPath(import.meta.url)), ".tmp-chat-export-"),
	);
	onTestFinished(async () => {
		await rm(dir, {
			recursive: true,
			force: true,
			maxRetries: 3,
			retryDelay: 50,
		});
	});
	return dir;
}

describe("parseChatDocument 与序列化", () => {
	it("序列化后逐字节等于原文件，未知字段全部保留", async () => {
		const text = await readFile(samplePath, "utf8");
		const document = await parseChatDocument([text]);
		expect(document.header.raw).toMatchObject({
			header_extra: "保留",
			chat_metadata: { note_prompt: "备注", variables: { hp: 1 } },
		});
		expect(document.messages[0]?.raw).toMatchObject({
			unknown_message_field: { keep: true },
			swipe_info: [
				{ extra: { reasoning: "第一次推理" } },
				{ extra: { reasoning: "第二次推理" } },
			],
		});
		expect(serializeChatJsonl(document)).toBe(text);
		expect(await parseChatDocument([serializeChatJsonl(document)])).toEqual(
			document,
		);
	});

	it("写入文件后可以按文档重新解析", async () => {
		const dir = await tempDir();
		const path = join(dir, "chat.jsonl");
		const document = await parseChatDocumentFile(importPath);
		await writeChatJsonlFile(path, document);
		expect(await parseChatDocumentFile(path)).toEqual(document);
	});
});

describe("importChatToStore 的源文档", () => {
	it("返回的文档与解析结果一致", async () => {
		const store = openStore();
		const document = await parseChatDocumentFile(samplePath);
		const imported = await importChatFileToStore(store, samplePath, {
			storyId: "story-doc",
		});
		expect(imported.document).toEqual(document);
	});
});

describe("exportChatDocument", () => {
	it("保留嵌套空键和分支变量，只在空键变化时写入最近的父对象", async () => {
		const store = openStore();
		const start = { box: { "": "起始", n: 1 }, other: "留存" };
		const next = { ...start, box: { "": "起始", n: 2 } };
		const branch = { ...next, box: { n: 3 } };
		const selected = { ...next, box: { "": { "": 4 }, n: 4 } };
		const end = { ...selected, box: { n: 5 } };
		const content = [
			{ character_name: "记录员", user_name: "访客" },
			{ mes: "开场", variables: [start] },
			{ mes: "换页", variables: [next] },
			{
				mes: "选中",
				swipe_id: 1,
				swipes: ["另一种", "选中"],
				variables: [branch, selected],
			},
			{ mes: "继续", variables: [selected] },
			{ mes: "收起", variables: [end] },
		]
			.map((entry) => JSON.stringify(entry))
			.join("\n");
		const storyId = "nested-empty-key";
		await importChatToStore(store, parseChatJsonl([content]), { storyId });
		const paths = (i: number) =>
			store.getStateDiffs(`${storyId}:m${i}:s0`).map((d) => d.path);
		expect(paths(0)).toEqual([
			["mvu", "box"],
			["mvu", "other"],
		]);
		expect(paths(1)).toEqual([["mvu", "box", "n"]]);
		expect(paths(3)).toEqual([]);
		expect(paths(4)).toEqual([["mvu", "box"]]);
		const output = exportChatJsonl(store, { storyId });
		await importChatToStore(store, parseChatJsonl([output]), {
			storyId: "again",
		});
		for (const id of [storyId, "again"]) {
			for (const [suffix, value] of Object.entries({
				"m0:s0": start,
				"m1:s0": next,
				"m2:s0": branch,
				"m2:s1": selected,
				"m3:s0": selected,
				"m4:s0": end,
			})) {
				expect(store.getStateSnapshot(`${id}:${suffix}`).state).toEqual({
					mvu: value,
				});
			}
		}
	});

	it("带源文档时导出与导入原文一致，原文不变", async () => {
		const store = openStore();
		const imported = await importChatFileToStore(store, samplePath, {
			storyId: "story-roundtrip",
		});
		const exported = exportChatDocument(store, {
			storyId: "story-roundtrip",
			source: imported.document,
		});
		expect(exported).toEqual(imported.document);
		expect(serializeChatJsonl(exported)).toBe(
			serializeChatJsonl(imported.document),
		);
		expect(store.getNode("story-roundtrip:m0:s1")?.raw).toBe(
			imported.document.messages[0]?.text,
		);
	});

	it("不带源文档时按 store 生成消息、swipe 与变量快照", async () => {
		const store = openStore();
		await importChatFileToStore(store, importPath, {
			storyId: "story-store",
		});
		const exported = exportChatDocument(store, { storyId: "story-store" });
		expect(exported.header.characterName).toBe("角色");
		expect(exported.header.userName).toBe("用户");
		expect(exported.header.chatMetadata).toEqual({ variables: { hp: 100 } });
		expect(exported.messages.map((message) => message.text)).toEqual([
			"开场",
			"攻击",
			"当前二",
			"无变量更新",
			"收尾",
		]);
		expect(exported.messages[2]?.swipes.map((swipe) => swipe.text)).toEqual([
			"分支一",
			"当前二",
		]);
		expect(exported.messages[2]?.swipeId).toBe(1);
		expect(exported.messages[0]?.variables).toEqual({
			stat_data: { hp: 100, mood: "平静" },
			flags: [],
		});
		expect(exported.messages[2]?.swipes[0]?.variables).toEqual({
			stat_data: { hp: 95 },
			flags: ["战斗"],
		});
		expect(exported.messages[2]?.swipes[1]?.variables).toEqual({
			stat_data: { hp: 80, mood: "受伤" },
			flags: ["战斗"],
			loot: { item: "剑", n: 2 },
		});
	});

	it("重新导入导出的记录后楼层、swipe 与状态快照不变", async () => {
		const store = openStore();
		await importChatFileToStore(store, importPath, { storyId: "first" });
		const exported = exportChatJsonl(store, { storyId: "first" });

		const roundTrip = openStore();
		const imported = await importChatToStore(
			roundTrip,
			parseChatJsonl([exported]),
			{ storyId: "roundtrip" },
		);

		expect(imported.mainPathNodeIds).toEqual([
			"roundtrip:m0:s0",
			"roundtrip:m1:s0",
			"roundtrip:m2:s1",
			"roundtrip:m3:s0",
			"roundtrip:m4:s0",
		]);
		expect(snapshotAt(roundTrip, "roundtrip:m0:s0")).toEqual(
			snapshotAt(store, "first:m0:s0"),
		);
		expect(snapshotAt(roundTrip, "roundtrip:m2:s0")).toEqual(
			snapshotAt(store, "first:m2:s0"),
		);
		expect(snapshotAt(roundTrip, "roundtrip:m2:s1")).toEqual(
			snapshotAt(store, "first:m2:s1"),
		);
		expect(snapshotAt(roundTrip, "roundtrip:m4:s0")).toEqual(
			snapshotAt(store, "first:m4:s0"),
		);
	});

	it("store 里新增的 mvu 事实会进入导出的变量快照", async () => {
		const store = openStore();
		await importChatFileToStore(store, importPath, { storyId: "story-live" });
		store.appendStateDiff({
			storyId: "story-live",
			nodeId: "story-live:m4:s0",
			path: ["mvu", "stat_data", "hp"],
			op: "set",
			value: 5,
			source: "settler",
		});
		const exported = exportChatDocument(store, { storyId: "story-live" });
		expect(exported.messages[4]?.variables).toMatchObject({
			stat_data: { hp: 5 },
		});
	});

	it("导出文件可以重新解析", async () => {
		const store = openStore();
		await importChatFileToStore(store, importPath, { storyId: "story-file" });
		const dir = await tempDir();
		const path = join(dir, "exported.jsonl");
		await exportChatFile(store, path, { storyId: "story-file" });
		const document = await parseChatDocumentFile(path);
		expect(document.header.characterName).toBe("角色");
		expect(document.messages.map((message) => message.text)).toEqual([
			"开场",
			"攻击",
			"当前二",
			"无变量更新",
			"收尾",
		]);
	});

	it("未知故事与空故事直接报错", async () => {
		const store = openStore();
		expect(() => exportChatDocument(store, { storyId: "missing" })).toThrow(
			"故事不存在",
		);
		store.createStory({ id: "empty", title: "空故事" });
		expect(() => exportChatDocument(store, { storyId: "empty" })).toThrow(
			"故事还没有楼层",
		);
	});

	it("不带源文档时无损往返 note_prompt、编辑后的作者注释、swipes 与 mvu 变量", async () => {
		const store = openStore();
		const imported = await importChatFileToStore(store, samplePath, {
			storyId: "note-roundtrip",
		});
		expect(imported.authorNoteImported).toBe(true);

		const unedited = exportChatDocument(store, { storyId: "note-roundtrip" });
		expect(unedited.header.userName).toBe("测试用户");
		expect(unedited.header.characterName).toBe("测试角色");
		expect(unedited.header.chatMetadata).toEqual({
			note_prompt: "备注",
			variables: { hp: 1 },
		});
		expect(unedited.header.raw.header_extra).toBe("保留");
		expect(unedited.messages[0]?.swipes.map((s) => s.text)).toEqual([
			"第一条 swipe",
			"第二条 swipe 的正文",
		]);
		expect(unedited.messages[0]?.swipeId).toBe(1);
		expect(unedited.messages[0]?.variables).toEqual({
			stat_data: { hp: 12 },
		});

		// 修改 st:author-note 后导出，chat_metadata 反映最新编辑。
		const entries = readWritingEntries(store, "note-roundtrip");
		writeWritingEntries(
			store,
			"note-roundtrip",
			entries.map((item) =>
				item.id === ST_AUTHOR_NOTE_ENTRY_ID
					? {
							...item,
							content: "改写后的作者注释",
							role: "user",
							placement: "before-history",
							depth: 0,
						}
					: item,
			),
		);
		const edited = exportChatDocument(store, { storyId: "note-roundtrip" });
		expect(edited.header.chatMetadata).toEqual({
			note_prompt: "改写后的作者注释",
			note_position: 2,
			note_depth: 4,
			note_role: 1,
			variables: { hp: 1 },
		});

		// 禁用 st:author-note 后导出，note_prompt 清空。
		writeWritingEntries(
			store,
			"note-roundtrip",
			entries.map((item) =>
				item.id === ST_AUTHOR_NOTE_ENTRY_ID
					? { ...item, enabled: false }
					: item,
			),
		);
		const disabled = exportChatDocument(store, { storyId: "note-roundtrip" });
		expect(disabled.header.chatMetadata).toMatchObject({
			note_prompt: "",
			variables: { hp: 1 },
		});

		// 删除 st:author-note 后导出，note_prompt 也清空。
		writeWritingEntries(store, "note-roundtrip", []);
		const deleted = exportChatDocument(store, { storyId: "note-roundtrip" });
		expect(deleted.header.chatMetadata).toMatchObject({
			note_prompt: "",
			variables: { hp: 1 },
		});
	});

	it("原生故事没有导入聊天头时导出回退默认用户名", () => {
		const store = openStore();
		store.createStory({ id: "native", title: "原生故事" });
		store.appendNode({
			storyId: "native",
			parentId: null,
			role: "assistant",
			raw: "开场白。",
		});
		const exported = exportChatDocument(store, { storyId: "native" });
		expect(exported.header.characterName).toBe("原生故事");
		expect(exported.header.userName).toBe("User");
		expect(exported.messages.map((m) => m.text)).toEqual(["开场白。"]);
	});

	it("OOC 保真：纯 director_cue 不冒充普通 is_user，可逆标记并在导回时还原 director_cue 与 ooc_directive", async () => {
		const store = openStore();
		store.createStory({ id: "ooc-story", title: "OOC 保真" });
		const n0 = store.appendNode({
			storyId: "ooc-story",
			parentId: null,
			role: "assistant",
			raw: "风雪敲窗。",
		});
		const n1 = store.appendNode({
			storyId: "ooc-story",
			parentId: n0.id,
			role: "user",
			raw: "请加快这一场的节奏。",
		});
		store.saveNodeMetadata({
			storyId: "ooc-story",
			nodeId: n1.id,
			turnKind: "director_cue",
			oocDirective: "请加快这一场的节奏。",
		});
		const n2 = store.appendNode({
			storyId: "ooc-story",
			parentId: n1.id,
			role: "assistant",
			raw: "门外忽传急促马蹄声。",
		});
		const n3 = store.appendNode({
			storyId: "ooc-story",
			parentId: n2.id,
			role: "user",
			raw: "我起身握住剑柄。",
		});
		store.saveNodeMetadata({
			storyId: "ooc-story",
			nodeId: n3.id,
			turnKind: "normal",
			oocDirective: "保持克制冷峻口吻",
		});

		// 默认导出保留可逆 OOC 标记，且纯 director_cue 标为 is_user: false, is_system: true
		const exported = exportChatDocument(store, { storyId: "ooc-story" });
		expect(exported.messages).toHaveLength(4);
		expect(exported.messages[1]?.isUser).toBe(false);
		expect(exported.messages[1]?.isSystem).toBe(true);
		expect(exported.messages[1]?.raw.extra).toEqual({
			dramaticer: {
				turnKind: "director_cue",
				oocDirective: "请加快这一场的节奏。",
			},
		});
		expect(exported.messages[3]?.isUser).toBe(true);
		expect(exported.messages[3]?.isSystem).toBe(false);
		expect(exported.messages[3]?.raw.extra).toEqual({
			dramaticer: {
				turnKind: "normal",
				oocDirective: "保持克制冷峻口吻",
			},
		});

		// 可选排除纯 OOC 导演提示楼层
		const withoutCues = exportChatDocument(store, {
			storyId: "ooc-story",
			excludeDirectorCues: true,
		});
		expect(withoutCues.messages.map((m) => m.text)).toEqual([
			"风雪敲窗。",
			"门外忽传急促马蹄声。",
			"我起身握住剑柄。",
		]);

		// 重新导入后准确还原 director_cue 角色与 oocDirective
		const restoredStore = openStore();
		const jsonl = serializeChatJsonl(exported);
		const imported = await importChatToStore(
			restoredStore,
			parseChatJsonl([jsonl]),
			{ storyId: "ooc-restored" },
		);
		expect(imported.mainPathNodeIds).toHaveLength(4);
		const restoredCueId = imported.mainPathNodeIds[1] as string;
		const restoredNoteId = imported.mainPathNodeIds[3] as string;
		expect(restoredStore.getNode(restoredCueId)?.role).toBe("user");
		expect(restoredStore.getNodeMetadata(restoredCueId)).toMatchObject({
			turnKind: "director_cue",
			oocDirective: "请加快这一场的节奏。",
		});
		expect(restoredStore.getNode(restoredNoteId)?.role).toBe("user");
		expect(restoredStore.getNodeMetadata(restoredNoteId)).toMatchObject({
			oocDirective: "保持克制冷峻口吻",
		});
		expect(
			restoredStore.getNodeMetadata(restoredNoteId)?.turnKind,
		).toBeUndefined();
	});
});
