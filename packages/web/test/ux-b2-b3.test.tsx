import type { DirectorConfig, WritingEntry } from "@dramaticer/core";
import type { StorySettings } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AdvancedModelForm } from "../src/v4/AdvancedModelForm";
import { MemoryWikiPanel } from "../src/v4/MemoryWikiPanel";
import { PlayHeader } from "../src/v4/PlayHeader";
import { WritingEntries } from "../src/v4/WritingEntries";
import type { MemoryView, Page } from "../src/v4/memory-types";
import { STEP_LABEL } from "../src/v4/play-session-types";
import { buildSettingsDraft } from "../src/v4/settings-form";

const DIRECTOR: DirectorConfig = {
	mode: "transparent",
	clueAgeWarning: 12,
	maxOpenClues: 5,
	maxOpenPromises: 5,
	chapterFloors: 20,
	stallFloors: 3,
	surprise: 1,
	similarityThreshold: 0.73,
	similarityWindow: 20,
	similarityStep: 10,
	similarityRiseWindows: 5,
	similarityRiseDelta: 0.02,
	similarityRiseMinimum: 0.03,
	sceneRepeatThreshold: 7,
	tensionEscalate: 0.33,
	tensionClimax: 0.67,
	tensionStateWeight: 0.4,
	tensionNoteWeight: 0.3,
	tensionEventWeight: 0.3,
	tensionStateDiffsPerFloor: 2,
	tensionNotesPerFloor: 1,
	pace: 1,
	minSetupFloors: 2,
	minEscalateFloors: 2,
	climaxFloors: 7,
	breatheFloors: 6,
	openingFloors: 10,
	openingIntensity: "natural",
	intensity: "natural",
};

function makeSettings(): StorySettings {
	return {
		storyId: "story-ux",
		cardName: null,
		characterPrompt: null,
		persona: null,
		templateId: null,
		model: null,
		budgetTokens: 12_000,
		structuredOutput: "text-tags",
		temperature: 0.8,
		maxTokens: 4_096,
		reasoning: "low",
		turnMode: "fast",
		maxReadRounds: 3,
		deepMaxToolCalls: 40,
		deepTimeoutMs: 600_000,
		deepContextTokenLimit: 48_000,
		deepRecentToolSteps: 4,
		viewpoint: null,
		directorConfig: DIRECTOR,
		directorOrganization: "lines",
		historyBlockPolicy: { mode: "default", overrides: {} },
		contextLayout: "volatility",
		sceneLogEnabled: false,
		gapPassEnabled: false,
		gapPlanSeconds: 212,
		imageConfig: {
			mode: "off",
			workflowId: "",
			maxPerFloor: 1,
			minFloorsBetween: 3,
			trigger: "scene_end",
			recentPromptHistory: 3,
			replacementRules: [],
		},
		pluginOverrides: { config: {}, switches: {} },
		worldModel: "ledger",
		importMode: "upgrade",
		blueprintSpoilers: "show",
		featureTier: "standard",
		featureSwitches: {},
		excludedLorePatterns: [],
		batchMaxFloors: 20,
		updatedAt: "2026-12-06T00:00:00.000Z",
	};
}

describe("主线 B2 + B3 交互去重与标准产品中文回归测试", () => {
	it("PlayHeader 去重：不重复渲染桌面助手/检视按钮，并以统一「模型 · 写法」配置胶囊就地切换", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="测试故事"
					branches={[]}
					headNodeId="n1"
					treeNodeCount={1}
					floorCount={2}
					busy={false}
					dockOpen={false}
					writerModelLabel="claude-sonnet"
					mode="fast"
					recap={null}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).not.toContain("head-desktop-tool");
		expect(html).not.toContain("打开助手");
		expect(html).not.toContain("打开检视器");
		expect(html).toContain('data-testid="turn-config-trigger"');
		expect(html).toContain("claude-sonnet");
		expect(html).toContain("快速");
		expect(html).not.toContain('href="/stories/s1/prefs"');
		expect(STEP_LABEL).toEqual({
			advance: "单段",
			quick: "本场",
			jump: "跳转",
		});
	});

	it("WritingEntries：未导入预设时标注「来自角色卡」来源并说明条目归属", () => {
		const entries: WritingEntry[] = [
			{
				id: "migrated-lore-1",
				name: "文风约束",
				role: "system",
				placement: "before-history",
				depth: 0,
				order: 0,
				content: "保持克制叙述",
				enabled: true,
				scope: "turn",
			},
		];
		const html = renderToStaticMarkup(
			<WritingEntries
				storyId="s1"
				entries={entries}
				hasPreset={false}
				onSaved={vi.fn()}
			/>,
		);
		expect(html).toContain("来自角色卡或手动新建，未导入预设");
		expect(html).toContain("来自角色卡");
	});

	it("MemoryWikiPanel：默认展示已出场档案、按类别稳定归组，且锁定状态与恢复默认分离", () => {
		const appearedHero: Page = {
			id: "p-hero",
			kind: "character",
			name: "林雪",
			aliases: [],
			lead: "守夜人。",
			leadLocked: true,
			uptoFloor: 3,
			sections: [],
		};
		const unappearedPlace: Page = {
			id: "p-tower",
			kind: "location",
			name: "北塔",
			aliases: [],
			lead: "尚未抵达。",
			leadLocked: false,
			uptoFloor: 0,
			sections: [],
		};
		const data: MemoryView = {
			pages: [unappearedPlace, appearedHero],
			notebook: [],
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
					storyId="s1"
					data={data}
					page={appearedHero}
					pageId={appearedHero.id}
					pageParam={null}
					onSelectPage={vi.fn()}
					onReload={vi.fn()}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("已出场 1");
		expect(html).toContain("全部 2");
		expect(html).toContain("初始档案来自角色卡，随剧情自动更新");
		expect(html).toContain("林雪");
		expect(html).not.toContain(">北塔<");
		expect(html).toContain("已锁定");
		expect(html).toContain("恢复默认");
	});

	it("AdvancedModelForm：单次最长等待以秒展示，并将专家算法参数收进折叠详情", () => {
		const draft = buildSettingsDraft(makeSettings());
		const html = renderToStaticMarkup(
			<AdvancedModelForm
				draft={draft}
				channels={{
					channels: [
						{
							id: "main-channel",
							api: "openai-completions",
							baseUrl: "https://example.invalid/v1",
							apiKeyEnv: null,
							apiKeySet: false,
							requestsPerMinute: 30,
							maxRetries: 2,
							retryBaseDelayMs: 1000,
							timeoutMs: 300000,
							cacheRetention: "short",
						},
					],
					models: [
						{
							alias: "writer",
							id: "writer-model-id",
							contextWindow: 32000,
							maxTokens: 4096,
							reasoning: false,
							enabled: true,
							channels: ["main-channel"],
							probe: null,
							fallback: null,
						},
						{
							alias: "other-writer",
							id: "other-model-id",
							contextWindow: 32000,
							maxTokens: 4096,
							reasoning: false,
							enabled: true,
							channels: ["other-channel"],
							probe: null,
							fallback: null,
						},
					],
					embeddings: [],
					roles: {
						writer: "writer",
						settler: null,
						planner: null,
						judge: null,
					},
					configuredRoles: { writer: "writer" },
					warnings: [],
				}}
				settingsBusy={false}
				onUpdateDraft={vi.fn()}
				onUpdateDirector={vi.fn()}
				onSetDeepNumber={vi.fn()}
				onSetDirectorNumber={vi.fn()}
			/>,
		);
		expect(html).toContain('class="advanced-more"');
		expect(html).toContain("更多参数（深度上限、历史块与导演算法）");
		expect(html).toContain("深度时长上限（秒，60 到 1800）");
		expect(html).toContain('value="600"');
		expect(html).not.toContain('value="600000"');
		expect(html).toContain('value="writer"');
		expect(html).toContain("writer-model-id");
		expect(html).not.toContain("other-model-id");
		expect(html).toContain("自定义模型 ID");
	});
});
