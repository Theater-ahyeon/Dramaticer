import { describe, expect, it } from "vitest";
import {
	parseJsonOutputArray,
	parseJsonOutputObject,
} from "../src/domain/json-output.js";

describe("json-output 容错解析", () => {
	it("解析纯 JSON、带代码块、带思考标签与带前后说明文字的对象", () => {
		expect(parseJsonOutputObject('{"a":1}', "测试")).toEqual({ a: 1 });
		expect(parseJsonOutputObject('```json\n{"a":1}\n```', "测试")).toEqual({
			a: 1,
		});
		expect(
			parseJsonOutputObject('<thinking>先分析一下</thinking>\n{"a":2}', "测试"),
		).toEqual({ a: 2 });
		expect(
			parseJsonOutputObject(
				'好的，以下是结果：\n```json\n{"place":"港城","note":"含}字符"}\n```\n请查收。',
				"测试",
			),
		).toEqual({ place: "港城", note: "含}字符" });
		expect(
			parseJsonOutputObject(
				'整理完毕：{"ok":true,"q":"他\\"笑\\"了}"}（结束）',
				"测试",
			),
		).toEqual({ ok: true, q: '他"笑"了}' });
	});

	it("解析带前后说明文字与思考标签的数组，并拒绝非数组或损坏 JSON", () => {
		expect(
			parseJsonOutputArray('<think>分析</think>\n结果如下：[{"k":1}]', "测试"),
		).toEqual([{ k: 1 }]);
		expect(() => parseJsonOutputObject('["not-obj"]', "开局包")).toThrow(
			"开局包必须是 JSON 对象",
		);
		expect(() => parseJsonOutputArray('{"not":"arr"}', "结算")).toThrow(
			"结算必须是 JSON 数组",
		);
		expect(() => parseJsonOutputObject("完全不是JSON", "开局包")).toThrow(
			"开局包不是合法 JSON",
		);
	});
});
