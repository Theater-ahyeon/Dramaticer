import { readFileSync } from "node:fs";
import type {
	StageModeStateView,
	StoryRegexTestResponse,
	WorldCodexView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import { CodexConsole } from "../src/v4/CodexConsole";
import { GlobalSettings } from "../src/v4/GlobalSettings";
import { shouldShowLoreSandboxTab } from "../src/v4/Lore";
import { TURN_MODE_GUIDE, composerPlaceholder } from "../src/v4/PlayComposer";
import { ReadingPrefsPopover } from "../src/v4/ReadingPrefsPopover";
import { RegexTestPanel } from "../src/v4/RegexTestPanel";
import { StageModeView } from "../src/v4/StageModeView";
import { isDialogueLine } from "../src/v4/prose";

const SAMPLE_REGEX_RESULT: StoryRegexTestResponse = {
	storyId: "s1",
	scope: "display",
	regexEnabled: true,
	inputText: "[状态:警觉] 门厅静默。",
	finalText: "【警觉】 门厅静默。",
	totalRules: 3,
	executedRules: 2,
	matchedRules: 1,
	errorRules: 1,
	totalDurationMs: 0.42,
	steps: [
		{
			id: "r1",
			name: "高亮状态",
			pattern: "/\\[状态:([^\\]]+)\\]/g",
			source: "card",
			applicable: true,
			skipReason: null,
			matched: true,
			changed: true,
			durationMs: 0.25,
			error: null,
			outputPreview: "【警觉】 门厅静默。",
		},
		{
			id: "r2",
			name: "坏规则",
			pattern: "/[unclosed/g",
			source: "preset",
			applicable: true,
			skipReason: null,
			matched: false,
			changed: false,
			durationMs: 0,
			error: "正则编译失败：Invalid regular expression",
			outputPreview: "【警觉】 门厅静默。",
		},
		{
			id: "r3",
			name: "发送清洗",
			pattern: "/<meta>/g",
			source: "card",
			applicable: false,
			skipReason: "仅用于发送上下文",
			matched: false,
			changed: false,
			durationMs: 0,
			error: null,
			outputPreview: "【警觉】 门厅静默。",
		},
	],
};

const SAMPLE_STAGE: StageModeStateView = {
	enabled: true,
	storyId: "s1",
	nodeId: "n1",
	sceneKey: "hall",
	location: "旧宅门厅",
	weather: "细雨",
	atmosphere: "静谧",
	moodTag: null,
	sceneSummary: "门厅里点着一盏煤油灯。",
	sceneReviewNodeId: null,
	activeBackground: {
		id: "bg1",
		storyId: "s1",
		sceneKey: "hall",
		location: "旧宅门厅",
		moodTag: "",
		promptSummary: "",
		mediaPath: null,
		mediaUrl: "/api/stories/s1/media/bg1",
		sourceNodeId: "n1",
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	},
	availableBackgrounds: [],
	characters: [
		{
			name: "林雪",
			entityId: "ent-linxue",
			portraitUrl: null,
			outfit: "黑色大衣",
			mood: "平静",
			posture: null,
			status: null,
			injuries: null,
			surfaceAttitude: null,
			lockedFields: [],
		},
	],
	pendingBackgroundJob: false,
};

describe("Wave 8B 正则测试、阅读质感、写法引导与二级工作区", () => {
	it("RegexTestPanel 默认折叠，展开后渲染作用范围、逐条命中/报错/耗时与结果对比，ApiClient 调用正确端点", async () => {
		const collapsed = renderToStaticMarkup(<RegexTestPanel storyId="s1" />);
		expect(collapsed).toContain("正则测试");
		expect(collapsed).not.toContain("运行测试");

		const expanded = renderToStaticMarkup(
			<RegexTestPanel
				storyId="s1"
				initialOpen={true}
				initialResult={SAMPLE_REGEX_RESULT}
			/>,
		);
		expect(expanded).toContain("作用范围");
		expect(expanded).toContain("显示");
		expect(expanded).toContain("发送");
		expect(expanded).toContain("思考");
		expect(expanded).toContain("高亮状态");
		expect(expanded).toContain("命中并替换");
		expect(expanded).toContain("0.25 ms");
		expect(expanded).toContain("坏规则");
		expect(expanded).toContain("报错");
		expect(expanded).toContain("仅用于发送上下文");
		expect(expanded).toContain("【警觉】 门厅静默。");

		const calls: { url: string; method?: string; body?: string }[] = [];
		const client = new ApiClient({
			fetch: async (input, init) => {
				calls.push({
					url: String(input),
					method: init?.method,
					body: typeof init?.body === "string" ? init.body : undefined,
				});
				return new Response(JSON.stringify(SAMPLE_REGEX_RESULT), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});
		const res = await client.testStoryRegex("s1", {
			scope: "display",
			text: "[状态:警觉] 门厅静默。",
		});
		expect(res.matchedRules).toBe(1);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.method).toBe("POST");
		expect(calls[0]?.url).toContain("/api/stories/s1/regex/test");
	});

	it("ReadingPrefsPopover 暴露首行缩进（顶格/缩进两字），对白识别支持加粗引号且 CSS 含菱标分隔与对话顶格豁免", () => {
		const html = renderToStaticMarkup(
			<ReadingPrefsPopover open={true} onClose={vi.fn()} />,
		);
		expect(html).toContain("首行缩进");
		expect(html).toContain("顶格");
		expect(html).toContain("缩进两字");

		expect(isDialogueLine("**「别动！」**")).toBe(true);
		expect(isDialogueLine("*“雨停了吗？”*")).toBe(true);
		expect(isDialogueLine("风从走廊尽头吹来。")).toBe(false);

		const css = readFileSync(
			new URL("../src/v4/v4.css", import.meta.url),
			"utf8",
		);
		expect(css).toContain('data-read-indent="indent"');
		expect(css).toMatch(/\.prose\s+p:not\(\.dlg\)/);
		expect(css).toContain(".prose-hr::after");
		expect(css).toContain("rotate(45deg)");
	});

	it("PlayComposer 写法引导覆盖规划/深度，深度生成中 placeholder 切换为追加指引提示", () => {
		expect(TURN_MODE_GUIDE.plan).toContain("固定阶段");
		expect(TURN_MODE_GUIDE.deep).toContain("草稿");
		expect(TURN_MODE_GUIDE.fast).toBeUndefined();

		expect(
			composerPlaceholder({
				busy: true,
				streamingMode: "deep",
				hasRunId: false,
				sendKind: "ic",
			}),
		).toBe("生成中可输入补充要求，发送即追加指引…");
		expect(
			composerPlaceholder({
				busy: true,
				streamingMode: "fast",
				hasRunId: true,
				sendKind: "ic",
			}),
		).toBe("生成中可输入补充要求，发送即追加指引…");
		expect(
			composerPlaceholder({
				busy: false,
				streamingMode: null,
				hasRunId: false,
				sendKind: "ic",
			}),
		).toContain("输入行动或对话");
	});

	it("StageModeView 支持移动端紧凑折叠横条与角色卡直跳记忆页", () => {
		const compactHtml = renderToStaticMarkup(
			<MemoryRouter>
				<StageModeView
					storyId="s1"
					dockTick={0}
					hasWorkflows={false}
					onClose={vi.fn()}
					initialStage={SAMPLE_STAGE}
					initialCompact={true}
				/>
			</MemoryRouter>,
		);
		expect(compactHtml).toContain("stage-compact-bar");
		expect(compactHtml).toContain("旧宅门厅");
		expect(compactHtml).toContain("展开");
		expect(compactHtml).toContain(
			"/stories/s1/memory?tab=wiki&amp;page=ent-linxue",
		);

		const expandedHtml = renderToStaticMarkup(
			<MemoryRouter>
				<StageModeView
					storyId="s1"
					dockTick={0}
					hasWorkflows={false}
					onClose={vi.fn()}
					initialStage={SAMPLE_STAGE}
					initialCompact={false}
				/>
			</MemoryRouter>,
		);
		expect(expandedHtml).toContain("记忆 →");
		expect(expandedHtml).toContain(
			"/stories/s1/memory?tab=wiki&amp;page=ent-linxue",
		);
	});

	it("CodexConsole 角色花名册为每个实体提供「查看记忆」直达链，GlobalSettings 挂载横向可滚导航", () => {
		const codex: WorldCodexView = {
			storyId: "s1",
			worldCodexEnabled: true,
			codexRevision: 1,
			hasNativeProfiles: true,
			pendingLoreMigrationCount: 0,
			axioms: [],
			profiles: [
				{
					entityId: "ent-suwan",
					storyId: "s1",
					name: "苏晚",
					kind: "character",
					aliases: ["阿晚"],
					roleInStory: "main",
					summary: "钟楼记录员",
					publicProfile: "常提一盏铜灯",
					deepProfile: "",
					secrets: [],
					habits: [],
					isFallback: false,
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			relations: [],
			threads: [],
		};
		const codexHtml = renderToStaticMarkup(
			<MemoryRouter>
				<CodexConsole
					storyId="s1"
					codex={codex}
					initialSection="profiles"
					onReload={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(codexHtml).toContain("查看记忆");
		expect(codexHtml).toContain(
			"/stories/s1/memory?tab=wiki&amp;page=ent-suwan",
		);

		const settingsHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings"]}>
				<GlobalSettings />
			</MemoryRouter>,
		);
		expect(settingsHtml).toContain('class="gs-nav"');
		expect(settingsHtml).toContain("模型与渠道");
	});

	it("CanonBook 三步进度条与移动端目录切换、Direction 手动刷新计时、PlayComposer 原地编辑/斜杠补全与 TTS 双行排布均已接入", () => {
		const canonSrc = readFileSync(
			new URL("../src/v4/CanonBook.tsx", import.meta.url),
			"utf8",
		);
		expect(canonSrc).toContain("canon-stepper");
		expect(canonSrc).toContain("校对分章");
		expect(canonSrc).toContain("汇编开局");
		expect(canonSrc).toContain("canon-mobile-toc");
		expect(canonSrc).toContain("切换当前章节");

		const dirSrc = readFileSync(
			new URL("../src/v4/Direction.tsx", import.meta.url),
			"utf8",
		);
		expect(dirSrc).toContain("pendingElapsedSec");
		expect(dirSrc).toContain("手动刷新");
		expect(dirSrc).not.toContain("pendingSuggestionSince > 30_000");

		const composerSrc = readFileSync(
			new URL("../src/v4/PlayComposer.tsx", import.meta.url),
			"utf8",
		);
		expect(composerSrc).toContain("editingQcId");
		expect(composerSrc).toContain("startEditQuickCommand");
		expect(composerSrc).toContain("`quick:${cmd.id}`");
		expect(composerSrc).toContain("turn-mode-hint");

		const floorListSrc = readFileSync(
			new URL("../src/v4/StreamingFloorSection.tsx", import.meta.url),
			"utf8",
		);
		expect(floorListSrc).toContain("streaming-stage-meta");
		expect(floorListSrc).toContain("currentStageStep");

		const ttsSrc = readFileSync(
			new URL("../src/v4/TtsSettingsSection.tsx", import.meta.url),
			"utf8",
		);
		expect(ttsSrc).toContain("tts-voice-main");
		expect(ttsSrc).toContain("tts-voice-ctrl");

		const loreSrc = readFileSync(
			new URL("../src/v4/Lore.tsx", import.meta.url),
			"utf8",
		);
		expect(loreSrc).toContain("<RegexTestPanel");
		expect(loreSrc).toContain("shouldShowLoreSandboxTab");
		expect(loreSrc).toContain("sandbox.reload()");
	});

	it("纯正则角色卡（sandboxRenderers=[] 且 compat.st-card-sandbox 关闭）仍露出设定页脚本与正则测试入口", () => {
		const pureRegexShow = shouldShowLoreSandboxTab({
			plugins: [
				{ id: "compat.st-card-sandbox", enabled: false },
				{ id: "compat.st-preset", enabled: false },
			],
			sandbox: {
				renderers: [],
				detectedDomains: [],
				hasCardFrontend: false,
				regexRuleCount: 2,
			},
		});
		expect(pureRegexShow).toBe(true);

		const presetOnlyShow = shouldShowLoreSandboxTab({
			plugins: [
				{ id: "compat.st-card-sandbox", enabled: false },
				{ id: "compat.st-preset", enabled: true },
			],
			sandbox: {
				renderers: [],
				detectedDomains: [],
				hasCardFrontend: false,
				regexRuleCount: 0,
			},
		});
		expect(presetOnlyShow).toBe(true);

		const emptyNativeShow = shouldShowLoreSandboxTab({
			plugins: [
				{ id: "compat.st-card-sandbox", enabled: false },
				{ id: "compat.st-preset", enabled: false },
			],
			sandbox: {
				renderers: [],
				detectedDomains: [],
				hasCardFrontend: false,
				regexRuleCount: 0,
			},
		});
		expect(emptyNativeShow).toBe(false);

		const panelWithCount = renderToStaticMarkup(
			<RegexTestPanel storyId="s1" ruleCount={2} />,
		);
		expect(panelWithCount).toContain("正则测试");
		expect(panelWithCount).toContain("2 条规则");
	});
});
