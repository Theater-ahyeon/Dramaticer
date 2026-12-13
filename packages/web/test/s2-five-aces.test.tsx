import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type DirectionView,
	type MemorySecret,
	type MemoryStateItem,
	type NodeContextDetailView,
	SSE_EVENT_NAMES,
	type StoryLoreView,
	type StoryMemoryView,
	type StorySettings,
	type StoryTree,
} from "@dramaticer/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { loreBatchApi } from "../src/api/lore-batch-api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { ToastProvider } from "../src/lib/toast";
import { NextBranchDagDrawer } from "../src/shell/NextBranchDagDrawer";
import {
	NextLedgerPanel,
	buildLedgerMatrix,
} from "../src/shell/NextLedgerPanel";
import { NextPromptInspector } from "../src/shell/NextPromptInspector";
import {
	NextTopbarCacheSlot,
	deriveCacheBreakpoints,
	estimateCacheSavings,
} from "../src/shell/NextTopbarCacheSlot";
import { NextWorkbench } from "../src/shell/NextWorkbench";
import { buildDagreFlowGraph } from "../src/shell/dag-flow";

const noop = () => {};

function makeManyStateItems(count: number): MemoryStateItem[] {
	const out: MemoryStateItem[] = [];
	for (let i = 1; i <= count; i += 1) {
		const owner = i <= 2 ? "沈青" : `角色${i}`;
		const slot = i === 1 ? "location" : i === 2 ? "mood" : "location";
		const path = ["character", owner, slot];
		out.push({
			target: JSON.stringify(path),
			path,
			owner,
			item: `${owner} · ${slot}`,
			value: i === 1 ? "雾港茶馆" : i === 2 ? "克制" : `地点${i}`,
			nodeId: `n-${i}`,
			floorNo: i,
			source: "settlement",
			locked: i === 2,
			history: [],
		});
	}
	return out;
}

function makeManySecrets(count: number): MemorySecret[] {
	const out: MemorySecret[] = [];
	for (let i = 1; i <= count; i += 1) {
		out.push({
			id: `sec-${i}`,
			text: `秘密条目 ${i}：船厂旧档`,
			knowers: i === 1 ? ["沈青"] : [],
			mistakenBeliefs: i === 1 ? { 陆星: "以为是普通账本" } : {},
			unlockWhen: null,
			nodeId: `n-${i}`,
			floorNo: i,
			locked: false,
			edited: false,
		});
	}
	return out;
}

function makeManyLore(count: number): StoryLoreView {
	return {
		storyId: "s-1",
		entries: Array.from({ length: count }, (_, idx) => ({
			id: `lore-${idx + 1}`,
			storyId: "s-1",
			source: `lorebook:${idx + 1}`,
			name: `雾港设定 ${idx + 1}`,
			content: `雾港设定正文 ${idx + 1}`,
			keywords: [`关键词${idx + 1}`],
			constant: idx === 0,
			entityId: null,
			createdAt: "2026-12-13T00:00:00Z",
		})),
	};
}

const SAMPLE_SETTINGS: StorySettings = {
	...DEFAULT_STORY_SETTINGS_VALUES,
	storyId: "s-1",
	cardName: null,
	characterPrompt: null,
	persona: null,
	templateId: null,
	model: null,
	temperature: 0.8,
	maxTokens: 2048,
	turnMode: "fast",
	viewpoint: null,
	imageConfig: DEFAULT_IMAGE_CONFIG,
	updatedAt: "2026-12-13T00:00:00Z",
};

const SAMPLE_DIRECTION: DirectionView = {
	storyId: "s-1",
	nodeId: "n-2",
	spoilers: "hide",
	wants: [
		{
			id: "want-1",
			kind: "milestone",
			text: "查明十年前船厂大火真相",
			label: "主线",
			detail: null,
			source: "player",
			done: false,
			locked: false,
			volumeId: null,
			deletable: true,
		},
	],
	opens: [
		{
			id: "open-1",
			kind: "line",
			text: "神秘青铜徽记的来历",
			label: "伏笔",
			detail: null,
			source: "ai",
			locked: false,
			muted: false,
			introducedDepth: 1,
			stagnantFloors: 1,
			remaining: null,
		},
	],
	pushDirections: [],
	hidden: null,
	maxOpenPromises: 5,
	canAdd: true,
	canon: null,
};

const SAMPLE_TREE: StoryTree = {
	storyId: "s-1",
	headNodeId: "n-3",
	headRevision: 5,
	roots: ["n-1"],
	nodes: [
		{
			id: "n-1",
			parentId: null,
			role: "assistant",
			createdAt: "2026-12-13T00:00:00Z",
			preview: "雨夜雾港茶馆开场",
			childIds: ["n-2"],
		},
		{
			id: "n-2",
			parentId: "n-1",
			role: "user",
			createdAt: "2026-12-13T00:01:00Z",
			preview: "追问青铜徽记的来历",
			childIds: ["n-3", "n-4"],
		},
		{
			id: "n-3",
			parentId: "n-2",
			role: "assistant",
			createdAt: "2026-12-13T00:02:00Z",
			preview: "沈青低声收起铜匙",
			childIds: [],
		},
		{
			id: "n-4",
			parentId: "n-2",
			role: "assistant",
			createdAt: "2026-12-13T00:03:00Z",
			preview: "沈青推窗指向码头灯塔",
			childIds: [],
		},
	],
};

describe("Stage 2 五大降维王牌界面与去截断全可编辑工作台", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("王牌 ①：NextTopbarCacheSlot 展示真实缓存命中率、CNY/USD 省钱账单与 BP1/BP2/BP3 稳定态", () => {
		const stats = {
			nodeId: "n-2",
			cachedTokensRate: 0.8,
			prefixStabilityRate: 1,
			hitTokens: 4000,
			promptTokens: 5000,
		} as const;

		const cny = estimateCacheSavings(stats, { currency: "CNY" });
		const usd = estimateCacheSavings(stats, { currency: "USD" });
		expect(cny.headline).toBe("缓存命中 80% · 省约 ¥0.08");
		expect(usd.headline).toBe("缓存命中 80% · 省约 $0.01");

		const bpStable = deriveCacheBreakpoints(stats);
		expect(bpStable).toMatchObject({
			bp1: "stable",
			bp2: "stable",
			bp3: "stable",
			label: "BP1✓ BP2✓ BP3✓",
		});

		const bpCold = deriveCacheBreakpoints({
			nodeId: "n-1",
			cachedTokensRate: 0,
			prefixStabilityRate: 0,
			hitTokens: 0,
			promptTokens: 1200,
		});
		expect(bpCold).toMatchObject({
			bp1: "warm",
			bp2: "cold",
			bp3: "cold",
		});

		const onOpen = vi.fn();
		render(<NextTopbarCacheSlot stats={stats} onOpenInspector={onOpen} />);

		expect(
			screen.getByTestId(NEXT_TESTIDS.topbarCacheSavingsBadge).textContent,
		).toBe("缓存命中 80% · 省约 ¥0.08");
		const bpBadge = screen.getByTestId(NEXT_TESTIDS.topbarCacheBpBadge);
		expect(bpBadge.textContent).toBe("BP1✓ BP2✓ BP3✓");
		expect(bpBadge.getAttribute("data-bp1")).toBe("stable");
		expect(bpBadge.getAttribute("data-bp2")).toBe("stable");
		expect(bpBadge.getAttribute("data-bp3")).toBe("stable");

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.topbarCacheOpenBtn));
		expect(onOpen).toHaveBeenCalledTimes(1);
	});

	it("王牌 ②：NextLedgerPanel 取消 30 条截断，支持二维矩阵视图双击编辑自动加锁(I12)与出处跳楼", async () => {
		const items35 = makeManyStateItems(35);
		const matrix = buildLedgerMatrix(items35);
		expect(matrix.slots).toEqual(["location", "mood"]);
		expect(matrix.rows).toHaveLength(34);

		const memory: StoryMemoryView = {
			storyId: "s-1",
			headNodeId: "n-35",
			notebook: [],
			pages: [],
			situation: null,
			editRevision: 7,
			state: items35,
			secrets: [],
			timeline: [],
			prefs: [],
			rejections: [],
		};

		const updateSpy = vi
			.spyOn(api, "updateMemoryState")
			.mockResolvedValue({ ok: true });
		const refreshSpy = vi.fn().mockResolvedValue(undefined);
		const jumpSpy = vi.fn();

		render(
			<ToastProvider>
				<NextLedgerPanel
					storyId="s-1"
					memory={memory}
					onRefreshMemory={refreshSpy}
					onJumpToFloor={jumpSpy}
				/>
			</ToastProvider>,
		);

		// 取消 .slice(0, 30) 截断：第 35 条清晰可见
		const target35 = JSON.stringify(["character", "角色35", "location"]);
		expect(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerRowPrefix}${target35}`),
		).toBeDefined();

		// 切换至二维矩阵视图
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.ledgerViewMatrixBtn));
		expect(screen.getByTestId(NEXT_TESTIDS.ledgerMatrixTable)).toBeDefined();

		const shenLoc = JSON.stringify(["character", "沈青", "location"]);
		const cell = screen.getByTestId(
			`${NEXT_TESTIDS.ledgerMatrixCellPrefix}${shenLoc}`,
		);
		expect(cell.getAttribute("data-locked")).toBe("false");

		// 出处点击跳楼
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerSourceJumpPrefix}${shenLoc}`),
		);
		expect(jumpSpy).toHaveBeenCalledWith("n-1", 1);

		// 双击单元格行内编辑并自动加锁 (I12)
		fireEvent.doubleClick(cell);
		fireEvent.change(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerMatrixInputPrefix}${shenLoc}`),
			{ target: { value: "旧船厂码头" } },
		);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerMatrixSavePrefix}${shenLoc}`),
		);

		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("s-1", {
				path: ["character", "沈青", "location"],
				value: "旧船厂码头",
				locked: true,
				expectedEditRevision: 7,
			});
			expect(refreshSpy).toHaveBeenCalledTimes(1);
		});
	});

	it("王牌 ③：NextPromptInspector 支持勾选钉选多条 dropped 片段并一键带钉选重 roll 本楼", async () => {
		const detail: NodeContextDetailView = {
			storyId: "s-1",
			nodeId: "n-2",
			parentNodeId: "n-1",
			hasTrace: true,
			budgetTokens: 8000,
			totalTokens: 5200,
			blocks: [],
			categories: [],
			dropped: [
				{
					segmentId: "lore:harbor",
					slot: "lore_dynamic",
					label: "旧船厂档案",
					source: "lore:harbor",
					reason: "超出预算",
					tokens: 320,
					preview: "十年前雾港船厂火灾卷宗",
					page: "lore",
					tab: null,
					itemSource: { kind: "lore", id: "lore-1", name: "旧船厂档案" },
					items: [],
				},
				{
					segmentId: "mem:shen",
					slot: "memory_wiki",
					label: "沈青过往",
					source: "wiki:shen",
					reason: "超出预算",
					tokens: 210,
					preview: "沈青曾任船厂会计",
					page: "memory",
					tab: null,
					itemSource: { kind: "wiki", id: "w-1", name: "沈青过往" },
					items: [],
				},
			],
			missingSlots: [],
			conditionFalse: [],
			queuedReinjects: [],
			cache: null,
		};

		const reinjectSpy = vi
			.spyOn(api, "reinjectContext")
			.mockImplementation(async (_sid, req) => ({
				storyId: "s-1",
				items: [
					{
						id: `seg:${req.segmentId}`,
						label: req.label ?? "",
						segmentId: req.segmentId ?? "",
						content: req.content ?? "",
						source: req.source ?? "",
						zone: "hotSuffix",
						createdAt: "2026-12-13T00:00:00Z",
					},
				],
			}));
		const regenSpy = vi
			.spyOn(api, "streamRegenerate")
			.mockImplementation(async function* () {
				yield {
					event: SSE_EVENT_NAMES.turnCompleted,
					data: {
						storyId: "s-1",
						userNode: null,
						node: {
							id: "n-3-rolled",
							storyId: "s-1",
							parentId: "n-1",
							role: "assistant",
							raw: "带钉选记忆重写的正文。",
							createdAt: "2026-12-13T00:05:00Z",
							images: [],
						},
						trace: null,
					},
				} as never;
			});
		const onRerolled = vi.fn();

		render(
			<ToastProvider>
				<NextPromptInspector
					storyId="s-1"
					nodeId="n-2"
					initialDetail={detail}
					initialReinjects={[]}
					onRerolled={onRerolled}
				/>
			</ToastProvider>,
		);

		const rerollBtn = screen.getByTestId(
			NEXT_TESTIDS.inspectorRerollPinnedBtn,
		) as HTMLButtonElement;
		expect(rerollBtn.disabled).toBe(true);

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.inspectorPinCheckPrefix}lore:harbor`),
		);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.inspectorPinCheckPrefix}mem:shen`),
		);
		expect(rerollBtn.disabled).toBe(false);
		expect(rerollBtn.textContent).toContain("带钉选重 roll 本楼（2）");

		fireEvent.click(rerollBtn);

		await waitFor(() => {
			expect(reinjectSpy).toHaveBeenCalledTimes(2);
			expect(regenSpy).toHaveBeenCalledWith("n-2");
			expect(onRerolled).toHaveBeenCalledWith("n-3-rolled");
			expect(
				screen.getByTestId(NEXT_TESTIDS.inspectorRerollStatus).textContent,
			).toContain("n-3-rolled");
		});
	});

	it("王牌 ④：NextWorkbench 接入全量秘密知情边界矩阵，并取消导演与设定只读及截断", async () => {
		const memory: StoryMemoryView = {
			storyId: "s-1",
			headNodeId: "n-2",
			notebook: [],
			pages: [],
			situation: null,
			editRevision: 9,
			state: [],
			secrets: makeManySecrets(10),
			timeline: [],
			prefs: [],
			rejections: [],
		};
		vi.spyOn(api, "getStoryMemory").mockResolvedValue(memory);
		const updateKnowledgeSpy = vi
			.spyOn(api, "updateKnowledge")
			.mockResolvedValue({ ok: true });
		const editDirectionSpy = vi.spyOn(api, "editDirection").mockResolvedValue({
			storyId: "s-1",
			view: {
				...SAMPLE_DIRECTION,
				wants: [
					...SAMPLE_DIRECTION.wants,
					{
						id: "want-2",
						kind: "milestone",
						text: "潜入钟楼地下室",
						label: "玩家新增",
						detail: null,
						source: "player",
						done: false,
						locked: false,
						volumeId: null,
						deletable: true,
					},
				],
			},
		});
		vi.spyOn(api, "getLore").mockResolvedValue(makeManyLore(15));
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		const loreBatchSpy = vi.spyOn(loreBatchApi, "runAction").mockResolvedValue({
			storyId: "s-1",
			action: "set_constant",
			updatedCount: 1,
			loreRevision: 2,
		});
		const apiCallSpy = vi.spyOn(api, "call").mockResolvedValue({ ok: true });

		const { rerender } = render(
			<ToastProvider>
				<OverlayStackProvider>
					<NextWorkbench
						storyId="s-1"
						headNodeId="n-2"
						open={true}
						activeTab="memory"
						isDesktop={true}
						isStreaming={false}
						settings={SAMPLE_SETTINGS}
						direction={SAMPLE_DIRECTION}
						onClose={noop}
						onSelectTab={noop}
						onSwitchHead={noop}
						onChangeMode={noop}
						onToggleStateLock={async () => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		// 1. 秘密知情边界矩阵：10 条秘密全量渲染（取消 .slice(0, 8)）
		const matrixTable = await screen.findByTestId(
			NEXT_TESTIDS.epistemicMatrixTable,
		);
		expect(matrixTable.textContent).toContain("秘密条目 10");

		// 添加新角色列「林晚」并设为已知
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.epistemicAddActorInput), {
			target: { value: "林晚" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.epistemicAddActorBtn));
		fireEvent.change(
			screen.getByTestId(
				`${NEXT_TESTIDS.epistemicStateSelectPrefix}sec-1::林晚`,
			),
			{ target: { value: "known" } },
		);
		await waitFor(() => {
			expect(updateKnowledgeSpy).toHaveBeenCalledWith("s-1", {
				secretId: "sec-1",
				who: "林晚",
				knows: true,
				belief: null,
				locked: true,
				expectedEditRevision: 9,
			});
		});

		// 设为错误认知并保存
		fireEvent.change(
			screen.getByTestId(
				`${NEXT_TESTIDS.epistemicStateSelectPrefix}sec-1::林晚`,
			),
			{ target: { value: "mistaken" } },
		);
		fireEvent.change(
			screen.getByTestId(
				`${NEXT_TESTIDS.epistemicBeliefInputPrefix}sec-1::林晚`,
			),
			{ target: { value: "以为秘钥已沉海" } },
		);
		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.epistemicBeliefSavePrefix}sec-1::林晚`,
			),
		);
		await waitFor(() => {
			expect(updateKnowledgeSpy).toHaveBeenCalledWith("s-1", {
				secretId: "sec-1",
				who: "林晚",
				knows: false,
				belief: "以为秘钥已沉海",
				locked: true,
				expectedEditRevision: 9,
			});
		});

		// 2. 导演签取消只读：新增想发生的剧情线、锁定与收束伏笔
		rerender(
			<ToastProvider>
				<OverlayStackProvider>
					<NextWorkbench
						storyId="s-1"
						headNodeId="n-2"
						open={true}
						activeTab="director"
						isDesktop={true}
						isStreaming={false}
						settings={SAMPLE_SETTINGS}
						direction={SAMPLE_DIRECTION}
						onClose={noop}
						onSelectTab={noop}
						onSwitchHead={noop}
						onChangeMode={noop}
						onToggleStateLock={async () => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.wbDirectorAddWantInput), {
			target: { value: "潜入钟楼地下室" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.wbDirectorAddWantBtn));
		await waitFor(() => {
			expect(editDirectionSpy).toHaveBeenCalledWith("s-1", {
				op: "add-want",
				text: "潜入钟楼地下室",
			});
		});
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.wbDirectorCloseOpenPrefix}open-1`),
		);
		await waitFor(() => {
			expect(editDirectionSpy).toHaveBeenCalledWith("s-1", {
				op: "close-open",
				id: "open-1",
			});
		});

		// 3. 设定签取消 .slice(0, 12) 截断与只读：第 15 条可见，可切换常驻并内联编辑正文
		rerender(
			<ToastProvider>
				<OverlayStackProvider>
					<NextWorkbench
						storyId="s-1"
						headNodeId="n-2"
						open={true}
						activeTab="lore"
						isDesktop={true}
						isStreaming={false}
						settings={SAMPLE_SETTINGS}
						direction={SAMPLE_DIRECTION}
						onClose={noop}
						onSelectTab={noop}
						onSwitchHead={noop}
						onChangeMode={noop}
						onToggleStateLock={async () => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		const toggle15 = await screen.findByTestId(
			`${NEXT_TESTIDS.wbLoreToggleConstPrefix}lore-15`,
		);
		fireEvent.click(toggle15);
		await waitFor(() => {
			expect(loreBatchSpy).toHaveBeenCalledWith("s-1", "set_constant", [
				"lore-15",
			]);
		});

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.wbLoreEditBtnPrefix}lore-15`),
		);
		fireEvent.change(
			screen.getByTestId(`${NEXT_TESTIDS.wbLoreEditInputPrefix}lore-15`),
			{ target: { value: "更新后的雾港设定 15" } },
		);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.wbLoreEditSavePrefix}lore-15`),
		);
		await waitFor(() => {
			expect(apiCallSpy).toHaveBeenCalledWith(
				"POST",
				"/api/stories/s-1/lore-copy/lore-15",
				{ content: "更新后的雾港设定 15" },
			);
		});
	});

	it("王牌 ⑤：@dagrejs/dagre + @xyflow/react 时空树布局分离分支、支持搜索高亮与缩放复位", async () => {
		const laid = buildDagreFlowGraph(SAMPLE_TREE, {
			selectedId: "n-3",
			searchQuery: "码头",
		});
		expect(laid.nodes).toHaveLength(4);
		expect(laid.edges).toHaveLength(3);
		expect(laid.matchIds).toEqual(["n-4"]);
		const pos3 = laid.nodes.find((n) => n.id === "n-3")?.position;
		const pos4 = laid.nodes.find((n) => n.id === "n-4")?.position;
		expect(pos3).toBeDefined();
		expect(pos4).toBeDefined();
		expect(pos3?.x).not.toBe(pos4?.x);

		vi.spyOn(api, "getActiveReplay").mockResolvedValue({
			storyId: "s-1",
			startNodeId: null,
			active: false,
			status: "idle",
			runId: null,
			lastSeq: 0,
			firstSeq: 0,
			startedAt: null,
			finishedAt: null,
		});

		render(
			<ToastProvider>
				<OverlayStackProvider>
					<NextBranchDagDrawer
						storyId="s-1"
						open={true}
						initialTree={SAMPLE_TREE}
						onClose={noop}
						onSelectHead={noop}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		expect(
			await screen.findByTestId(NEXT_TESTIDS.branchDagFlowWrap),
		).toBeDefined();

		const searchInput = screen.getByTestId(NEXT_TESTIDS.branchDagSearchInput);
		fireEvent.change(searchInput, { target: { value: "码头" } });

		expect(
			screen.getByTestId(NEXT_TESTIDS.branchDagSearchCount).textContent,
		).toBe("匹配 1 / 4");
		expect(
			screen
				.getByTestId(`${NEXT_TESTIDS.branchDagNodePrefix}n-4`)
				.getAttribute("data-match"),
		).toBe("true");
		expect(
			screen
				.getByTestId(`${NEXT_TESTIDS.branchDagNodePrefix}n-1`)
				.getAttribute("data-dimmed"),
		).toBe("true");

		// 缩放与复位控制按钮正常工作
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.branchDagZoomInBtn));
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.branchDagZoomOutBtn));
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.branchDagResetViewBtn));

		// 清空搜索恢复全部节点高亮态
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.branchDagSearchClearBtn));
		expect(
			screen
				.getByTestId(`${NEXT_TESTIDS.branchDagNodePrefix}n-1`)
				.getAttribute("data-dimmed"),
		).toBeNull();
	});
});
