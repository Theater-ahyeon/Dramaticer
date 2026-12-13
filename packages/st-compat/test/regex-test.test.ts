import { StoryStore } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import type { StRegexScript } from "../src/preset.js";
import {
	ST_REGEX_PLACEMENT,
	type StRegexTestRuleInput,
	testStRegexScripts,
} from "../src/st-content/regex.js";
import {
	createStCardContentCodec,
	createStTextTransformTester,
} from "../src/subplugins/importer.js";

function makeScript(
	overrides: Partial<StRegexScript> & {
		readonly id: string;
		readonly scriptName: string;
		readonly findRegex: string;
		readonly replaceString: string;
	},
): StRegexScript {
	return {
		trimStrings: [],
		placement: [ST_REGEX_PLACEMENT.aiOutput],
		disabled: false,
		markdownOnly: false,
		promptOnly: false,
		runOnEdit: false,
		substituteRegex: null,
		minDepth: null,
		maxDepth: null,
		raw: {},
		...overrides,
	};
}

describe("testStRegexScripts 只读实时测试器", () => {
	it("按 display / prompt / thinking 作用范围准确筛选并逐条记录命中与耗时", () => {
		const rules: StRegexTestRuleInput[] = [
			{
				source: "card",
				script: makeScript({
					id: "r-display",
					scriptName: "显示美化",
					findRegex: "/\\[状态:([^\\]]+)\\]/g",
					replaceString: "【$1】",
					markdownOnly: true,
					placement: [ST_REGEX_PLACEMENT.markdownDisplay],
				}),
			},
			{
				source: "preset",
				script: makeScript({
					id: "r-prompt",
					scriptName: "发送清洗",
					findRegex: "/\\[注释:[^\\]]+\\]/g",
					replaceString: "",
					promptOnly: true,
					placement: [ST_REGEX_PLACEMENT.aiOutput],
				}),
			},
			{
				source: "card",
				script: makeScript({
					id: "r-thinking",
					scriptName: "思考清理",
					findRegex: "/<think>([\\s\\S]*?)<\\/think>/g",
					replaceString: "（已折叠思考：$1）",
					placement: [ST_REGEX_PLACEMENT.reasoning],
				}),
			},
			{
				source: "card",
				script: makeScript({
					id: "r-disabled",
					scriptName: "已停用规则",
					findRegex: "/雾/g",
					replaceString: "晴",
					disabled: true,
				}),
			},
		];

		const sample = "[状态:清醒][注释:忽略]<think>先观察</think> 雾气未散。";

		const display = testStRegexScripts(sample, "display", rules);
		expect(display.totalRules).toBe(4);
		expect(display.executedRules).toBe(1);
		expect(display.matchedRules).toBe(1);
		expect(display.errorRules).toBe(0);
		expect(display.finalText).toContain("【清醒】");
		expect(display.finalText).toContain("[注释:忽略]");
		expect(display.steps[0]?.matched).toBe(true);
		expect(display.steps[0]?.changed).toBe(true);
		expect(display.steps[0]?.outputPreview).toContain("【清醒】");
		expect(display.steps[1]?.applicable).toBe(false);
		expect(display.steps[2]?.applicable).toBe(false);
		expect(display.steps[3]?.skipReason).toBe("规则已停用");

		const prompt = testStRegexScripts(sample, "prompt", rules);
		expect(prompt.executedRules).toBe(1);
		expect(prompt.matchedRules).toBe(1);
		expect(prompt.finalText).not.toContain("[注释:忽略]");
		expect(prompt.finalText).toContain("[状态:清醒]");

		const thinking = testStRegexScripts(sample, "thinking", rules);
		expect(thinking.executedRules).toBe(1);
		expect(thinking.matchedRules).toBe(1);
		expect(thinking.finalText).toContain("（已折叠思考：先观察）");
	});

	it("单条坏正则与 ReDoS 超时故障隔离，不中断后续规则且不改原文", () => {
		const rules: StRegexTestRuleInput[] = [
			{
				source: "card",
				script: makeScript({
					id: "r-bad-syntax",
					scriptName: "畸形语法",
					findRegex: "/[unclosed/g",
					replaceString: "X",
				}),
			},
			{
				source: "card",
				script: makeScript({
					id: "r-redos",
					scriptName: "灾难回溯",
					findRegex: "/(?=(a+)+b)a+$/",
					replaceString: "BOOM",
				}),
			},
			{
				source: "preset",
				script: makeScript({
					id: "r-good",
					scriptName: "正常替换",
					findRegex: "/hello/g",
					replaceString: "你好",
				}),
			},
		];

		const input = `${"a".repeat(32)}! hello`;
		const report = testStRegexScripts(input, "display", rules, {
			timeoutMs: 25,
		});

		expect(report.inputText).toBe(input);
		expect(report.errorRules).toBe(2);
		expect(report.matchedRules).toBe(1);
		expect(report.steps[0]?.error).toContain("编译失败");
		expect(report.steps[1]?.error).toContain("超时");
		expect(report.steps[2]?.error).toBeNull();
		expect(report.steps[2]?.matched).toBe(true);
		expect(report.finalText).toBe(`${"a".repeat(32)}! 你好`);
	});

	it("createStTextTransformTester 从已导入故事只读收集规则且绝不修改楼层原文（I4/I8）", () => {
		const store = StoryStore.open(":memory:");
		onTestFinished(() => store.close());
		store.createStory({ id: "s-regex", title: "正则测试故事" });
		const node = store.appendNode({
			storyId: "s-regex",
			parentId: null,
			role: "assistant",
			raw: "原始楼层 <tag>正文</tag>",
		});
		store.setHead("s-regex", node.id);

		const codec = createStCardContentCodec();
		const card = codec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "林雪",
					description: "守夜人",
					first_mes: "雨声渐大。",
					extensions: {
						regex_scripts: [
							{
								id: "card-tag",
								scriptName: "去标签",
								findRegex: "/<tag>(.*?)<\\/tag>/g",
								replaceString: "「$1」",
								placement: [2],
								markdownOnly: true,
							},
						],
					},
				},
			}),
		});
		codec.importContent(store, "s-regex", { card });
		codec.afterImport(store, "s-regex", card);

		const tester = createStTextTransformTester();
		const result = tester.testStoryRules(store, "s-regex", {
			scope: "display",
			text: "原始楼层 <tag>正文</tag>",
		});
		expect(result.storyId).toBe("s-regex");
		expect(result.matchedRules).toBe(1);
		expect(result.finalText).toBe("原始楼层 「正文」");

		// 核验楼层原文未被修改（I4/I8）
		expect(store.getNode(node.id)?.raw).toBe("原始楼层 <tag>正文</tag>");
	});
});
