import { describe, expect, it } from "vitest";
import {
	computeTextDiff,
	diffTokens,
	tokenizeDiffUnits,
} from "../src/lib/text-diff";

describe("text-diff 零依赖中英文差异算法", () => {
	it("正确切分英文整词、中文单字、标点与 Emoji 代理对", () => {
		expect(tokenizeDiffUnits("林雪递出 A-07 🌙")).toEqual([
			"林",
			"雪",
			"递",
			"出",
			" ",
			"A",
			"-",
			"07",
			" ",
			"🌙",
		]);
		expect(tokenizeDiffUnits("")).toEqual([]);
	});

	it("中英文逐字/逐词差异合并相邻同类片段", () => {
		const tokens = diffTokens(
			"门厅的铜灯轻轻摇晃，code_1 闪烁。",
			"门厅的银灯微微摇晃，code_2 闪烁。",
		);
		expect(tokens).toEqual([
			{ op: "equal", text: "门厅的" },
			{ op: "del", text: "铜" },
			{ op: "ins", text: "银" },
			{ op: "equal", text: "灯" },
			{ op: "del", text: "轻轻" },
			{ op: "ins", text: "微微" },
			{ op: "equal", text: "摇晃，" },
			{ op: "del", text: "code_1" },
			{ op: "ins", text: "code_2" },
			{ op: "equal", text: " 闪烁。" },
		]);
	});

	it("相同文本、空串与单边新增/删除保持无损一致", () => {
		expect(diffTokens("", "")).toEqual([]);
		expect(diffTokens("原文", "原文")).toEqual([{ op: "equal", text: "原文" }]);
		expect(diffTokens("", "新增")).toEqual([{ op: "ins", text: "新增" }]);
		expect(diffTokens("旧文", "")).toEqual([{ op: "del", text: "旧文" }]);

		const identical = computeTextDiff("第一段\n第二段", "第一段\n第二段");
		expect(identical.hasChanges).toBe(false);
		expect(identical.collapsedLineCount).toBe(0);
		expect(identical.stats).toEqual({
			addedChars: 0,
			removedChars: 0,
			changedLines: 0,
			unchangedLines: 2,
		});
	});

	it("段落级 Diff 对齐修改行并折叠远离变更的未改段", () => {
		const before = [
			"第一段：石阶潮湿。",
			"第二段：门厅无风。",
			"第三段：灯芯平稳。",
			"第四段：木门紧闭。",
			"第五段：墙角生苔。",
			"第六段：林雪收起铜钥匙。",
		].join("\n");
		const after = [
			"第一段：石阶潮湿。",
			"第二段：门厅无风。",
			"第三段：灯芯平稳。",
			"第四段：木门紧闭。",
			"第五段：墙角生苔。",
			"第六段：林雪递出银钥匙。",
		].join("\n");

		const collapsed = computeTextDiff(before, after, {
			collapseUnchanged: true,
			contextLines: 1,
		});
		expect(collapsed.hasChanges).toBe(true);
		expect(collapsed.collapsedLineCount).toBe(4);
		expect(collapsed.blocks[0]).toEqual({
			kind: "collapsed",
			lines: [
				"第一段：石阶潮湿。",
				"第二段：门厅无风。",
				"第三段：灯芯平稳。",
				"第四段：木门紧闭。",
			],
			count: 4,
		});
		expect(collapsed.blocks[1]).toEqual({
			kind: "equal",
			text: "第五段：墙角生苔。",
		});
		expect(collapsed.blocks[2]).toMatchObject({
			kind: "change",
			before: "第六段：林雪收起铜钥匙。",
			after: "第六段：林雪递出银钥匙。",
		});
		if (collapsed.blocks[2]?.kind === "change") {
			const rebuiltBefore = collapsed.blocks[2].tokens
				.filter((t) => t.op !== "ins")
				.map((t) => t.text)
				.join("");
			const rebuiltAfter = collapsed.blocks[2].tokens
				.filter((t) => t.op !== "del")
				.map((t) => t.text)
				.join("");
			expect(rebuiltBefore).toBe("第六段：林雪收起铜钥匙。");
			expect(rebuiltAfter).toBe("第六段：林雪递出银钥匙。");
		}

		const expanded = computeTextDiff(before, after, {
			collapseUnchanged: false,
		});
		expect(expanded.collapsedLineCount).toBe(0);
		expect(expanded.blocks).toHaveLength(6);
	});

	it("支持超长段落降级分句 Diff，保持无损重构且不卡顿", () => {
		const repeated = Array.from(
			{ length: 60 },
			(_, idx) => `第${idx + 1}句，夜雾沿着长街缓慢向前蔓延。`,
		).join("");
		const before = `${repeated}旧尾句收束于此。`;
		const after = `${repeated}新尾句改写于此。`;
		const tokens = diffTokens(before, after);
		const rebuiltBefore = tokens
			.filter((t) => t.op !== "ins")
			.map((t) => t.text)
			.join("");
		const rebuiltAfter = tokens
			.filter((t) => t.op !== "del")
			.map((t) => t.text)
			.join("");
		expect(rebuiltBefore).toBe(before);
		expect(rebuiltAfter).toBe(after);
		expect(tokens.some((t) => t.op === "del" && t.text.includes("旧"))).toBe(
			true,
		);
		expect(tokens.some((t) => t.op === "ins" && t.text.includes("新"))).toBe(
			true,
		);
	});

	it("正确处理 CRLF 换行与纯新增/纯删除行", () => {
		const res = computeTextDiff("甲行\r\n乙行\r\n丙行", "甲行\n丙行\n丁行", {
			collapseUnchanged: false,
		});
		expect(res.hasChanges).toBe(true);
		expect(res.blocks.map((b) => b.kind)).toEqual([
			"equal",
			"del",
			"equal",
			"ins",
		]);
		expect(res.stats.removedChars).toBe(2);
		expect(res.stats.addedChars).toBe(2);
	});
});
