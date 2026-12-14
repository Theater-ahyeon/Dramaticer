import { describe, expect, it } from "vitest";
import {
	ST_REGEX_PLACEMENT,
	applyStRegexScripts,
	parseStRegexScript,
} from "../src/st-content/regex.js";

/**
 * 真实 ST 卡经常省略 `placement`。应用侧按 `script.placement.includes(placement)` 过滤，
 * 若把「未指定」解析成空数组，规则会在任何位置被静默丢弃（显示与提示词都失效）。
 */
describe("未指定 placement 的卡正则", () => {
	it("字段缺失时在 userInput / aiOutput / markdownDisplay 都生效", () => {
		const script = parseStRegexScript({
			findRegex: "SECRET",
			replaceString: "【已脱敏】",
		});
		expect(script).not.toBeNull();
		if (!script) return;
		for (const placement of [
			ST_REGEX_PLACEMENT.userInput,
			ST_REGEX_PLACEMENT.aiOutput,
			ST_REGEX_PLACEMENT.markdownDisplay,
		]) {
			const out = applyStRegexScripts("她带着 SECRET 徽章", placement, {
				scripts: [script],
				isPrompt: placement !== ST_REGEX_PLACEMENT.markdownDisplay,
				isMarkdown: placement === ST_REGEX_PLACEMENT.markdownDisplay,
			});
			expect(out).toBe("她带着 【已脱敏】 徽章");
		}
	});

	it("placement 为 null 时同样按全部位置生效", () => {
		const script = parseStRegexScript({
			findRegex: "SECRET",
			replaceString: "【已脱敏】",
			placement: null,
		});
		expect(script).not.toBeNull();
		if (!script) return;
		expect(
			applyStRegexScripts("SECRET", ST_REGEX_PLACEMENT.userInput, {
				scripts: [script],
				isPrompt: true,
			}),
		).toBe("【已脱敏】");
	});

	it("显式空数组仍尊重为「不生效」", () => {
		const script = parseStRegexScript({
			findRegex: "SECRET",
			replaceString: "【已脱敏】",
			placement: [],
		});
		expect(script).not.toBeNull();
		if (!script) return;
		expect(
			applyStRegexScripts("SECRET", ST_REGEX_PLACEMENT.userInput, {
				scripts: [script],
				isPrompt: true,
			}),
		).toBe("SECRET");
	});

	it("显式指定位置时只在这些位置生效", () => {
		const script = parseStRegexScript({
			findRegex: "SECRET",
			replaceString: "【已脱敏】",
			placement: [ST_REGEX_PLACEMENT.userInput],
		});
		expect(script).not.toBeNull();
		if (!script) return;
		expect(
			applyStRegexScripts("SECRET", ST_REGEX_PLACEMENT.userInput, {
				scripts: [script],
				isPrompt: true,
			}),
		).toBe("【已脱敏】");
		expect(
			applyStRegexScripts("SECRET", ST_REGEX_PLACEMENT.aiOutput, {
				scripts: [script],
				isPrompt: true,
			}),
		).toBe("SECRET");
	});

	it("markdownOnly 与 promptOnly 的目标过滤不受影响", () => {
		const displayOnly = parseStRegexScript({
			findRegex: "SECRET",
			replaceString: "【显示】",
			markdownOnly: true,
		});
		const promptOnly = parseStRegexScript({
			findRegex: "SECRET",
			replaceString: "【提示词】",
			promptOnly: true,
		});
		expect(displayOnly).not.toBeNull();
		expect(promptOnly).not.toBeNull();
		if (!displayOnly || !promptOnly) return;
		expect(
			applyStRegexScripts("SECRET", ST_REGEX_PLACEMENT.userInput, {
				scripts: [displayOnly, promptOnly],
				isPrompt: true,
			}),
		).toBe("【提示词】");
		expect(
			applyStRegexScripts("SECRET", ST_REGEX_PLACEMENT.markdownDisplay, {
				scripts: [displayOnly, promptOnly],
				isMarkdown: true,
			}),
		).toBe("【显示】");
	});
});
