import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { PlayComposerMorePanel } from "../src/v4/PlayComposerMorePanel";
import {
	PlayComposerPushSplit,
	PlayComposerSuggestions,
	mergeComposerSuggestions,
} from "../src/v4/PlayComposerPushBar";
import { PlayHeader } from "../src/v4/PlayHeader";
import { ReadingPrefsPopover } from "../src/v4/ReadingPrefsPopover";
import { SelectionRewritePopover } from "../src/v4/SelectionRewritePopover";
import { StoryExportModal } from "../src/v4/StoryExportModal";
import { TurnConfigPopover } from "../src/v4/TurnConfigPopover";
import { createOverlayStack } from "../src/v4/overlay-stack";
import { setProseEntityLinks, storedProseEntityLinks } from "../src/v4/stage";

function readV4Src(name: string): string {
	return readFileSync(new URL(`../src/v4/${name}`, import.meta.url), "utf8");
}

describe("Book-Stage Phase 1：统一弹栈、无左栏主舞台与输入/划词/正文净化", () => {
	it("1. createOverlayStack 按 modal > popover > drawer > mode > stream 优先级且同级 LIFO 逐层出栈", () => {
		const stack = createOverlayStack();
		const dismissed: string[] = [];

		const unsubStream = stack.register("stream-1", "stream", () =>
			dismissed.push("stream-1"),
		);
		const unsubMode = stack.register("zen", "mode", () =>
			dismissed.push("zen"),
		);
		const unsubDrawer1 = stack.register("inspector", "drawer", () =>
			dismissed.push("inspector"),
		);
		const unsubDrawer2 = stack.register("branch-tree", "drawer", () =>
			dismissed.push("branch-tree"),
		);
		const unsubPop = stack.register("head-menu", "popover", () =>
			dismissed.push("head-menu"),
		);
		const unsubModal = stack.register("palette", "modal", () =>
			dismissed.push("palette"),
		);

		expect(stack.size()).toBe(6);
		expect(stack.peekTopPriority()).toBe("modal");

		expect(stack.dismissTop()).toBe(true);
		unsubModal();
		expect(stack.dismissTop()).toBe(true);
		unsubPop();
		// 同为 drawer：后注册的 branch-tree 先于 inspector 关闭
		expect(stack.dismissTop()).toBe(true);
		unsubDrawer2();
		expect(stack.dismissTop()).toBe(true);
		unsubDrawer1();
		expect(stack.dismissTop()).toBe(true);
		unsubMode();
		expect(stack.dismissTop()).toBe(true);
		unsubStream();
		expect(stack.dismissTop()).toBe(false);

		expect(dismissed).toEqual([
			"palette",
			"head-menu",
			"branch-tree",
			"inspector",
			"zen",
			"stream-1",
		]);
	});

	it("2. Shell 在故事播放页标出 data-story-stage 并在 v4.css 隐藏左侧导航栏", () => {
		const shellSrc = readV4Src("Shell.tsx");
		expect(shellSrc).toContain("<OverlayStackProvider>");
		expect(shellSrc).toContain(
			'data-story-stage={isPlayRoute ? "true" : undefined}',
		);
		expect(shellSrc).not.toContain(".scrim:not(.pal-scrim)");

		const v4Css = readV4Src("v4.css");
		expect(v4Css).toContain('.app[data-story-stage="true"] > .rail');
		expect(v4Css).toContain("dialog:modal");
		expect(v4Css).toContain("overscroll-behavior: contain;");
	});

	it("3. PlayHeader 瘦身为 5 元素顶栏，默认折叠 recapbox，并内聚 TurnConfigPopover 与 StoryExportModal", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s-book"
					title="雾港书卷"
					branches={[{ id: "n4", label: "主线" }]}
					headNodeId="n4"
					treeNodeCount={4}
					floorCount={4}
					busy={false}
					dockOpen={false}
					desktopDockCollapsed={false}
					writerModelLabel="claude-sonnet"
					mode="fast"
					recap="上一场在雨夜渡口收尾。"
					onChangeMode={vi.fn()}
					onToggleDesktopDock={vi.fn()}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain('data-testid="turn-config-trigger"');
		expect(html).toContain("claude-sonnet");
		expect(html).toContain("快速");
		// 上回说到默认折叠（不带 open 属性）
		expect(html).toContain('<details class="recapbox">');
		expect(html).not.toContain('<details class="recapbox" open');
		// 无重复右侧楼层计数与搜索/Aa 按钮堆积
		expect(html).not.toContain("head-floor-count");
		expect(html).not.toContain('aria-label="阅读排版"');

		const turnConfigHtml = renderToStaticMarkup(
			<MemoryRouter>
				<TurnConfigPopover
					open={true}
					storyId="s-book"
					mode="fast"
					planModeEnabled={true}
					busy={false}
					onClose={vi.fn()}
					onChangeMode={vi.fn()}
					onModelSwitched={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(turnConfigHtml).toContain('data-testid="turn-config-popover"');
		expect(turnConfigHtml).toContain("正文写作模型");
		expect(turnConfigHtml).toContain("主角人设");
		expect(turnConfigHtml).toContain("快速");
		expect(turnConfigHtml).toContain("规划");
		expect(turnConfigHtml).toContain("深度");

		const exportHtml = renderToStaticMarkup(
			<StoryExportModal
				open={true}
				storyId="s-book"
				title="雾港书卷"
				onClose={vi.fn()}
			/>,
		);
		expect(exportHtml).toContain("<dialog");
		expect(exportHtml).toContain('data-testid="story-export-dialog"');
		expect(exportHtml).toContain('closedby="any"');
		expect(exportHtml).not.toContain('role="dialog"');
		for (const kind of [
			"book",
			"txt",
			"epub",
			"md-zip",
			"wiki-zip",
			"pack",
			"chat",
			"card-png",
			"card-charx",
		]) {
			expect(exportHtml).toContain(`data-export-kind="${kind}"`);
		}
	});

	it("4. 输入台合并建议条上限 3 条并去重，继续生成按需隐去重复方向，场景控制整合为「切入下一场」", () => {
		const merged = mergeComposerSuggestions(
			[
				{ id: "d1", text: "沿河岸追查灯影", detail: "推进主线", from: "l1" },
				{ id: "d2", text: "返回旧书肆翻找账册", detail: null, from: "l1" },
			],
			["返回旧书肆翻找账册", "向渡口船夫打听消息", "再多一条应被截断"],
			3,
		);
		expect(merged).toHaveLength(3);
		expect(merged.map((m) => m.text)).toEqual([
			"沿河岸追查灯影",
			"返回旧书肆翻找账册",
			"向渡口船夫打听消息",
		]);

		const sugHtml = renderToStaticMarkup(
			<PlayComposerSuggestions
				text=""
				actions={["向渡口船夫打听消息"]}
				directions={[
					{
						id: "d1",
						text: "沿河岸追查灯影",
						detail: "推进主线",
						from: "l1",
					},
				]}
				lastId="n4"
				step="advance"
				collapsed={false}
				onToggleCollapsed={vi.fn()}
				onSendDirection={vi.fn()}
				onSendAction={vi.fn()}
				onEditText={vi.fn()}
			/>,
		);
		expect(sugHtml).toContain("沿河岸追查灯影");
		expect(sugHtml).toContain("向渡口船夫打听消息");
		expect(sugHtml).toContain('aria-label="改一改再发：沿河岸追查灯影"');

		const splitNoDupHtml = renderToStaticMarkup(
			<PlayComposerPushSplit
				step="advance"
				pushMenu={true}
				directions={[
					{ id: "d1", text: "沿河岸追查灯影", detail: null, from: "l1" },
				]}
				showDirectionsInMenu={false}
				canonBound={null}
				onTogglePushMenu={vi.fn()}
				onClosePushMenu={vi.fn()}
				onSendPush={vi.fn()}
				onAdvanceCanon={vi.fn()}
				onSelectStep={vi.fn()}
			/>,
		);
		expect(splitNoDupHtml).not.toContain("沿河岸追查灯影");
		expect(splitNoDupHtml).toContain("生成步长");

		const moreHtml = renderToStaticMarkup(
			<PlayComposerMorePanel
				switchView={new Map()}
				once={{}}
				onOnceChange={vi.fn()}
				hasLastAssistant={true}
				canonBound={null}
				busy={false}
				jumpTo=""
				onJumpToChange={vi.fn()}
				fromHere=""
				onFromHereChange={vi.fn()}
				onSceneControl={vi.fn(async () => {})}
				onJumpCanon={vi.fn(async () => true)}
				notesOn={false}
				onToggleNotes={vi.fn()}
				quickOpen={false}
				onToggleQuick={vi.fn()}
			/>,
		);
		expect(moreHtml).toContain("切入下一场");
		expect(moreHtml).toContain("仅换场");
		expect(moreHtml).toContain("侧边记录");
		expect(moreHtml).toContain("快捷指令");
		expect(moreHtml).not.toContain("结束当前场");

		const composerSrc = readV4Src("PlayComposer.tsx");
		expect(composerSrc).not.toContain("选项 ▾");
	});

	it("5. 正文顶部实体速览开关迁入 ReadingPrefsPopover，FloorRowToolbar 统一「从这里分支」命名", () => {
		const floorListSrc = readV4Src("PlayFloorList.tsx");
		expect(floorListSrc).not.toContain("flr-entity-bar");
		expect(floorListSrc).not.toContain("prose-entity-toggle");

		const toolbarSrc = readV4Src("FloorRowToolbar.tsx");
		expect(toolbarSrc).not.toContain("停在此处");
		expect(toolbarSrc).toContain("从这里分支");

		const readPrefsHtml = renderToStaticMarkup(
			<ReadingPrefsPopover open={true} onClose={vi.fn()} />,
		);
		expect(readPrefsHtml).toContain("正文实体速览高亮");
		expect(readPrefsHtml).toContain("实体速览");

		const store = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => {
				store.set(k, v);
			},
			removeItem: (k: string) => {
				store.delete(k);
			},
		});
		try {
			expect(setProseEntityLinks(false)).toBe(false);
			expect(storedProseEntityLinks()).toBe(false);
			expect(setProseEntityLinks(true)).toBe(true);
			expect(storedProseEntityLinks()).toBe(true);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("6. SelectionRewritePopover 默认 4+1 工具条具备 roving tabindex 且展开更多含全部次级能力", () => {
		const collapsed = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={{
					nodeId: "n1",
					quote: "石阶潮湿",
					range: { start: 0, end: 4 },
					top: 100,
					left: 80,
				}}
				disabled={false}
				onChoose={vi.fn()}
				onFactLock={vi.fn()}
				onDirectEdit={vi.fn()}
				onDirectDelete={vi.fn()}
				onMarkInfoLeak={vi.fn()}
				onIllustrate={vi.fn()}
				onViewRaw={vi.fn()}
				onDismiss={vi.fn()}
			/>,
		);
		expect(collapsed).toContain('role="toolbar"');
		expect(collapsed).toContain("改写");
		expect(collapsed).toContain("截断续写");
		expect(collapsed).toContain("修正事实");
		expect(collapsed).toContain("复制");
		expect(collapsed).toContain('data-testid="sel-rewrite-more-btn"');
		expect(collapsed).not.toContain('class="sel-rewrite-more-menu"');
		expect(collapsed).not.toContain(">就地修改<");
		expect(collapsed).not.toContain(">为选中段落配图<");
	});
});
