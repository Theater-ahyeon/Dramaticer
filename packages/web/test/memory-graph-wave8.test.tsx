import type { EntityRelationView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	MemorySecretTab,
	MemoryStateTab,
	MemoryTimelineTab,
	filterMemoryStateItems,
	formatChapterRecap,
	groupTimelineChapters,
} from "../src/v4/MemoryLedgerTabs";
import {
	MemoryRelationGraph,
	buildMemoryRelationGraph,
	computeRelationGraphLayout,
} from "../src/v4/MemoryRelationGraph";
import { MemoryWikiPanel } from "../src/v4/MemoryWikiPanel";
import {
	type MemoryView,
	type Page,
	TABS,
	playFloorPath,
} from "../src/v4/memory-types";
import {
	parseFloorSearchParam,
	resolveFloorNodeByNo,
} from "../src/v4/usePlaySession";

function makeSampleMemory(): {
	readonly data: MemoryView;
	readonly hero: Page;
} {
	const hero: Page = {
		id: "ent-lin",
		kind: "character",
		name: "林雪",
		aliases: ["小雪"],
		uptoFloor: 14,
		lead: "与陈默在北塔追查失踪案，对周明保持戒备。",
		leadLocked: false,
		sections: [
			{
				title: "经过",
				statements: [
					{
						id: "ev-1",
						text: "林雪在北塔找到青铜钥匙并交由陈默保管。",
						floorNo: 9,
						source: "auto",
						locked: false,
						old: false,
						validUntilFloor: null,
						quote: "她把钥匙塞进陈默掌心。",
					},
					{
						id: "st-old",
						text: "位置：雨夜门厅",
						floorNo: 3,
						source: "auto",
						locked: false,
						old: true,
						validUntilFloor: 6,
						quote: null,
					},
				],
			},
		],
	};
	const chen: Page = {
		id: "ent-chen",
		kind: "character",
		name: "陈默",
		aliases: [],
		uptoFloor: 14,
		lead: "林雪的同行搭档。",
		leadLocked: false,
		sections: [],
	};
	const tower: Page = {
		id: "ent-tower",
		kind: "location",
		name: "北塔",
		aliases: [],
		uptoFloor: 12,
		lead: "雾港北侧旧钟楼。",
		leadLocked: false,
		sections: [],
	};
	const guild: Page = {
		id: "ent-guild",
		kind: "faction",
		name: "守夜盟",
		aliases: [],
		uptoFloor: 10,
		lead: "城防秘密组织。",
		leadLocked: false,
		sections: [],
	};
	const keyItem: Page = {
		id: "ent-key",
		kind: "item",
		name: "青铜钥匙",
		aliases: [],
		uptoFloor: 9,
		lead: "可开启北塔密室。",
		leadLocked: false,
		sections: [],
	};

	const data: MemoryView = {
		notebook: [
			{
				entityId: "ent-lin",
				name: "林雪",
				base: "守夜人出身",
				now: "正在北塔与陈默核对线索",
				past: [
					{
						text: "与陈默潜入北塔查探",
						fromFloor: 3,
						toFloor: 7,
						nodeId: "n3",
					},
				],
				locked: [],
				versionId: 1,
			},
		],
		pages: [hero, chen, tower, guild, keyItem],
		situation: { text: "此刻局面：\n- 位置：北塔" },
		state: [
			{
				target: '["character","林雪","location"]',
				path: ["character", "林雪", "location"],
				owner: "character · 林雪",
				item: "location",
				ownerLabel: "人物 · 林雪",
				itemLabel: "位置",
				value: "北塔",
				floorNo: 12,
				source: "settler",
				locked: false,
				history: [
					{ value: "雾港码头", floorNo: 2, source: "settler" },
					{ value: "北塔", floorNo: 12, source: "settler" },
				],
			},
			{
				target: '["character","陈默","hp"]',
				path: ["character", "陈默", "hp"],
				owner: "character · 陈默",
				item: "hp",
				ownerLabel: "人物 · 陈默",
				itemLabel: "体力",
				value: 85,
				floorNo: 14,
				source: "player",
				locked: true,
				history: [],
			},
		],
		secrets: [
			{
				id: "sec-1",
				text: "真钥匙一直贴身藏在林雪袖袋里",
				knowers: ["林雪"],
				mistakenBeliefs: { 陈默: "以为钥匙已遗失在码头" },
				unlockWhen: "林雪主动取出钥匙",
				acquisition: "direct",
				floorNo: 8,
				locked: true,
				edited: true,
			},
			{
				id: "sec-2",
				text: "码头仓库今晚有秘密交接",
				knowers: ["陈默"],
				mistakenBeliefs: {},
				unlockWhen: null,
				acquisition: "hearsay",
				floorNo: null,
				locked: true,
				edited: true,
			},
		],
		timeline: [
			{
				id: "n12",
				title: "第 1 场",
				floors: 12,
				startFloorNo: 1,
				endFloorNo: 12,
				chapterNo: 1,
				summary: "雾夜相逢，约定前往北塔。",
				present: ["林雪", "陈默"],
				changes: ["林雪 · 位置：北塔"],
				locked: false,
			},
			{
				id: "n24",
				title: "第 2 场",
				floors: 12,
				startFloorNo: 13,
				endFloorNo: 24,
				chapterNo: 2,
				summary: "钟楼对峙，旧账本浮出水面。",
				present: ["林雪", "陈默"],
				changes: ["陈默 · 体力：85"],
				locked: true,
			},
		],
		prefs: [],
		rejections: [],
	};
	return { data, hero };
}

describe("Wave 8A-1：?floor=<n> 参数解析与跨 >200 楼偏移定位", () => {
	it("仅接受正整数 ?floor 参数，拦截 0/负数/小数/非法字符", () => {
		expect(parseFloorSearchParam("1")).toBe(1);
		expect(parseFloorSearchParam("245")).toBe(245);
		expect(parseFloorSearchParam(" 12 ")).toBe(12);
		expect(parseFloorSearchParam(null)).toBeNull();
		expect(parseFloorSearchParam("")).toBeNull();
		expect(parseFloorSearchParam("0")).toBeNull();
		expect(parseFloorSearchParam("-3")).toBeNull();
		expect(parseFloorSearchParam("3.5")).toBeNull();
		expect(parseFloorSearchParam("12abc")).toBeNull();
	});

	it("在 /floors 仅返回末尾 80 楼元数据时，跨 250 楼分页后依然精确命中第 5 楼", () => {
		const allNodes = Array.from({ length: 250 }, (_, idx) => ({
			id: `n-${idx + 1}`,
		}));
		// 模拟服务端 /floors 仅包含末尾 80 楼（171..250）
		const metaById = new Map(
			allNodes.slice(170).map((node, idx) => [node.id, { no: 171 + idx }]),
		);

		// 首屏仅加载末尾 60 楼（191..250），hasMore=true：跳第 5 楼应触发 load-older
		const firstPage = allNodes.slice(190);
		expect(resolveFloorNodeByNo(firstPage, metaById, true, 5)).toEqual({
			status: "load-older",
		});
		// 目标在当前页内（210 楼）：直接命中
		expect(resolveFloorNodeByNo(firstPage, metaById, true, 210)).toEqual({
			status: "found",
			nodeId: "n-210",
		});
		// 超出最大楼层（260 楼）：直接 not-found，不盲目翻页
		expect(resolveFloorNodeByNo(firstPage, metaById, true, 260)).toEqual({
			status: "not-found",
		});

		// 拉完更早楼层（1..250），即便 metaById 中没有 n-5，也通过偏移精准定位 n-5！
		expect(resolveFloorNodeByNo(allNodes, metaById, false, 5)).toEqual({
			status: "found",
			nodeId: "n-5",
		});
		expect(resolveFloorNodeByNo(allNodes, metaById, false, 1)).toEqual({
			status: "found",
			nodeId: "n-1",
		});
	});

	it("MemoryWikiPanel 记事 [F3–F7]、写到第 N 楼与条目出处全部渲染为直达 ?floor= 链接", () => {
		const { data, hero } = makeSampleMemory();
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryWikiPanel
					storyId="s/1"
					data={data}
					page={hero}
					pageId={hero.id}
					pageParam={null}
					onSelectPage={vi.fn()}
					onReload={vi.fn()}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain(`href="${playFloorPath("s/1", 3)}"`);
		expect(html).toContain("[F3–F7]");
		expect(html).toContain(`href="${playFloorPath("s/1", 14)}"`);
		expect(html).toContain("写到第 14 楼");
		expect(html).toContain(`href="${playFloorPath("s/1", 9)}"`);
		expect(html).toContain("第 9 楼");
		expect(html).toContain(`href="${playFloorPath("s/1", 6)}"`);
		expect(html).toContain("至第 6 楼");
	});
});

describe("Wave 8A-2：零依赖 SVG 关系图谱分页与确定性布局", () => {
	it("TABS 已接入「关系图谱」分页", () => {
		expect(
			TABS.some(([id, label]) => id === "graph" && label === "关系图谱"),
		).toBe(true);
	});

	it("从百科、状态、秘密与图谱关系确定性构建节点与张力连线，布局零随机完全可复现", () => {
		const { data } = makeSampleMemory();
		const codexRelations: EntityRelationView[] = [
			{
				id: "rel-1",
				storyId: "s1",
				sourceEntityId: "ent-lin",
				sourceName: "林雪",
				relationType: "隶属",
				targetEntityId: "ent-guild",
				targetName: "守夜盟",
				note: "外勤执事",
				anchorNodeId: null,
				updatedAt: "2026-12-06T00:00:00Z",
			},
		];
		const graph = buildMemoryRelationGraph({ data, codexRelations });
		expect(graph.nodes.map((n) => n.kind)).toEqual(
			expect.arrayContaining(["character", "location", "faction", "item"]),
		);
		// 包含显式关系（隶属）、秘密误解高张力边（隐瞒/误解）与状态位置边（位于）
		expect(graph.edges.some((e) => e.label === "隶属")).toBe(true);
		expect(
			graph.edges.some((e) => e.label === "隐瞒/误解" && e.tension === 3),
		).toBe(true);
		expect(graph.edges.some((e) => e.label === "位于")).toBe(true);

		const layoutA = computeRelationGraphLayout(graph.nodes, graph.edges);
		const layoutB = computeRelationGraphLayout(graph.nodes, graph.edges);
		expect(layoutA).toEqual(layoutB);
		for (const node of layoutA.nodes) {
			expect(Number.isFinite(node.x)).toBe(true);
			expect(Number.isFinite(node.y)).toBe(true);
			expect(node.x).toBeGreaterThanOrEqual(60);
			expect(node.x).toBeLessThanOrEqual(layoutA.width - 60);
		}
	});

	it("MemoryRelationGraph 渲染类型筛选、SVG 节点连线与空态自然引导，且不含硬编码色值", () => {
		const { data } = makeSampleMemory();
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryRelationGraph storyId="s1" data={data} onOpenPage={vi.fn()} />
			</MemoryRouter>,
		);
		expect(html).toContain("<svg");
		expect(html).toContain("全部 5");
		expect(html).toContain("人物 2");
		expect(html).toContain("地点 1");
		expect(html).toContain("势力 1");
		expect(html).toContain("物品 1");
		expect(html).toContain("林雪");
		expect(html).toContain("高张力");
		expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);

		const emptyHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryRelationGraph
					storyId="s1"
					data={{
						notebook: [],
						pages: [],
						situation: null,
						state: [],
						secrets: [],
						timeline: [],
						prefs: [],
						rejections: [],
					}}
					onOpenPage={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(emptyHtml).toContain("还没有可绘制的人物、地点或物品实体");
		expect(emptyHtml).toContain("回到故事");
	});
});

describe("Wave 8A-3 & 4：时间线章节分组/复制、状态搜索、手动添加秘密与获知途径标签", () => {
	it("状态表支持关键词过滤并渲染楼层直跳链接", () => {
		const { data } = makeSampleMemory();
		expect(filterMemoryStateItems(data.state, "")).toHaveLength(2);
		expect(filterMemoryStateItems(data.state, "北塔")).toHaveLength(1);
		expect(filterMemoryStateItems(data.state, "体力")).toHaveLength(1);
		expect(filterMemoryStateItems(data.state, "不存在")).toHaveLength(0);

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryStateTab
					storyId="s1"
					data={data}
					focus={null}
					fieldErrorKey={null}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain('type="search"');
		expect(html).toContain('aria-label="筛选状态"');
		expect(html).toContain('href="/stories/s1/play?floor=12"');
		expect(html).toContain('href="/stories/s1/play?floor=14"');
	});

	it("秘密页渲染「＋ 添加秘密」入口、楼层直跳链接与获知途径标准中文标签", () => {
		const { data } = makeSampleMemory();
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemorySecretTab
					storyId="s1"
					data={data}
					fieldErrorKey={null}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("＋ 添加秘密");
		expect(html).toContain('href="/stories/s1/play?floor=8"');
		expect(html).toContain(">亲历<");
		expect(html).toContain(">转述<");
	});

	it("时间线按章节分组、输出可读章节回顾，并渲染全部展开与复制按钮及楼层直跳链接", () => {
		const { data } = makeSampleMemory();
		const chapters = groupTimelineChapters(data.timeline);
		expect(chapters).toHaveLength(2);
		expect(chapters[0]?.chapterNo).toBe(1);
		expect(chapters[0]?.startFloorNo).toBe(1);
		expect(chapters[0]?.endFloorNo).toBe(12);
		expect(chapters[1]?.chapterNo).toBe(2);

		const firstChapter = chapters[0];
		expect(firstChapter).toBeDefined();
		if (firstChapter === undefined) return;
		const recap = formatChapterRecap(firstChapter);
		expect(recap).toContain("## 第 1 章（第 1–12 楼 · 1 场）");
		expect(recap).toContain("### 第 1 场（第 1–12 楼）");
		expect(recap).toContain("在场：林雪、陈默");
		expect(recap).toContain("雾夜相逢，约定前往北塔。");

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryTimelineTab
					storyId="s1"
					data={data}
					focus={null}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("第 1 章");
		expect(html).toContain("第 2 章");
		expect(html).toContain("全部展开");
		expect(html).toContain("复制章节回顾");
		expect(html).toContain('href="/stories/s1/play?floor=1"');
		expect(html).toContain('href="/stories/s1/play?floor=13"');
	});
});
