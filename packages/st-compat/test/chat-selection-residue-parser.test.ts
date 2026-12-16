import { describe, expect, it } from "vitest";
import type { StChatEntry, StChatMessage } from "../src/index.js";
import { parseChatDocument, parseChatJsonl } from "../src/index.js";

const HEADER = {
	user_name: "合成用户",
	character_name: "残留下标角色",
	chat_metadata: {},
};

const TEXTS = [
	"残留下标候选甲_MARK",
	"残留下标唯一匹配_MARK",
	"残留下标候选丙_MARK",
] as const;

const VARIABLES = [
	{ stat_data: { base: "B0", lane: "A" } },
	{ stat_data: { base: "B0", lane: "B" } },
	{ stat_data: { base: "B0", lane: "C" } },
];

function jsonl(records: readonly Record<string, unknown>[]): string {
	return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

function residueMessage(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		name: "残留下标角色",
		is_user: false,
		is_system: false,
		mes: TEXTS[1],
		swipe_id: 3,
		swipes: [...TEXTS],
		variables: VARIABLES,
		send_date: "2026-01-01T00:00:01.000Z",
		...overrides,
	};
}

async function collect(
	entries: AsyncIterable<StChatEntry>,
): Promise<StChatEntry[]> {
	const result: StChatEntry[] = [];
	for await (const entry of entries) result.push(entry);
	return result;
}

function messageAt(
	entries: readonly StChatEntry[],
	index: number,
): StChatMessage {
	const messageEntry = entries[index + 1];
	if (messageEntry?.kind !== "message") throw new Error("缺少消息");
	return messageEntry.message;
}

describe("下标残留聊天的默认严格解析", () => {
	it("默认 parseChatJsonl 与 parseChatDocument 对越界项仍严格拒绝", async () => {
		const content = jsonl([HEADER, residueMessage()]);
		await expect(collect(parseChatJsonl([content]))).rejects.toThrow();
		await expect(parseChatDocument([content])).rejects.toThrow();
		await expect(
			collect(parseChatJsonl([content], { strictSwipeId: true })),
		).rejects.toThrow();
	});

	it("strictSwipeId:false 保持原义：swipeId 记为 null，不推断匹配项", async () => {
		const content = jsonl([HEADER, residueMessage()]);
		const entries = await collect(
			parseChatJsonl([content], { strictSwipeId: false }),
		);
		const message = messageAt(entries, 0);
		expect(message.swipeId).toBeNull();
		expect(message.text).toBe(TEXTS[1]);
		expect(message.swipes.map((swipe) => swipe.text)).toEqual([...TEXTS]);
		expect(message.variables).toEqual(VARIABLES[0]);
		expect(message.raw.swipe_id).toBe(3);

		const document = await parseChatDocument([content], {
			strictSwipeId: false,
		});
		expect(document.messages[0]?.swipeId).toBeNull();
		expect(document.messages[0]?.text).toBe(TEXTS[1]);
	});

	it("正常范围内的 swipe_id 即使 mes 被编辑也不改写", async () => {
		const content = jsonl([
			HEADER,
			residueMessage({
				swipe_id: 1,
				mes: "编辑后的正文_MARK",
			}),
		]);
		const document = await parseChatDocument([content]);
		const message = document.messages[0];
		expect(message?.swipeId).toBe(1);
		expect(message?.text).toBe("编辑后的正文_MARK");
		expect(message?.swipes.map((swipe) => swipe.text)).toEqual([...TEXTS]);
		expect(message?.variables).toEqual(VARIABLES[1]);
	});

	it("错误 JSON 与非法整数 swipe_id 仍被默认严格解析拒绝", async () => {
		await expect(parseChatDocument(["{bad-json\n"])).rejects.toThrow();
		for (const swipeId of [-1, 1.5, "1", true]) {
			await expect(
				parseChatDocument([
					jsonl([HEADER, residueMessage({ swipe_id: swipeId })]),
				]),
			).rejects.toThrow();
		}
	});
});
