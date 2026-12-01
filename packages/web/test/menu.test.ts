import { describe, expect, it } from "vitest";
import { stepIndex, tabTarget } from "../src/v4/menu";

describe("方向键走位", () => {
	it("没有可走的位置时返回空", () => {
		expect(stepIndex("ArrowDown", 0, 0, "y")).toBeNull();
	});

	it("上下键到头绕回另一端", () => {
		expect(stepIndex("ArrowDown", 0, 3, "y")).toBe(1);
		expect(stepIndex("ArrowDown", 2, 3, "y")).toBe(0);
		expect(stepIndex("ArrowUp", 0, 3, "y")).toBe(2);
		expect(stepIndex("ArrowUp", 1, 3, "y")).toBe(0);
	});

	it("左右键走标签栏，上下键对标签栏无效", () => {
		expect(stepIndex("ArrowRight", 0, 3, "x")).toBe(1);
		expect(stepIndex("ArrowLeft", 0, 3, "x")).toBe(2);
		expect(stepIndex("ArrowDown", 0, 3, "x")).toBeNull();
	});

	it("Home 与 End 跳到两头", () => {
		expect(stepIndex("Home", 2, 3, "y")).toBe(0);
		expect(stepIndex("End", 0, 3, "y")).toBe(2);
	});

	it("焦点不在任何一项上时，前进落到第一项，后退落到最后一项", () => {
		expect(stepIndex("ArrowDown", -1, 3, "y")).toBe(0);
		expect(stepIndex("ArrowRight", -1, 3, "x")).toBe(0);
		expect(stepIndex("ArrowUp", -1, 3, "y")).toBe(2);
	});

	it("别的键不管", () => {
		expect(stepIndex("Enter", 0, 3, "y")).toBeNull();
		expect(stepIndex("Tab", 0, 3, "x")).toBeNull();
	});
});

describe("弹窗里的 Tab 绕回", () => {
	it("最后一项往后走回到第一项，第一项往前走到最后一项", () => {
		expect(tabTarget(2, 3, false)).toBe(0);
		expect(tabTarget(0, 3, true)).toBe(2);
	});

	it("中间那些交给浏览器自己走", () => {
		expect(tabTarget(0, 3, false)).toBeNull();
		expect(tabTarget(1, 3, false)).toBeNull();
		expect(tabTarget(2, 3, true)).toBeNull();
	});

	it("只有一项时两头是同一项", () => {
		expect(tabTarget(0, 1, false)).toBe(0);
		expect(tabTarget(0, 1, true)).toBe(0);
	});

	it("弹窗里没有可聚焦的项、或者焦点不在弹窗里时不插手", () => {
		expect(tabTarget(0, 0, false)).toBeNull();
		expect(tabTarget(-1, 3, false)).toBeNull();
	});
});
