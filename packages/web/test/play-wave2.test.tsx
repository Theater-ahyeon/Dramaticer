import type { LedgerChangeCard } from "@dramaticer/core";
import type { AssistantActionView, ChannelsView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AssistantReviewPanel,
	ReviewDiffView,
} from "../src/assistant/AssistantReviewPanel";
import { CandidateDiffView } from "../src/components/chat/FloorSwipeControl";
import {
	DEFAULT_QUICK_COMMANDS,
	ESCAPE_ABORT_OVERLAY_SELECTOR,
	QUICK_COMMANDS_KEY,
	loadQuickCommands,
	saveQuickCommands,
	shouldAbortOnEscape,
} from "../src/v4/PlayComposer";
import {
	FLOOR_WINDOW_DEFAULT,
	FLOOR_WINDOW_STEP,
	FLOOR_WINDOW_THRESHOLD,
	MemoAssistantFloorRow,
	MemoUserFloorRow,
	computeVisibleFloorWindow,
} from "../src/v4/PlayFloorList";
import { buildWriterRoleUpdate } from "../src/v4/PlayHeader";
import { ReadingPrefsPopover } from "../src/v4/ReadingPrefsPopover";
import {
	SelectionRewritePopover,
	applyRawRangeEdit,
} from "../src/v4/SelectionRewritePopover";
import {
	ACCENT_PRESETS,
	type AccentPreset,
	cancelAccentPreview,
	commitAccent,
	previewAccent,
	reducedMotion,
	setDisplayTheme,
	setLowPower,
	setTheme,
	storedAccent,
	storedDisplayTheme,
	storedLowPower,
	storedOled,
} from "../src/v4/stage";

function installMockBrowserEnv() {
	const store = new Map<string, string>();
	const dataset: Record<string, string | undefined> = {};
	const localStorageMock = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, String(value));
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
		clear: () => store.clear(),
	};
	const events: string[] = [];
	vi.stubGlobal("localStorage", localStorageMock);
	vi.stubGlobal("document", {
		documentElement: {
			dataset,
			classList: { add: () => {}, remove: () => {} },
		},
	});
	vi.stubGlobal("window", {
		dispatchEvent: (event: Event) => {
			events.push(event.type);
			return true;
		},
		addEventListener: () => {},
		removeEventListener: () => {},
		matchMedia: () => ({ matches: false }),
	});
	return { store, dataset, events };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("Wave 2 Top 1：选段 0-LLM 即时微编辑与原文视图", () => {
	it("applyRawRangeEdit 基于精确偏移拼接新原文且不改原串，拦截跨标签与删空整楼", () => {
		const raw = "夜雾漫过石堤。林雪递来铜钥匙。";
		const start = raw.indexOf("铜钥匙");
		const end = start + "铜钥匙".length;

		const edited = applyRawRangeEdit(raw, { start, end }, "银钥匙");
		expect(edited).toEqual({ nextRaw: "夜雾漫过石堤。林雪递来银钥匙。" });
		expect(raw).toBe("夜雾漫过石堤。林雪递来铜钥匙。");

		const deleted = applyRawRangeEdit(raw, { start, end }, "");
		expect(deleted).toEqual({ nextRaw: "夜雾漫过石堤。林雪递来。" });

		const emptyAll = applyRawRangeEdit(raw, { start: 0, end: raw.length }, "");
		expect("error" in emptyAll && emptyAll.error).toContain("删空");

		const tagged = "前缀<旁白>旧灯摇曳</旁白>后缀";
		const cross = applyRawRangeEdit(
			tagged,
			{ start: 0, end: tagged.indexOf("旧灯") + 2 },
			"替换",
		);
		expect("error" in cross).toBe(true);
	});

	it("SelectionRewritePopover 默显 4+1 胶囊并在更多菜单露出就地修改、删除选中与查看原文按钮", () => {
		const collapsedHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={{
					nodeId: "n-1",
					quote: "铜钥匙",
					range: { start: 10, end: 13 },
					top: 120,
					left: 80,
				}}
				disabled={false}
				onChoose={vi.fn()}
				onDirectEdit={vi.fn()}
				onDirectDelete={vi.fn()}
				onViewRaw={vi.fn()}
				onDismiss={vi.fn()}
			/>,
		);
		expect(collapsedHtml).toContain("改写");
		expect(collapsedHtml).toContain("截断续写");
		expect(collapsedHtml).toContain("复制");
		expect(collapsedHtml).toContain('data-testid="sel-rewrite-more-btn"');
		expect(collapsedHtml).not.toContain('class="sel-rewrite-more-menu"');

		const expandedHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={{
					nodeId: "n-1",
					quote: "铜钥匙",
					range: { start: 10, end: 13 },
					top: 120,
					left: 80,
				}}
				disabled={false}
				initialMoreOpen={true}
				onChoose={vi.fn()}
				onDirectEdit={vi.fn()}
				onDirectDelete={vi.fn()}
				onViewRaw={vi.fn()}
				onDismiss={vi.fn()}
			/>,
		);
		expect(expandedHtml).toContain("就地修改");
		expect(expandedHtml).toContain("删除选中");
		expect(expandedHtml).toContain("查看原文");
	});
});

describe("Wave 2 Top 2 & R9：候选逐字差异与助手审阅 Diff", () => {
	it("CandidateDiffView 高亮中英文逐字改动、折叠未改段并自动跳过元标签", () => {
		const baseRaw = [
			"<thinking>内部思考 A</thinking>",
			"第一段：石阶潮湿。",
			"第二段：门厅无风。",
			"第三段：灯芯平稳。",
			"第四段：木门紧闭。",
			"第五段：林雪收起铜钥匙。",
		].join("\n");
		const targetRaw = [
			"<thinking>内部思考 B</thinking>",
			"第一段：石阶潮湿。",
			"第二段：门厅无风。",
			"第三段：灯芯平稳。",
			"第四段：木门紧闭。",
			"第五段：林雪递出银钥匙。",
		].join("\n");

		const collapsedHtml = renderToStaticMarkup(
			<CandidateDiffView
				baseRaw={baseRaw}
				targetRaw={targetRaw}
				collapseUnchanged={true}
				onToggleCollapse={vi.fn()}
			/>,
		);
		expect(collapsedHtml).toContain("diff-del");
		expect(collapsedHtml).toContain("diff-ins");
		expect(collapsedHtml).toContain("已折叠 3 段未改内容 · 展开");
		expect(collapsedHtml).not.toContain("内部思考 A");

		const onlyTagHtml = renderToStaticMarkup(
			<CandidateDiffView
				baseRaw="<thinking>甲</thinking>\n正文相同。"
				targetRaw="<thinking>乙</thinking>\n正文相同。"
				collapseUnchanged={false}
			/>,
		);
		expect(onlyTagHtml).toContain("仅原始标签有差异");
	});

	it("AssistantReviewPanel 为台账变更与长字段动作渲染行级/词级 Diff 高亮", () => {
		const card: LedgerChangeCard = {
			id: "c-1",
			storyId: "s-1",
			source: "assistant",
			assistantConversationId: "conv-1",
			sourceNodeId: "n-1",
			text: "更新地点与备注",
			diffs: [
				{ path: ["character", "凛", "location"], op: "set", value: "屋顶" },
				{ path: ["clue", "旧钥匙"], op: "delete" },
			],
			before: [
				{
					path: ["character", "凛", "location"],
					existed: true,
					value: "走廊",
				},
				{ path: ["clue", "旧钥匙"], existed: true, value: "门厅暗格" },
			],
			status: "pending",
			rejectionReason: null,
			createdAt: "2026-12-06T00:00:00.000Z",
			decidedAt: null,
		};
		const loreAction: AssistantActionView = {
			id: "a-1",
			conversationId: "conv-1",
			storyId: "s-1",
			kind: "lore",
			summary: "润色山门设定",
			payload: {
				entries: [
					{
						name: "山门",
						beforeContent: "山门常年关闭。\n无人看守。",
						content: "山门入夜关闭。\n由林雪轮值看守。",
					},
				],
			},
			status: "pending",
			rejectionReason: null,
			createdAt: "2026-12-06T00:00:00.000Z",
			decidedAt: null,
		};
		const html = renderToStaticMarkup(
			<AssistantReviewPanel
				actions={[loreAction]}
				cards={[card]}
				conversations={[]}
				filter="all"
				onFilterChange={vi.fn()}
				busyId={null}
				error={null}
				onApproveAction={vi.fn()}
				onRejectAction={vi.fn()}
				onApproveCard={vi.fn()}
				onRejectCard={vi.fn()}
			/>,
		);
		expect(html).toContain('<del class="diff-del">走廊</del>');
		expect(html).toContain('<ins class="diff-ins">屋顶</ins>');
		expect(html).toContain('<del class="diff-del">门厅暗格</del>');
		expect(html).toContain('<del class="diff-del">常年</del>');
		expect(html).toContain('<ins class="diff-ins">入夜</ins>');

		const multiLineDiff = renderToStaticMarkup(
			<ReviewDiffView
				before={"一\n二\n三\n四\n五\n旧"}
				after={"一\n二\n三\n四\n五\n新"}
				beforeExisted={true}
				op="set"
			/>,
		);
		expect(multiLineDiff).toContain("已折叠 4 行未改内容");
	});
});

describe("Wave 2 R2：长对话窗口化与 React.memo 隔离", () => {
	it("超过 35 楼默认仅挂载末尾 30 楼，支持分步展开且组件经 React.memo 包装", () => {
		const list35 = Array.from({ length: FLOOR_WINDOW_THRESHOLD }, (_, i) => i);
		expect(computeVisibleFloorWindow(list35, FLOOR_WINDOW_DEFAULT)).toEqual({
			hiddenCount: 0,
			visibleNodes: list35,
		});

		const list50 = Array.from({ length: 50 }, (_, i) => i);
		const initial = computeVisibleFloorWindow(list50, FLOOR_WINDOW_DEFAULT);
		expect(initial.hiddenCount).toBe(20);
		expect(initial.visibleNodes).toHaveLength(30);
		expect(initial.visibleNodes[0]).toBe(20);

		const expanded = computeVisibleFloorWindow(
			list50,
			FLOOR_WINDOW_DEFAULT + FLOOR_WINDOW_STEP,
		);
		expect(expanded.hiddenCount).toBe(0);
		expect(expanded.visibleNodes).toHaveLength(50);

		expect(
			(MemoAssistantFloorRow as unknown as { $$typeof?: symbol }).$$typeof,
		).toBe(Symbol.for("react.memo"));
		expect(
			(MemoUserFloorRow as unknown as { $$typeof?: symbol }).$$typeof,
		).toBe(Symbol.for("react.memo"));
	});
});

describe("Wave 2 R1 & R4：IME 守卫、自定义快捷指令持久化与顶栏模型热切", () => {
	it("shouldAbortOnEscape 在中文输入法组合态或模型快切浮层打开时不误中断生成", () => {
		expect(
			shouldAbortOnEscape({
				key: "Escape",
				defaultPrevented: false,
				isComposing: true,
				pushMenu: false,
				moreOpen: false,
				activeElement: null,
				querySelector: () => null,
			}),
		).toBe(false);
		expect(ESCAPE_ABORT_OVERLAY_SELECTOR).toContain(".model-quick-pop");
	});

	it("快捷指令默认列表、写入/读取持久化、空数组保留与坏 JSON 回退", () => {
		const { store } = installMockBrowserEnv();
		expect(loadQuickCommands()).toEqual(DEFAULT_QUICK_COMMANDS);

		const custom = [
			{
				id: "qc-1",
				label: "特写镜头",
				text: "拉近镜头描写人物微表情。",
				mode: "ooc" as const,
				autoSend: true,
			},
		];
		saveQuickCommands(custom);
		expect(loadQuickCommands()).toEqual(custom);

		saveQuickCommands([]);
		expect(loadQuickCommands()).toEqual([]);

		store.set(QUICK_COMMANDS_KEY, "{broken-json");
		expect(loadQuickCommands()).toEqual(DEFAULT_QUICK_COMMANDS);
	});

	it("buildWriterRoleUpdate 仅替换 writer 岗位，完整保留渠道（含 apiKeyEnv:null）与其他岗位", () => {
		const view: ChannelsView = {
			warnings: [],
			reranker: null,
			channels: [
				{
					id: "vertex",
					api: "google-vertex",
					baseUrl: "http://127.0.0.1:9/v1",
					apiKeyEnv: null,
					apiKeySet: true,
					requestsPerMinute: 30,
					maxRetries: 2,
					retryBaseDelayMs: 1000,
					timeoutMs: 180000,
					cacheRetention: "short",
				},
			],
			models: [
				{
					alias: "main",
					id: "gemini-pro",
					contextWindow: 128000,
					maxTokens: 8192,
					reasoning: true,
					enabled: true,
					channels: ["vertex"],
					probe: null,
					fallback: null,
				},
				{
					alias: "alt",
					id: "gemini-flash",
					contextWindow: 128000,
					maxTokens: 8192,
					reasoning: false,
					enabled: true,
					channels: ["vertex"],
					probe: null,
					fallback: null,
				},
				{
					alias: "off",
					id: "disabled-model",
					contextWindow: 8000,
					maxTokens: 1024,
					reasoning: false,
					enabled: false,
					channels: ["vertex"],
					probe: null,
					fallback: null,
				},
			],
			embeddings: [],
			roles: {
				writer: "main",
				settler: "alt",
				planner: "alt",
				judge: "alt",
			},
			configuredRoles: { writer: "main", settler: "alt" },
		};

		const req = buildWriterRoleUpdate(view, "alt");
		expect(req).not.toBeNull();
		expect(req?.roles).toEqual({ writer: "alt", settler: "alt" });
		expect(req?.channels.vertex?.apiKeyEnv).toBe("");
		expect(buildWriterRoleUpdate(view, "off")).toBeNull();
		expect(buildWriterRoleUpdate(view, "missing")).toBeNull();
	});
});

describe("Wave 2 R11：OLED 纯黑主题、省电定格动效与白名单强调色即时试穿", () => {
	it("OLED 写入 data-theme=dark 与 data-oled=1，切回普通主题自动清除 OLED", () => {
		const { dataset } = installMockBrowserEnv();
		setDisplayTheme("oled");
		expect(storedOled()).toBe(true);
		expect(storedDisplayTheme()).toBe("oled");
		expect(dataset.theme).toBe("dark");
		expect(dataset.oled).toBe("1");

		setTheme("light");
		expect(storedOled()).toBe(false);
		expect(storedDisplayTheme()).toBe("light");
		expect(dataset.theme).toBe("light");
		expect(dataset.oled).toBeUndefined();
	});

	it("省电定格动效持久化并联动 reducedMotion()，白名单强调色支持不落盘试穿与无损还原", () => {
		const { dataset } = installMockBrowserEnv();
		expect(reducedMotion()).toBe(false);
		setLowPower(true);
		expect(storedLowPower()).toBe(true);
		expect(dataset.lowPower).toBe("1");
		expect(reducedMotion()).toBe(true);
		setLowPower(false);
		expect(dataset.lowPower).toBeUndefined();

		expect(storedAccent()).toBe("cinnabar");
		previewAccent("indigo");
		expect(dataset.accent).toBe("indigo");
		// 试穿不落盘
		expect(storedAccent()).toBe("cinnabar");
		// 退出试穿无损还原
		expect(cancelAccentPreview()).toBe("cinnabar");
		expect(dataset.accent).toBeUndefined();

		// 确认应用才持久化
		commitAccent("jade");
		expect(storedAccent()).toBe("jade");
		expect(dataset.accent).toBe("jade");

		// 非白名单输入一律拒绝回退默认
		expect(previewAccent("url(evil)" as AccentPreset)).toBe("cinnabar");
		expect(dataset.accent).toBeUndefined();
	});

	it("ReadingPrefsPopover 渲染 OLED 纯黑、5 组白名单强调色与省电定格动效开关", () => {
		installMockBrowserEnv();
		const html = renderToStaticMarkup(
			<ReadingPrefsPopover open={true} onClose={vi.fn()} />,
		);
		expect(html).toContain("OLED 纯黑");
		expect(html).toContain("省电定格动效");
		for (const preset of ACCENT_PRESETS) {
			expect(html).toContain(preset.label);
		}
		expect(html).toContain("正文字体");
		expect(html).toContain("正文字号");
		expect(html).toContain("正文行距");
		expect(html).toContain("正文栏宽");
	});
});
