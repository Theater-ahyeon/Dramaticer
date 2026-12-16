import { describe, expect, it } from "vitest";
import {
	type PresetDraft,
	parsePresetJson,
	serializePresetJson,
} from "../src/features/studios/preset-codec";

const SYNTHETIC_INPUT = {
	temperature: 0,
	top_p: 0.6,
	prompts: [
		{ identifier: "a", name: "同", content: "A" },
		{
			identifier: "b",
			name: "同",
			role: "model",
			content: "B",
			injection_position: 1,
			injection_depth: 0,
			x: 7,
		},
	],
	prompt_order: [
		{
			character_id: 100001,
			order: [
				{ identifier: "b", enabled: true },
				{ identifier: "a", enabled: false },
			],
		},
	],
};

function parseObject(text: string): Record<string, unknown> {
	const value: unknown = JSON.parse(text);
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("预期 JSON 对象");
	}
	return value as Record<string, unknown>;
}

function draftFrom(
	raw: unknown = SYNTHETIC_INPUT,
	name = "同预设",
): PresetDraft {
	return parsePresetJson("preset-1", name, false, JSON.stringify(raw));
}

function saveDraft(draft: PresetDraft): Record<string, unknown> {
	return parseObject(serializePresetJson(draft));
}

describe("预设编辑器保存合成输入（ds45）", () => {
	it("保存不改：零值、采样参数、未知字段、同名不同 ID 与 prompt_order 启用状态保持原件结构", () => {
		const saved = saveDraft(draftFrom());
		expect(saved.temperature).toBe(0);
		expect(saved.top_p).toBe(0.6);
		expect(saved).toEqual(SYNTHETIC_INPUT);
		expect(Object.hasOwn(saved, "name")).toBe(false);
	});

	it("显式改名对照：未改名保留原件缺 name，显式改名才写入 name", () => {
		const loaded = draftFrom(SYNTHETIC_INPUT, "同预设");
		const unchanged = saveDraft(loaded);
		expect(unchanged).toEqual(SYNTHETIC_INPUT);
		expect(Object.hasOwn(unchanged, "name")).toBe(false);
		const renamed = saveDraft({ ...loaded, name: "显式改名" });
		expect(renamed).toEqual({ ...SYNTHETIC_INPUT, name: "显式改名" });
		expect(renamed.name).toBe("显式改名");
	});

	it("仅改名称：只改变 name，其余字段与原件一致", () => {
		const saved = saveDraft({ ...draftFrom(), name: "改名预设" });
		expect(saved).toEqual({ ...SYNTHETIC_INPUT, name: "改名预设" });
	});

	it("仅改一条内容：按 identifier 更新同名条目并保留 b 的未知结构与顺序", () => {
		const draft = draftFrom();
		const edited: PresetDraft = {
			...draft,
			prompts: draft.prompts.map((prompt) =>
				prompt.identifier === "b" ? { ...prompt, content: "B2" } : prompt,
			),
		};
		const saved = saveDraft(edited);
		const expectedPrompts = [
			SYNTHETIC_INPUT.prompts[0],
			{ ...SYNTHETIC_INPUT.prompts[1], content: "B2" },
		];
		expect(saved).toEqual({
			...SYNTHETIC_INPUT,
			prompts: expectedPrompts,
		});
		expect(Object.hasOwn(saved, "name")).toBe(false);
		const prompts = saved.prompts;
		if (!Array.isArray(prompts)) throw new Error("prompts 应为数组");
		const savedA = parseObject(JSON.stringify(prompts[0]));
		const savedB = parseObject(JSON.stringify(prompts[1]));
		expect(savedA.identifier).toBe("a");
		expect(savedA.content).toBe("A");
		expect(savedB.identifier).toBe("b");
		expect(savedB.content).toBe("B2");
		expect(savedB.x).toBe(7);
	});

	it("多组 prompt_order 与顶层未知结构：保存不改后原样保留", () => {
		const multiGroupInput = {
			name: "多组预设",
			...SYNTHETIC_INPUT,
			prompt_order: [
				{
					character_id: 100000,
					order: [
						{ identifier: "a", enabled: true },
						{ identifier: "b", enabled: false },
					],
				},
				{
					character_id: 100001,
					order: [
						{ identifier: "b", enabled: true },
						{ identifier: "a", enabled: false },
					],
				},
				{
					character_id: 999,
					order: [{ identifier: "a", enabled: false }],
				},
			],
			自定义扩展: { 保留: [1, null, { nested: true }] },
		};
		const saved = saveDraft(draftFrom(multiGroupInput, "多组预设"));
		expect(saved).toEqual(multiGroupInput);
		const groups = saved.prompt_order;
		if (!Array.isArray(groups)) throw new Error("prompt_order 应为数组");
		expect(groups).toHaveLength(3);
	});

	it("字符串数字的零值与采样参数：保存不改不丢失", () => {
		const stringNumericInput = {
			name: "字符串数值",
			temperature: "0",
			top_p: "0.6",
		};
		const saved = saveDraft(draftFrom(stringNumericInput, "字符串数值"));
		expect(saved).toEqual(stringNumericInput);
	});
});
