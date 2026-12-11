import type {
	ChannelsView,
	WorldCodexView,
	WorldsmithDraftView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	AssistantChatPane,
	renderAssistantMarkdown,
} from "../src/assistant/AssistantChatPane";
import { AssistantDrawer } from "../src/assistant/AssistantDrawer";
import { AssistantReviewPanel } from "../src/assistant/AssistantReviewPanel";
import { createAssistantRunState } from "../src/assistant/stream";
import { BackupSection } from "../src/v4/BackupSection";
import {
	CanonCompilationSection,
	CanonEntityPages,
	CanonTimeline,
} from "../src/v4/CanonCompilationView";
import { ChannelsAdvanced } from "../src/v4/ChannelsAdvanced";
import { CodexConsole } from "../src/v4/CodexConsole";
import { CodexProfilesTab } from "../src/v4/CodexProfilesTab";
import {
	CodexRelationsTab,
	CodexSecretsTab,
} from "../src/v4/CodexRelationsSecretsTab";
import { Inspector } from "../src/v4/Inspector";
import { PlaySearchBar } from "../src/v4/PlaySearchBar";
import { StagePanelContent } from "../src/v4/StagePanelView";
import { WorldsmithChatPane } from "../src/v4/WorldsmithChatPane";
import {
	WorldsmithCodexTab,
	WorldsmithThreadsTab,
} from "../src/v4/WorldsmithCodexTabs";
import { ToastProvider } from "../src/v4/ui";

const CODEX_FIXTURE: WorldCodexView = {
	storyId: "s-1",
	codexRevision: 1,
	worldCodexEnabled: true,
	hasNativeProfiles: true,
	axioms: [
		{
			id: "ax-1",
			storyId: "s-1",
			title: "夜雾宵禁",
			content: "午夜后不得离开旧宅。",
			sortOrder: 0,
			enabled: true,
			updatedAt: "2026-12-06T00:00:00Z",
		},
	],
	profiles: [
		{
			storyId: "s-1",
			entityId: "ent-char",
			name: "林雪",
			kind: "character",
			aliases: ["守夜人"],
			roleInStory: "protagonist",
			summary: "旧宅守夜人",
			publicProfile: "手提煤油灯",
			deepProfile: "藏着铜钥匙",
			secrets: [
				{
					id: "sec-1",
					fact: "门厅暗格有铜钥匙",
					knownBy: ["林雪"],
					mistakenBeliefs: { 阿宁: "钥匙丢在河底" },
				},
			],
			habits: ["擦镜片"],
			isFallback: false,
			updatedAt: "2026-12-06T00:00:00Z",
		},
		{
			storyId: "s-1",
			entityId: "ent-loc",
			name: "北塔门厅",
			kind: "location",
			aliases: [],
			roleInStory: "background",
			summary: "旧宅入口",
			publicProfile: "常年点着灯",
			deepProfile: "",
			secrets: [],
			habits: [],
			isFallback: false,
			updatedAt: "2026-12-06T00:00:00Z",
		},
	],
	relations: [
		{
			id: "rel-1",
			storyId: "s-1",
			sourceEntityId: "ent-char",
			sourceName: "林雪",
			relationType: "驻守",
			targetEntityId: "ent-loc",
			targetName: "北塔门厅",
			note: "每夜巡视",
			anchorNodeId: null,
			updatedAt: "2026-12-06T00:00:00Z",
		},
	],
	threads: [
		{
			id: "th-1",
			storyId: "s-1",
			title: "钟楼铜钥匙",
			status: "open",
			entityIds: ["ent-char"],
			entityNames: ["林雪"],
			locationEntityId: "ent-loc",
			locationName: "北塔门厅",
			sourceNodeId: null,
			resolvedNodeId: null,
			updatedAt: "2026-12-06T00:00:00Z",
		},
	],
	pendingLoreMigrationCount: 0,
};

describe("跨模块交互缺陷回归测试", () => {
	it("StagePanelContent 修正为「故事设置 → 功能」并提供直达链接", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<StagePanelContent
					storyId="s-1"
					response={{ enabled: false, nodeId: null, panels: [] }}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("故事设置 → 功能");
		expect(html).not.toContain("高级扩展 / 插件");
		expect(html).toContain("/stories/s-1/prefs?tab=feat");
	});

	it("Codex 系列组件不使用不存在的 btn primary 类，且 tab 不混用 aria-pressed", () => {
		const consoleHtml = renderToStaticMarkup(
			<ToastProvider>
				<CodexConsole
					storyId="s-1"
					codex={CODEX_FIXTURE}
					initialSection="threads"
					onReload={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(consoleHtml).not.toContain("btn primary");
		expect(consoleHtml).toContain("世界法则 · 1");
		expect(consoleHtml).toContain("角色花名册 · 2");
		expect(consoleHtml).toContain("关系 · 1");
		expect(consoleHtml).toContain("私密与误解 · 1");
		expect(consoleHtml).toContain("开放伏笔 · 1");
		// role="tab" 上不应再出现 aria-pressed
		expect(consoleHtml).not.toMatch(/role="tab"[^>]*aria-pressed/);
		// 开放伏笔的「相关地点」下拉仅包含 location 类型实体
		const locSelectMatch =
			/<select[^>]*aria-label="相关地点"[\s\S]*?<\/select>/.exec(consoleHtml);
		expect(locSelectMatch?.[0]).toContain("北塔门厅");
		expect(locSelectMatch?.[0]).not.toContain(">林雪<");

		const profilesHtml = renderToStaticMarkup(
			<ToastProvider>
				<CodexProfilesTab
					storyId="s-1"
					profiles={CODEX_FIXTURE.profiles}
					onReload={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(profilesHtml).not.toContain("btn primary");
		expect(profilesHtml).toContain("btn gold sm");
		expect(profilesHtml).toContain("筛选角色花名册");

		const relHtml = renderToStaticMarkup(
			<ToastProvider>
				<CodexRelationsTab
					storyId="s-1"
					profiles={CODEX_FIXTURE.profiles}
					relations={CODEX_FIXTURE.relations}
					onReload={vi.fn()}
					onSwitchToProfiles={vi.fn()}
				/>
				<CodexSecretsTab
					storyId="s-1"
					profiles={CODEX_FIXTURE.profiles}
					onReload={vi.fn()}
					onSwitchToProfiles={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(relHtml).not.toContain("btn primary");
		expect(relHtml).toContain("btn gold sm");
		expect(relHtml).toContain("对调");
	});

	it("AssistantDrawer 仅在打开时声明 role=dialog，AssistantChatPane 支持 Markdown/复制/重试/placeholder，AssistantReviewPanel 支持全部批准", () => {
		const closedDrawerHtml = renderToStaticMarkup(
			<ToastProvider>
				<AssistantDrawer
					storyId="s-1"
					open={false}
					onClose={vi.fn()}
					onSummaryChange={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(closedDrawerHtml).not.toContain('role="dialog"');

		const openDrawerHtml = renderToStaticMarkup(
			<ToastProvider>
				<AssistantDrawer
					storyId="s-1"
					open={true}
					onClose={vi.fn()}
					onSummaryChange={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(openDrawerHtml).toContain('role="dialog"');
		expect(openDrawerHtml).toContain('aria-modal="true"');

		const mdHtml = renderToStaticMarkup(
			<div>
				{renderAssistantMarkdown("## 结论\n- **重点** 与 `code`\n> 引用内容")}
			</div>,
		);
		expect(mdHtml).toContain("<h4");
		expect(mdHtml).toContain("<strong>重点</strong>");
		expect(mdHtml).toContain("<code");
		expect(mdHtml).toContain("<blockquote");
		expect(mdHtml).toContain("<ul");

		const chatHtml = renderToStaticMarkup(
			<ToastProvider>
				<AssistantChatPane
					active={{
						id: "c-1",
						storyId: "s-1",
						skill: "setup_wizard",
						title: "测试会话",
						permission: "confirm",
						status: "failed",
						modelAlias: null,
						thinking: "off",
						contextBudget: 48_000,
						compactionThreshold: 0.8,
						createdAt: "2026-12-06T00:00:00Z",
						updatedAt: "2026-12-06T00:00:00Z",
						lastMessageAt: null,
					}}
					detail={null}
					messages={[
						{
							conversationId: "c-1",
							ordinal: 1,
							role: "user",
							text: "帮我检查设定",
							toolName: null,
							toolResult: null,
							usage: null,
							createdAt: "2026-12-06T00:00:00Z",
						},
						{
							conversationId: "c-1",
							ordinal: 2,
							role: "assistant",
							text: "已发现 **2 处** 冲突",
							toolName: null,
							toolResult: null,
							usage: null,
							createdAt: "2026-12-06T00:00:00Z",
						},
					]}
					run={createAssistantRunState()}
					skills={[]}
					models={[]}
					statusValue="failed"
					running={false}
					streaming={false}
					busy={false}
					input=""
					canRetry={true}
					onInputChange={vi.fn()}
					onCreateConversation={vi.fn(async () => {})}
					onUpdateConversation={vi.fn(async () => {})}
					onCancelRun={vi.fn(async () => {})}
					onCompactContext={vi.fn(async () => true)}
					onSendMessage={vi.fn(async () => {})}
					onRetryLast={vi.fn(async () => {})}
				/>
			</ToastProvider>,
		);
		expect(chatHtml).toContain("<strong>2 处</strong>");
		expect(chatHtml).toContain("复制助手消息");
		expect(chatHtml).toContain("重试上一条消息");
		expect(chatHtml).toContain("Enter 发送，Shift+Enter 换行");

		const reviewHtml = renderToStaticMarkup(
			<AssistantReviewPanel
				actions={[
					{
						id: "a-1",
						conversationId: "c-1",
						storyId: "s-1",
						kind: "settings",
						summary: "调整预算",
						payload: { maxTokens: 1024 },
						status: "pending",
						rejectionReason: null,
						createdAt: "2026-12-06T00:00:00Z",
						decidedAt: null,
					},
					{
						id: "a-2",
						conversationId: "c-1",
						storyId: "s-1",
						kind: "lore",
						summary: "新增条目",
						payload: { entries: [] },
						status: "pending",
						rejectionReason: null,
						createdAt: "2026-12-06T00:00:00Z",
						decidedAt: null,
					},
				]}
				cards={[]}
				conversations={[]}
				filter="all"
				onFilterChange={vi.fn()}
				busyId={null}
				error={null}
				onApproveAction={vi.fn()}
				onRejectAction={vi.fn()}
				onApproveCard={vi.fn()}
				onRejectCard={vi.fn()}
				onApproveAll={vi.fn()}
			/>,
		);
		expect(reviewHtml).toContain("全部批准");
	});

	it("Inspector 暴露手动刷新按钮", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<Inspector storyId="s-1" onClose={vi.fn()} />
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(html).toContain("刷新检视器数据");
		expect(html).toContain(">刷新<");
	});

	it("WorldsmithChatPane 使用统一 Enter 发送提示，WorldsmithCodexTabs 暴露深层档案与伏笔绑定", () => {
		const draft: WorldsmithDraftView = {
			title: "雾港",
			summary: "",
			protagonistKey: null,
			personaId: null,
			personaText: "",
			openingGreeting: "",
			worldAxioms: [],
			entities: [
				{
					key: "e1",
					kind: "character",
					name: "林默",
					aliases: [],
					roleInStory: "protagonist",
					summary: "侦探",
					publicProfile: "风衣",
					deepProfile: "旧案幸存者",
					secrets: [
						{
							id: "s1",
							fact: "持有旧钥匙",
							knownBy: ["林默"],
							mistakenBeliefs: {},
						},
					],
					habits: ["擦眼镜"],
				},
				{
					key: "loc1",
					kind: "location",
					name: "钟楼",
					aliases: [],
					roleInStory: "background",
					summary: "老钟楼",
					publicProfile: "",
					deepProfile: "",
					secrets: [],
					habits: [],
				},
			],
			relations: [],
			openThreads: [
				{
					key: "t1",
					title: "缺失的钥匙",
					status: "open",
					entityKeys: ["e1"],
					locationKey: "loc1",
				},
			],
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
						draft,
						messages: [],
						createdAt: "2026-12-06T00:00:00Z",
						updatedAt: "2026-12-06T00:00:00Z",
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
		expect(chatHtml).toContain("Enter 发送，Shift+Enter 换行");
		expect(chatHtml).not.toContain("Ctrl+Enter 发送");

		const codexHtml = renderToStaticMarkup(
			<>
				<WorldsmithCodexTab
					draft={draft}
					disabled={false}
					onChange={vi.fn()}
					makeKey={(p) => p}
				/>
				<WorldsmithThreadsTab
					draft={draft}
					disabled={false}
					onChange={vi.fn()}
					makeKey={(p) => p}
				/>
			</>,
		);
		expect(codexHtml).toContain("深层档案、习惯与秘密");
		expect(codexHtml).toContain("旧案幸存者");
		expect(codexHtml).toContain("持有旧钥匙");
		expect(codexHtml).toContain("相关地点（可选）");
		expect(codexHtml).toContain("关联角色/实体");
	});

	it("ChannelsAdvanced 以秒显示重试间隔与超时，BackupSection 暴露刷新状态按钮", () => {
		const view: ChannelsView = {
			warnings: [],
			reranker: null,
			channels: [
				{
					id: "main-ch",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:9/v1",
					apiKeyEnv: null,
					apiKeySet: true,
					requestsPerMinute: 30,
					maxRetries: 2,
					retryBaseDelayMs: 1_500,
					timeoutMs: 180_000,
					cacheRetention: "short",
				},
			],
			models: [],
			embeddings: [],
			roles: { writer: null, settler: null, planner: null, judge: null },
			configuredRoles: {},
		};
		const chHtml = renderToStaticMarkup(
			<ChannelsAdvanced initialView={view} />,
		);
		expect(chHtml).toContain("重试间隔（秒）");
		expect(chHtml).toContain("超时（秒）");
		expect(chHtml).toContain('value="1.5"');
		expect(chHtml).toContain('value="180"');
		expect(chHtml).not.toContain("超时毫秒");

		const backupHtml = renderToStaticMarkup(<BackupSection />);
		expect(backupHtml).toContain("刷新状态");
	});

	it("CanonCompilationView 失败态显示重新汇编，且提供筛选与快捷跳章控件（无 token 泄露）", () => {
		const html = renderToStaticMarkup(
			<>
				<CanonCompilationSection
					hasText
					extractionStatus="done"
					compilation={null}
					compilationStatus="failed"
					compiledEntitiesCount={0}
					mainEventsCount={0}
					busy={false}
					includeText={false}
					onIncludeTextChange={vi.fn()}
					onCompile={vi.fn()}
					onExportPackage={vi.fn()}
				/>
				<CanonEntityPages
					entities={[
						{
							bookId: "b1",
							name: "林雪",
							kind: "人物",
							aliases: [],
							lead: "守夜人",
							base: "",
							baseEntries: [],
							firstChapterOrdinal: 1,
							lastChapterOrdinal: 3,
						},
					]}
					pages={[]}
					worldIndex={null}
					chapterCount={5}
					previewChapter={2}
					onPreviewChapter={vi.fn()}
					compiled
				/>
				<CanonTimeline
					events={[
						{
							id: 1,
							bookId: "b1",
							chapterId: "c1",
							chapterOrdinal: 2,
							seq: 1,
							title: "雨夜入门",
							summary: "踏入山门",
							digest: "入门",
							participants: ["林雪"],
							location: "山门",
							timeText: null,
							paragraphStart: 1,
							paragraphEnd: 2,
							isInterlude: false,
							timelineOrder: 1,
							isTurningPoint: true,
							createdAt: "2026-12-06T00:00:00Z",
						},
					]}
					compiled
					onJumpToChapter={vi.fn()}
				/>
			</>,
		);
		expect(html).toContain(">重新汇编<");
		expect(html).toContain("筛选人物与世界索引");
		expect(html).toContain("仅看已出场");
		expect(html).toContain("末章（5）");
		expect(html).toContain("筛选时间线事件");
		expect(html).toContain("仅看关键转折");
		expect(html).not.toMatch(/token/i);
	});

	it("PlaySearchBar 渲染搜索框与书签计数", () => {
		const html = renderToStaticMarkup(
			<PlaySearchBar
				open
				mode="search"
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
		expect(html).toContain("搜索关键词，或输入 #12 跳到指定楼层");
	});
});
