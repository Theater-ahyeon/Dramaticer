import { describe, expect, it } from "vitest";
import {
	mapPresetToWritingDials,
	parsePresetJson,
	selectStPromptOrderGroup,
} from "../src/index.js";

const SYNTHETIC_RAW = JSON.stringify({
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
});

describe("ST 预设解析与应用入口的合成输入基准（ds45）", () => {
	it("parsePresetJson 保留零值采样、未知字段、model 角色与 prompt_order 组", () => {
		const parsed = parsePresetJson(SYNTHETIC_RAW);
		expect(parsed.temperature).toBe(0);
		expect(parsed.topP).toBe(0.6);
		expect(parsed.prompts).toHaveLength(2);
		const [a, b] = parsed.prompts;
		expect(a).toMatchObject({
			identifier: "a",
			name: "同",
			content: "A",
			role: null,
			enabled: true,
		});
		expect(b).toMatchObject({
			identifier: "b",
			name: "同",
			role: "model",
			content: "B",
			enabled: true,
			injectionPosition: 1,
			injectionDepth: 0,
		});
		expect(b?.raw.x).toBe(7);
		const group = selectStPromptOrderGroup(parsed);
		expect(group?.characterId).toBe(100001);
		expect(
			group?.order.map((entry) => ({
				identifier: entry.identifier,
				enabled: entry.enabled,
			})),
		).toEqual([
			{ identifier: "b", enabled: true },
			{ identifier: "a", enabled: false },
		]);
	});

	it("原件直传应用：只启用 b，按深度注入并映射 model 角色为 assistant", () => {
		const parsed = parsePresetJson(SYNTHETIC_RAW);
		const { entries, mapping } = mapPresetToWritingDials(parsed);
		expect(entries).toEqual([
			{
				id: "preset-1-b",
				name: "同",
				content: "B",
				role: "assistant",
				placement: "in-history",
				depth: 0,
				order: 100,
				enabled: true,
				scope: "turn",
			},
		]);
		expect(mapping).toMatchObject({
			total: 1,
			mapped: 0,
			packCount: 1,
			packText: "B",
		});
	});
});
