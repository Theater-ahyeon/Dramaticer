import { parseBlocks } from "@dramaticer/core/blocks";
import {
	type KnowledgeView,
	type StoryEntitiesView,
	type StoryMemoryView,
	type WorldCodexView,
	toDisplayedBlocks,
} from "@dramaticer/protocol";

type Entity = StoryEntitiesView["entities"][number];
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	EntityQuickCard,
	type EntityQuickCardSnapshot,
	buildQuickCardStateFields,
} from "../src/v4/EntityQuickCard";
import { Prose } from "../src/v4/FloorProse";
import {
	type FloorRowActions,
	MemoAssistantFloorRow,
} from "../src/v4/FloorRow";
import { MemoryWikiPanel } from "../src/v4/MemoryWikiPanel";
import { SelectionRewritePopover } from "../src/v4/SelectionRewritePopover";
import {
	compileEntityMatcher,
	inferFactCorrectionHint,
	matchEntitiesInText,
	segmentTextWithEntities,
} from "../src/v4/entity-matcher";
import { projectActorKnowledge } from "../src/v4/knowledge-projection";
import type { MemoryView } from "../src/v4/memory-types";

const ENTITIES_FIXTURE: readonly Entity[] = [
	{
		id: "e-zhou",
		storyId: "s-1",
		kind: "character",
		name: "周明灯",
		description: "档案室值守人",
		source: "card",
		createdAt: "2026-12-07T00:00:00Z",
		aliases: ["周明灯", "老周", "明灯"],
	},
	{
		id: "e-lin-long",
		storyId: "s-1",
		kind: "character",
		name: "林疏月",
		description: "夜班书记员",
		source: "card",
		createdAt: "2026-12-07T00:00:00Z",
		aliases: ["林疏月", "林疏"],
	},
	{
		id: "e-key",
		storyId: "s-1",
		kind: "item",
		name: "铜钥匙",
		description: "三号档案柜钥匙",
		source: "card",
		createdAt: "2026-12-07T00:00:00Z",
		aliases: ["铜钥匙", "零三号铜钥匙"],
	},
	{
		id: "e-alice",
		storyId: "s-1",
		kind: "character",
		name: "Li",
		description: "外勤联络人",
		source: "card",
		createdAt: "2026-12-07T00:00:00Z",
		aliases: ["Li"],
	},
];

function stubFloorActions(): FloorRowActions {
	const noop = () => {};
	const noopAsync = async () => false;
	return {
		switchBranch: async () => {},
		createSwipeCandidate: noopAsync,
		editNodeCandidate: noopAsync,
		retryNode: noop,
		copyFloorText: async () => {},
		toggleMoreMenu: noop,
		closeMoreMenu: noop,
		touchNode: noop,
		branchHere: noop,
		setNotesOn: noop,
		setWhyOpen: noop,
		toggleFloorBookmark: noop,
		captureSelectionBeforeClick: noop,
		startFix: noop,
		organizeImages: noop,
		openContextFull: noop,
		inspectProseSelection: noop,
		sendChoice: noop,
		reloadPath: noop,
		toggleTtsParagraph: noop,
		revealHidden: noop,
		hideRevealed: noop,
		toggleRawView: noop,
		setText: noop,
		refresh: noop,
		onSandboxRejected: noop,
		toggleNotes: noop,
		setUndoFor: noop,
		undo: noop,
		reroll: noop,
		setFix: noop,
		setFixText: noop,
		submitFix: noop,
		openCheckpointDialog: noop,
		openForkDialog: noop,
	};
}

describe("Wave B1：正文直接操纵、实体速览卡与截断续写", () => {
	it("1. projectActorKnowledge 纯投影精确与规范化匹配 cast 与 selected", () => {
		expect(projectActorKnowledge(null, "周明灯")).toEqual({
			who: "周明灯",
			castEntry: null,
			knowledge: null,
		});
		const view: KnowledgeView = {
			storyId: "s-1",
			nodeId: "n-3",
			cast: [
				{
					who: "周明灯",
					knownCount: 1,
					mistakenCount: 1,
					unrecordedCount: 2,
					lastFloorNo: 3,
				},
			],
			selected: {
				who: "周明灯",
				known: [
					{
						id: "sec-1",
						text: "暗门藏在书架后面",
						floorNo: 2,
						nodeId: "n-2",
						knowers: ["周明灯"],
						unlockWhen: null,
						locked: true,
						edited: false,
						learnedFloorNo: 2,
						learnedNodeId: "n-2",
					},
				],
				mistaken: [
					{
						id: "sec-2",
						text: "总控室已断电",
						floorNo: 3,
						nodeId: "n-3",
						knowers: ["林疏月"],
						unlockWhen: null,
						locked: false,
						edited: false,
						belief: "以为总控室还亮着灯",
					},
				],
				unrecorded: [],
			},
		};
		const hit = projectActorKnowledge(view, " 周明灯 ");
		expect(hit.who).toBe("周明灯");
		expect(hit.castEntry?.knownCount).toBe(1);
		expect(hit.knowledge?.mistaken[0]?.belief).toBe("以为总控室还亮着灯");

		const other = projectActorKnowledge(view, "林疏月");
		expect(other.castEntry).toBeNull();
		expect(other.knowledge).toBeNull();
	});

	it("2. entity-matcher 最长匹配优先、识别别名、保护 HTML/代码片段且校验 ASCII 词边界", () => {
		const matcher = compileEntityMatcher(ENTITIES_FIXTURE);
		const text =
			"林疏月把零三号铜钥匙递给老周，Light 里的 Li 没说话，<ruby>明灯<rt>みょうとう</rt></ruby>与`铜钥匙`跳过。";
		const matches = matchEntitiesInText(text, matcher);
		expect(matches.map((m) => [m.matchedText, m.entityId])).toEqual([
			["林疏月", "e-lin-long"],
			["零三号铜钥匙", "e-key"],
			["老周", "e-zhou"],
			["Li", "e-alice"],
			["明灯", "e-zhou"],
		]);
		const segments = segmentTextWithEntities(text, matcher);
		expect(
			segments
				.map((s) => (s.kind === "text" ? s.text : s.match.matchedText))
				.join(""),
		).toBe(text);

		const hint = inferFactCorrectionHint(
			"周明灯穿着黑色长袍走进走廊，手里握着铜钥匙。",
			matcher,
		);
		expect(hint.entityName).toBe("周明灯");
		expect(hint.field).toBe("holder");
	});

	it("3. MemoryWikiPanel 复用共享 entity-matcher 为简介生成互链且不自链", () => {
		const data: MemoryView = {
			notebook: [],
			pages: [
				{
					id: "e-zhou",
					kind: "character",
					name: "周明灯",
					aliases: ["老周"],
					uptoFloor: 3,
					lead: "总与林疏月和老周（自己不该被链）一起看守档案室。",
					leadLocked: false,
					sections: [],
				},
				{
					id: "e-lin-long",
					kind: "character",
					name: "林疏月",
					aliases: ["林疏"],
					uptoFloor: 3,
					lead: "夜班书记员",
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
				<MemoryWikiPanel
					storyId="s-1"
					data={data}
					page={data.pages[0] ?? null}
					pageId="e-zhou"
					pageParam="e-zhou"
					onSelectPage={vi.fn()}
					onReload={vi.fn()}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain('href="#e-lin-long">林疏月</a>');
		expect(html).not.toContain('href="#e-zhou"');
	});

	it("4. FloorProse 派生高亮严格保留 data-raw-start/end 精确原文偏移且不修改 raw（I4/I8）", () => {
		const raw =
			"第一段：林疏月拿起**零三号铜钥匙**交给老周。\n\n第二段：只有老周知道暗门所在。";
		const rawBefore = raw;
		const items = toDisplayedBlocks(parseBlocks(raw));
		const matcher = compileEntityMatcher(ENTITIES_FIXTURE);

		const html = renderToStaticMarkup(
			<Prose items={items} nodeId="n-1" entityMatcher={matcher} />,
		);
		expect(raw).toBe(rawBefore);
		expect(html).toContain('class="prose-entity-link"');
		expect(html).toContain('data-entity-id="e-lin-long"');
		expect(html).toContain('data-entity-id="e-key"');
		expect(html).toContain('data-entity-id="e-zhou"');

		// 每个带 data-raw-start/end 的 span / button 都与 raw 原文切片逐字相等
		for (const m of html.matchAll(
			/<(span|button)[^>]*data-raw-start="(\d+)" data-raw-end="(\d+)"[^>]*>([^<]*)<\/\1>/g,
		)) {
			const start = Number(m[2]);
			const end = Number(m[3]);
			expect(raw.slice(start, end)).toBe(m[4]);
		}

		// 关闭实体高亮开关后（entityMatcher=null），零高亮按钮
		const htmlOff = renderToStaticMarkup(
			<Prose items={items} nodeId="n-1" entityMatcher={null} />,
		);
		expect(htmlOff).not.toContain("prose-entity-link");
	});

	it("5. EntityQuickCard 渲染此刻状态（含锁定标记）、认知边界与关系变迁", () => {
		const memory: StoryMemoryView = {
			storyId: "s-1",
			headNodeId: "n-3",
			notebook: [
				{
					entityId: "e-zhou",
					name: "周明灯",
					kind: "character",
					base: "老档案员",
					now: "留在走廊警戒",
					past: [],
					locked: ["now"],
					versionId: 1,
					nodeId: "n-3",
					source: "player",
				},
			],
			pages: [],
			situation: null,
			state: [
				{
					target: '["character","周明灯","location"]',
					path: ["character", "周明灯", "location"],
					owner: "character · 周明灯",
					item: "location",
					value: "东侧走廊",
					nodeId: "n-3",
					floorNo: 3,
					source: "player",
					locked: true,
					history: [],
				},
			],
			secrets: [],
			timeline: [],
			prefs: [],
			rejections: [],
		};
		const codex: WorldCodexView = {
			storyId: "s-1",
			codexRevision: 1,
			worldCodexEnabled: true,
			hasNativeProfiles: true,
			axioms: [],
			profiles: [],
			relations: [
				{
					id: "rel-1",
					storyId: "s-1",
					sourceEntityId: "e-zhou",
					sourceName: "周明灯",
					relationType: "护短的同僚",
					targetEntityId: "e-lin-long",
					targetName: "林疏月",
					note: "共同守着三号档案柜",
					anchorNodeId: null,
					updatedAt: "2026-12-07T00:00:00Z",
				},
			],
			threads: [],
			pendingLoreMigrationCount: 0,
		};
		const knowledge: KnowledgeView = {
			storyId: "s-1",
			nodeId: "n-3",
			cast: [
				{
					who: "周明灯",
					knownCount: 1,
					mistakenCount: 1,
					unrecordedCount: 0,
					lastFloorNo: 3,
				},
			],
			selected: {
				who: "周明灯",
				known: [
					{
						id: "s1",
						text: "钥匙被调包了",
						floorNo: 3,
						nodeId: "n-3",
						knowers: ["周明灯"],
						unlockWhen: null,
						locked: true,
						edited: false,
						learnedFloorNo: 3,
						learnedNodeId: "n-3",
					},
				],
				mistaken: [
					{
						id: "s2",
						text: "密信在铁盒里",
						floorNo: 2,
						nodeId: "n-2",
						knowers: ["林疏月"],
						unlockWhen: null,
						locked: false,
						edited: false,
						belief: "以为密信早已烧毁",
					},
				],
				unrecorded: [],
			},
		};
		const snapshot: EntityQuickCardSnapshot = {
			memory,
			codex,
			knowledge,
			relationHistory: {
				storyId: "s-1",
				nodeId: "n-3",
				pairs: [
					{ from: "周明灯", to: "林疏月", changeCount: 1, lastFloorNo: 3 },
				],
				selected: {
					from: "周明灯",
					to: "林疏月",
					lastFloorNo: 3,
					current: {
						affectionInner: "亲近",
						affectionOuter: "平常",
						inertia: "中",
					},
					changes: [
						{
							nodeId: "n-3",
							floorNo: 3,
							field: "affectionInner",
							from: "平常",
							to: "亲近",
							reason: "一起掩护档案室",
							source: "settler",
						},
					],
				},
			},
		};

		const fields = buildQuickCardStateFields(
			ENTITIES_FIXTURE[0] as Entity,
			memory.state,
		);
		expect(fields.find((f) => f.key === "location")?.displayText).toBe(
			"东侧走廊",
		);
		expect(fields.find((f) => f.key === "location")?.locked).toBe(true);

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<EntityQuickCard
					storyId="s-1"
					headNodeId="n-3"
					target={{
						entity: ENTITIES_FIXTURE[0] as Entity,
						anchorRect: { top: 100, bottom: 124, left: 60, width: 48 },
					}}
					dockPresent={{
						name: "周明灯",
						pageId: "e-zhou",
						want: "查清三号柜的钥匙去向",
						hides: [],
						now: [],
					}}
					proseLinksEnabled={true}
					initialSnapshot={snapshot}
					onToggleProseLinks={vi.fn()}
					onMutated={vi.fn()}
					onClose={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("东侧走廊");
		expect(html).toContain("已锁");
		expect(html).toContain("查清三号柜的钥匙去向");
		expect(html).toContain("钥匙被调包了");
		expect(html).toContain("以为密信早已烧毁");
		expect(html).toContain("护短的同僚");
		expect(html).toContain("一起掩护档案室");
	});

	it("6. SelectionRewritePopover 主栏暴露「修正事实」，更多菜单暴露「标记信息差穿帮」入口", () => {
		const collapsedHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={{
					nodeId: "n-3",
					quote: "周明灯坐在大厅里。",
					range: { start: 0, end: 9 },
					top: 80,
					left: 80,
				}}
				disabled={false}
				entities={ENTITIES_FIXTURE}
				onChoose={vi.fn()}
				onFactLock={vi.fn()}
				onMarkInfoLeak={vi.fn()}
				onDismiss={vi.fn()}
			/>,
		);
		expect(collapsedHtml).toContain("修正事实");
		expect(collapsedHtml).toContain('data-testid="sel-rewrite-more-btn"');
		expect(collapsedHtml).not.toContain("标记信息差穿帮");

		const expandedHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={{
					nodeId: "n-3",
					quote: "周明灯坐在大厅里。",
					range: { start: 0, end: 9 },
					top: 80,
					left: 80,
				}}
				disabled={false}
				entities={ENTITIES_FIXTURE}
				initialMoreOpen={true}
				onChoose={vi.fn()}
				onFactLock={vi.fn()}
				onMarkInfoLeak={vi.fn()}
				onDismiss={vi.fn()}
			/>,
		);
		expect(expandedHtml).toContain("修正事实");
		expect(expandedHtml).toContain("标记信息差穿帮");
	});

	it("7. FloorRow 在末楼截断/未闭合时展示「回复未完 · 接着写完」，非末楼或完整楼不展示", () => {
		const baseProps = {
			storyId: "s-1",
			node: {
				id: "n-last",
				storyId: "s-1",
				parentId: "u-1",
				role: "assistant" as const,
				raw: "他推开半掩的门，门后却",
				createdAt: "2026-12-07T00:00:00Z",
				images: [],
			},
			meta: {
				nodeId: "n-last",
				role: "assistant",
				no: 4,
				slate: null,
				notes: [],
				cost: null,
			},
			parsedItems: toDisplayedBlocks(parseBlocks("他推开半掩的门，门后却")),
			frame: undefined,
			siblingIds: ["n-last"],
			busy: false,
			lastRef: undefined,
			statusOn: true,
			visualStageEnabled: false,
			workflows: [],
			sandboxData: null,
			headNodeId: "n-last",
			headRevision: 1,
			menuOpen: false,
			touched: false,
			isBookmarked: false,
			isJumped: false,
			isNotesOpen: false,
			isHiddenRevealed: false,
			isRawView: false,
			isOrganizing: false,
			imageHintText: null,
			whyOpen: false,
			activeUndoKey: null,
			activeFix: null,
			fixText: "",
			fixBusy: false,
			ttsActive: false,
			ttsActiveParagraph: null,
			ttsStatus: null,
			ttsSpeakers: undefined,
			deferred: false,
			actions: stubFloorActions(),
		};

		const incompleteHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoAssistantFloorRow
					{...baseProps}
					isLastAssistant={true}
					isIncomplete={true}
				/>
			</MemoryRouter>,
		);
		expect(incompleteHtml).toContain("回复未完 · 接着写完");
		expect(incompleteHtml).toContain('class="flr-continue-btn"');

		const completeHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoAssistantFloorRow
					{...baseProps}
					isLastAssistant={true}
					isIncomplete={false}
				/>
			</MemoryRouter>,
		);
		expect(completeHtml).not.toContain("回复未完 · 接着写完");

		const nonTailHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoAssistantFloorRow
					{...baseProps}
					isLastAssistant={false}
					isIncomplete={true}
				/>
			</MemoryRouter>,
		);
		expect(nonTailHtml).not.toContain("回复未完 · 接着写完");
	});
});
