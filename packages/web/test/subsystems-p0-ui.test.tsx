import type {
	ContextDetailBlock,
	NodeContextCacheSummary,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	ASSISTANT_QUICK_TASKS,
	AssistantChatPane,
} from "../src/assistant/AssistantChatPane";
import { AssistantDrawer } from "../src/assistant/AssistantDrawer";
import { createAssistantRunState } from "../src/assistant/stream";
import {
	ContextCacheBanner,
	buildContextBreakpointMap,
} from "../src/v4/ContextFullModal";
import {
	InspectorCacheHealthBar,
	InspectorContextSection,
	InspectorPlanPhasesSection,
} from "../src/v4/Inspector";
import { MemoryWikiPanel } from "../src/v4/MemoryWikiPanel";
import { WorldsmithChatPane } from "../src/v4/WorldsmithChatPane";
import { WorldsmithDraftPanel } from "../src/v4/WorldsmithDraftPanel";
import { computeWorldsmithReadiness } from "../src/v4/WorldsmithStudio";
import { ToastProvider } from "../src/v4/ui";

describe("Wave 6B/7A 前端子系统 P0 修复与缓存断点可视化", () => {
	it("Worldsmith 清理活体草案为世界草案、完成度四项指示与可折叠流式思考", () => {
		const emptyDraft = {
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
		expect(
			computeWorldsmithReadiness(emptyDraft).every((item) => !item.done),
		).toBe(true);
		expect(
			computeWorldsmithReadiness({
				...emptyDraft,
				title: "雾港侦探社",
				summary: "常年浓雾的港口",
				entities: [
					{
						key: "e1",
						kind: "character",
						name: "陈默",
						aliases: [],
						roleInStory: "protagonist",
						summary: "",
						publicProfile: "",
						deepProfile: "",
						secrets: [],
						habits: [],
					},
				],
				openingGreeting: "海雾漫过堤岸。",
			}).every((item) => item.done),
		).toBe(true);

		const html = renderToStaticMarkup(
			<ToastProvider>
				<WorldsmithChatPane
					session={{
						id: "ws-1",
						title: "雾港",
						status: "running",
						modelAlias: null,
						thinking: "low",
						finalizedStoryId: null,
						finalizedStoryArchived: false,
						draft: emptyDraft,
						messages: [],
						createdAt: "2026-12-06T00:00:00Z",
						updatedAt: "2026-12-06T00:00:00Z",
					}}
					channels={null}
					stream={{
						active: true,
						text: "正在构思…",
						thinking: "先确立港务署规则与两位主角的关系张力。",
						tools: [],
					}}
					input=""
					modelAlias=""
					thinking="low"
					busy={false}
					isRunning={true}
					chatLogRef={{ current: null }}
					onInputChange={vi.fn()}
					onModelChange={vi.fn()}
					onThinkingChange={vi.fn()}
					onSend={vi.fn()}
					onCancel={vi.fn()}
				/>
				<WorldsmithDraftPanel
					draft={emptyDraft}
					disabled={false}
					onChange={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(html).toContain("世界草案");
		expect(html).not.toContain("活体草案");
		expect(html).toContain('<details class="ws-thinking-details"');
		expect(html).toContain("思考过程（");
	});

	it("AssistantDrawer 顶部展示技能胶囊与空态快捷任务胶囊，移动端提供顶栏会话下拉", () => {
		const drawerHtml = renderToStaticMarkup(
			<ToastProvider>
				<AssistantDrawer
					storyId="s-1"
					open={true}
					onClose={vi.fn()}
					onSummaryChange={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(drawerHtml).toContain("assistant-mobile-conv-bar");
		expect(drawerHtml).toContain("切换助手会话");

		const chatHtml = renderToStaticMarkup(
			<ToastProvider>
				<AssistantChatPane
					active={{
						id: "c-1",
						storyId: "s-1",
						skill: "troubleshoot",
						title: "新会话",
						permission: "confirm",
						status: "idle",
						modelAlias: null,
						thinking: "off",
						contextBudget: 48_000,
						compactionThreshold: 0.8,
						createdAt: "2026-12-06T00:00:00Z",
						updatedAt: "2026-12-06T00:00:00Z",
						lastMessageAt: null,
					}}
					detail={null}
					messages={[]}
					run={createAssistantRunState()}
					skills={[
						{
							id: "troubleshoot",
							name: "排障",
							description: "只读排查问题",
							defaultPermission: "confirm",
							tools: ["ledger_read"],
						},
						{
							id: "ledger_revision",
							name: "台账修订",
							description: "提议台账变更卡",
							defaultPermission: "confirm",
							tools: ["propose_ledger_change"],
						},
						{
							id: "card_workshop",
							name: "卡片工坊",
							description: "提议新增设定",
							defaultPermission: "confirm",
							tools: ["propose_lore_entries"],
						},
					]}
					models={[]}
					statusValue="idle"
					running={false}
					streaming={false}
					busy={false}
					input=""
					onInputChange={vi.fn()}
					onCreateConversation={vi.fn(async () => {})}
					onUpdateConversation={vi.fn(async () => {})}
					onCancelRun={vi.fn(async () => {})}
					onCompactContext={vi.fn(async () => true)}
					onSendMessage={vi.fn(async () => {})}
				/>
			</ToastProvider>,
		);
		expect(chatHtml).toContain('class="assistant-skill-bar"');
		expect(chatHtml).toContain("台账修订");
		expect(chatHtml).toContain("卡片工坊");
		expect(ASSISTANT_QUICK_TASKS).toHaveLength(4);
		for (const task of ASSISTANT_QUICK_TASKS) {
			expect(chatHtml).toContain(task.label);
		}
	});

	it("MemoryWikiPanel 对无立绘角色不渲染 img（消除 404），仅对 portraitNames 中的角色渲染立绘", () => {
		const page = {
			id: "p1",
			kind: "character",
			name: "陈默",
			aliases: [],
			uptoFloor: 3,
			lead: "雾港侦探",
			leadLocked: false,
			sections: [],
		};
		const baseMemory = {
			notebook: [],
			pages: [page],
			situation: null,
			state: [],
			secrets: [],
			timeline: [],
			prefs: [],
			rejections: [],
		};
		const withoutPortrait = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<MemoryWikiPanel
						storyId="s-1"
						data={{ ...baseMemory, portraitNames: [] }}
						page={page}
						pageId="p1"
						pageParam={null}
						onSelectPage={vi.fn()}
						onReload={vi.fn()}
						onWrite={vi.fn(async () => true)}
						problem={() => null}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(withoutPortrait).not.toContain('class="portrait"');
		expect(withoutPortrait).not.toContain("/media/portrait/");

		const withPortrait = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<MemoryWikiPanel
						storyId="s-1"
						data={{ ...baseMemory, portraitNames: ["陈默"] }}
						page={page}
						pageId="p1"
						pageParam={null}
						onSelectPage={vi.fn()}
						onReload={vi.fn()}
						onWrite={vi.fn(async () => true)}
						problem={() => null}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(withPortrait).toContain('class="portrait"');
		expect(withPortrait).toContain("/media/portrait/%E9%99%88%E9%BB%98");
	});

	it("Inspector 五区缓存健康条、规划阶段明细与 ContextFullModal BP1/BP2/BP3 断点线", () => {
		const cache: NodeContextCacheSummary = {
			hitTokens: 960,
			promptTokens: 1200,
			source: "channel",
			prefixStabilityRate: 0.92,
			prefixRebuildReason: "chapter_archive_roll",
			cachedTokensRate: 0.8,
			degraded: false,
			degradationReason: null,
			breakFloor: null,
			coldPrefixHash: "11223344",
			prefixBytes: 4000,
			previousPrefixBytes: 3800,
			stablePrefixBytes: 3500,
			zoneTokens: {
				coldPrefix: 300,
				chapterArchives: 200,
				historyBlocks: 500,
				hotSuffix: 150,
				contract: 50,
			},
		};
		const inspHtml = renderToStaticMarkup(
			<>
				<InspectorPlanPhasesSection
					plan={{
						prepared: false,
						schedule: ["挑记忆", "角色意图", "定计划", "正文", "复查"],
						phases: [
							{
								name: "挑记忆",
								durationMs: 12_000,
								promptTokens: 400,
								completionTokens: 60,
							},
							{
								name: "定计划",
								durationMs: 18_500,
								promptTokens: 700,
								completionTokens: 150,
							},
						],
					}}
					totalMs={62_300}
				/>
				<InspectorContextSection
					data={null}
					cache={cache}
					error={null}
					onRetry={vi.fn()}
				/>
				<InspectorCacheHealthBar
					cache={{
						...cache,
						degraded: true,
						degradationReason: "原样模式历史中插",
						breakFloor: 6,
						prefixRebuildReason: "degraded_layout",
					}}
				/>
			</>,
		);
		expect(inspHtml).toContain("规划阶段");
		expect(inspHtml).toContain("挑记忆");
		expect(inspHtml).toContain("62.3 秒");
		expect(inspHtml).toContain("Prompt 缓存五区");
		expect(inspHtml).toContain("章摘要滚动切换");
		expect(inspHtml).toContain("第 6 楼击穿");
		expect(inspHtml).toContain("原样模式历史中插");

		const blocks: ContextDetailBlock[] = [
			{
				segmentId: "char",
				zone: "coldPrefix",
				zoneLabel: "冷前缀",
				label: "角色卡",
				source: "card",
				tokens: 300,
				messages: [],
			},
			{
				segmentId: "sum",
				zone: "chapterArchive",
				zoneLabel: "章节归档",
				label: "第 1 章摘要",
				source: "summary",
				tokens: 200,
				messages: [],
			},
			{
				segmentId: "hist",
				zone: "history",
				zoneLabel: "对话历史",
				label: "对话历史",
				source: "path",
				tokens: 500,
				messages: [],
			},
			{
				segmentId: "hot",
				zone: "hotSuffix",
				zoneLabel: "热后缀",
				label: "此刻局面",
				source: "state",
				tokens: 150,
				messages: [],
			},
		];
		const healthyMap = buildContextBreakpointMap(blocks, cache);
		expect(healthyMap.get(0)?.id).toBe("BP1");
		expect(healthyMap.get(0)?.broken).toBe(false);
		expect(healthyMap.get(1)?.id).toBe("BP2");
		expect(healthyMap.get(2)?.id).toBe("BP3");
		expect(healthyMap.get(2)?.broken).toBe(false);

		const degradedCache: NodeContextCacheSummary = {
			...cache,
			degraded: true,
			degradationReason: "原样模式中插",
			breakFloor: 5,
			prefixRebuildReason: "degraded_layout",
		};
		const degradedMap = buildContextBreakpointMap(blocks, degradedCache);
		expect(degradedMap.get(2)?.id).toBe("BP3");
		expect(degradedMap.get(2)?.broken).toBe(true);
		expect(degradedMap.get(2)?.detail).toContain("第 5 楼击穿");

		const bannerHtml = renderToStaticMarkup(
			<ContextCacheBanner cache={degradedCache} />,
		);
		expect(bannerHtml).toContain("缓存布局已降级");
		expect(bannerHtml).toContain("击穿楼层：第 5 楼");
		expect(bannerHtml).toContain("原样模式中插");
	});
});
