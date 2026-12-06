import { describe, expect, it } from "vitest";
import {
	buildFloorSandboxDocument,
	parseFloorSandboxMessage,
} from "../src/sandbox/floor-sandbox";

describe("A2 前端沙箱：提示词注入桥接协议与文档暴露", () => {
	it("buildFloorSandboxDocument 暴露冻结的 dramaticerSandboxPrompts 桥接接口", () => {
		const html = buildFloorSandboxDocument({
			html: '<div id="st-host-root"></div>',
			script: null,
			style: null,
			theme: { dataTheme: "dark", variables: {} },
			permissions: ["events", "backgroundGenerate"],
		});
		expect(html).toContain("window.dramaticerSandboxPrompts");
		expect(html).toContain('type: "floor:prompts"');
	});

	it("parseFloorSandboxMessage 严格校验 floor:prompts 消息形状", () => {
		expect(
			parseFloorSandboxMessage({
				type: "floor:prompts",
				id: 1,
				op: "inject",
				payload: { prompts: [{ id: "a", content: "b" }] },
			}),
		).toEqual({
			kind: "prompts",
			id: 1,
			op: "inject",
			payload: { prompts: [{ id: "a", content: "b" }] },
		});
		expect(
			parseFloorSandboxMessage({
				type: "floor:prompts",
				id: 0,
				op: "inject",
				payload: {},
			}),
		).toBeNull();
		expect(
			parseFloorSandboxMessage({
				type: "floor:prompts",
				id: 2,
				op: "drop_all",
				payload: {},
			}),
		).toBeNull();
	});
});
