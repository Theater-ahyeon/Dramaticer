// 按裁定：on-demand-modules.ts 返回三态，服务端托管模块只认 plugins[].enabled。
import type { StorySettings } from "@dramaticer/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { resolvePlayModuleState } from "../src/lib/on-demand-modules";

const MODULE = "native.visual-stage" as const;

function settings(switches: Record<string, boolean>): StorySettings {
	return { pluginOverrides: { switches } } as unknown as StorySettings;
}

describe("按需模块以服务端插件清单为准", () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it("StorySettings 覆盖不能盖过服务端清单", () => {
		expect(
			resolvePlayModuleState(MODULE, {
				settings: settings({ [MODULE]: true }),
				plugins: [{ id: MODULE, enabled: false }],
			}),
		).toBe("disabled");
	});

	it("本机 localStorage 开关不能盖过服务端清单", () => {
		localStorage.setItem(
			"dramaticer.onDemandModules",
			JSON.stringify({ [MODULE]: true }),
		);
		expect(
			resolvePlayModuleState(MODULE, {
				settings: null,
				plugins: [{ id: MODULE, enabled: false }],
			}),
		).toBe("disabled");
	});

	it("服务端清单缺失时是未知，不是启用", () => {
		expect(resolvePlayModuleState(MODULE, { settings: null })).toBe("unknown");
	});

	it("服务端清单启用时为 enabled", () => {
		expect(
			resolvePlayModuleState(MODULE, {
				settings: null,
				plugins: [{ id: MODULE, enabled: true }],
			}),
		).toBe("enabled");
	});

	it("纯前端模块 native.mcp 不受服务端清单约束", () => {
		localStorage.setItem(
			"dramaticer.onDemandModules",
			JSON.stringify({ "native.mcp": true }),
		);
		expect(
			resolvePlayModuleState("native.mcp", { settings: null, plugins: [] }),
		).toBe("enabled");
	});

	it("原著模块在有服务端绑定时保留回退", () => {
		expect(
			resolvePlayModuleState("native.canon", {
				settings: null,
				plugins: [{ id: "native.canon", enabled: false }],
				hasServerCanonBinding: true,
			}),
		).toBe("enabled");
	});

	it("清单存在但没有该模块条目时是未知", () => {
		expect(
			resolvePlayModuleState(MODULE, {
				settings: null,
				plugins: [{ id: "native.canon", enabled: true }],
			}),
		).toBe("unknown");
	});

	it("localStorage 原著游标不再决定 native.canon 启用", () => {
		localStorage.setItem(
			"dramaticer.canonCursor:story-1",
			JSON.stringify({ storyId: "story-1" }),
		);
		expect(
			resolvePlayModuleState("native.canon", {
				settings: null,
				storyId: "story-1",
				plugins: [{ id: "native.canon", enabled: false }],
			}),
		).toBe("disabled");
	});

	it("capabilities 显式关闭优先于服务端清单与原著绑定回退", () => {
		expect(
			resolvePlayModuleState("native.canon", {
				capabilities: [],
				settings: null,
				plugins: [{ id: "native.canon", enabled: true }],
				hasServerCanonBinding: true,
			}),
		).toBe("disabled");
	});
});
