import { readFileSync } from "node:fs";
import type { WorldsmithDraftView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { BranchTreeDrawer } from "../src/v4/BranchTreeDrawer";
import { countWorldCodexItems, formatLoreSubtitle } from "../src/v4/Lore";
import {
	GRAPH_MIN_READABLE_W,
	MemoryRelationGraph,
} from "../src/v4/MemoryRelationGraph";
import { PlayHeader } from "../src/v4/PlayHeader";
import {
	FINE_POINTER_GAP,
	resolveSelectionPopoverTop,
} from "../src/v4/SelectionRewritePopover";
import { shouldShowPaletteHitTitle } from "../src/v4/Shell";
import { WorldsmithChatPane } from "../src/v4/WorldsmithChatPane";
import type { MemoryView } from "../src/v4/memory-types";
import { ToastProvider } from "../src/v4/ui";

const readV4File = (name: string): string =>
	readFileSync(new URL(`../src/v4/${name}`, import.meta.url), "utf8");

describe("Wave 13 Track C：双视口 UX / 视觉 / 响应式收口回归测试", () => {
	it("1. Play 舞台模式吸顶承载且顶栏按钮有明确激活态样式", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="测试故事"
					branches={[]}
					headNodeId="n1"
					treeNodeCount={1}
					floorCount={5}
					busy={false}
					dockOpen={false}
					writerModelLabel="demo"
					mode="fast"
					recap={null}
					visualStageEnabled={true}
					stageModeOpen={true}
					onToggleStageMode={vi.fn()}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("head-stage-btn");
		expect(html).toContain('aria-pressed="true"');

		const playSrc = readV4File("Play.tsx");
		expect(playSrc).toContain('className="stage-sticky-host"');

		const v4Css = readV4File("v4.css");
		expect(v4Css).toContain(".stage-sticky-host");
		expect(v4Css).toContain('.head-stage-btn[aria-pressed="true"]');
	});

	it("2. Lore 原生故事页头统计世界图谱实际条目数，且分页标签补齐 flex: none 防 390px 叠字", () => {
		const count = countWorldCodexItems({
			axioms: [
				{
					id: "a1",
					storyId: "s1",
					title: "雾港禁海令",
					content: "子夜后禁止出港",
					enabled: true,
					sortOrder: 0,
					updatedAt: "2026-12-07T00:00:00Z",
				},
			],
			profiles: Array.from({ length: 5 }, (_, idx) => ({
				entityId: `e${idx}`,
				storyId: "s1",
				name: `角色${idx}`,
				kind: "character" as const,
				aliases: [],
				summary: "",
				publicProfile: "",
				deepProfile: "",
				secrets:
					idx === 0
						? [
								{
									id: "sec1",
									fact: "隐藏身份",
									knownBy: [],
									mistakenBeliefs: {},
									unlockWhen: "",
								},
							]
						: [],
				habits: [],
				roleInStory: "supporting" as const,
				source: "manual" as const,
				isFallback: false,
				updatedAt: "2026-12-07T00:00:00Z",
			})),
			relations: Array.from({ length: 4 }, (_, idx) => ({
				id: `r${idx}`,
				storyId: "s1",
				sourceEntityId: "e0",
				sourceName: "角色0",
				relationType: "搭档",
				targetEntityId: `e${idx + 1}`,
				targetName: `角色${idx + 1}`,
				note: "",
				anchorNodeId: null,
				updatedAt: "2026-12-07T00:00:00Z",
			})),
			threads: [],
		});
		expect(count).toBe(11);

		expect(
			formatLoreSubtitle({
				entryCount: 0,
				editedCount: 0,
				showLoreCopy: false,
				hasCodex: true,
				codexCount: 11,
				codexLoading: false,
			}),
		).toBe("世界图谱共 11 条，改的是这个故事自己的设定。");

		expect(
			formatLoreSubtitle({
				entryCount: 8,
				editedCount: 2,
				showLoreCopy: true,
				hasCodex: true,
				codexCount: 11,
				codexLoading: false,
			}),
		).toBe("共 8 条，改的是这个故事自己的副本。你改过 2 条。");

		expect(
			formatLoreSubtitle({
				entryCount: 0,
				editedCount: 0,
				showLoreCopy: false,
				hasCodex: false,
				codexCount: 0,
				codexLoading: true,
			}),
		).toBe("正在读取世界图谱…");

		const v4Css = readV4File("v4.css");
		expect(v4Css).toMatch(
			/\.subtabs button,\s*\.tabs button\s*\{[^}]*flex:\s*none;/,
		);
	});

	it("3 & 4. BranchTreeDrawer 仅内部列表滚动保顶栏可见，且 390px .inspector 抽屉隐藏底栏防压挡", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<BranchTreeDrawer
						open={true}
						storyId="s1"
						tree={{
							storyId: "s1",
							headNodeId: "n2",
							roots: ["n1"],
							nodes: [
								{
									id: "n1",
									parentId: null,
									childIds: ["n2"],
									role: "assistant",
									preview: "开场",
									createdAt: "2026-12-07T00:00:00Z",
								},
								{
									id: "n2",
									parentId: "n1",
									childIds: [],
									role: "user",
									preview: "推开门",
									createdAt: "2026-12-07T00:01:00Z",
								},
							],
						}}
						busy={false}
						onClose={vi.fn()}
						onSelectNode={vi.fn()}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(html).toContain("<h2>分支树</h2>");
		expect(html).toContain('class="branchtree-list"');

		const branchSrc = readV4File("BranchTreeDrawer.tsx");
		expect(branchSrc).toContain("list.scrollTo");

		const v4Css = readV4File("v4.css");
		expect(v4Css).toMatch(
			/\.branchtree\s*\{[^}]*display:\s*flex;[^}]*overflow:\s*hidden;/,
		);
		expect(v4Css).toMatch(/\.branchtree-list\s*\{[^}]*overflow-y:\s*auto;/);
		expect(v4Css).toContain("body:has(.inspscrim, .inspector) .rail");
	});

	it("5 & 6. Library 390px 瘦身、Play 桌面分支不重复显示楼号、移动端单行顶栏与触控热区 >= 36px", () => {
		const withMatchingBranch = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="雾港旧案"
					branches={[
						{ id: "n5a", label: "第 5 楼 · 分支甲" },
						{ id: "n5b", label: "第 5 楼 · 分支乙" },
					]}
					headNodeId="n5a"
					treeNodeCount={6}
					floorCount={5}
					busy={false}
					dockOpen={false}
					writerModelLabel="demo"
					mode="fast"
					recap={null}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(withMatchingBranch).not.toContain("head-floor-count");

		const midBranch = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="雾港旧案"
					branches={[
						{ id: "n5a", label: "第 5 楼 · 分支甲" },
						{ id: "n5b", label: "第 5 楼 · 分支乙" },
					]}
					headNodeId="n3"
					treeNodeCount={6}
					floorCount={3}
					busy={false}
					dockOpen={false}
					writerModelLabel="demo"
					mode="fast"
					recap={null}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(midBranch).not.toContain("head-floor-count");
		expect(midBranch).toContain('data-testid="head-title-trigger"');
		expect(midBranch).toContain("第 3 楼");

		const v4Css = readV4File("v4.css");
		expect(v4Css).toContain(".hero-cta .btn.gold");
		expect(v4Css).toContain(".hero-cta .btn:not(.gold)");
		expect(v4Css).toMatch(/\.shelf-row\s*\{\s*flex-wrap:\s*nowrap;/);
		expect(v4Css).toMatch(
			/@media \(pointer: coarse\)[\s\S]*?\.swipe-nav button[\s\S]*?min-block-size:\s*36px;/,
		);
		expect(v4Css).toMatch(
			/@media \(pointer: coarse\)[\s\S]*?\.tts-p-btn[\s\S]*?min-block-size:\s*36px;/,
		);
		expect(v4Css).toMatch(
			/@media \(pointer: coarse\)[\s\S]*?\.lib-chip,\s*\.seg\.sm button[\s\S]*?min-block-size:\s*36px;/,
		);
		expect(v4Css).toMatch(
			/@media \(max-width: 520px\)[\s\S]*?\.sheet-head\s*\{[^}]*flex-wrap:\s*nowrap;/,
		);
	});

	it("7. 引用块朗读按钮通配首子元素对齐，划词浮层距楼层顶栏过近时自动翻转到选区下方", () => {
		const v4Css = readV4File("v4.css");
		expect(v4Css).toContain(".prose-tts-row > :first-child");
		expect(v4Css).not.toContain(".prose-tts-row > p {");

		// 选区位于首段（selectionTop=150，楼层顶栏底边 minAboveTop=136），放上方（92）会盖住顶栏，应翻转至选区下方（174+10=184）
		expect(
			resolveSelectionPopoverTop({
				selectionTop: 150,
				selectionBottom: 174,
				popHeight: 48,
				safeTop: 60,
				safeBottom: 700,
				coarsePointer: false,
				minAboveTop: 136,
			}),
		).toBe(174 + FINE_POINTER_GAP);

		// 若下方已接近输入台放不下，则回退到选区上方（仍受 safeTop 保护）
		expect(
			resolveSelectionPopoverTop({
				selectionTop: 150,
				selectionBottom: 174,
				popHeight: 48,
				safeTop: 60,
				safeBottom: 210,
				coarsePointer: false,
				minAboveTop: 136,
			}),
		).toBe(150 - 48 - FINE_POINTER_GAP);
	});

	it("8. CommandPalette 正文命中去重标题，提供触控关闭按钮且触屏隐藏纯键盘提示底栏", () => {
		expect(
			shouldShowPaletteHitTitle({
				kind: "prose",
				floorNo: 1,
				title: "第 1 楼 · 正文",
			}),
		).toBe(false);
		expect(
			shouldShowPaletteHitTitle({
				kind: "prose",
				floorNo: 5,
				title: "第 5 楼",
			}),
		).toBe(false);
		expect(
			shouldShowPaletteHitTitle({
				kind: "entity",
				floorNo: null,
				title: "林雪",
			}),
		).toBe(true);
		expect(
			shouldShowPaletteHitTitle({
				kind: "lore",
				floorNo: null,
				title: "雾港铁律",
			}),
		).toBe(true);

		const paletteSrc = readV4File("CommandPalette.tsx");
		expect(paletteSrc).toContain('className="pal-head"');
		expect(paletteSrc).toContain('aria-label="关闭命令面板"');

		const v4Css = readV4File("v4.css");
		expect(v4Css).toMatch(
			/@media \(pointer: coarse\)[\s\S]*?\.pal footer\s*\{\s*display:\s*none;/,
		);
	});

	it("9. Memory 关系图谱使用圆环焦点态、独立实底边标签层与窄屏最小可读画布宽", () => {
		const data: MemoryView = {
			notebook: [],
			pages: [
				{
					id: "p1",
					kind: "character",
					name: "林雪",
					aliases: [],
					uptoFloor: 5,
					lead: "与陈默保持戒备。",
					leadLocked: false,
					sections: [],
				},
				{
					id: "p2",
					kind: "character",
					name: "陈默",
					aliases: [],
					uptoFloor: 5,
					lead: "追踪线索。",
					leadLocked: false,
					sections: [],
				},
			],
			situation: null,
			state: [],
			secrets: [],
			timeline: [],
			prefs: [],
			rejections: [],
		};
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryRelationGraph storyId="s1" data={data} onOpenPage={vi.fn()} />
			</MemoryRouter>,
		);
		expect(html).toContain('<section class="mem-graph-stage"');
		expect(html).toContain('aria-label="关系图谱画布"');
		expect(html).toContain(`min-width:${GRAPH_MIN_READABLE_W}px`);
		expect(html).toContain('class="mem-graph-edge-labels"');
		expect(html).toContain('class="mem-graph-node-focus"');
		expect(html.indexOf('class="mem-graph-edges"')).toBeLessThan(
			html.indexOf('class="mem-graph-edge-labels"'),
		);
		expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);

		const panelsCss = readV4File("panels.css");
		expect(panelsCss).toMatch(
			/\.mem-graph-node:focus,\s*\.mem-graph-node:focus-visible\s*\{\s*outline:\s*none;/,
		);
		expect(panelsCss).toContain(
			".mem-graph-node:focus-visible .mem-graph-node-focus",
		);
		expect(panelsCss).toContain(
			"color-mix(in srgb, var(--cinnabar) 14%, var(--sheet))",
		);
	});

	it("10. GlobalSettings 渠道向导移动端改自然流底，Worldsmith 窄屏收纳导出项且空态文案适配双端", () => {
		const v4Css = readV4File("v4.css");
		expect(v4Css).toMatch(
			/@media \(max-width: 768px\)[\s\S]*?\.wizard-sticky-foot\s*\{[^}]*position:\s*static;/,
		);
		expect(v4Css).toContain(".ws-studio .ws-desktop-only");
		expect(v4Css).toContain(".ws-studio .ws-mobile-more");

		const wsSrc = readV4File("WorldsmithStudio.tsx");
		expect(wsSrc).toContain('aria-label="更多构思操作"');
		expect(wsSrc).toContain("ws-desktop-only");
		expect(wsSrc).toContain("ws-mobile-more");

		const emptyDraft: WorldsmithDraftView = {
			title: "未命名故事",
			summary: "",
			protagonistKey: null,
			personaId: null,
			personaText: "",
			openingGreeting: "",
			worldAxioms: [],
			entities: [],
			relations: [],
			openThreads: [],
			styleExemplars: [],
			skills: [],
		};
		const chatHtml = renderToStaticMarkup(
			<ToastProvider>
				<WorldsmithChatPane
					session={{
						id: "ws-1",
						title: "雾港",
						status: "idle",
						modelAlias: null,
						thinking: "low",
						finalizedStoryId: null,
						finalizedStoryArchived: false,
						draft: emptyDraft,
						messages: [],
						createdAt: "2026-12-07T00:00:00Z",
						updatedAt: "2026-12-07T00:00:00Z",
					}}
					channels={null}
					stream={{ active: false, text: "", thinking: "", tools: [] }}
					input=""
					modelAlias=""
					thinking="low"
					busy={false}
					isRunning={false}
					chatLogRef={{ current: null }}
					onInputChange={vi.fn()}
					onModelChange={vi.fn()}
					onThinkingChange={vi.fn()}
					onSend={vi.fn()}
					onCancel={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(chatHtml).toContain("同步到「世界草案」中");
		expect(chatHtml).not.toContain("右侧世界草案");
	});
});
