import type {
	DisplayedContent,
	StoryCluesView,
	StoryDockView,
	StoryEntitiesView,
	StoryView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	CardLibraryModal,
	deriveReusableCardAssets,
} from "../src/v4/CardLibraryModal";
import {
	ContextAwakeningStrip,
	buildContextAwakeningPills,
} from "../src/v4/ContextAwakeningStrip";
import { Prose } from "../src/v4/FloorProse";
import type { FloorMeta, PathNode } from "../src/v4/FloorRow";
import {
	ParagraphQuickMenu,
	SwipeGestureHintPill,
} from "../src/v4/ParagraphQuickMenu";
import {
	InlineOocPreviewBar,
	PlayComposerMentionMenu,
	PlayComposerReinjectBar,
	buildMentionCandidates,
	detectAtMentionQuery,
	extractInlineOoc,
} from "../src/v4/PlayComposerMentions";
import { ReadingPrefsPopover } from "../src/v4/ReadingPrefsPopover";
import { TtsMiniBarView } from "../src/v4/TtsMiniBar";
import {
	READING_STYLE_OPTIONS,
	speakerHueIndex,
	speakerInitial,
} from "../src/v4/reading-style";
import { createFloorTtsStore } from "../src/v4/useFloorTts";
import { resolveSwipeOutcome } from "../src/v4/usePlayTouchGestures";

const SAMPLE_DOCK: StoryDockView = {
	storyId: "s1",
	present: [
		{
			name: "沈砚",
			pageId: "e1",
			want: "查清铜钥匙失窃真相",
			hides: ["昨晚曾回过配电廊"],
			now: [
				{
					target: "沈砚",
					path: ["character", "沈砚", "mood"],
					item: "情绪",
					value: "克制焦灼",
				},
			],
		},
		{
			name: "顾清岚",
			pageId: "e2",
			want: "核实三十年前旧图纸",
			hides: [],
			now: [],
		},
	],
	secrets: [
		{
			id: "sec1",
			text: "零三号钥匙被周明灯藏在暗格里",
			knowers: ["周明灯"],
			mistakenBeliefs: {},
			unlockWhen: null,
			nodeId: "n2",
			floorNo: 2,
			locked: false,
			edited: false,
		},
	],
	soon: [],
	sceneGoal: {
		nodeId: "n2",
		present: [],
		change: "开场钟落定前三方对峙",
		source: "ai",
		locked: false,
	},
	recap: "暴雨夜戏院失窃案",
};

const SAMPLE_META: FloorMeta = {
	nodeId: "n4",
	role: "assistant",
	no: 4,
	cost: {
		input: 2000,
		output: 320,
		cached: 1920,
		cachedTokensRate: 0.96,
		prefixStabilityRate: 0.96,
		waitMs: 800,
		firstTokenMs: 420,
		totalMs: 1200,
		mode: "fast",
	},
	slate: {
		scene: 2,
		change: "后台总控廊下",
		present: ["沈砚", "顾清岚"],
	},
	notes: [],
};

describe("100× UX 第二批 & 第三批：入戏脉动、@记忆直指、书卷剧场排版、单手手势连读与卡库画廊", () => {
	it("1. ContextAwakeningStrip 基于现有舞台快照渲染入戏脉动并在空故事时回退", () => {
		const pills = buildContextAwakeningPills({
			dock: SAMPLE_DOCK,
			lastMeta: SAMPLE_META,
			reinjectCount: 2,
		});
		expect(pills.map((p) => p.key)).toEqual([
			"cast",
			"scene",
			"reinject",
			"cache",
		]);
		expect(pills[0]?.text).toContain("沈砚、顾清岚");
		expect(pills[0]?.text).toContain("1 条秘密");
		expect(pills[3]?.text).toBe("前缀缓存 96%");

		const html = renderToStaticMarkup(
			<ContextAwakeningStrip
				dock={SAMPLE_DOCK}
				lastMeta={SAMPLE_META}
				reinjectCount={2}
				mode="fast"
				elapsedSec={4}
			/>,
		);
		expect(html).toContain('data-testid="context-awakening-strip"');
		expect(html).toContain("正在入戏");
		expect(html).toContain("前缀缓存 96%");
		expect(html).toContain("本轮强注 2 项记忆");

		const emptyHtml = renderToStaticMarkup(
			<ContextAwakeningStrip
				dock={null}
				lastMeta={undefined}
				reinjectCount={0}
				mode="fast"
				elapsedSec={0}
			/>,
		);
		expect(emptyHtml).toContain("正在构思…");
	});

	it("2. 自然括号 ((OOC)) 识别与 @ 记忆联想（实体/秘密/伏笔/#楼层）精准工作", () => {
		const mixed = extractInlineOoc("我推开配电室的门 ((让周明灯先别亮底牌))");
		expect(mixed.hasInlineOoc).toBe(true);
		expect(mixed.isPureOoc).toBe(false);
		expect(mixed.prose).toBe("我推开配电室的门");
		expect(mixed.ooc).toBe("让周明灯先别亮底牌");

		const pureFullwidth = extractInlineOoc("（（直接切到第三声开场钟响起））");
		expect(pureFullwidth.hasInlineOoc).toBe(true);
		expect(pureFullwidth.isPureOoc).toBe(true);
		expect(pureFullwidth.ooc).toBe("直接切到第三声开场钟响起");

		expect(extractInlineOoc("普通对话（含单个括号）").hasInlineOoc).toBe(false);

		// @ 触发检测不误伤邮箱地址
		expect(detectAtMentionQuery("contact@example.com", 19)).toBeNull();
		expect(detectAtMentionQuery("回头看 @沈", 6)).toEqual({
			start: 4,
			end: 6,
			query: "沈",
		});

		const entities: StoryEntitiesView["entities"] = [
			{
				id: "e1",
				storyId: "s1",
				kind: "character",
				name: "沈砚",
				description: "年轻舞台监督",
				source: "card",
				createdAt: "2026-12-11T00:00:00.000Z",
				aliases: ["沈砚"],
			},
			{
				id: "e3",
				storyId: "s1",
				kind: "location",
				name: "雾钟戏院",
				description: "海边老戏院",
				source: "card",
				createdAt: "2026-12-11T00:00:00.000Z",
				aliases: ["雾钟戏院"],
			},
		];
		const clues: StoryCluesView["clues"] = [
			{ id: "c1", text: "值班簿上的淡黄色松香粉", status: "open" },
		];
		const nodes: PathNode[] = [
			{
				id: "n2",
				storyId: "s1",
				parentId: "n1",
				role: "assistant",
				raw: "黄铜锁芯干干净净，页角沾着松香粉。",
				createdAt: "2026-12-11T00:00:00.000Z",
				images: [],
			},
		];
		const metaMap = new Map<string, FloorMeta>([
			["n2", { ...SAMPLE_META, no: 2 }],
		]);

		const floorHits = buildMentionCandidates({
			entities,
			dock: SAMPLE_DOCK,
			clues,
			nodes,
			metaById: metaMap,
			query: "#2",
		});
		expect(floorHits.some((item) => item.kind === "floor")).toBe(true);

		const allHits = buildMentionCandidates({
			entities,
			dock: SAMPLE_DOCK,
			clues,
			nodes,
			metaById: metaMap,
			query: "",
		});
		expect(allHits.map((i) => i.kind)).toContain("character");
		expect(allHits.map((i) => i.kind)).toContain("secret");
		expect(allHits.map((i) => i.kind)).toContain("clue");

		const menuHtml = renderToStaticMarkup(
			<>
				<PlayComposerMentionMenu
					items={allHits}
					activeIndex={0}
					onHoverIndex={() => {}}
					onPick={() => {}}
				/>
				<PlayComposerReinjectBar
					items={[
						{
							id: "r1",
							label: "人物·沈砚",
							content: "情绪：克制焦灼",
							zone: "hotSuffix",
							createdAt: "2026-12-11T00:00:00.000Z",
						},
					]}
					onRemove={() => {}}
				/>
				<InlineOocPreviewBar parsed={mixed} />
			</>,
		);
		expect(menuHtml).toContain('data-testid="composer-mention-menu"');
		expect(menuHtml).toContain('data-testid="composer-reinject-bar"');
		expect(menuHtml).toContain('data-testid="inline-ooc-pill"');
		expect(menuHtml).toContain("让周明灯先别亮底牌");
	});

	it("3. 书卷/剧场/气泡阅读风格、群像角色印章与自动隐壳开关渲染完整", () => {
		expect(READING_STYLE_OPTIONS.map((o) => o.v)).toEqual([
			"book",
			"theater",
			"bubble",
		]);
		expect(speakerHueIndex("沈砚")).toBe(speakerHueIndex("沈砚"));
		expect(speakerInitial("顾清岚")).toBe("顾");

		const prefsHtml = renderToStaticMarkup(
			<ReadingPrefsPopover open onClose={() => {}} />,
		);
		expect(prefsHtml).toContain("阅读风格");
		expect(prefsHtml).toContain("书卷");
		expect(prefsHtml).toContain("剧场");
		expect(prefsHtml).toContain("气泡");
		expect(prefsHtml).toContain("自动隐壳");

		const proseHtml = renderToStaticMarkup(
			<Prose
				items={[
					{
						kind: "text",
						text: "@bubble:顾清岚|冷静|[半小时前我确实上过二层走廊。]",
					},
				]}
				nodeId="n6"
			/>,
		);
		expect(proseHtml).toContain("prose-speaker-seal");
		expect(proseHtml).toContain("data-speaker-hue=");
	});

	it("4. 单手触控手势判定、段落微菜单与有声互动剧跨楼连读追更闭环", () => {
		// 垂直滚动不误触发横滑
		expect(
			resolveSwipeOutcome({
				dx: -40,
				dy: -60,
				startedAtRightEdge: false,
				startedOnLastFloor: true,
				candidateIndex: 0,
				candidateCount: 2,
				dockOpen: false,
			}),
		).toEqual({ kind: "none" });

		// 右缘左扫打开 SideStage
		expect(
			resolveSwipeOutcome({
				dx: -60,
				dy: 4,
				startedAtRightEdge: true,
				startedOnLastFloor: false,
				candidateIndex: 0,
				candidateCount: 1,
				dockOpen: false,
			}),
		).toEqual({ kind: "open_dock" });

		// 末楼左滑：非末位切下一候选，末位超阈值触发新候选
		expect(
			resolveSwipeOutcome({
				dx: -65,
				dy: 5,
				startedAtRightEdge: false,
				startedOnLastFloor: true,
				candidateIndex: 0,
				candidateCount: 2,
				dockOpen: false,
			}),
		).toEqual({ kind: "next_candidate" });
		expect(
			resolveSwipeOutcome({
				dx: -84,
				dy: 5,
				startedAtRightEdge: false,
				startedOnLastFloor: true,
				candidateIndex: 1,
				candidateCount: 2,
				dockOpen: false,
			}),
		).toEqual({ kind: "reroll_new_candidate" });

		const menuHtml = renderToStaticMarkup(
			<>
				<ParagraphQuickMenu
					target={{
						nodeId: "n6",
						rawStart: 0,
						rawEnd: 12,
						excerpt: "第二声开场钟响起。",
						paragraphIndex: 1,
						rect: { top: 200, bottom: 230, left: 40, width: 300 },
					}}
					ttsActive={true}
					busy={false}
					onRewrite={() => {}}
					onContinueFrom={() => {}}
					onSpeak={() => {}}
					onCopy={() => {}}
					onClose={() => {}}
				/>
				<SwipeGestureHintPill
					hint={{ dir: "reroll", armed: true, label: "✦ 松手再写一版" }}
				/>
			</>,
		);
		expect(menuHtml).toContain('data-testid="paragraph-quick-menu"');
		expect(menuHtml).toContain("改写此段");
		expect(menuHtml).toContain("从此续写");
		expect(menuHtml).toContain('data-testid="mobile-swipe-hint"');

		// 跨楼连读 + 新楼追更测试
		const played: string[] = [];
		const endedHandlers: ((ev: {
			readonly nodeId: string;
			readonly paragraphIndex: number;
		}) => void)[] = [];
		const n1: PathNode = {
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第一楼第一段。",
			createdAt: "2026-12-11T00:00:00.000Z",
			images: [],
		};
		const n2: PathNode = {
			id: "a2",
			storyId: "s1",
			parentId: "a1",
			role: "assistant",
			raw: "第二楼第一段。",
			createdAt: "2026-12-11T00:01:00.000Z",
			images: [],
		};
		const parsed = new Map<string, readonly DisplayedContent[]>([
			["a1", [{ kind: "text", text: "第一楼第一段。" }]],
			["a2", [{ kind: "text", text: "第二楼第一段。" }]],
		]);
		const metaById = new Map<string, FloorMeta>([
			["a1", { ...SAMPLE_META, no: 1 }],
			["a2", { ...SAMPLE_META, no: 2 }],
		]);
		const store = createFloorTtsStore(
			{
				storyId: "s1",
				ttsActive: true,
				ttsSettings: null,
				nodes: [n1, n2],
				parsed,
				metaById,
				onError: vi.fn(),
			},
			{
				loadAutoContinue: () => true,
				saveAutoContinue: () => {},
				loadAutoContinueFloors: () => true,
				saveAutoContinueFloors: () => {},
				attributeParagraphs: async () => [],
				scrollToParagraph: () => {},
				createController: (opts) => {
					if (opts.onEnded !== undefined) {
						endedHandlers.push(opts.onEnded);
					}
					return {
						playParagraph: (nid, idx) => {
							played.push(`${nid}:${idx}`);
							opts.onStateChange({
								nodeId: nid,
								paragraphIndex: idx,
								status: "playing",
							});
						},
						toggleParagraph: () => {},
						pause: () => {},
						resume: () => {},
						togglePause: () => {},
						stop: () => opts.onStateChange(null),
						getState: () => null,
					};
				},
			},
		);
		expect(store.playFloor("a1")).toBe(true);
		expect(played).toEqual(["a1:1"]);
		// 模拟 a1 播完 -> 自动跨楼播 a2!
		endedHandlers[0]?.({ nodeId: "a1", paragraphIndex: 1 });
		expect(played).toEqual(["a1:1", "a2:1"]);

		// TtsMiniBarView 保留自动连播本楼并展示跨楼连读
		const barSnap = store.getBarSnapshot();
		expect(barSnap).not.toBeNull();
		if (barSnap !== null) {
			const barHtml = renderToStaticMarkup(
				<TtsMiniBarView
					snapshot={barSnap}
					onPrev={() => {}}
					onTogglePause={() => {}}
					onNext={() => {}}
					onStop={() => {}}
					onToggleAutoContinue={() => {}}
					onToggleAutoContinueFloors={() => {}}
				/>,
			);
			expect(barHtml).toContain("自动连播本楼");
			expect(barHtml).toContain("跨楼连读");
		}
		store.dispose();
	});

	it("5. 可复用角色卡库聚合去重并渲染开新局入口", () => {
		const stories: StoryView[] = [
			{
				id: "st1",
				title: "雾钟戏院",
				headNodeId: "n12",
				sourceKind: "card",
				createdAt: "2026-12-10T00:00:00.000Z",
				updatedAt: "2026-12-11T02:00:00.000Z",
				floors: 12,
				recap: "暴雨夜停电，铜钥匙失窃。",
				pinned: true,
			},
			{
				id: "st2",
				title: "雾钟戏院",
				headNodeId: "n4",
				sourceKind: "card",
				createdAt: "2026-12-09T00:00:00.000Z",
				updatedAt: "2026-12-09T01:00:00.000Z",
				floors: 4,
				recap: "旧档",
			},
			{
				id: "st3",
				title: "空白随笔",
				headNodeId: "n2",
				sourceKind: "blank",
				createdAt: "2026-12-11T03:00:00.000Z",
				updatedAt: "2026-12-11T03:00:00.000Z",
				floors: 2,
			},
		];
		const assets = deriveReusableCardAssets(stories);
		expect(assets).toHaveLength(1);
		expect(assets[0]?.story.id).toBe("st1");
		expect(assets[0]?.playCount).toBe(2);

		const modalHtml = renderToStaticMarkup(
			<MemoryRouter>
				<CardLibraryModal
					open
					stories={stories}
					onClose={() => {}}
					onImportNewCard={() => {}}
					onStartFreshRun={() => {}}
				/>
			</MemoryRouter>,
		);
		expect(modalHtml).toContain('data-testid="card-library-modal"');
		expect(modalHtml).toContain("雾钟戏院");
		expect(modalHtml).toContain("已开 2 局");
		expect(modalHtml).toContain("换人设/开场再开一局");
	});
});
