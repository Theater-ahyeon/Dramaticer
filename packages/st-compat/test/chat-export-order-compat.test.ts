import { StoryStore } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type ChatImportResult,
	exportChatDocument,
	importChatToStore,
	parseChatJsonl,
} from "../src/index.js";

const A_TEXT = "候选A正文";
const B_TEXT = "候选B正文";
const C_TEXT = "候选C正文";
const EDITED_TEXT = "编辑后的主回复正文";

const HEADER = {
	user_name: "合成用户",
	character_name: "合成角色",
	chat_metadata: { header_keep: "HEADER_META_KEEP" },
	header_extension: { keep: "HEADER_UNKNOWN_KEEP" },
};

const BASE_MESSAGE = {
	name: "合成用户",
	is_user: true,
	is_system: false,
	mes: "基础用户消息",
	send_date: "2024-01-01T00:00:00.000Z",
	variables: [{ stat_data: { base: "B0" } }],
};

function openStore(): StoryStore {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	return store;
}

async function importMessages(
	store: StoryStore,
	storyId: string,
	messages: readonly Record<string, unknown>[],
) {
	const content = `${[HEADER, ...messages].map((item) => JSON.stringify(item)).join("\n")}\n`;
	return importChatToStore(store, parseChatJsonl([content]), { storyId });
}

function exportedRaw(
	store: StoryStore,
	storyId: string,
	source?: ChatImportResult["document"],
): Record<string, unknown> {
	const exported = exportChatDocument(store, {
		storyId,
		...(source === undefined ? {} : { source }),
	});
	const raw = exported.messages.at(-1)?.raw;
	if (raw === undefined) throw new Error("导出缺少消息");
	return raw;
}

function addPickState(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	pick: string,
): void {
	store.appendStateDiff({
		storyId,
		nodeId,
		path: ["mvu", "stat_data", "pick"],
		op: "set",
		value: pick,
		source: "test",
	});
}

function requireNodeId(store: StoryStore, nodeId: string): string {
	const node = store.getNode(nodeId);
	if (node === null) throw new Error(`缺少合成节点 ${nodeId}`);
	return node.id;
}

describe("聊天 JSONL 导出的顺序兼容", () => {
	it("旧库存量：导入下标按数字排序在前，原生 UUID 兄弟按原生相对顺序在后", () => {
		const store = openStore();
		const storyId = "legacy-order";
		store.createStory({ id: storyId, title: "旧库存量" });
		const root = store.appendNode({
			id: "legacy-root",
			storyId,
			parentId: null,
			role: "user",
			raw: "基础用户消息",
			createdAt: "2023-01-01T00:00:00.000Z",
		});
		const nativeAId = "11111111-1111-4111-8111-111111111111";
		const nativeBId = "22222222-2222-4222-8222-222222222222";
		const cId = `${storyId}:m0:s2`;
		const aId = `${storyId}:m0:s0`;
		const bId = `${storyId}:m0:s1`;
		const specs = [
			{
				id: nativeAId,
				raw: "原生甲正文",
				pick: "NATIVE_A",
				createdAt: "2024-01-02T00:00:00.000Z",
			},
			{
				id: cId,
				raw: C_TEXT,
				pick: "C",
				createdAt: "2025-01-01T00:00:00.000Z",
			},
			{
				id: aId,
				raw: A_TEXT,
				pick: "A",
				createdAt: "2025-01-01T00:00:00.000Z",
			},
			{
				id: bId,
				raw: B_TEXT,
				pick: "B",
				createdAt: "2025-01-01T00:00:00.000Z",
			},
			{
				id: nativeBId,
				raw: "原生乙正文",
				pick: "NATIVE_B",
				createdAt: "2024-01-01T00:00:00.000Z",
			},
		];
		for (const spec of specs) {
			store.appendNode({
				id: spec.id,
				storyId,
				parentId: root.id,
				role: "assistant",
				raw: spec.raw,
				createdAt: spec.createdAt,
			});
			addPickState(store, storyId, spec.id, spec.pick);
		}

		const expectedSwipes = [A_TEXT, B_TEXT, C_TEXT, "原生乙正文", "原生甲正文"];
		const expectedVariables = [
			{ stat_data: { pick: "A" } },
			{ stat_data: { pick: "B" } },
			{ stat_data: { pick: "C" } },
			{ stat_data: { pick: "NATIVE_B" } },
			{ stat_data: { pick: "NATIVE_A" } },
		];
		const selections = [
			{ id: cId, raw: C_TEXT, index: 2 },
			{ id: aId, raw: A_TEXT, index: 0 },
			{ id: bId, raw: B_TEXT, index: 1 },
			{ id: nativeBId, raw: "原生乙正文", index: 3 },
			{ id: nativeAId, raw: "原生甲正文", index: 4 },
		];
		for (const selection of selections) {
			store.setHead(storyId, requireNodeId(store, selection.id));
			const raw = exportedRaw(store, storyId);
			expect(raw.swipes).toEqual(expectedSwipes);
			expect(raw.variables).toEqual(expectedVariables);
			expect(raw.swipe_id).toBe(selection.index);
			expect(raw.mes).toBe(selection.raw);
		}
	});

	it("无导入下标的原生兄弟维持原生相对顺序", () => {
		const store = openStore();
		const storyId = "native-order";
		store.createStory({ id: storyId, title: "原生兄弟" });
		const root = store.appendNode({
			id: "native-root",
			storyId,
			parentId: null,
			role: "user",
			raw: "基础用户消息",
		});
		const n1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
		const n2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
		const n3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
		const specs = [
			{
				id: n1,
				raw: "原生一",
				pick: "ONE",
				createdAt: "2025-01-02T00:00:00.000Z",
			},
			{
				id: n2,
				raw: "原生二",
				pick: "TWO",
				createdAt: "2025-01-01T00:00:00.000Z",
			},
			{
				id: n3,
				raw: "原生三",
				pick: "THREE",
				createdAt: "2025-01-03T00:00:00.000Z",
			},
		];
		for (const spec of specs) {
			store.appendNode({
				id: spec.id,
				storyId,
				parentId: root.id,
				role: "assistant",
				raw: spec.raw,
				createdAt: spec.createdAt,
			});
			addPickState(store, storyId, spec.id, spec.pick);
		}
		store.setHead(storyId, requireNodeId(store, n1));
		const raw = exportedRaw(store, storyId);
		expect(raw.swipes).toEqual(["原生二", "原生一", "原生三"]);
		expect(raw.variables).toEqual([
			{ stat_data: { pick: "TWO" } },
			{ stat_data: { pick: "ONE" } },
			{ stat_data: { pick: "THREE" } },
		]);
		expect(raw.swipe_id).toBe(1);
		expect(raw.mes).toBe("原生一");
	});

	it("带 source 导出保留原 mes 不等于选中 swipe 的关系且不被旧变量覆盖", async () => {
		const store = openStore();
		const swipeInfo = [
			{ send_date: "2024-02-01T00:00:01.000Z", extra: { reasoning: "A_INFO" } },
			null,
			{
				send_date: "2024-02-01T00:00:03.000Z",
				extra: { reasoning: "C_INFO" },
				ext_flag: { c: 3 },
			},
		];
		const imported = await importMessages(store, "source-edited", [
			BASE_MESSAGE,
			{
				name: "合成角色",
				is_user: false,
				is_system: false,
				mes: EDITED_TEXT,
				swipe_id: 2,
				swipes: [A_TEXT, B_TEXT, C_TEXT],
				variables: [
					{ stat_data: { base: "B0", pick: "A" } },
					{ stat_data: { base: "B0", pick: "B" } },
					{ stat_data: { base: "B0", pick: "C" } },
				],
				swipe_info: swipeInfo,
				custom_message_field: { keep: "MSG_UNKNOWN_KEEP" },
				send_date: "2024-02-01T00:00:03.000Z",
			},
		]);
		const selectedNodeId = imported.mainPathNodeIds[1] as string;
		store.appendStateDiff({
			storyId: "source-edited",
			nodeId: selectedNodeId,
			path: ["mvu", "stat_data", "pick"],
			op: "set",
			value: "C_CURRENT",
			source: "test",
		});
		const raw = exportedRaw(store, "source-edited", imported.document);
		expect(raw.mes).toBe(EDITED_TEXT);
		expect(raw.swipe_id).toBe(2);
		expect(raw.swipes).toEqual([A_TEXT, B_TEXT, C_TEXT]);
		expect(raw.variables).toEqual([
			{ stat_data: { base: "B0", pick: "A" } },
			{ stat_data: { base: "B0", pick: "B" } },
			{ stat_data: { base: "B0", pick: "C_CURRENT" } },
		]);
		expect(raw.swipe_info).toEqual(swipeInfo);
		expect(raw.custom_message_field).toEqual({ keep: "MSG_UNKNOWN_KEEP" });
	});

	it("带 source 导出在重试同文与分支切换时不将旧候选正文或旧变量写入错误位置", async () => {
		const store = openStore();
		const storyId = "source-retry";
		const imported = await importMessages(store, storyId, [
			BASE_MESSAGE,
			{
				name: "合成角色",
				is_user: false,
				is_system: false,
				mes: C_TEXT,
				swipe_id: 2,
				swipes: [A_TEXT, B_TEXT, C_TEXT],
				variables: [
					{ stat_data: { base: "B0", pick: "A" } },
					{ stat_data: { base: "B0", pick: "B" } },
					{ stat_data: { base: "B0", pick: "C" } },
				],
				send_date: "2024-02-01T00:00:03.000Z",
			},
		]);
		const parentId = imported.mainPathNodeIds[0] as string;
		const cId = imported.mainPathNodeIds[1] as string;
		addPickState(store, storyId, cId, "C_CURRENT");
		const retryId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
		store.appendNode({
			id: retryId,
			storyId,
			parentId,
			role: "assistant",
			raw: C_TEXT,
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		const prefix = imported.mainPathNodeIds[1]?.split(":m1:")[0] ?? "";
		const aId = `${prefix}:m1:s0`;
		const bId = `${prefix}:m1:s1`;
		const selections = [
			{ id: aId, raw: A_TEXT, index: 0 },
			{ id: bId, raw: B_TEXT, index: 1 },
			{ id: cId, raw: C_TEXT, index: 2 },
			{ id: retryId, raw: C_TEXT, index: 3 },
		];
		const expectedSwipes = [A_TEXT, B_TEXT, C_TEXT, C_TEXT];
		const expectedVariables = [
			{ stat_data: { base: "B0", pick: "A" } },
			{ stat_data: { base: "B0", pick: "B" } },
			{ stat_data: { base: "B0", pick: "C_CURRENT" } },
			{ stat_data: { base: "B0" } },
		];
		for (const selection of selections) {
			store.setHead(storyId, requireNodeId(store, selection.id));
			const raw = exportedRaw(store, storyId, imported.document);
			expect(raw.swipes).toEqual(expectedSwipes);
			expect(raw.variables).toEqual(expectedVariables);
			expect(raw.swipe_id).toBe(selection.index);
			expect(raw.mes).toBe(selection.raw);
			const swipes = raw.swipes as string[];
			const swipeId = raw.swipe_id as number;
			expect(swipes[swipeId]).toBe(raw.mes);
			const variables = raw.variables as { stat_data?: { pick?: string } }[];
			expect(variables[2]?.stat_data?.pick).toBe("C_CURRENT");
		}
	});
});
