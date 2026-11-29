import type { StoryView } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	type LibraryOrder,
	filterStories,
	formatAgo,
	sortStories,
} from "../src/v4/library-filter";

function story(id: string, title: string, createdAt: string): StoryView {
	return { id, title, createdAt, headNodeId: null };
}

const A = story("a", "雨夜列车", "2026-01-01T00:00:00.000Z");
const B = story("b", "灰港纪事", "2026-02-01T00:00:00.000Z");
const C = story("c", "晨难信笺", "2026-03-01T00:00:00.000Z");

const orders = new Map<string, LibraryOrder>([
	["a", { updatedAt: "2026-05-01T00:00:00.000Z", floors: 12 }],
	["b", { updatedAt: null, floors: 40 }],
	["c", { updatedAt: "2026-04-01T00:00:00.000Z", floors: 12 }],
]);

const orderOf = (item: StoryView): LibraryOrder =>
	orders.get(item.id) ?? { updatedAt: null, floors: 0 };

const titles = (list: readonly StoryView[]): readonly string[] =>
	list.map((item) => item.id);

describe("书架搜索", () => {
	it("空关键词原样返回", () => {
		expect(filterStories([A, B, C], "")).toHaveLength(3);
		expect(filterStories([A, B, C], "   ")).toHaveLength(3);
	});

	it("按标题匹配，忽略大小写与首尾空格", () => {
		expect(titles(filterStories([A, B, C], " 晨难 "))).toEqual(["c"]);
		expect(titles(filterStories([A, B, C], "列车"))).toEqual(["a"]);
	});

	it("英文标题不区分大小写", () => {
		const latin = story("d", "Alice 的假期", "2026-04-01T00:00:00.000Z");
		expect(titles(filterStories([A, latin], "alice"))).toEqual(["d"]);
	});

	it("没有匹配时返回空", () => {
		expect(filterStories([A, B, C], "不存在")).toEqual([]);
	});
});

describe("书架排序", () => {
	it("最近更新按概要里的更新时间排，没有更新时用创建时间", () => {
		expect(titles(sortStories([A, B, C], "recent", orderOf))).toEqual([
			"a",
			"c",
			"b",
		]);
	});

	it("标题按中文排序", () => {
		expect(titles(sortStories([A, B, C], "title", orderOf))).toEqual([
			"c",
			"b",
			"a",
		]);
	});

	it("楼数从多到少，楼数相同按最近更新", () => {
		expect(titles(sortStories([A, B, C], "floors", orderOf))).toEqual([
			"b",
			"a",
			"c",
		]);
	});

	it("不改动传进来的数组", () => {
		const input = [A, B, C];
		sortStories(input, "title", orderOf);
		expect(titles(input)).toEqual(["a", "b", "c"]);
	});
});

describe("书架上的最近更新", () => {
	const now = Date.parse("2026-06-01T12:00:00.000Z");

	it("没有更新时间时说明还没开始", () => {
		expect(formatAgo(null, now)).toBe("还没开始");
		expect(formatAgo("不是时间", now)).toBe("还没开始");
	});

	it("一天以内显示今天", () => {
		expect(formatAgo("2026-06-01T09:00:00.000Z", now)).toBe("今天");
	});

	it("一个月以内按天算", () => {
		expect(formatAgo("2026-05-29T12:00:00.000Z", now)).toBe("3 天前");
	});

	it("一年以内按月算", () => {
		expect(formatAgo("2026-01-01T12:00:00.000Z", now)).toBe("5 个月前");
	});

	it("更早的按年算", () => {
		expect(formatAgo("2024-06-01T12:00:00.000Z", now)).toBe("2 年前");
	});
});
