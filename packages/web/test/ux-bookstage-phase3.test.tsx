import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BackgroundHealthView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	DockHealthBar,
	getBackgroundAttentionState,
} from "../src/v4/DockHealthBar";
import {
	GlobalSettings,
	resolveGlobalSettingsGroup,
	resolveSafeReturnStoryPath,
} from "../src/v4/GlobalSettings";
import { PlayHeader } from "../src/v4/PlayHeader";
import { ReadingPrefsPopover } from "../src/v4/ReadingPrefsPopover";
import { ShellNav } from "../src/v4/ShellNav";

function readV4(name: string): string {
	return readFileSync(resolve(import.meta.dirname, "../src/v4", name), "utf8");
}

function makeHealth(
	overrides: Partial<BackgroundHealthView> = {},
): BackgroundHealthView {
	return {
		pendingCount: 0,
		runningCount: 0,
		failures: 0,
		paused: false,
		kind: null,
		model: null,
		channel: null,
		error: null,
		at: null,
		failedNodeId: null,
		failedFloorNo: null,
		roles: [],
		light: "green",
		staleBranches: [],
		activeReplay: null,
		...overrides,
	};
}

describe("Book-Stage Phase 3：配置 5 层→2 层收口、极简外壳与静默健康灯", () => {
	it("1. GlobalSettings 收口为 3 大意图分组，旧 7 分组参数无损映射且支持「← 返回故事」条", () => {
		expect(resolveGlobalSettingsGroup(null)).toBe("models");
		expect(resolveGlobalSettingsGroup("channels")).toBe("models");
		expect(resolveGlobalSettingsGroup("personas")).toBe("assets");
		expect(resolveGlobalSettingsGroup("presets")).toBe("assets");
		expect(resolveGlobalSettingsGroup("visual")).toBe("assets");
		expect(resolveGlobalSettingsGroup("audio")).toBe("assets");
		expect(resolveGlobalSettingsGroup("plugins")).toBe("assets");
		expect(resolveGlobalSettingsGroup("appearance")).toBe("app");
		expect(resolveGlobalSettingsGroup("lan")).toBe("app");
		expect(resolveGlobalSettingsGroup("diagnostics")).toBe("app");

		expect(resolveSafeReturnStoryPath("/stories/s1/play")).toBe(
			"/stories/s1/play",
		);
		expect(resolveSafeReturnStoryPath("//evil.example/play")).toBeNull();
		expect(resolveSafeReturnStoryPath("/settings")).toBeNull();

		const html = renderToStaticMarkup(
			<MemoryRouter
				initialEntries={["/settings?returnTo=%2Fstories%2Fdemo-1%2Fplay"]}
			>
				<GlobalSettings />
			</MemoryRouter>,
		);
		expect(html).toContain("模型连接");
		expect(html).toContain("创作资产库");
		expect(html).toContain("应用与数据");
		expect(html).toContain('data-testid="settings-return-story"');
		expect(html).toContain("← 返回故事");
	});

	it("2. ReadingPrefsPopover 取消强调色两步试穿仪式，点击色块即刻生效", () => {
		const html = renderToStaticMarkup(
			<ReadingPrefsPopover open onClose={vi.fn()} />,
		);
		expect(html).toContain("点击立即应用");
		expect(html).not.toContain("试穿中");
		expect(html).not.toContain("退出试穿");
	});

	it("3. 故事设置 Prefs 收口为两层、过滤全部未接线开关（零「尚未生效」），PluginConsole 移除全局模块混入", () => {
		const prefsSrc = readV4("Prefs.tsx");
		expect(prefsSrc).toContain("常用配置");
		expect(prefsSrc).toContain("高级与兼容");
		expect(prefsSrc).toContain("item.wired");
		expect(prefsSrc).not.toContain("尚未生效");
		expect(prefsSrc).toContain('data-testid="prefs-advanced-fold"');

		const pluginSrc = readV4("PluginConsole.tsx");
		expect(pluginSrc).toContain("export function GlobalPluginsSection");
		expect(pluginSrc).not.toContain("全局模块（跨故事共用）");
	});

	it("4. ShellNav 首页导航收口为 3 项且移除常驻检视器入口，DockHealthBar 绿灯静默、黄红灯顶栏微点可达", () => {
		const navHtml = renderToStaticMarkup(
			<MemoryRouter>
				<ShellNav
					railCollapsed={false}
					onToggleRailCollapsed={vi.fn()}
					inStory={false}
					activeStoryId={null}
					base={null}
					storyTitle=""
					current="library"
					theme="auto"
					onCycleTheme={vi.fn()}
					toolsOpen={false}
					onToggleTools={vi.fn()}
					onCloseTools={vi.fn()}
					onOpenAssistant={vi.fn()}
					onOpenInspector={vi.fn()}
					onOpenShortcuts={vi.fn()}
					onOpenPalette={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(navHtml).toContain("书架");
		expect(navHtml).toContain("工坊与原著");
		expect(navHtml).toContain("全局设置");
		expect(navHtml).not.toContain('aria-label="打开检视器"');

		const green = makeHealth({ light: "green" });
		const red = makeHealth({ light: "red", paused: true, failures: 3 });
		expect(getBackgroundAttentionState(green)).toBeNull();
		expect(getBackgroundAttentionState(red)?.light).toBe("red");

		expect(
			renderToStaticMarkup(
				<DockHealthBar
					health={green}
					replayBusy={false}
					fallbackStartNodeId="n1"
					onJumpToNode={vi.fn()}
					onReplay={vi.fn()}
				/>,
			),
		).toBe("");

		const headerGreen = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="测试"
					branches={[]}
					headNodeId="n1"
					treeNodeCount={1}
					floorCount={2}
					busy={false}
					dockOpen={false}
					recap={null}
					backgroundHealth={green}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(headerGreen).not.toContain('data-testid="header-bg-dot"');

		const headerRed = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="测试"
					branches={[]}
					headNodeId="n1"
					treeNodeCount={1}
					floorCount={2}
					busy={false}
					dockOpen={false}
					recap={null}
					backgroundHealth={red}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(headerRed).toContain('data-testid="header-bg-dot"');
		expect(headerRed).toContain("is-red");
	});
});
