import { readFileSync } from "node:fs";
import { type WorldCodexView, emptyVisualSlotGrid } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	isPendingPromptReadyToDispatch,
	resolvePendingPromptTargetId,
	shouldDiscardConversationLoadResult,
	shouldSkipConversationLoadEffect,
} from "../src/assistant/AssistantDrawer";
import {
	CommandPalette,
	parseAssistantPaletteQuery,
} from "../src/v4/CommandPalette";
import { MemoryWikiPanel } from "../src/v4/MemoryWikiPanel";
import { resolvePrefsTab } from "../src/v4/Prefs";
import { WORKBENCH_TABS, resolveMemoryRoute } from "../src/v4/memory-types";
import type { MemoryView } from "../src/v4/memory-types";

const readSrc = (rel: string): string =>
	readFileSync(new URL(`../src/${rel}`, import.meta.url), "utf8");

describe("Wave D1：三层信息架构收敛 + Ctrl+K 自然语言动作栏 + 解释这一楼", () => {
	it("1. 世界与记忆工作台收敛为 5 个正交视图并完整兼容旧版 tab/sub URL 参数", () => {
		expect(WORKBENCH_TABS.map((t) => [t.id, t.label])).toEqual([
			["wiki", "人物与实体"],
			["state", "局面与台账"],
			["graph", "关系与秘密"],
			["line", "时间线与原著"],
			["rule", "偏好守则"],
		]);

		expect(resolveMemoryRoute(null, null)).toEqual({
			tab: "wiki",
			wikiSub: "entities",
			stateSub: "table",
			graphSub: "overview",
			lineSub: "timeline",
			explicitCanon: false,
		});
		expect(resolveMemoryRoute("state", "evidence")).toMatchObject({
			tab: "state",
			stateSub: "evidence",
		});
		expect(resolveMemoryRoute("secret", null)).toMatchObject({
			tab: "graph",
			graphSub: "overview",
		});
		expect(resolveMemoryRoute("relations", null)).toMatchObject({
			tab: "graph",
			graphSub: "history",
		});
		expect(resolveMemoryRoute("knowledge", null)).toMatchObject({
			tab: "graph",
			graphSub: "knowledge",
		});
		expect(resolveMemoryRoute("graph", "history")).toMatchObject({
			tab: "graph",
			graphSub: "history",
		});
		expect(resolveMemoryRoute("canon", null)).toMatchObject({
			tab: "line",
			lineSub: "canon",
			explicitCanon: true,
		});
		expect(resolveMemoryRoute("timeline", null)).toMatchObject({
			tab: "line",
			lineSub: "timeline",
			explicitCanon: false,
		});
		expect(resolveMemoryRoute("rules", null)).toMatchObject({
			tab: "rule",
		});
	});

	it("2. 人物与实体页同时呈现「静态设定（不随剧情覆写）」与「当前演进（自动记录+玩家锁）」", () => {
		const view: MemoryView = {
			notebook: [
				{
					entityId: "ent-shen",
					name: "沈砚",
					base: "寡言冷静的守钟人",
					now: "正在走廊排查铜钥匙去向",
					past: [],
					locked: [],
					versionId: 1,
				},
			],
			pages: [
				{
					id: "ent-shen",
					kind: "character",
					name: "沈砚",
					aliases: ["阿砚"],
					uptoFloor: 12,
					lead: "驻守雾港钟楼的守夜人",
					leadLocked: false,
					sections: [
						{
							title: "事实",
							statements: [
								{
									id: "st-1",
									text: "当前位于走廊",
									floorNo: 12,
									source: "player",
									locked: true,
									old: false,
									validUntilFloor: null,
									quote: null,
								},
							],
						},
					],
				},
			],
			situation: { text: "第 12 楼钟楼走廊搜证中" },
			state: [],
			secrets: [],
			timeline: [],
			prefs: [],
			rejections: [],
		};

		const codex: WorldCodexView = {
			storyId: "s-d1",
			codexRevision: 3,
			worldCodexEnabled: true,
			hasNativeProfiles: true,
			axioms: [],
			profiles: [
				{
					entityId: "ent-shen",
					storyId: "s-d1",
					name: "沈砚",
					kind: "character",
					roleInStory: "main",
					aliases: ["阿砚"],
					summary: "旧港钟楼最后一位守钟人",
					publicProfile: "深青长风衣，左腕戴铜表，克制敏锐",
					deepProfile: "十年前雾港大火幸存者，暗中追查钟楼停摆真相",
					habits: ["习惯把黄铜怀表扣在左袖口"],
					secrets: [],
					isFallback: false,
					updatedAt: "2026-12-09T00:00:00Z",
				},
			],
			relations: [],
			threads: [],
			pendingLoreMigrationCount: 0,
		};

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryWikiPanel
					storyId="s-d1"
					data={view}
					page={view.pages[0] ?? null}
					pageId="ent-shen"
					pageParam="ent-shen"
					codex={codex}
					visualProfiles={[
						{
							storyId: "s-d1",
							character: "沈砚",
							profile: {
								character: "沈砚",
								base: ["深青长风衣", "黄铜怀表"],
								defaultOutfit: "深青长风衣与铜表",
								outfitPath: null,
								negative: [],
								seed: 42,
								backends: {},
								locked: true,
								slots: emptyVisualSlotGrid(),
							},
							source: "player",
							createdAt: "2026-12-09T00:00:00Z",
							updatedAt: "2026-12-09T00:00:00Z",
						},
					]}
					onSelectPage={vi.fn()}
					onReload={vi.fn()}
					onWrite={async () => true}
					problem={() => null}
				/>
			</MemoryRouter>,
		);

		expect(html).toContain('data-testid="wiki-static-section"');
		expect(html).toContain("静态设定（不随剧情覆写）");
		expect(html).toContain("十年前雾港大火幸存者");
		expect(html).toContain("视觉 DNA");
		expect(html).toContain("深青长风衣与铜表");
		expect(html).toContain('data-testid="wiki-dynamic-section"');
		expect(html).toContain("当前演进（自动记录+玩家锁）");
		expect(html).toContain("正在走廊排查铜钥匙去向");
	});

	it("3. Memory、Direction、Prefs、Lore、ShellNav 与 App 保持三层收口与向后兼容路由", () => {
		const memorySrc = readSrc("v4/Memory.tsx");
		expect(memorySrc).toContain("EvidencePanel");
		expect(memorySrc).toContain("KnowledgePanel");
		expect(memorySrc).toContain("RelationPanel");
		expect(memorySrc).toContain("MemoryRelationGraph");
		expect(memorySrc).toContain("MemoryCanonBoard");
		expect(memorySrc).not.toContain("MemoryBranchCompareCard");

		const directionSrc = readSrc("v4/Direction.tsx");
		expect(directionSrc).toContain("api.getCodex(storyId)");
		expect(directionSrc).toContain("mergeUnifiedOpenThreads");
		expect(directionSrc).toContain('data-testid="direction-open-threads"');
		expect(directionSrc).toContain("开放伏笔 · 因果线");
		expect(directionSrc).toContain("memory?tab=state");

		expect(resolvePrefsTab("create")).toBe("write");
		expect(resolvePrefsTab("compat")).toBe("feat");
		expect(resolvePrefsTab("adv")).toBe("adv");
		expect(resolvePrefsTab(null)).toBe("write");

		const prefsSrc = readSrc("v4/Prefs.tsx");
		expect(prefsSrc).toContain('data-testid="prefs-zone-create"');
		expect(prefsSrc).toContain('data-testid="prefs-zone-compat"');
		expect(prefsSrc).toContain('data-testid="prefs-compat-folded"');

		const loreSrc = readSrc("v4/Lore.tsx");
		expect(loreSrc).toContain("isPureNativeProfile");
		expect(loreSrc).toContain('data-testid="lore-compat-zone-hint"');
		expect(loreSrc).toContain("兼容与扩展");

		const appSrc = readSrc("App.tsx");
		for (const alias of ["direction", "world", "codex", "settings", "config"]) {
			expect(appSrc).toContain(`/stories/:storyId/${alias}`);
		}
	});

	it("4. Ctrl+K 自然语言动作栏解析与渲染：输入指令直达助手，输入「解释这一楼」直达本轮明细", () => {
		expect(parseAssistantPaletteQuery("")).toBeNull();
		expect(parseAssistantPaletteQuery("  ")).toBeNull();
		expect(parseAssistantPaletteQuery("ab")).toBeNull();
		expect(parseAssistantPaletteQuery(">")).toBeNull();
		expect(parseAssistantPaletteQuery("> 把沈砚的位置改回走廊并锁定")).toEqual({
			prompt: "把沈砚的位置改回走廊并锁定",
			explicit: true,
		});
		expect(parseAssistantPaletteQuery("？为什么第 12 楼忘了铜钥匙")).toEqual({
			prompt: "为什么第 12 楼忘了铜钥匙",
			explicit: true,
		});
		expect(
			parseAssistantPaletteQuery("为什么第 12 楼 AI 忘了铜钥匙？"),
		).toEqual({
			prompt: "为什么第 12 楼 AI 忘了铜钥匙？",
			explicit: false,
		});

		const nlHtml = renderToStaticMarkup(
			<MemoryRouter>
				<CommandPalette
					activeStoryId="s-d1"
					storyId="s-d1"
					base="/stories/s-d1"
					onClose={vi.fn()}
					onOpenAssistant={vi.fn()}
					onRunAssistantPrompt={vi.fn()}
					onOpenInspector={vi.fn()}
					onExplainFloor={vi.fn()}
					onOpenShortcuts={vi.fn()}
					initialQuery="> 把沈砚的位置改回走廊并锁定"
				/>
			</MemoryRouter>,
		);
		expect(nlHtml).toContain('data-testid="palette-assistant-action"');
		expect(nlHtml).toContain('data-pal-idx="0"');
		expect(nlHtml).toContain("交给助手执行：把沈砚的位置改回走廊并锁定");

		const explainHtml = renderToStaticMarkup(
			<MemoryRouter>
				<CommandPalette
					activeStoryId="s-d1"
					storyId="s-d1"
					base="/stories/s-d1"
					onClose={vi.fn()}
					onOpenAssistant={vi.fn()}
					onRunAssistantPrompt={vi.fn()}
					onOpenInspector={vi.fn()}
					onExplainFloor={vi.fn()}
					onOpenShortcuts={vi.fn()}
					initialQuery="解释这一楼"
				/>
			</MemoryRouter>,
		);
		expect(explainHtml).toContain('data-testid="palette-explain-floor"');
		expect(explainHtml).toContain("解释这一楼 · 本轮 Prompt 与缓存明细");
	});

	it("5. Shell、AssistantDrawer、PlayHeader 与 Inspector 正确打通自动开抽屉发送与「解释这一楼」聚焦", () => {
		const shellSrc = readSrc("v4/Shell.tsx");
		expect(shellSrc).toContain("dramaticer:explain-floor");
		expect(shellSrc).toContain("pendingPrompt={pendingAssistantPrompt}");
		expect(shellSrc).toContain("focusSection={inspectorFocus}");
		expect(shellSrc).toContain("onRunAssistantPrompt={runAssistantPrompt}");
		expect(shellSrc).toContain("onExplainFloor={explainFloor}");

		const drawerSrc = readSrc("assistant/AssistantDrawer.tsx");
		expect(drawerSrc).toContain("pendingPrompt");
		expect(drawerSrc).toContain("assistantApi.createConversation");
		expect(drawerSrc).toContain("sendMessageRef.current(text, targetId)");

		const playHeaderSrc = readSrc("v4/PlayHeader.tsx");
		expect(playHeaderSrc).toContain('data-testid="play-menu-explain-floor"');
		expect(playHeaderSrc).toContain("dramaticer:explain-floor");

		const inspectorSrc = readSrc("v4/Inspector.tsx");
		expect(inspectorSrc).toContain('data-testid="inspector-context-section"');
		expect(inspectorSrc).toContain('data-testid="inspector-explain-banner"');
		expect(inspectorSrc).toContain("查看完整 Prompt");
	});

	it("6. Ctrl+K closed-drawer pendingPrompt 竞态修复：0 个与 >=2 个会话均正确等待/防覆盖", () => {
		const conv1 = {
			id: "c1",
			storyId: "s-d1",
			skill: "troubleshoot",
			title: "会话一",
			permission: "confirm" as const,
			status: "idle" as const,
			modelAlias: null,
			thinking: "off" as const,
			contextBudget: 48000,
			compactionThreshold: 0.8,
			createdAt: "2026-12-09T00:00:00Z",
			updatedAt: "2026-12-09T00:00:00Z",
			lastMessageAt: null,
		};
		const conv2 = { ...conv1, id: "c2", title: "会话二" };

		// 场景 A：0 个现有会话（list.activeId === null）-> 加载列表完成后即可创建新会话，
		// 且新建会话触发 useEffect([list.activeId]) 时因 inFlightPromptConvIdRef 命中而跳过清理
		expect(
			isPendingPromptReadyToDispatch({
				open: true,
				isHydrated: true,
				conversationsLoaded: false,
				listActiveId: null,
				activeConversationId: null,
				detailError: null,
			}),
		).toBe(false);
		expect(
			isPendingPromptReadyToDispatch({
				open: true,
				isHydrated: true,
				conversationsLoaded: true,
				listActiveId: null,
				activeConversationId: null,
				detailError: null,
			}),
		).toBe(true);
		expect(
			resolvePendingPromptTargetId({
				activeConversationId: null,
				listActiveId: null,
				conversations: [],
			}),
		).toBeNull();
		expect(
			shouldSkipConversationLoadEffect({
				conversationId: "c-new",
				inFlightPromptConvId: "c-new",
			}),
		).toBe(true);

		// 场景 B：>= 2 个现有会话且本地记录选中 c2 -> 必须等待 c2 的 detail 加载完成（或报错），
		// 不会在 active === null 时抢先落回 list.conversations[0] (c1)；且即使 load 与 send 交叉也丢弃陈旧响应
		expect(
			isPendingPromptReadyToDispatch({
				open: true,
				isHydrated: true,
				conversationsLoaded: true,
				listActiveId: "c2",
				activeConversationId: null,
				detailError: null,
			}),
		).toBe(false);
		expect(
			isPendingPromptReadyToDispatch({
				open: true,
				isHydrated: true,
				conversationsLoaded: true,
				listActiveId: "c2",
				activeConversationId: "c2",
				detailError: null,
			}),
		).toBe(true);
		expect(
			resolvePendingPromptTargetId({
				activeConversationId: null,
				listActiveId: "c2",
				conversations: [conv1, conv2],
			}),
		).toBe("c2");
		// 若本地记录指向已删除会话导致 detailError !== null，则自动回退到第一条现存会话
		expect(
			isPendingPromptReadyToDispatch({
				open: true,
				isHydrated: true,
				conversationsLoaded: true,
				listActiveId: "c-deleted",
				activeConversationId: null,
				detailError: new Error("404"),
			}),
		).toBe(true);
		expect(
			resolvePendingPromptTargetId({
				activeConversationId: null,
				listActiveId: "c-deleted",
				conversations: [conv1, conv2],
			}),
		).toBe("c1");

		// in-flight getConversation/listEvents 返回时若已开始 sendMessage，必须丢弃旧结果，避免抹掉乐观消息与流状态
		expect(
			shouldDiscardConversationLoadResult({
				cancelled: false,
				conversationId: "c2",
				sendGenAtStart: 1,
				currentSendGen: 2,
				activeSendConvId: null,
				inFlightPromptConvId: null,
			}),
		).toBe(true);
		expect(
			shouldDiscardConversationLoadResult({
				cancelled: false,
				conversationId: "c2",
				sendGenAtStart: 1,
				currentSendGen: 1,
				activeSendConvId: "c2",
				inFlightPromptConvId: null,
			}),
		).toBe(true);

		const drawerSrc = readSrc("assistant/AssistantDrawer.tsx");
		expect(drawerSrc).toContain("isPendingPromptReadyToDispatch");
		expect(drawerSrc).toContain("resolvePendingPromptTargetId");
		expect(drawerSrc).toContain("shouldSkipConversationLoadEffect");
		expect(drawerSrc).toContain("shouldDiscardConversationLoadResult");
	});
});
