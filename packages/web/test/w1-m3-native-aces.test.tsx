import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type KnowledgeView,
	type NodeContextDetailView,
	type StoryLoreView,
	type StoryMemoryView,
	type StoryPathNode,
	type StorySettings,
	type StoryStagePanelsResponse,
	type WorldCodexView,
} from "@dramaticer/protocol";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../src/api";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import { NextFloorRichContent } from "../src/shell/NextFloorRichContent";
import { NextLedgerPanel } from "../src/shell/NextLedgerPanel";
import { NextPlayOverlayAcesSlot } from "../src/shell/NextPlayOverlayAcesSlot";
import { NextPlayTopbar } from "../src/shell/NextPlayTopbar";
import { NextPromptInspector } from "../src/shell/NextPromptInspector";
import { NextStagePanelHud } from "../src/shell/NextStagePanelHud";
import { NextTopbarCacheSlot } from "../src/shell/NextTopbarCacheSlot";
import {
	deriveLatestCacheStats,
	extractCodexDetails,
	usePlayAces,
} from "../src/shell/next-play-aces";
import { NEXT_TESTIDS } from "../src/shell/testids";

const SAMPLE_MEMORY: StoryMemoryView = {
	storyId: "s-1",
	headNodeId: "n-2",
	notebook: [],
	pages: [],
	situation: null,
	editRevision: 4,
	state: [
		{
			target: JSON.stringify(["character", "沈青", "location"]),
			path: ["character", "沈青", "location"],
			owner: "沈青",
			item: "沈青 · 位置",
			value: "雾港茶馆",
			nodeId: "n-1",
			floorNo: 1,
			source: "settlement",
			locked: false,
			history: [],
		},
		{
			target: JSON.stringify(["scene", "atmosphere"]),
			path: ["scene", "atmosphere"],
			owner: "scene",
			item: "场景 · 氛围",
			value: "暴雨压城",
			nodeId: "n-2",
			floorNo: 2,
			source: "player",
			locked: true,
			history: [],
		},
	],
	secrets: [
		{
			id: "sec-1",
			text: "青铜徽记实为船厂秘钥",
			knowers: ["沈青"],
			mistakenBeliefs: {
				陆星: "以为青铜徽记只是普通当铺死当",
			},
			unlockWhen: null,
			nodeId: "n-1",
			floorNo: 1,
			locked: false,
			edited: false,
		},
		{
			id: "sec-2",
			text: "钟楼地下藏着旧航道海图",
			knowers: ["掌柜"],
			mistakenBeliefs: {
				沈青: "以为旧航道海图早已焚毁于十年前的大火",
			},
			unlockWhen: null,
			nodeId: "n-2",
			floorNo: 2,
			locked: false,
			edited: false,
		},
	],
	timeline: [],
	prefs: [],
	rejections: [],
};

const SAMPLE_CODEX: WorldCodexView = {
	storyId: "s-1",
	codexRevision: 3,
	worldCodexEnabled: true,
	hasNativeProfiles: true,
	axioms: [],
	profiles: [
		{
			entityId: "e-shen",
			storyId: "s-1",
			name: "沈青",
			kind: "character",
			aliases: ["沈老板"],
			roleInStory: "main",
			summary: "雾港茶馆掌柜，暗中照看旧船厂遗孤。",
			publicProfile: "言辞克制、袖口常带松烟墨味。",
			deepProfile: "",
			secrets: [],
			habits: ["指节轻叩桌面"],
			isFallback: false,
			updatedAt: "2026-12-13T00:00:00Z",
		},
		{
			entityId: "e-lu",
			storyId: "s-1",
			name: "陆星",
			kind: "character",
			aliases: [],
			roleInStory: "protagonist",
			summary: "夜班电报员。",
			publicProfile: "",
			deepProfile: "",
			secrets: [],
			habits: [],
			isFallback: false,
			updatedAt: "2026-12-13T00:00:00Z",
		},
	],
	relations: [
		{
			id: "rel-1",
			storyId: "s-1",
			sourceEntityId: "e-shen",
			sourceName: "沈青",
			relationType: "试探与戒备",
			targetEntityId: "e-lu",
			targetName: "陆星",
			note: "怀疑对方来查十年前的船厂失火案",
			anchorNodeId: null,
			updatedAt: "2026-12-13T00:00:00Z",
		},
	],
	threads: [],
	pendingLoreMigrationCount: 0,
};

const SAMPLE_STAGE_PANELS: StoryStagePanelsResponse = {
	enabled: true,
	nodeId: "n-2",
	panels: [
		{
			panelId: "native-stage-default",
			title: "舞台面板",
			placement: "dock",
			sections: [
				{
					id: "current-stage",
					title: "当前舞台",
					widgets: [
						{
							id: "scene-info",
							kind: "kv_grid",
							title: "当前场景",
							items: [{ label: "地点", value: "雾港茶馆" }],
						},
						{
							id: "actor-stats",
							kind: "stat_bars",
							title: "角色状态",
							items: [
								{
									key: "trust",
									label: "沈青 · 信任",
									value: 65,
									max: 100,
									displayValue: "65 / 100",
									tone: "ok",
								},
							],
						},
						{
							id: "stage-entities",
							kind: "entity_cards",
							title: "人物档案",
							items: [
								{
									id: "e-shen",
									name: "沈青",
									role: "主要角色",
									summary: "雾港茶馆掌柜",
									dynamicNow: "正在柜台后擦拭茶盏",
								},
							],
						},
						{
							id: "stage-inventory",
							kind: "inventory_list",
							title: "随身与场景物品",
							items: [
								{
									id: "bronze-key",
									name: "青铜徽记",
									holder: "沈青",
									location: "柜台抽屉",
								},
							],
						},
						{
							id: "stage-relations",
							kind: "relation_list",
							title: "关系脉络",
							items: [
								{
									fromName: "沈青",
									toName: "陆星",
									label: "试探",
									tension: "互留三分余地",
								},
							],
						},
					],
				},
			],
		},
	],
};

const SAMPLE_CONTEXT_DETAIL: NodeContextDetailView = {
	storyId: "s-1",
	nodeId: "n-2",
	parentNodeId: "n-1",
	hasTrace: true,
	budgetTokens: 8000,
	totalTokens: 5000,
	blocks: [
		{
			segmentId: "character",
			zone: "coldPrefix",
			zoneLabel: "冷前缀",
			label: "角色卡",
			source: "card:character",
			tokens: 2400,
			messages: [{ role: "system", content: "雾港群像设定全文" }],
		},
		{
			segmentId: "history",
			zone: "history",
			zoneLabel: "对话历史",
			label: "对话历史",
			source: "history",
			tokens: 1800,
			messages: [{ role: "user", content: "我推门走进茶馆。" }],
		},
		{
			segmentId: "state",
			zone: "hotSuffix",
			zoneLabel: "热后缀",
			label: "当前状态",
			source: "ledger",
			tokens: 800,
			messages: [{ role: "system", content: "当前地点：雾港茶馆" }],
		},
	],
	categories: [],
	dropped: [
		{
			segmentId: "lore:old-harbor",
			slot: "lore_dynamic",
			label: "旧船厂档案",
			source: "lore:old-harbor",
			reason: "超出预算",
			tokens: 420,
			preview: "十年前的雾港船厂火灾案卷宗…",
			page: "lore",
			tab: null,
			itemSource: { kind: "lore", id: "lore-1", name: "旧船厂档案" },
			items: [
				{
					label: "旧船厂档案",
					tokens: 420,
					status: "budget-dropped",
					source: { kind: "lore", id: "lore-1", name: "旧船厂档案" },
					page: "lore",
					tab: null,
				},
			],
		},
	],
	missingSlots: [],
	conditionFalse: [],
	queuedReinjects: [],
	cache: {
		hitTokens: 4000,
		promptTokens: 5000,
		source: "channel",
		prefixStabilityRate: 1,
		prefixRebuildReason: null,
		cachedTokensRate: 0.8,
		degraded: false,
		degradationReason: null,
		breakFloor: null,
		coldPrefixHash: "abc123",
		prefixBytes: 12000,
		previousPrefixBytes: 12000,
		stablePrefixBytes: 12000,
		zoneTokens: {
			coldPrefix: 2400,
			chapterArchives: 0,
			historyBlocks: 1800,
			hotSuffix: 600,
			contract: 200,
		},
	},
};

const SAMPLE_LORE: StoryLoreView = {
	storyId: "s-1",
	entries: [
		{
			id: "lore-1",
			storyId: "s-1",
			source: "lorebook:1",
			name: "旧船厂档案",
			content: "十年前的雾港船厂火灾案卷宗完整全文：真凶暗中转移了旧航道海图。",
			keywords: ["旧船厂"],
			constant: false,
			entityId: null,
			createdAt: "2026-12-13T00:00:00Z",
		},
	],
};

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

describe("W1-M3 三大原生王牌（可写台账锁 + HUD / Codex 认知悬浮卡 / 缓存微徽标 + Prompt 检视补注）", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("Ace 1a：NextLedgerPanel 支持内联新增、修改、锁定/解锁与 expectedEditRevision CAS 409 冲突刷新", async () => {
		const updateSpy = vi
			.spyOn(api, "updateMemoryState")
			.mockResolvedValue({ ok: true });
		const refreshSpy = vi.fn().mockResolvedValue(undefined);

		render(
			<ToastProvider>
				<NextLedgerPanel
					storyId="s-1"
					memory={SAMPLE_MEMORY}
					onRefreshMemory={refreshSpy}
				/>
			</ToastProvider>,
		);

		const locTarget = JSON.stringify(["character", "沈青", "location"]);
		// 1. 锁定状态项携带 expectedEditRevision: 4
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerLockBtnPrefix}${locTarget}`),
		);
		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("s-1", {
				path: ["character", "沈青", "location"],
				value: "雾港茶馆",
				locked: true,
				expectedEditRevision: 4,
			});
			expect(refreshSpy).toHaveBeenCalledTimes(1);
		});

		// 2. 内联修改并保存锁定
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerEditBtnPrefix}${locTarget}`),
		);
		fireEvent.change(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerEditInputPrefix}${locTarget}`),
			{ target: { value: "码头仓库" } },
		);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerEditSavePrefix}${locTarget}`),
		);
		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("s-1", {
				path: ["character", "沈青", "location"],
				value: "码头仓库",
				locked: true,
				expectedEditRevision: 4,
			});
		});

		// 3. 新增状态项
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.ledgerAddPathInput), {
			target: { value: "沈青.mood" },
		});
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.ledgerAddValueInput), {
			target: { value: "警觉" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.ledgerAddSubmitBtn));
		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("s-1", {
				path: ["character", "沈青", "mood"],
				value: "警觉",
				locked: true,
				expectedEditRevision: 4,
			});
		});

		// 4. 模拟 409 CAS 冲突，展示提示横幅并支持一键刷新
		updateSpy.mockRejectedValueOnce(
			new ApiError(409, {
				code: "conflict",
				message: "修订冲突",
				details: {
					code: "CAS_CONFLICT",
					expectedRevision: 4,
					actualRevision: 5,
				},
			}),
		);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.ledgerLockBtnPrefix}${locTarget}`),
		);
		const alertEl = await screen.findByTestId(NEXT_TESTIDS.ledgerCasAlert);
		expect(alertEl.textContent).toContain("刷新后重试");

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.ledgerCasRefreshBtn));
		await waitFor(() => {
			expect(refreshSpy).toHaveBeenCalledTimes(4);
		});
	});

	it("Ace 1b：native.stage-panel HUD 零 iframe 渲染 5 类组件，停用时零请求零渲染", async () => {
		const panelSpy = vi
			.spyOn(api, "getStoryStagePanel")
			.mockResolvedValue(SAMPLE_STAGE_PANELS);

		const disabledHtml = renderToStaticMarkup(
			<NextStagePanelHud storyId="s-1" enabled={false} />,
		);
		expect(disabledHtml).toBe("");
		expect(panelSpy).not.toHaveBeenCalled();

		render(
			<NextStagePanelHud
				storyId="s-1"
				headNodeId="n-2"
				enabled
				defaultExpanded
			/>,
		);

		const hud = await screen.findByTestId(NEXT_TESTIDS.stagePanelHud);
		await waitFor(() => {
			expect(panelSpy).toHaveBeenCalledWith("s-1", "n-2");
			expect(hud.textContent).toContain("雾港茶馆");
			expect(hud.textContent).toContain("65 / 100");
			expect(hud.textContent).toContain("沈青");
			expect(hud.textContent).toContain("青铜徽记");
			expect(hud.textContent).toContain("互留三分余地");
		});
		expect(hud.querySelector("iframe")).toBeNull();
	});

	it("Ace 2：正文实体下划线悬停/点击触发认知悬浮卡，展示档案、人物关系网、秘密与错误认知", () => {
		const matcher = compileEntityMatcher([
			{ id: "e-shen", name: "沈青", kind: "character", aliases: ["沈老板"] },
		]);
		const hoverSpy = vi.fn();
		const node: StoryPathNode = {
			id: "n-1",
			storyId: "s-1",
			parentId: null,
			role: "assistant",
			raw: "沈青擦拭着柜台。",
			createdAt: "2026-12-13T00:00:00Z",
			images: [],
		};

		const knowledgeView: KnowledgeView = {
			storyId: "s-1",
			nodeId: "n-2",
			cast: [],
			selected: {
				who: "沈青",
				known: [
					{
						id: "sec-1",
						text: "青铜徽记实为船厂秘钥",
						floorNo: 1,
						nodeId: "n-1",
						knowers: ["沈青"],
						unlockWhen: null,
						locked: false,
						edited: false,
						learnedFloorNo: 1,
						learnedNodeId: "n-1",
					},
				],
				mistaken: [
					{
						id: "sec-2",
						text: "钟楼地下藏着旧航道海图",
						floorNo: 2,
						nodeId: "n-2",
						knowers: ["掌柜"],
						unlockWhen: null,
						locked: false,
						edited: false,
						belief: "以为旧航道海图早已焚毁于十年前的大火",
					},
				],
				unrecorded: [],
			},
		};

		const detail = extractCodexDetails({
			card: {
				match: {
					entityId: "e-shen",
					entityName: "沈青",
					kind: "character",
					matchedText: "沈青",
					start: 0,
					end: 2,
				},
				x: 120,
				y: 160,
			},
			codex: SAMPLE_CODEX,
			memory: SAMPLE_MEMORY,
			knowledge: knowledgeView,
			loading: false,
		});
		expect(detail.summary).toContain("雾港茶馆掌柜");
		expect(detail.relations).toHaveLength(1);
		expect(detail.secrets).toContain("青铜徽记实为船厂秘钥");
		expect(detail.falseBeliefs[0]?.belief).toContain("早已焚毁于十年前的大火");

		vi.spyOn(api, "getCodex").mockResolvedValue(SAMPLE_CODEX);
		vi.spyOn(api, "getStoryMemory").mockResolvedValue(SAMPLE_MEMORY);
		vi.spyOn(api, "getKnowledge").mockResolvedValue(knowledgeView);

		function AcesHarness() {
			const [quickCard, setQuickCard] = [
				null as Parameters<typeof usePlayAces>[0]["quickCard"],
				() => {},
			];
			const _unused = usePlayAces({
				storyId: "s-1",
				active: true,
				headNodeId: "n-2",
				nodes: [node],
				floorMetaById: new Map(),
				settings: SAMPLE_SETTINGS,
				quickCard,
				setQuickCard,
			});
			return null;
		}
		void AcesHarness;

		const { container } = render(
			<OverlayStackProvider>
				<NextFloorRichContent
					node={node}
					entityMatcher={matcher}
					entityUnderlines
					onEntityClick={() => {}}
					onEntityHover={hoverSpy}
				/>
				<NextPlayOverlayAcesSlot
					quickCardDetail={detail}
					onCloseQuickCard={() => {}}
					onOpenMemory={() => {}}
				/>
			</OverlayStackProvider>,
		);

		const markBtn = container.querySelector(".next-entity-mark");
		expect(markBtn).not.toBeNull();
		fireEvent.mouseEnter(markBtn as Element, { clientX: 88, clientY: 140 });
		expect(hoverSpy).toHaveBeenCalledWith(
			expect.objectContaining({ entityId: "e-shen", entityName: "沈青" }),
			{ x: 88, y: 140 },
		);

		const card = screen.getByTestId(NEXT_TESTIDS.entityQuickCard);
		expect(card.textContent).toContain("雾港茶馆掌柜");
		expect(
			screen.getByTestId(NEXT_TESTIDS.entityQuickCardRelations).textContent,
		).toContain("陆星（试探与戒备）");
		expect(
			screen.getByTestId(NEXT_TESTIDS.entityQuickCardSecrets).textContent,
		).toContain("青铜徽记实为船厂秘钥");
		expect(
			screen.getByTestId(NEXT_TESTIDS.entityQuickCardFalseBeliefs).textContent,
		).toContain("以为旧航道海图早已焚毁于十年前的大火");
	});

	it("Ace 3：顶栏缓存微徽标 + CompiledTurnIR Prompt 检视器与 dropped 全文单轮补注", async () => {
		const nodes: readonly StoryPathNode[] = [
			{
				id: "n-2",
				storyId: "s-1",
				parentId: "n-1",
				role: "assistant",
				raw: "茶馆门外响起钟声。",
				createdAt: "2026-12-13T00:00:00Z",
				images: [],
			},
		];
		const metaMap = new Map([
			[
				"n-2",
				{
					nodeId: "n-2",
					role: "assistant",
					no: 2,
					slate: null,
					notes: [],
					cost: {
						input: 5000,
						output: 320,
						cached: 4000,
						waitMs: 500,
						mode: "fast",
						cachedTokensRate: 0.8,
						prefixStabilityRate: 1,
					},
				},
			],
		]);
		const stats = deriveLatestCacheStats(nodes, metaMap);
		expect(stats).toMatchObject({
			hitTokens: 4000,
			promptTokens: 5000,
			cachedTokensRate: 0.8,
		});

		const openInspectorSpy = vi.fn();
		const mobileTopbarHtml = renderToStaticMarkup(
			<OverlayStackProvider>
				<NextPlayTopbar
					storyId="s-1"
					title="雾港"
					canonInfo={null}
					stageMode="book"
					zenMode={false}
					undoCount={0}
					alertMessage={null}
					isMobile
					cacheStats={stats}
					onToggleBranch={() => {}}
					onSetStageMode={() => {}}
					onToggleZen={() => {}}
					onToggleTypo={() => {}}
					onUndo={() => {}}
					onToggleWorkbench={() => {}}
					onOpenInspector={openInspectorSpy}
				/>
			</OverlayStackProvider>,
		);
		const mobileButtonCount = (
			mobileTopbarHtml
				.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0]
				?.match(/<button\b/g) ?? []
		).length;
		expect(mobileButtonCount).toBeLessThanOrEqual(4);
		expect(mobileTopbarHtml).toContain(
			`data-testid="${NEXT_TESTIDS.topbarMoreBtn}"`,
		);
		expect(mobileTopbarHtml).not.toContain(
			`data-testid="${NEXT_TESTIDS.topbarCacheSlot}"`,
		);

		const desktopTopbarHtml = renderToStaticMarkup(
			<OverlayStackProvider>
				<NextPlayTopbar
					storyId="s-1"
					title="雾港"
					canonInfo={null}
					stageMode="book"
					zenMode={false}
					undoCount={0}
					alertMessage={null}
					isMobile={false}
					cacheStats={stats}
					onToggleBranch={() => {}}
					onSetStageMode={() => {}}
					onToggleZen={() => {}}
					onToggleTypo={() => {}}
					onUndo={() => {}}
					onToggleWorkbench={() => {}}
					onOpenInspector={openInspectorSpy}
				/>
			</OverlayStackProvider>,
		);
		expect(desktopTopbarHtml).toContain(
			`data-testid="${NEXT_TESTIDS.topbarMoreBtn}"`,
		);
		expect(desktopTopbarHtml).not.toContain(
			`data-testid="${NEXT_TESTIDS.topbarCacheSlot}"`,
		);

		for (const isMobile of [false, true]) {
			const topbarView = render(
				<ToastProvider>
					<OverlayStackProvider active>
						<NextPlayTopbar
							storyId="s-1"
							title="雾港"
							canonInfo={null}
							stageMode="book"
							zenMode={false}
							undoCount={0}
							alertMessage={null}
							isMobile={isMobile}
							active
							cacheStats={stats}
							onToggleBranch={() => {}}
							onSetStageMode={() => {}}
							onToggleZen={() => {}}
							onToggleTypo={() => {}}
							onUndo={() => {}}
							onToggleWorkbench={() => {}}
							onOpenInspector={openInspectorSpy}
						/>
					</OverlayStackProvider>
				</ToastProvider>,
			);
			fireEvent.click(screen.getByTestId(NEXT_TESTIDS.topbarMoreBtn));
			const more = screen.getByTestId(NEXT_TESTIDS.topbarMorePopover);
			expect(
				within(more).getByTestId(NEXT_TESTIDS.topbarCacheSlot).textContent,
			).toContain("缓存 80% · 4k/5k");
			fireEvent.click(
				within(more).getByTestId(NEXT_TESTIDS.topbarCacheOpenBtn),
			);
			expect(screen.queryByTestId(NEXT_TESTIDS.topbarMorePopover)).toBeNull();
			topbarView.unmount();
		}
		expect(openInspectorSpy).toHaveBeenCalledTimes(2);
		openInspectorSpy.mockClear();

		vi.spyOn(api, "getNodeContextDetail").mockResolvedValue(
			SAMPLE_CONTEXT_DETAIL,
		);
		vi.spyOn(api, "listContextReinjects").mockResolvedValue({
			storyId: "s-1",
			items: [],
		});
		vi.spyOn(api, "getLore").mockResolvedValue(SAMPLE_LORE);
		const reinjectSpy = vi.spyOn(api, "reinjectContext").mockResolvedValue({
			storyId: "s-1",
			items: [
				{
					id: "seg:lore:old-harbor",
					label: "旧船厂档案",
					segmentId: "lore:old-harbor",
					content:
						"【旧船厂档案】\n十年前的雾港船厂火灾案卷宗完整全文：真凶暗中转移了旧航道海图。",
					source: "lore:old-harbor",
					zone: "hotSuffix",
					createdAt: "2026-12-13T00:00:00Z",
				},
			],
		});
		const cancelReinjectSpy = vi
			.spyOn(api, "cancelContextReinject")
			.mockResolvedValue({ storyId: "s-1", items: [] });

		render(
			<ToastProvider>
				<NextTopbarCacheSlot
					stats={stats}
					isMobile={false}
					onOpenInspector={openInspectorSpy}
				/>
				<NextPromptInspector storyId="s-1" nodeId="n-2" />
			</ToastProvider>,
		);

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.topbarCacheOpenBtn));
		expect(openInspectorSpy).toHaveBeenCalledTimes(1);

		await waitFor(() => {
			expect(
				screen.getByTestId(NEXT_TESTIDS.inspectorCacheSummary).textContent,
			).toContain("Cache Hit: 80% (4000/5000)");
			expect(
				screen.getByTestId(NEXT_TESTIDS.inspectorPrefixBoundary).textContent,
			).toContain("冷前缀边界");
			expect(
				screen.getByTestId(NEXT_TESTIDS.inspectorBlocksList).textContent,
			).toContain("雾港群像设定全文");
		});

		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.inspectorReinjectBtnPrefix}lore:old-harbor`,
			),
		);
		await waitFor(() => {
			expect(reinjectSpy).toHaveBeenCalledWith("s-1", {
				label: "旧船厂档案",
				segmentId: "lore:old-harbor",
				source: "lore:old-harbor",
				content:
					"【旧船厂档案】\n十年前的雾港船厂火灾案卷宗完整全文：真凶暗中转移了旧航道海图。",
			});
			expect(
				screen.getByTestId(NEXT_TESTIDS.inspectorQueuedList).textContent,
			).toContain("旧船厂档案");
		});

		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.inspectorCancelReinjectPrefix}seg:lore:old-harbor`,
			),
		);
		await waitFor(() => {
			expect(cancelReinjectSpy).toHaveBeenCalledWith(
				"s-1",
				"seg:lore:old-harbor",
			);
		});
	});
});
