import { describe, expect, it } from "vitest";
import { stepIndex } from "../src/v4/menu";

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
