import { describe, expect, it } from "vitest";
import {
	DEFAULT_READING,
	READING_LEADINGS,
	READING_SIZES,
	parseReading,
	readingVars,
} from "../src/v4/reading";

describe("阅读排版", () => {
	it("没有存过就是标准字号与标准行距", () => {
		expect(parseReading(null)).toEqual(DEFAULT_READING);
		expect(parseReading("")).toEqual(DEFAULT_READING);
	});

	it("存的是坏 JSON 时退回默认值", () => {
		expect(parseReading("{")).toEqual(DEFAULT_READING);
		expect(parseReading("null")).toEqual(DEFAULT_READING);
		expect(parseReading('"xl"')).toEqual(DEFAULT_READING);
	});

	it("只认认得的档位，其余各自退回默认值", () => {
		expect(parseReading('{"size":"xl","leading":"loose"}')).toEqual({
			size: "xl",
			leading: "loose",
		});
		expect(parseReading('{"size":"huge","leading":"loose"}')).toEqual({
			size: DEFAULT_READING.size,
			leading: "loose",
		});
		expect(parseReading('{"size":"l"}')).toEqual({
			size: "l",
			leading: DEFAULT_READING.leading,
		});
	});

	it("标准档的变量与样式表的原值一致", () => {
		expect(readingVars(DEFAULT_READING)).toEqual({
			"--prose-scale": "1",
			"--lh-prose": "1.9",
		});
	});

	it("每档都给得出字号倍率与行距", () => {
		for (const size of READING_SIZES) {
			for (const leading of READING_LEADINGS) {
				const vars = readingVars({ size: size.v, leading: leading.v });
				expect(Number(vars["--prose-scale"])).toBe(size.scale);
				expect(Number(vars["--lh-prose"])).toBe(leading.line);
			}
		}
	});

	it("字号档位从标准往上排，行距由紧到松", () => {
		const scales = READING_SIZES.map((option) => option.scale);
		expect(scales).toEqual([...scales].sort((a, b) => a - b));
		const lines = READING_LEADINGS.map((option) => option.line);
		expect(lines).toEqual([...lines].sort((a, b) => a - b));
	});
});
