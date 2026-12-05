import type { Entity } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import {
	attributeFloorParagraphs,
	extractSpeakableParagraphs,
} from "../src/tts-attribution.js";

function makeCharacter(
	id: string,
	name: string,
	aliases: readonly string[] = [],
): Entity {
	return {
		id,
		storyId: "s-1",
		kind: "character",
		name,
		description: "",
		source: "player",
		createdAt: "2026-01-01T00:00:00.000Z",
		aliases: [name, ...aliases],
	};
}

describe("零主模型开销 TTS 段落提取与确定性说话人归因", () => {
	it("extractSpeakableParagraphs 与 FloorProse 一致跳过非正文块并保持 1-based 编号", () => {
		const raw = [
			"<thinking>内部思考不朗读</thinking>",
			"第一段：夜雨敲窗。",
			"<旁白>第二段：街灯闪烁。\n第三段：屋檐滴水。</旁白>",
			"<状态栏>体力：80</状态栏>",
			"<选项>推门\n离开</选项>",
			"<background>巡防营换岗。</background>",
			"第四段：「有人来了。」",
		].join("\n");

		const paragraphs = extractSpeakableParagraphs(raw);
		expect(paragraphs).toEqual([
			{ paragraphIndex: 1, text: "第一段：夜雨敲窗。" },
			{ paragraphIndex: 2, text: "第二段：街灯闪烁。" },
			{ paragraphIndex: 3, text: "第三段：屋檐滴水。" },
			{ paragraphIndex: 4, text: "第四段：「有人来了。」" },
		]);
	});

	it("支持 CJK/ASCII 引号、前缀/后置说话标签、别名规范化、单角色旁白指代与双人轮替", () => {
		const lin = makeCharacter("e-lin", "林晚", ["小晚", "Lin-Wan"]);
		const shen = makeCharacter("e-shen", "沈墨", ["老沈"]);
		const raw = [
			"长街上雾气弥漫，青石板路湿滑难行。",
			"小晚叹了口气：「还是来迟了一步。」",
			"「先别急着进去。」沈墨按住她的肩。",
			"「门锁已经被人撬开了。」",
			"「那更得小心些。」",
			'LinWan: "Check the hallway first."',
			"林晚独自走进偏厅，点亮油灯。",
			"「这盏灯的油快见底了。」",
			"一阵冷风吹过，烛火摇曳。",
		].join("\n");

		const attributed = attributeFloorParagraphs(raw, [lin, shen]);
		expect(attributed).toHaveLength(9);

		expect(attributed[0]).toMatchObject({
			paragraphIndex: 1,
			speakerKind: "narrator",
			speakerName: "旁白",
			entityId: null,
			isDialogue: false,
		});
		expect(attributed[1]).toMatchObject({
			paragraphIndex: 2,
			speakerKind: "character",
			speakerName: "林晚",
			entityId: "e-lin",
			isDialogue: true,
		});
		expect(attributed[2]).toMatchObject({
			paragraphIndex: 3,
			speakerKind: "character",
			speakerName: "沈墨",
			entityId: "e-shen",
			isDialogue: true,
		});
		// 双人对话连续无标签引号：林晚 -> 沈墨 -> 林晚 -> 沈墨
		expect(attributed[3]).toMatchObject({
			paragraphIndex: 4,
			speakerKind: "character",
			speakerName: "林晚",
			entityId: "e-lin",
		});
		expect(attributed[4]).toMatchObject({
			paragraphIndex: 5,
			speakerKind: "character",
			speakerName: "沈墨",
			entityId: "e-shen",
		});
		// 标点/连字符归一化匹配 ("LinWan" -> "Lin-Wan")
		expect(attributed[5]).toMatchObject({
			paragraphIndex: 6,
			speakerKind: "character",
			speakerName: "林晚",
			entityId: "e-lin",
		});
		// 旁白单独提及林晚后，紧接的无标签引号归因于林晚
		expect(attributed[6]).toMatchObject({
			paragraphIndex: 7,
			speakerKind: "narrator",
			speakerName: "旁白",
		});
		expect(attributed[7]).toMatchObject({
			paragraphIndex: 8,
			speakerKind: "character",
			speakerName: "林晚",
			entityId: "e-lin",
		});
		expect(attributed[8]).toMatchObject({
			paragraphIndex: 9,
			speakerKind: "narrator",
			speakerName: "旁白",
			isDialogue: false,
		});
	});
});
