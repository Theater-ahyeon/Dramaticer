import { readFileSync } from "node:fs";
import type {
	NodeContextCacheSummary,
	StageModeStateView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpTransport } from "../src/api/http";
import { ContextCacheBanner } from "../src/v4/ContextFullModal";
import { InspectorCacheHealthBar } from "../src/v4/Inspector";
import {
	loadTurnModeGuideHidden,
	saveTurnModeGuideHidden,
	turnModeGuideHiddenKey,
} from "../src/v4/PlayComposer";
import { RegexTestPanel } from "../src/v4/RegexTestPanel";
import { StageModeView } from "../src/v4/StageModeView";
import {
	exportStoryCardFile,
	exportWorldsmithCardFile,
} from "../src/v4/story-export";

const DEGRADED_CACHE: NodeContextCacheSummary = {
	hitTokens: 1025,
	promptTokens: 2500,
	source: "channel",
	degraded: true,
	degradationReason: "系统前缀在历史中间发生变化",
	breakFloor: 12,
	prefixRebuildReason: "cold_prefix_changed",
	prefixStabilityRate: 0.72,
	cachedTokensRate: 0.41,
	coldPrefixHash: "abc123",
	prefixBytes: 4000,
	previousPrefixBytes: 4000,
	stablePrefixBytes: 2880,
	zoneTokens: {
		coldPrefix: 800,
		chapterArchives: 200,
		historyBlocks: 1200,
		hotSuffix: 300,
		contract: 120,
	},
};

const STAGE_WITH_CHAR: StageModeStateView = {
	enabled: true,
	storyId: "s1",
	nodeId: "n1",
	sceneKey: "hall",
	location: "旧宅门厅",
	weather: "细雨",
	atmosphere: "静谧",
	moodTag: null,
	sceneSummary: "门厅里点着一盏煤油灯。",
	sceneReviewNodeId: null,
	activeBackground: null,
	availableBackgrounds: [],
	characters: [
		{
			name: "林雪",
			entityId: "ent-linxue",
			portraitUrl: null,
			outfit: "黑色大衣",
			mood: "平静",
			posture: null,
			status: null,
			injuries: null,
			surfaceAttitude: null,
			lockedFields: [],
		},
	],
	pendingBackgroundJob: false,
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("Wave 10C 角色卡导出前端入口与 Wave 6–9 UI 精修", () => {
	it("exportStoryCardFile 与 exportWorldsmithCardFile 优先走 Android 原生下载桥，否则走二进制下载", async () => {
		const nativeCalls: { url: string; filename: string }[] = [];
		vi.stubGlobal("window", {
			location: { href: "http://127.0.0.1:8787/stories/s1/play" },
			DramaticerDownload: {
				downloadUrl: (url: string, filename: string) => {
					nativeCalls.push({ url, filename });
				},
			},
		});

		await exportStoryCardFile("s1", "png", { fallbackTitle: "雾港守灯人" });
		await exportStoryCardFile("s1", "charx", { fallbackTitle: "雾港守灯人" });
		await exportWorldsmithCardFile("ws-1", "png", {
			fallbackTitle: "雪原商队",
		});
		await exportWorldsmithCardFile("ws-1", "charx", {
			fallbackTitle: "雪原商队",
		});

		expect(nativeCalls).toEqual([
			{
				url: "http://127.0.0.1:8787/api/stories/s1/export-card?format=png",
				filename: "雾港守灯人.png",
			},
			{
				url: "http://127.0.0.1:8787/api/stories/s1/export-card?format=charx",
				filename: "雾港守灯人.charx",
			},
			{
				url: "http://127.0.0.1:8787/api/worldsmith/sessions/ws-1/export-card?format=png",
				filename: "雪原商队.png",
			},
			{
				url: "http://127.0.0.1:8787/api/worldsmith/sessions/ws-1/export-card?format=charx",
				filename: "雪原商队.charx",
			},
		]);

		// 无原生桥时通过 HttpTransport 下载
		const fetchedUrls: string[] = [];
		vi.stubGlobal("window", { setTimeout: () => 0 });
		vi.stubGlobal("URL", {
			createObjectURL: () => "blob:mock",
			revokeObjectURL: () => {},
		});
		vi.stubGlobal("document", {
			createElement: () => ({
				href: "",
				download: "",
				rel: "",
				click: () => {},
				remove: () => {},
			}),
			body: { appendChild: () => {} },
		});
		const transport = new HttpTransport({
			baseUrl: "",
			fetch: async (input) => {
				fetchedUrls.push(String(input));
				return new Response(new Uint8Array([1, 2, 3]), {
					status: 200,
					headers: {
						"Content-Type": "image/png",
						"Content-Disposition": 'attachment; filename="lin.png"',
					},
				});
			},
		});
		await exportStoryCardFile(
			"s1",
			"png",
			{ fallbackTitle: "林晚" },
			transport,
		);
		expect(fetchedUrls).toEqual(["/api/stories/s1/export-card?format=png"]);
	});

	it("PlayComposer 规划与深度写法说明使用独立隐藏键，收起规划不会误屏蔽深度", () => {
		const bag = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => bag.get(k) ?? null,
			setItem: (k: string, v: string) => {
				bag.set(k, v);
			},
			removeItem: (k: string) => {
				bag.delete(k);
			},
		});

		expect(turnModeGuideHiddenKey("plan")).not.toBe(
			turnModeGuideHiddenKey("deep"),
		);
		expect(loadTurnModeGuideHidden("plan")).toBe(false);
		expect(loadTurnModeGuideHidden("deep")).toBe(false);

		saveTurnModeGuideHidden("plan", true);
		expect(loadTurnModeGuideHidden("plan")).toBe(true);
		expect(loadTurnModeGuideHidden("deep")).toBe(false);

		saveTurnModeGuideHidden("deep", true);
		expect(loadTurnModeGuideHidden("deep")).toBe(true);
		saveTurnModeGuideHidden("plan", false);
		expect(loadTurnModeGuideHidden("plan")).toBe(false);
		expect(loadTurnModeGuideHidden("deep")).toBe(true);
	});

	it("RegexTestPanel 露出「取末楼正文」、空文本禁用运行按钮及快捷键提示", () => {
		const html = renderToStaticMarkup(
			<RegexTestPanel storyId="s1" initialOpen={true} />,
		);
		expect(html).toContain("取末楼正文");
		expect(html).toContain("Ctrl/Cmd+Enter");
		expect(html).toContain("请输入样例文本或取末楼正文后运行");
		expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
	});

	it("ContextCacheBanner 与 InspectorCacheHealthBar 在缓存降级且有 breakFloor 时提供「直跳第 N 楼」链接", () => {
		const modalHtml = renderToStaticMarkup(
			<MemoryRouter>
				<ContextCacheBanner cache={DEGRADED_CACHE} storyId="s1" />
			</MemoryRouter>,
		);
		expect(modalHtml).toContain("直跳第 12 楼");
		expect(modalHtml).toContain("/stories/s1/play?floor=12");

		const inspHtml = renderToStaticMarkup(
			<MemoryRouter>
				<InspectorCacheHealthBar cache={DEGRADED_CACHE} storyId="s1" />
			</MemoryRouter>,
		);
		expect(inspHtml).toContain("直跳第 12 楼");
		expect(inspHtml).toContain("/stories/s1/play?floor=12");
	});

	it("StageModeView 换装下拉使用 CSS 类 .stage-outfit-select 而非内联 minHeight: 28", () => {
		const stageSrc = readFileSync(
			new URL("../src/v4/StageModeView.tsx", import.meta.url),
			"utf8",
		);
		expect(stageSrc).toContain("stage-outfit-select");
		expect(stageSrc).not.toContain("minHeight: 28");

		const css = readFileSync(
			new URL("../src/v4/v4.css", import.meta.url),
			"utf8",
		);
		expect(css).toContain(".stage-outfit-select");
		expect(css).toContain("min-height: 38px");

		const rendered = renderToStaticMarkup(
			<MemoryRouter>
				<StageModeView
					storyId="s1"
					dockTick={0}
					hasWorkflows={false}
					onClose={vi.fn()}
					initialStage={STAGE_WITH_CHAR}
					initialCompact={false}
				/>
			</MemoryRouter>,
		);
		expect(rendered).toContain("林雪");
	});

	it("PlayHeader / WorldsmithStudio / MemoryRelationGraph / CanonBook / PlayComposer / AssistantDrawer / ImportInto 收边入口全部就位", () => {
		const exportModalSrc = readFileSync(
			new URL("../src/v4/StoryExportModal.tsx", import.meta.url),
			"utf8",
		);
		expect(exportModalSrc).toContain('kind: "card-png"');
		expect(exportModalSrc).toContain('kind: "card-charx"');
		expect(exportModalSrc).toContain("已导出角色卡 PNG");
		expect(exportModalSrc).toContain("已导出角色卡 .charx");

		const wsSrc = readFileSync(
			new URL("../src/v4/WorldsmithStudio.tsx", import.meta.url),
			"utf8",
		);
		expect(wsSrc).toContain("导出角色卡 PNG");
		expect(wsSrc).toContain("导出角色卡 .charx");

		const graphSrc = readFileSync(
			new URL("../src/v4/MemoryRelationGraph.tsx", import.meta.url),
			"utf8",
		);
		expect(graphSrc).toContain('window.addEventListener("keydown", onKeyDown)');
		expect(graphSrc).toContain('aria-label="收起节点详情"');

		const canonSrc = readFileSync(
			new URL("../src/v4/CanonBook.tsx", import.meta.url),
			"utf8",
		);
		expect(canonSrc).toContain('book.hasText && view === "chapters"');
		expect(canonSrc).toContain("setMobileTocOpen(false)");

		const composerSrc = readFileSync(
			new URL("../src/v4/PlayComposer.tsx", import.meta.url),
			"utf8",
		);
		expect(composerSrc).toContain("turnModeGuideHiddenKey");
		expect(composerSrc).toContain('if (event.key === "Escape")');

		const drawerSrc = readFileSync(
			new URL("../src/assistant/AssistantDrawer.tsx", import.meta.url),
			"utf8",
		);
		expect(drawerSrc).toContain("assistant-mobile-conv-menu");
		expect(drawerSrc).toContain("重命名会话");
		expect(drawerSrc).toContain("删除会话");

		const importSrc = readFileSync(
			new URL("../src/v4/ImportInto.tsx", import.meta.url),
			"utf8",
		);
		expect(importSrc).toContain("backfillElapsedSec");
		expect(importSrc).toContain("可先打开新故事记忆页查看进度");
	});
});
