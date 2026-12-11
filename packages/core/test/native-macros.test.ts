import { describe, expect, it } from "vitest";
import {
	detectNonDeterministicMacros,
	expandNativeMacros,
} from "../src/context/native-macros.js";

describe("原生宏展开", () => {
	it("展开玩家、角色、时间与日期宏", () => {
		const now = new Date(2026, 10, 13, 15, 4);
		expect(
			expandNativeMacros("{{user}} 与 {{char}} 在 {{time}} {{date}}", {
				user: "玩家",
				char: "艾莉丝",
				now,
			}),
		).toBe("玩家 与 艾莉丝 在 15:04 2026-11-13");
	});

	it("忽略宏名与参数两侧的空白，并兼容大小写", () => {
		expect(
			expandNativeMacros(
				"{{ User }}|{{ CHAR }}|{{ RANDOM: 甲, 乙 }}|{{ ROLL: 1d1 }}",
				{
					user: "玩家",
					char: "角色",
					random: () => 0,
				},
			),
		).toBe("玩家|角色|甲|1");
	});

	it("时间宏共用同一次 now 读取", () => {
		let calls = 0;
		const expanded = expandNativeMacros("{{time}}|{{date}}|{{time}}", {
			now: () => {
				calls += 1;
				return new Date(2026, 0, 2, 3, 4);
			},
		});
		expect(expanded).toBe("03:04|2026-01-02|03:04");
		expect(calls).toBe(1);
	});

	it("未提供 now 时使用当前时间", () => {
		const before = new Date();
		const expanded = expandNativeMacros("{{time}}|{{date}}");
		const after = new Date();
		const possible = new Set(
			[before, after].map(
				(date) =>
					`${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}|${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
			),
		);
		expect(possible.has(expanded)).toBe(true);
	});

	it("random 从逗号分隔的参数中可复现地选择", () => {
		const text = "{{random:甲, 乙, 丙}}";
		expect(expandNativeMacros(text, { random: () => 0 })).toBe("甲");
		expect(expandNativeMacros(text, { random: () => 0.5 })).toBe("乙");
		expect(expandNativeMacros(text, { random: () => 0.999 })).toBe("丙");
		expect(expandNativeMacros(text, { random: () => 0.5 })).toBe("乙");
	});

	it("random 默认使用 Math.random", () => {
		const expanded = expandNativeMacros("{{random:甲,乙,丙}}");
		expect(["甲", "乙", "丙"]).toContain(expanded);
	});

	it("roll 展开 NdM 与常量修正", () => {
		expect(expandNativeMacros("{{roll:1d20}}", { random: () => 0 })).toBe("1");
		expect(expandNativeMacros("{{roll:1d20}}", { random: () => 0.999 })).toBe(
			"20",
		);
		expect(expandNativeMacros("{{roll:2d6+1}}", { random: () => 0 })).toBe("3");
		const values = [0.75, 0.75, 0.75];
		expect(
			expandNativeMacros("{{roll:3d4-2}}", {
				random: () => values.shift() ?? 0,
			}),
		).toBe("10");
	});

	it("未知宏、带参数的简单宏与空参数保持原样", () => {
		const text =
			"{{unknown}}|{{unknown:value}}|{{user:value}}|{{random:}}|{{roll:}}|{{random}}|{{roll}}";
		expect(expandNativeMacros(text)).toBe(text);
	});

	it("非法骰子表达式保持原样，并且不消耗随机数", () => {
		let calls = 0;
		const random = () => {
			calls += 1;
			return 0;
		};
		for (const expression of [
			"abc",
			"0d6",
			"2d0",
			"d6",
			"2d6+",
			"2d6*2",
			"1.5d6",
		]) {
			const text = `x{{roll:${expression}}}y`;
			expect(expandNativeMacros(text, { random })).toBe(text);
		}
		expect(calls).toBe(0);
	});
});

describe("非确定性原生宏检测", () => {
	it("返回全部非确定性宏名，并按首次出现顺序去重", () => {
		expect(
			detectNonDeterministicMacros(
				"{{user}} {{roll:1d20}} {{random:a,b}} {{TIME}} {{date}} {{roll:2d6}} {{random:c,d}}",
			),
		).toEqual(["roll", "random", "time", "date"]);
	});

	it("忽略确定性宏与未知宏，并按宏名识别目标", () => {
		expect(
			detectNonDeterministicMacros(
				"{{user}} {{char}} {{unknown}} {{time:value}} {{ random }}",
			),
		).toEqual(["time", "random"]);
	});

	it("检测空参数宏且不改变输入", () => {
		const text = "{{random:}}|{{roll:}}|{{date}}";
		expect(detectNonDeterministicMacros(text)).toEqual([
			"random",
			"roll",
			"date",
		]);
		expect(text).toBe("{{random:}}|{{roll:}}|{{date}}");
	});

	it("没有目标宏时返回空列表", () => {
		expect(detectNonDeterministicMacros("{{user}} 与 {{char}}")).toEqual([]);
	});
});
