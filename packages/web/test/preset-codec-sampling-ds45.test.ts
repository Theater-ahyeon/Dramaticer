import { describe, expect, it } from "vitest";
import {
	type PresetDraft,
	parsePresetJson,
	serializePresetJson,
} from "../src/features/studios/preset-codec";

function parseObject(text: string): Record<string, unknown> {
	const value: unknown = JSON.parse(text);
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("预期 JSON 对象");
	}
	return value as Record<string, unknown>;
}

function roundTrip(
	input: Record<string, unknown>,
	options: { readonly rename?: string } = {},
): {
	readonly saved: Record<string, unknown>;
	readonly draft: PresetDraft;
} {
	const draft = parsePresetJson(
		"sampling-preset",
		String(input.name ?? "采样预设"),
		false,
		JSON.stringify(input),
	);
	const nextDraft =
		options.rename === undefined ? draft : { ...draft, name: options.rename };
	return {
		saved: parseObject(serializePresetJson(nextDraft)),
		draft,
	};
}

describe("预设编辑器保留采样原始值（ds45）", () => {
	it("合理字符串、未知字段与禁用条目保存不改保持原件", () => {
		const input = {
			name: "字符串采样",
			temperature: "0.4",
			top_p: "0.6",
			frequency_penalty: "0.25",
			presence_penalty: "0.3",
			top_k: "40",
			min_p: "0.05",
			thinking_budget_tokens: "256",
			prompt_post_processing: "merge_consecutive",
			custom_sampling: { keep: ["0", 0, null, { nested: true }] },
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "启用条目",
				},
				{
					identifier: "disabled",
					name: "禁用条目",
					role: "user",
					content: "禁用内容",
					enabled: true,
				},
			],
			prompt_order: [
				{
					character_id: 100001,
					order: [
						{ identifier: "main", enabled: true },
						{ identifier: "disabled", enabled: false },
					],
				},
			],
		};
		const { saved, draft } = roundTrip(input);
		expect(saved).toEqual(input);
		expect(
			draft.prompts.find((item) => item.identifier === "disabled")?.enabled,
		).toBe(false);
	});

	it("显式 0 与数值/字符串混用保存不改不丢失", () => {
		const input = {
			name: "零值采样",
			temperature: "0",
			top_p: 0,
			frequency_penalty: "0",
			presence_penalty: "0.0",
			top_a: 0,
			seed: "0",
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "零值条目",
				},
			],
			prompt_order: [
				{
					character_id: 100001,
					order: [{ identifier: "main", enabled: true }],
				},
			],
		};
		const { saved } = roundTrip(input);
		expect(saved).toEqual(input);
	});

	it("非法字符串、缺省字段与未知参数保存不改并保持缺省", () => {
		const input = {
			name: "非法采样",
			top_p: "abc",
			frequency_penalty: "not-a-number",
			custom_sampling: { keep: true },
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "非法值条目",
				},
			],
			prompt_order: [
				{
					character_id: 100001,
					order: [{ identifier: "main", enabled: true }],
				},
			],
		};
		const { saved } = roundTrip(input);
		expect(saved).toEqual(input);
		expect(Object.hasOwn(saved, "presence_penalty")).toBe(false);
		expect(Object.hasOwn(saved, "thinking_budget_tokens")).toBe(false);
	});

	it("仅改名称不把非法采样字符串改写或删除", () => {
		const input = {
			name: "非法采样改名前",
			top_p: "abc",
			frequency_penalty: "oops",
			prompts: [],
		};
		const { saved } = roundTrip(input, { rename: "非法采样改名后" });
		expect(saved).toEqual({
			...input,
			name: "非法采样改名后",
		});
	});
});
