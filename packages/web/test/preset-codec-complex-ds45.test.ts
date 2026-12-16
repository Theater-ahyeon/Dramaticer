import { describe, expect, it } from "vitest";
import {
	type PresetDraft,
	parsePresetJson,
	serializePresetJson,
} from "../src/features/studios/preset-codec";

const DEFINITION_COUNT = 411;
const ORDER_COUNT = 396;
const ENABLED_COUNT = 91;

function buildComplexPreset(name: string, marker: string) {
	const prompts: Record<string, unknown>[] = [];
	for (let index = 0; index < DEFINITION_COUNT; index += 1) {
		const sharedName =
			index === 1 || index === 2 || index === 3 || index === 400;
		const prompt: Record<string, unknown> = {
			identifier: `p-${index}`,
			name: sharedName ? "同名条目" : `条目-${index}`,
			content: index === 0 ? marker : `内容-${index}`,
		};
		if (index === 0) prompt.role = "system";
		if (index === 1) {
			prompt.role = "model";
			prompt.injection_position = 1;
			prompt.injection_depth = 0;
			prompt.x = { nested: [1, 0, "0", { keep: true }] };
			prompt.custom_prompt_field = "保留";
		}
		if (index === 2) prompt.role = "user";
		if (index === 3) prompt.role = "assistant";
		if (index === 400) prompt.extra_marker = true;
		prompts.push(prompt);
	}
	const order = Array.from({ length: ORDER_COUNT }, (_, index) => ({
		identifier: `p-${index}`,
		enabled: index < ENABLED_COUNT,
		...(index === 0 ? { order_extra: { kept: true } } : {}),
	}));
	return {
		name,
		temperature: "0",
		top_p: "0.6",
		top_k: "40",
		top_a: "0.5",
		min_p: "0.0",
		frequency_penalty: "0",
		presence_penalty: 0,
		repetition_penalty: "1.1",
		openai_max_context: "8192",
		openai_max_tokens: "1024",
		thinking_budget_tokens: "256",
		seed: "0",
		n: "1",
		reasoning_effort: "low",
		assistant_prefill: "从此刻继续",
		prompt_post_processing: "merge_consecutive",
		prompts,
		prompt_order: [
			{
				character_id: 100000,
				order: [
					{ identifier: "p-2", enabled: false },
					{ identifier: "p-1", enabled: true },
				],
			},
			{
				character_id: 100001,
				order,
				group_extra: "保留",
			},
			{
				character_id: 999,
				order: [{ identifier: "p-0", enabled: false }],
			},
		],
		自定义顶层: { keep: ["0", 0, null, { nested: true }] },
		extensions: { custom_extension: { value: "保留" } },
	};
}

function parseComplexDraft(): PresetDraft {
	const preset = buildComplexPreset("复杂预设A", "MARKER_A");
	return parsePresetJson(
		"complex-preset",
		preset.name,
		false,
		JSON.stringify(preset),
	);
}

describe("复杂预设编辑器保存（ds45）", () => {
	it("411 个定义、396 个顺序项、91 开 305 关保存不改保持原结构", () => {
		const preset = buildComplexPreset("复杂预设A", "MARKER_A");
		const draft = parseComplexDraft();
		expect(draft.prompts).toHaveLength(DEFINITION_COUNT);
		expect(draft.prompts.filter((prompt) => prompt.enabled)).toHaveLength(
			ENABLED_COUNT,
		);
		expect(draft.prompts.filter((prompt) => !prompt.enabled)).toHaveLength(
			DEFINITION_COUNT - ENABLED_COUNT,
		);
		expect(
			draft.prompts
				.filter((prompt) => prompt.name === "同名条目")
				.map((prompt) => prompt.identifier),
		).toEqual(["p-1", "p-2", "p-3", "p-400"]);
		const selectedGroup = preset.prompt_order[1];
		if (selectedGroup === undefined) throw new Error("缺少 100001 顺序组");
		expect(
			draft.prompts.slice(0, ORDER_COUNT).map((prompt) => prompt.identifier),
		).toEqual(selectedGroup.order.map((entry) => entry.identifier));

		const saved = JSON.parse(
			serializePresetJson({ ...draft, name: preset.name }),
		) as Record<string, unknown>;
		expect(saved).toEqual(preset);
		expect(saved.temperature).toBe("0");
		expect(saved.top_p).toBe("0.6");
		expect(saved.openai_max_tokens).toBe("1024");
		expect(saved.thinking_budget_tokens).toBe("256");
		const savedPrompts = saved.prompts;
		if (!Array.isArray(savedPrompts)) throw new Error("prompts 应为数组");
		expect(savedPrompts).toHaveLength(DEFINITION_COUNT);
		const savedB = savedPrompts[1] as Record<string, unknown>;
		expect(savedB).toMatchObject({
			identifier: "p-1",
			role: "model",
			injection_position: 1,
			injection_depth: 0,
			x: { nested: [1, 0, "0", { keep: true }] },
			custom_prompt_field: "保留",
		});
		const savedOrder = saved.prompt_order;
		if (!Array.isArray(savedOrder)) throw new Error("prompt_order 应为数组");
		expect(savedOrder).toHaveLength(3);
		const savedSelected = savedOrder[1] as Record<string, unknown>;
		expect(savedSelected.group_extra).toBe("保留");
		const savedEntries = savedSelected.order;
		if (!Array.isArray(savedEntries)) throw new Error("order 应为数组");
		expect(savedEntries).toHaveLength(ORDER_COUNT);
		expect(savedEntries[0]).toMatchObject({
			identifier: "p-0",
			enabled: true,
			order_extra: { kept: true },
		});
		expect(
			savedEntries.filter(
				(entry) =>
					typeof entry === "object" &&
					entry !== null &&
					"enabled" in entry &&
					entry.enabled === true,
			),
		).toHaveLength(ENABLED_COUNT);
	});

	it("仅修改同名的 p-1 内容：只更新该 identifier，其余字段与顺序原样保留", () => {
		const preset = buildComplexPreset("复杂预设A", "MARKER_A");
		const draft = parseComplexDraft();
		const edited: PresetDraft = {
			...draft,
			prompts: draft.prompts.map((prompt) =>
				prompt.identifier === "p-1"
					? { ...prompt, content: "修改后-p1" }
					: prompt,
			),
		};
		const saved = JSON.parse(
			serializePresetJson({ ...edited, name: preset.name }),
		) as Record<string, unknown>;
		const expected = {
			...preset,
			prompts: preset.prompts.map((prompt) =>
				prompt.identifier === "p-1"
					? { ...prompt, content: "修改后-p1" }
					: prompt,
			),
		};
		expect(saved).toEqual(expected);
		const savedPrompts = saved.prompts;
		if (!Array.isArray(savedPrompts)) throw new Error("prompts 应为数组");
		const savedP1 = savedPrompts[1] as Record<string, unknown>;
		const savedP2 = savedPrompts[2] as Record<string, unknown>;
		expect(savedP1.content).toBe("修改后-p1");
		expect(savedP1).toMatchObject({
			role: "model",
			injection_position: 1,
			injection_depth: 0,
			x: { nested: [1, 0, "0", { keep: true }] },
			custom_prompt_field: "保留",
		});
		expect(savedP2).toMatchObject({
			identifier: "p-2",
			name: "同名条目",
			role: "user",
			content: "内容-2",
		});
	});
});
