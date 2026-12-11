import type { WritingView } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import { buildRecommendedWritingRows } from "../src/v4/RecommendedWritingSettings";

const DIALS = [
	{
		id: "style",
		title: "文风",
		choices: [
			{ value: "card", label: "跟着卡" },
			{ value: "cold", label: "冷叙述" },
		],
	},
] as const;

const SWITCHES = [{ id: "antiGrease", title: "减少套话" }] as const;

function writingView(
	recommended: WritingView["recommended"],
	overrides: Partial<WritingView["dials"]> = {},
): WritingView {
	return {
		dials: {
			style: "card",
			person: "second",
			protagonistPerson: "inherit",
			characterPerson: "third",
			length: "medium",
			pace: "medium",
			rating: "card",
			thinking: "low",
			inputHandling: "strict",
			actForMe: false,
			antiSycophancy: false,
			antiGrease: false,
			stylePack: true,
			...overrides,
		},
		recommended,
		overrides,
		preset: null,
		entries: [],
	};
}

describe("角色卡推荐配置对照", () => {
	it("列出当前值与推荐值不同的选项，保留恢复所需原始值", () => {
		const rows = buildRecommendedWritingRows(
			writingView({ style: "cold", antiGrease: true }),
			DIALS,
			SWITCHES,
		);
		expect(rows).toEqual([
			{
				id: "style",
				title: "文风",
				current: "跟着卡",
				recommended: "冷叙述",
				value: "cold",
			},
			{
				id: "antiGrease",
				title: "减少套话",
				current: "关闭",
				recommended: "开启",
				value: true,
			},
		]);
	});

	it("没有推荐或当前值已经一致时不生成恢复行", () => {
		expect(
			buildRecommendedWritingRows(writingView(null), DIALS, SWITCHES),
		).toEqual([]);
		expect(
			buildRecommendedWritingRows(
				writingView({ style: "cold" }, { style: "cold" }),
				DIALS,
				SWITCHES,
			),
		).toEqual([]);
	});
});
