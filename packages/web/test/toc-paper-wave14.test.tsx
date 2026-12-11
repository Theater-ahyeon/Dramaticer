import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupTimelineChapters as memoryGroupTimelineChapters } from "../src/v4/MemoryLedgerTabs";
import {
	PlaySearchBar,
	resolveNextSearchTab,
	triggerTocSceneJump,
} from "../src/v4/PlaySearchBar";
import { ReadingPrefsPopover } from "../src/v4/ReadingPrefsPopover";
import {
	buildChapterToc,
	formatFloorSpanLabel,
	formatTocSummary,
	groupTimelineChapters,
	resolveTocStartNodeId,
} from "../src/v4/chapter-toc";
import type { MemoryView } from "../src/v4/memory-types";
import {
	DISPLAY_THEME_OPTIONS,
	commitAccent,
	setDisplayTheme,
	setLowPower,
	setTheme,
	storedAccent,
	storedDisplayTheme,
	storedLowPower,
	storedOled,
	storedWarmPaper,
} from "../src/v4/stage";

const readV4File = (name: string): string =>
	readFileSync(new URL(`../src/v4/${name}`, import.meta.url), "utf8");

function installMockBrowserEnv() {
	const store = new Map<string, string>();
	const dataset: Record<string, string | undefined> = {};
	const listeners = new Map<string, Set<() => void>>();
	const localStorageMock = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, String(value));
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
		clear: () => store.clear(),
	};
	const windowMock = {
		addEventListener: (name: string, fn: () => void) => {
			const set = listeners.get(name) ?? new Set();
			set.add(fn);
			listeners.set(name, set);
		},
		removeEventListener: (name: string, fn: () => void) => {
			listeners.get(name)?.delete(fn);
		},
		dispatchEvent: (event: Event) => {
			for (const fn of listeners.get(event.type) ?? []) fn();
			return true;
		},
		matchMedia: () => ({ matches: false }),
	};
	vi.stubGlobal("localStorage", localStorageMock);
	vi.stubGlobal("window", windowMock);
	vi.stubGlobal("document", {
		documentElement: {
			dataset,
			classList: { add: vi.fn(), remove: vi.fn() },
		},
	});
	return { store, dataset };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

const SAMPLE_TIMELINE: MemoryView["timeline"] = [
	{
		id: "n4",
		title: "第 1 场",
		floors: 4,
		startFloorNo: 1,
		endFloorNo: 4,
		chapterNo: 1,
		summary:
			"铜钥匙在雾钟戏院后台失窃。林雪当场封锁了通往钟楼的暗门，并逐一核对当班名单。",
		present: ["林雪", "陈默"],
		changes: [],
		locked: false,
	},
	{
		id: "n9",
		title: "第 2 场",
		floors: 5,
		startFloorNo: 5,
		endFloorNo: 9,
		chapterNo: 1,
		summary: "",
		present: ["陈默", "老周"],
		changes: [],
		locked: false,
	},
	{
		id: "n10",
		title: "第 3 场",
		floors: 1,
		startFloorNo: 10,
		endFloorNo: 10,
		chapterNo: 2,
		summary: "钟楼顶层传来骤停的齿轮声。",
		present: ["林雪"],
		changes: [],
		locked: true,
	},
];

type Rgba = readonly [number, number, number, number];

function parseColor(value: string): Rgba | null {
	const hex = /^#([0-9a-f]{6})$/i.exec(value);
	if (hex?.[1] !== undefined) {
		const n = Number.parseInt(hex[1], 16);
		return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
	}
	const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
	return rgba === null
		? null
		: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
}

function over(top: Rgba, base: Rgba): Rgba {
	const a = top[3];
	return [
		top[0] * a + base[0] * (1 - a),
		top[1] * a + base[1] * (1 - a),
		top[2] * a + base[2] * (1 - a),
		1,
	];
}

function luminance([r, g, b]: Rgba): number {
	const f = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: Rgba, b: Rgba): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
		number,
		number,
	];
	return (hi + 0.05) / (lo + 0.05);
}

function extractCssTokens(css: string, opener: string): Map<string, Rgba> {
	const start = css.indexOf(opener);
	if (start < 0) throw new Error(`找不到 ${opener}`);
	const open = css.indexOf("{", start + opener.length - 1);
	const close = css.indexOf("}", open);
	const map = new Map<string, Rgba>();
	for (const [, name, value] of css
		.slice(open + 1, close)
		.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
		const color = parseColor(value?.trim() ?? "");
		if (name !== undefined && color !== null) map.set(name, color);
	}
	return map;
}

describe("Wave 14C：游玩页章节目录快跳、护眼暖纸底色与舞台按钮悬停微修", () => {
	it("1. chapter-toc 与 MemoryLedgerTabs 共用唯一章节分组函数，准确聚合起止楼号与单行摘要", () => {
		expect(memoryGroupTimelineChapters).toBe(groupTimelineChapters);
		expect(formatFloorSpanLabel(1, 4)).toBe("第 1–4 楼");
		expect(formatFloorSpanLabel(10, 10)).toBe("第 10 楼");
		expect(formatFloorSpanLabel(null, null)).toBe("");

		const toc = buildChapterToc(SAMPLE_TIMELINE);
		expect(toc).toHaveLength(2);
		expect(toc[0]?.title).toBe("第 1 章");
		expect(toc[0]?.rangeLabel).toBe("第 1–9 楼");
		expect(toc[0]?.scenes).toHaveLength(2);
		expect(toc[0]?.scenes[0]?.rangeLabel).toBe("第 1–4 楼");
		expect(toc[0]?.scenes[0]?.summary).toBe(
			"铜钥匙在雾钟戏院后台失窃。林雪当场封锁了通往钟楼的暗门，并逐一核对当班名单。",
		);
		expect(
			formatTocSummary(
				"铜钥匙在雾钟戏院后台失窃。林雪当场封锁了通往钟楼的暗门，并逐一核对当班名单，又顺着楼梯井找到了半枚带着机油味的鞋印。",
				[],
			),
		).toBe("铜钥匙在雾钟戏院后台失窃。");
		expect(
			formatTocSummary("这是一段没有句号且很长很长很长的连续叙述文本", [], 12),
		).toBe("这是一段没有句号且很长很…");
		// 空摘要自动回退到在场角色
		expect(toc[0]?.scenes[1]?.summary).toBe("在场：陈默、老周");
		expect(formatTocSummary("", [])).toBe("暂无场次摘要");
		expect(toc[1]?.title).toBe("第 2 章");
		expect(toc[1]?.scenes[0]?.rangeLabel).toBe("第 10 楼");

		// 解析起始楼号节点 ID
		const nodes = [{ id: "n1" }, { id: "n5" }];
		const metaById = new Map([
			["n1", { no: 1 }],
			["n5", { no: 5 }],
		]);
		expect(resolveTocStartNodeId(nodes, metaById, 1)).toBe("n1");
		expect(resolveTocStartNodeId(nodes, metaById, 10)).toBeNull();
		expect(resolveTocStartNodeId(nodes, metaById, null)).toBeNull();
	});

	it("2. PlaySearchBar 支持搜楼/书签/目录三页签、键盘循环切换、空态提示与场次快跳", () => {
		// 键盘左右/Home/End 导航
		expect(resolveNextSearchTab("search", "ArrowRight")).toBe("bookmarks");
		expect(resolveNextSearchTab("bookmarks", "ArrowRight")).toBe("toc");
		expect(resolveNextSearchTab("toc", "ArrowRight")).toBe("search");
		expect(resolveNextSearchTab("search", "ArrowLeft")).toBe("toc");
		expect(resolveNextSearchTab("toc", "Home")).toBe("search");
		expect(resolveNextSearchTab("search", "End")).toBe("toc");
		expect(resolveNextSearchTab("search", "Enter")).toBeNull();

		// 空场次目录渲染简洁中文空态且不报错
		const emptyHtml = renderToStaticMarkup(
			<PlaySearchBar
				open
				mode="toc"
				storyId="s1"
				initialTimeline={[]}
				onModeChange={vi.fn()}
				onClose={vi.fn()}
				nodes={[]}
				metaById={new Map()}
				hasMore={false}
				onLoadOlder={vi.fn()}
				bookmarks={[]}
				onJumpNode={vi.fn()}
				onJumpFloorNo={vi.fn(() => false)}
				onUpdateBookmarkNote={vi.fn()}
				onRemoveBookmark={vi.fn()}
			/>,
		);
		expect(emptyHtml).toContain('role="tablist"');
		expect(emptyHtml).toContain('role="tabpanel"');
		expect(emptyHtml).toContain("搜索 / 跳楼");
		expect(emptyHtml).toContain("节点标记");
		expect(emptyHtml).toContain("目录");
		expect(emptyHtml).toContain('aria-selected="true"');
		expect(emptyHtml).toContain("剧情推进满一幕后将自动生成场次目录。");

		// 有场次时展示章节标题、起止楼号与摘要
		const filledHtml = renderToStaticMarkup(
			<PlaySearchBar
				open
				mode="toc"
				storyId="s1"
				initialTimeline={SAMPLE_TIMELINE}
				onModeChange={vi.fn()}
				onClose={vi.fn()}
				nodes={[]}
				metaById={new Map()}
				hasMore={false}
				onLoadOlder={vi.fn()}
				bookmarks={[]}
				onJumpNode={vi.fn()}
				onJumpFloorNo={vi.fn(() => true)}
				onUpdateBookmarkNote={vi.fn()}
				onRemoveBookmark={vi.fn()}
			/>,
		);
		expect(filledHtml).toContain("目录 · 3");
		expect(filledHtml).toContain("第 1 章");
		expect(filledHtml).toContain("第 2 章");
		expect(filledHtml).toContain("第 1 场");
		expect(filledHtml).toContain("第 1–4 楼");
		expect(filledHtml).toContain("铜钥匙在雾钟戏院后台失窃。");

		// 点击快跳：已加载起始楼层直跳 jumpToNode；更早未加载楼层转交 jumpToFloorNo
		const onJumpNode = vi.fn();
		const onJumpFloorNo = vi.fn(() => true);
		const nodes = [{ id: "n1" }, { id: "n4" }];
		const metaById = new Map([
			["n1", { no: 1 }],
			["n4", { no: 4 }],
		]);
		expect(
			triggerTocSceneJump(
				{ id: "n4", startFloorNo: 1 },
				{ nodes, metaById, onJumpNode, onJumpFloorNo },
			),
		).toBeNull();
		expect(onJumpNode).toHaveBeenCalledWith("n1");
		expect(onJumpFloorNo).not.toHaveBeenCalled();

		expect(
			triggerTocSceneJump(
				{ id: "n10", startFloorNo: 10 },
				{ nodes, metaById, onJumpNode, onJumpFloorNo },
			),
		).toBeNull();
		expect(onJumpFloorNo).toHaveBeenCalledWith(10);

		const miss = triggerTocSceneJump(
			{ id: "n99", startFloorNo: 99 },
			{
				nodes,
				metaById,
				onJumpNode: vi.fn(),
				onJumpFloorNo: () => false,
			},
		);
		expect(miss).toBe("当前已加载楼层里未找到第 99 楼");

		// Play.tsx 已将 storyId 与 timelineTick 传入 PlaySearchBar
		const playSrc = readV4File("Play.tsx");
		expect(playSrc).toContain("storyId={storyId}");
		expect(playSrc).toContain("timelineTick={session.dockTick}");
	});

	it("3. 护眼「暖纸」底色支持即时切换、持久化恢复与恢复默认，且不破坏 OLED / 省电 / 强调色", () => {
		const { dataset } = installMockBrowserEnv();
		expect(DISPLAY_THEME_OPTIONS.some((opt) => opt.v === "warm-paper")).toBe(
			true,
		);

		setLowPower(true);
		commitAccent("jade");
		setDisplayTheme("warm-paper");
		expect(storedWarmPaper()).toBe(true);
		expect(storedOled()).toBe(false);
		expect(storedDisplayTheme()).toBe("warm-paper");
		expect(dataset.theme).toBe("light");
		expect(dataset.warmPaper).toBe("1");
		expect(dataset.oled).toBeUndefined();
		expect(storedLowPower()).toBe(true);
		expect(storedAccent()).toBe("jade");

		// ReadingPrefsPopover 渲染暖纸激活态并露出「恢复默认」
		const html = renderToStaticMarkup(
			<ReadingPrefsPopover open={true} onClose={vi.fn()} />,
		);
		expect(html).toContain("暖纸");
		expect(html).toContain("恢复默认");

		// 切到 OLED 自动清除暖纸；切回普通主题两者皆清
		setDisplayTheme("oled");
		expect(storedWarmPaper()).toBe(false);
		expect(storedOled()).toBe(true);
		expect(dataset.warmPaper).toBeUndefined();
		expect(dataset.oled).toBe("1");

		setDisplayTheme("warm-paper");
		setTheme("auto");
		expect(storedWarmPaper()).toBe(false);
		expect(storedDisplayTheme()).toBe("auto");
		expect(dataset.warmPaper).toBeUndefined();
		expect(dataset.theme).toBeUndefined();
	});

	it("4. 暖纸 CSS 令牌全项通过 WCAG AA 对比度，且 .head-stage-btn 激活态悬停权重高于 .btn.ghost:hover", () => {
		const v4Css = readV4File("v4.css");
		expect(v4Css).not.toMatch(/backdrop-filter/);
		expect(v4Css).toContain('html:root[data-warm-paper="1"]');

		const light = extractCssTokens(v4Css, "html:root {");
		const warm = new Map([
			...light,
			...extractCssTokens(v4Css, 'html:root[data-warm-paper="1"] {'),
		]);
		const get = (name: string): Rgba => {
			const val = warm.get(name);
			if (val === undefined) throw new Error(`暖纸缺少 --${name}`);
			return val;
		};
		for (const surface of ["bg", "sheet", "raise", "field"] as const) {
			for (const text of [
				"ink",
				"muted",
				"slate",
				"cinnabar-ink",
				"ok",
				"bad",
			] as const) {
				expect(contrast(get(text), get(surface))).toBeGreaterThanOrEqual(4.5);
			}
		}
		for (const [text, wash] of [
			["cinnabar-ink", "cinnabar-wash"],
			["ok", "ok-wash"],
			["bad", "bad-wash"],
			["muted", "soft"],
		] as const) {
			expect(
				contrast(get(text), over(get(wash), get("sheet"))),
			).toBeGreaterThanOrEqual(4.5);
		}
		for (const surface of ["sheet", "field"] as const) {
			expect(contrast(get("line-strong"), get(surface))).toBeGreaterThanOrEqual(
				3,
			);
		}

		// #309 微修：.btn.ghost.head-stage-btn[aria-pressed="true"]:hover:not(:disabled) 保底色不被冲淡
		expect(v4Css).toContain(
			'.btn.ghost.head-stage-btn[aria-pressed="true"]:hover:not(:disabled)',
		);
		// 390px 移动端标签单行滚动与目录摘要防溢出
		expect(v4Css).toMatch(/\.play-searchbar-tabs\s*\{[^}]*overflow-x:\s*auto;/);
		expect(v4Css).toMatch(/\.toc-summary\s*\{[^}]*text-overflow:\s*ellipsis;/);
	});
});
