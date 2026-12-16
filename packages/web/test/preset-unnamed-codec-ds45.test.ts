import { describe, expect, it } from "vitest";
import {
	parsePresetJson,
	serializePresetJson,
} from "../src/features/studios/preset-codec";

function unnamedInput() {
	return {
		prompts: [
			{
				identifier: "main",
				name: "主体",
				role: "system",
				content: "UNNAMED_PRESET_MARKER",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [{ identifier: "main", enabled: true }],
			},
		],
		extensions: {
			custom_extension: { keep: ["0", 0, null, { nested: true }] },
		},
		任意扩展字段: { 保留: true },
	};
}

function parseObject(text: string): Record<string, unknown> {
	const value: unknown = JSON.parse(text);
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("预期 JSON 对象");
	}
	return value as Record<string, unknown>;
}

describe("无名合成预设编辑器往返（ds45）", () => {
	it("原本缺 name 且显示名为空：parse/serialize 不改写原件新增空 name", () => {
		const input = unnamedInput();
		const draft = parsePresetJson(
			"preset-unnamed",
			"",
			false,
			JSON.stringify(input),
		);
		expect(draft.name).toBe("");
		expect(Object.hasOwn(draft.rawExtra, "name")).toBe(false);
		const saved = parseObject(serializePresetJson(draft));
		expect(saved).toEqual(input);
		expect(Object.hasOwn(saved, "name")).toBe(false);
	});

	it("原本缺 name 且库显示名非空：显示名不混入原件，未修改保存不新增 name", () => {
		const input = unnamedInput();
		const draft = parsePresetJson(
			"preset-unnamed",
			"库显示名甲",
			false,
			JSON.stringify(input),
		);
		expect(draft.name).toBe("库显示名甲");
		expect(Object.hasOwn(draft.rawExtra, "name")).toBe(false);
		const saved = parseObject(serializePresetJson(draft));
		expect(saved).toEqual(input);
		expect(Object.hasOwn(saved, "name")).toBe(false);
	});

	it("原有空串 name 与原本缺字段区分：未修改保存保留空串，不写成库显示名", () => {
		const input = { name: "", ...unnamedInput() };
		const draft = parsePresetJson(
			"preset-empty-name",
			"库显示名乙",
			false,
			JSON.stringify(input),
		);
		expect(draft.name).toBe("库显示名乙");
		expect(draft.rawExtra.name).toBe("");
		const saved = parseObject(serializePresetJson(draft));
		expect(saved).toEqual(input);
		expect(saved.name).toBe("");
	});

	it("无名预设只改提示正文：不凭空写入库显示名", () => {
		const input = unnamedInput();
		const draft = parsePresetJson(
			"preset-unnamed",
			"库显示名甲",
			false,
			JSON.stringify(input),
		);
		const edited = {
			...draft,
			prompts: draft.prompts.map((prompt) =>
				prompt.identifier === "main"
					? { ...prompt, content: "只修改提示正文" }
					: prompt,
			),
		};
		const saved = parseObject(serializePresetJson(edited));
		expect(saved).toEqual({
			...input,
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "只修改提示正文",
					enabled: true,
				},
			],
		});
		expect(Object.hasOwn(saved, "name")).toBe(false);
	});

	it("原件名与库名不同：只改提示正文不覆盖原件名", () => {
		const input = { ...unnamedInput(), name: "原件名" };
		const draft = parsePresetJson(
			"preset-different-name",
			"库显示名丁",
			false,
			JSON.stringify(input),
		);
		expect(draft.name).toBe("库显示名丁");
		expect(draft.rawExtra.name).toBe("原件名");
		const edited = {
			...draft,
			prompts: draft.prompts.map((prompt) =>
				prompt.identifier === "main"
					? { ...prompt, content: "只修改提示正文" }
					: prompt,
			),
		};
		const saved = parseObject(serializePresetJson(edited));
		expect(saved).toEqual({
			...input,
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "只修改提示正文",
					enabled: true,
				},
			],
		});
		expect(saved.name).toBe("原件名");
	});

	it("显式改名：才把新名称写入原件并保留其余扩展字段", () => {
		const input = unnamedInput();
		const draft = parsePresetJson(
			"preset-unnamed",
			"库显示名甲",
			false,
			JSON.stringify(input),
		);
		const saved = parseObject(
			serializePresetJson({ ...draft, name: "显式改名" }),
		);
		expect(saved).toEqual({ ...input, name: "显式改名" });
	});
});
