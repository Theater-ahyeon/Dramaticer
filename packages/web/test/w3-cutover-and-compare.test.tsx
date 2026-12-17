import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BranchCompareView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App, resolveActiveUiShell } from "../src/App";
import { BranchComparePanel } from "../src/features/compare/BranchComparePanel";
import { AssetsStudioPage } from "../src/features/studios/AssetsStudioPage";
import {
	DEFAULT_RUNTIME_COMPUTE_PROFILE,
	loadRuntimeComputeProfile,
	saveRuntimeComputeProfile,
} from "../src/lib/compute-profile";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayTopbar } from "../src/shell/NextPlayTopbar";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextWorkbench } from "../src/shell/NextWorkbench";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

const SAMPLE_COMPARE_VIEW: BranchCompareView = {
	storyId: "s-1",
	leftNodeId: "n-a2",
	rightNodeId: "n-b2",
	lca: {
		nodeId: "n-0",
		floorNo: 1,
		role: "assistant",
		excerpt: "雨夜茶馆中，掌柜将青铜徽记推过柜台。",
		charCount: 19,
		createdAt: "2026-01-01T00:00:00Z",
	},
	leftBranch: {
		targetNodeId: "n-a2",
		targetFloorNo: 3,
		targetRole: "assistant",
		targetExcerpt: "你接过徽记并答应协助追查。",
		divergedSteps: 2,
		totalChars: 120,
		floors: [
			{
				nodeId: "n-a1",
				floorNo: 2,
				role: "user",
				excerpt: "我收下青铜徽记。",
				charCount: 8,
				createdAt: "2026-01-01T00:01:00Z",
			},
			{
				nodeId: "n-a2",
				floorNo: 3,
				role: "assistant",
				excerpt: "掌柜松了口气，递出一份旧地图。",
				charCount: 15,
				createdAt: "2026-01-01T00:02:00Z",
			},
		],
	},
	rightBranch: {
		targetNodeId: "n-b2",
		targetFloorNo: 3,
		targetRole: "assistant",
		targetExcerpt: "你推回徽记转身步入雨夜。",
		divergedSteps: 2,
		totalChars: 98,
		floors: [
			{
				nodeId: "n-b1",
				floorNo: 2,
				role: "user",
				excerpt: "我拒绝卷入旧账。",
				charCount: 8,
				createdAt: "2026-01-01T00:01:00Z",
			},
			{
				nodeId: "n-b2",
				floorNo: 3,
				role: "assistant",
				excerpt: "铜铃轻响，暗门后传来低沉脚步声。",
				charCount: 16,
				createdAt: "2026-01-01T00:02:00Z",
			},
		],
	},
	stateDiffs: [
		{
			key: "character.沈青.信任度",
			path: ["character", "沈青", "信任度"],
			namespace: "character",
			kind: "changed",
			leftValue: 80,
			rightValue: 20,
		},
		{
			key: "item.旧地图.持有者",
			path: ["item", "旧地图", "持有者"],
			namespace: "item",
			kind: "removed",
			leftValue: "主角",
		},
		{
			key: "scene.警戒状态",
			path: ["scene", "警戒状态"],
			namespace: "scene",
			kind: "added",
			rightValue: "高度戒备",
		},
	],
	unchangedStates: [
		{
			key: "scene.天气",
			path: ["scene", "天气"],
			namespace: "scene",
			value: "暴雨",
		},
	],
	stateSummary: {
		total: 3,
		added: 1,
		removed: 1,
		changed: 1,
		unchangedKeys: 1,
	},
};

describe("W3-A 单壳切流、零旧壳残余与 P2 分支并排对比", () => {
	it("packages/web/src/v4 目录已彻底清退，App.tsx 无条件挂载唯一新壳", () => {
		expect(existsSync(resolve(import.meta.dirname, "../src/v4"))).toBe(false);
		expect(resolveActiveUiShell("")).toBe("next");
		expect(resolveActiveUiShell("?ui=v4")).toBe("next");

		const appSrc = readFileSync(
			resolve(import.meta.dirname, "../src/App.tsx"),
			"utf8",
		);
		expect(appSrc).not.toContain("v4/");

		for (const route of [
			"/",
			"/login",
			"/stories/s-1/play",
			"/stories/s-1/memory",
			"/stories/s-1/outline",
			"/stories/s-1/lore",
			"/assets",
			"/assets/profiles",
			"/settings",
		]) {
			const html = renderToStaticMarkup(
				<MemoryRouter initialEntries={[route]}>
					<App />
				</MemoryRouter>,
			);
			expect(html, route).toContain(`data-testid="${NEXT_TESTIDS.shellRoot}"`);
		}
	});

	it("P2 BranchComparePanel 并排展示共同起点、左右分支楼层与结构化台账差异，且守 D2 与纯语义样式", () => {
		const html = renderToStaticMarkup(
			<BranchComparePanel
				storyId="s-1"
				leftNodeId="n-a2"
				rightNodeId="n-b2"
				initialData={SAMPLE_COMPARE_VIEW}
				onSwitchHead={() => {}}
				onClose={() => {}}
			/>,
		);
		expect(html).toContain('data-testid="branch-compare-panel"');
		expect(html).toContain('data-testid="branch-compare-lca"');
		expect(html).toContain('data-testid="branch-compare-side-left"');
		expect(html).toContain('data-testid="branch-compare-side-right"');
		expect(html).toContain("共同起点 · 第 1 楼");
		expect(html).toContain("character.沈青.信任度");
		expect(html).toContain("item.旧地图.持有者");
		expect(html).toContain("scene.警戒状态");
		expect(html).toContain("高度戒备");

		const panelSrc = readFileSync(
			resolve(
				import.meta.dirname,
				"../src/features/compare/BranchComparePanel.tsx",
			),
			"utf8",
		);
		expect(panelSrc).not.toMatch(/from\s+["'][^"']*(?:v4|shell)\//);

		const panelCss = readFileSync(
			resolve(
				import.meta.dirname,
				"../src/features/compare/branch-compare.css",
			),
			"utf8",
		);
		expect(panelCss.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(panelCss).not.toMatch(/backdrop-filter/);
	});

	it("RuntimeComputeProfile 默认 lean（I11），仅允许玩家手动切换至 rich/abundant", () => {
		const map = new Map<string, string>();
		const memStorage = {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => {
				map.set(k, v);
			},
			removeItem: (k: string) => {
				map.delete(k);
			},
		};

		expect(DEFAULT_RUNTIME_COMPUTE_PROFILE).toBe("lean");
		expect(loadRuntimeComputeProfile("s-1", memStorage)).toBe("lean");

		expect(() =>
			saveRuntimeComputeProfile("rich", {
				manualByPlayer: false,
				storyId: "s-1",
				storage: memStorage,
			}),
		).toThrow(/I11/);

		expect(
			saveRuntimeComputeProfile("rich", {
				manualByPlayer: true,
				storyId: "s-1",
				storage: memStorage,
			}),
		).toBe("rich");
		expect(loadRuntimeComputeProfile("s-1", memStorage)).toBe("rich");

		expect(
			saveRuntimeComputeProfile("lean", {
				manualByPlayer: true,
				storyId: "s-1",
				storage: memStorage,
			}),
		).toBe("lean");
		expect(loadRuntimeComputeProfile("s-1", memStorage)).toBe("lean");
	});

	it("设置页、资产库与工作台彻底移除假面板/假音频工坊入口，仅保留真实导出与算力档位", () => {
		const settingsHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active={false}>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(settingsHtml).toContain(
			`data-testid="${NEXT_TESTIDS.computeProfileSelect}"`,
		);
		expect(settingsHtml).toContain(
			`data-testid="${NEXT_TESTIDS.exportLightBackupBtn}"`,
		);
		expect(settingsHtml).toContain(
			`data-testid="${NEXT_TESTIDS.exportDiagnosticsBtn}"`,
		);
		expect(settingsHtml).not.toContain("next-settings-audio-studio-toggle");
		expect(settingsHtml).not.toContain("AudioBgmStudio");
		expect(settingsHtml).not.toContain("切回旧版界面");

		const assetsHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/assets"]}>
				<AssetsStudioPage />
			</MemoryRouter>,
		);
		expect(assetsHtml).not.toContain("assets-panel-studio-toggle");
		expect(assetsHtml).not.toContain("PanelStudio");

		const wbHtml = renderToStaticMarkup(
			<ToastProvider>
				<NextWorkbench
					storyId="s-1"
					storyTitle="测试故事"
					headNodeId="n-1"
					open
					activeTab="lore"
					isDesktop
					isStreaming={false}
					settings={null}
					direction={null}
					onClose={() => {}}
					onSelectTab={() => {}}
					onSwitchHead={() => {}}
					onChangeMode={() => {}}
					onToggleStateLock={async () => {}}
				/>
			</ToastProvider>,
		);
		expect(wbHtml).not.toContain("next-workbench-panel-studio-btn");
		expect(wbHtml).not.toContain("next-workbench-audio-studio-btn");
		expect(wbHtml).not.toContain("Luker 面板工坊");
		expect(wbHtml).not.toContain("语音与 BGM");
		expect(wbHtml).toContain(`data-testid="${NEXT_TESTIDS.exportTemplateBtn}"`);
		expect(wbHtml).toContain(
			`data-testid="${NEXT_TESTIDS.computeProfileSelect}"`,
		);

		const noop = () => {};
		const mobileTopbarHtml = renderToStaticMarkup(
			<NextPlayTopbar
				title="雾港"
				canonInfo={null}
				stageMode="book"
				zenMode={false}
				undoCount={0}
				alertMessage={null}
				isMobile
				active={false}
				onToggleBranch={noop}
				onSetStageMode={noop}
				onToggleZen={noop}
				onToggleTypo={noop}
				onUndo={noop}
				onToggleWorkbench={noop}
				onOpenInspector={noop}
			/>,
		);
		const topbarHeaderMatch =
			mobileTopbarHtml.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
		const mobileButtonCount = (topbarHeaderMatch.match(/<button\b/g) ?? [])
			.length;
		expect(mobileButtonCount).toBeLessThanOrEqual(4);
		expect(mobileTopbarHtml).toContain(
			`data-testid="${NEXT_TESTIDS.topbarMoreBtn}"`,
		);
		const desktopTopbarHtml = renderToStaticMarkup(
			<NextPlayTopbar
				title="雾港"
				canonInfo={null}
				stageMode="book"
				zenMode={false}
				undoCount={0}
				alertMessage={null}
				isMobile={false}
				active={false}
				onToggleBranch={noop}
				onSetStageMode={noop}
				onToggleZen={noop}
				onToggleTypo={noop}
				onUndo={noop}
				onToggleWorkbench={noop}
				onOpenInspector={noop}
			/>,
		);
		expect(desktopTopbarHtml).toContain(
			`data-testid="${NEXT_TESTIDS.topbarMoreBtn}"`,
		);

		const playViewSrc = readFileSync(
			resolve(import.meta.dirname, "../src/shell/NextPlayView.tsx"),
			"utf8",
		);
		expect(playViewSrc).toContain("native.visual-stage");
	});
});
