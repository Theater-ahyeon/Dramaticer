import {
	type ChannelsView,
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type ImportWritingPresetResult,
	type LoreLibraryListResponse,
	type PersonaListResponse,
	type QuickReplySetListResponse,
	type StorySettings,
	type StoryView,
	type TextTransformListResponse,
	type WritingPresetDetailDto,
	type WritingPresetListResponse,
} from "@dramaticer/protocol";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { type AssetsApi, createAssetsApi } from "../src/api/assets";
import { HttpTransport } from "../src/api/http";
import {
	LoreLibrariesStudio,
	PromptPresetStudio,
	QuickRepliesStudio,
	STUDIO_RESOURCE_KEYS,
	StudioDepsContext,
	TextTransformsStudio,
} from "../src/features/studios";
import { createComposerStore } from "../src/lib/composer-store";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { createResourceStore } from "../src/lib/resource-store";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayModals } from "../src/shell/NextPlayOverlays";
import { NextPlayTopbar } from "../src/shell/NextPlayTopbar";
import {
	NextQuickReplyBar,
	selectActiveQuickReplyItems,
} from "../src/shell/NextQuickReplyBar";
import { NextTopbarCapsule } from "../src/shell/NextTopbarCapsule";
import { NextWorkbench, WORKBENCH_TABS } from "../src/shell/NextWorkbench";
import { NextWorkbenchLoreTab } from "../src/shell/NextWorkbenchSlots";
import { NEXT_TESTIDS } from "../src/shell/testids";

const SAMPLE_SETTINGS: StorySettings = {
	...DEFAULT_STORY_SETTINGS_VALUES,
	storyId: "s-1",
	cardName: null,
	characterPrompt: null,
	persona: "冷静的码头调查员",
	templateId: null,
	model: "writer-a",
	temperature: 0.8,
	maxTokens: 2048,
	turnMode: "fast",
	viewpoint: null,
	imageConfig: DEFAULT_IMAGE_CONFIG,
	updatedAt: "2026-01-01T00:00:00Z",
};

const SAMPLE_PRESET_APPLY_RESULT: ImportWritingPresetResult = {
	dials: {
		style: "card",
		person: "second",
		protagonistPerson: "inherit",
		characterPerson: "third",
		length: "medium",
		pace: "medium",
		rating: "card",
		thinking: "low",
		inputHandling: "strict",
		actForMe: false,
		antiSycophancy: false,
		antiGrease: false,
		stylePack: true,
	},
	recommended: null,
	overrides: {},
	preset: {
		name: "长篇悬疑预设",
		total: 2,
		mapped: 0,
		packCount: 2,
	},
	entries: [],
	report: { inHistory: 2, unresolvedMacros: 0, dropped: 0 },
};

const SAMPLE_CHANNELS: ChannelsView = {
	channels: [
		{
			id: "ch-primary",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:4100/v1",
			apiKeyEnv: "DRAMATICER_KEY_1",
			apiKeySet: true,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1000,
			timeoutMs: 300_000,
			cacheRetention: "short",
		},
		{
			id: "ch-backup",
			api: "anthropic-messages",
			baseUrl: "http://127.0.0.1:4101",
			apiKeyEnv: "DRAMATICER_KEY_2",
			apiKeySet: true,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1000,
			timeoutMs: 300_000,
			cacheRetention: "short",
		},
	],
	models: [
		{
			alias: "writer-a",
			id: "gpt-4o",
			contextWindow: 128_000,
			maxTokens: 4_096,
			reasoning: false,
			enabled: true,
			channels: ["ch-primary", "ch-backup"],
			probe: null,
			fallback: null,
		},
		{
			alias: "writer-b",
			id: "claude-3-7-sonnet",
			contextWindow: 128_000,
			maxTokens: 4_096,
			reasoning: false,
			enabled: true,
			channels: ["ch-backup"],
			probe: null,
			fallback: null,
		},
	],
	embeddings: [],
	reranker: null,
	roles: { writer: "writer-a", settler: null, planner: null, judge: null },
	configuredRoles: { writer: "writer-a" },
	warnings: [],
};

const SAMPLE_PRESETS: WritingPresetListResponse = {
	presets: [
		{
			id: "preset-1",
			name: "长篇悬疑预设",
			isDefault: true,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
			summary: {
				sizeBytes: 512,
				promptCount: 2,
				enabledPromptCount: 2,
				regexCount: 0,
				temperature: 0.72,
				maxTokens: 3200,
			},
		},
	],
};

const SAMPLE_PRESET_DETAIL: WritingPresetDetailDto = {
	...SAMPLE_PRESETS.presets[0],
	rawJson: JSON.stringify({ temperature: 0.72, max_tokens: 3200, prompts: [] }),
};

const SAMPLE_PERSONAS: PersonaListResponse = {
	defaultPersonaId: "per-1",
	personas: [
		{
			id: "per-1",
			name: "沈砚（人设）",
			description: "冷静的码头调查员",
			defaultRoleSlot: "主角",
			avatarMediaId: null,
			injectPosition: null,
			injectDepth: null,
			injectRole: null,
			defaultCardId: null,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
		{
			id: "per-2",
			name: "陆星（人设）",
			description: "夜班电报员",
			defaultRoleSlot: "主角",
			avatarMediaId: null,
			injectPosition: null,
			injectDepth: null,
			injectRole: null,
			defaultCardId: null,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
	],
};

const SAMPLE_QUICK_REPLIES: QuickReplySetListResponse = {
	sets: [
		{
			id: "qr-global",
			name: "全局常用",
			scope: "global",
			scopeId: null,
			description: "",
			enabled: true,
			items: [
				{
					id: "item-g-insert",
					label: "环顾",
					title: "插入动作描写",
					message: "我放慢脚步环顾四周。",
					preventAutoExecute: true,
					order: 0,
				},
				{
					id: "item-g-assist",
					label: "问助手",
					title: "打开写作助手",
					message: "/assistant 检查最近伏笔",
					preventAutoExecute: false,
					order: 1,
				},
			],
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
		{
			id: "qr-story",
			name: "本故事指令",
			scope: "story",
			scopeId: "s-1",
			description: "",
			enabled: true,
			items: [
				{
					id: "item-s-send",
					label: "追问",
					title: "直接发送",
					message: "你刚才说的账本在哪里？",
					preventAutoExecute: false,
					order: 0,
				},
				{
					id: "item-s-push",
					label: "续写",
					title: "推进剧情",
					message: "/continue",
					preventAutoExecute: false,
					order: 1,
				},
			],
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
		{
			id: "qr-other-story",
			name: "其他故事",
			scope: "story",
			scopeId: "s-other",
			description: "",
			enabled: true,
			items: [
				{
					id: "item-other",
					label: "不应出现",
					title: "",
					message: "noop",
					preventAutoExecute: false,
					order: 0,
				},
			],
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
	],
};

describe("W1-M1 30秒开玩驾驶舱与工作室故事绑定", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("两个预设入口都选择本故事来源，切档后不沿用上个故事的预设", async () => {
		vi.spyOn(api, "getChannels").mockResolvedValue(SAMPLE_CHANNELS);
		vi.spyOn(api, "listPresets").mockResolvedValue({
			presets: [
				...SAMPLE_PRESETS.presets,
				{
					...SAMPLE_PRESETS.presets[0],
					id: "preset-2",
					name: "海雾",
					isDefault: false,
				},
			],
		});
		vi.spyOn(api, "listPersonas").mockResolvedValue(SAMPLE_PERSONAS);
		vi.spyOn(api, "listQuickReplies").mockResolvedValue(SAMPLE_QUICK_REPLIES);
		const view = (storyId: string, presetLibraryId: string | null) => {
			const settings = { ...SAMPLE_SETTINGS, storyId, presetLibraryId };
			return (
				<ToastProvider>
					<NextTopbarCapsule storyId={storyId} settings={settings} open />
					<NextWorkbenchLoreTab
						storyId={storyId}
						settings={settings}
						lore={null}
						onChangeMode={() => {}}
					/>
				</ToastProvider>
			);
		};
		const { rerender } = render(view("s-1", "preset-2"));
		for (const [storyId, source, expected] of [
			["s-1", "preset-2", "preset-2"],
			["s-2", "preset-1", "preset-1"],
			["s-3", null, ""],
		] as const) {
			rerender(view(storyId, source));
			for (const id of [
				NEXT_TESTIDS.capsulePresetSelect,
				NEXT_TESTIDS.workbenchPresetSelect,
			]) {
				await waitFor(() =>
					expect((screen.getByTestId(id) as HTMLSelectElement).value).toBe(
						expected,
					),
				);
			}
		}
	});

	it("顶栏聚合胶囊：切换模型、优先渠道、保存采样、套用预设与切换人设", async () => {
		const getChannelsSpy = vi
			.spyOn(api, "getChannels")
			.mockResolvedValue(SAMPLE_CHANNELS);
		const updateChannelsSpy = vi
			.spyOn(api, "updateChannels")
			.mockResolvedValue(SAMPLE_CHANNELS);
		vi.spyOn(api, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(api, "getPreset").mockResolvedValue(SAMPLE_PRESET_DETAIL);
		vi.spyOn(api, "listPersonas").mockResolvedValue(SAMPLE_PERSONAS);
		const updateSettingsSpy = vi
			.spyOn(api, "updateSettings")
			.mockImplementation(async (_id, patch) => ({
				...SAMPLE_SETTINGS,
				...patch,
				featureSwitches:
					patch.featureSwitches ?? SAMPLE_SETTINGS.featureSwitches,
			}));
		const applyPresetSpy = vi
			.spyOn(api, "applyStoryPreset")
			.mockResolvedValue(SAMPLE_PRESET_APPLY_RESULT);
		const getSettingsSpy = vi
			.spyOn(api, "getSettings")
			.mockResolvedValue({ ...SAMPLE_SETTINGS, temperature: 0.72 });

		const updatedRecords: StorySettings[] = [];
		render(
			<ToastProvider>
				<OverlayStackProvider>
					<NextTopbarCapsule
						storyId="s-1"
						settings={SAMPLE_SETTINGS}
						onSettingsUpdated={(next) => updatedRecords.push(next)}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn));
		await waitFor(() => {
			expect(getChannelsSpy).toHaveBeenCalledTimes(1);
			expect(
				screen
					.getByTestId(NEXT_TESTIDS.topbarCapsulePopover)
					.getAttribute("data-overlay-open"),
			).toBe("1");
		});

		fireEvent.change(
			await screen.findByTestId(NEXT_TESTIDS.capsuleModelSelect),
			{
				target: { value: "writer-b" },
			},
		);
		await waitFor(() => {
			expect(updateSettingsSpy).toHaveBeenCalledWith("s-1", {
				model: "writer-b",
			});
		});

		// 单故事作用域：仅展示只读通道信息，绝不调用全局 api.updateChannels() 篡改全局渠道
		expect(
			screen.getByTestId(NEXT_TESTIDS.capsuleChannelReadonly).textContent,
		).toContain("ch-primary");
		expect(updateChannelsSpy).not.toHaveBeenCalled();

		const cap = screen.getByTestId(NEXT_TESTIDS.capsuleMaxTokensInput);
		expect(cap.getAttribute("max")).toBeNull();
		fireEvent.change(cap, { target: { value: "65535" } });
		expect(screen.getByText(/本轮最多请求 4096 token/)).toBeTruthy();
		expect(updateChannelsSpy).not.toHaveBeenCalled();
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.capsuleTempInput), {
			target: { value: "0.65" },
		});
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.capsuleMaxTokensInput), {
			target: { value: "4096" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.capsuleSamplingSaveBtn));
		await waitFor(() => {
			expect(updateSettingsSpy).toHaveBeenCalledWith("s-1", {
				temperature: 0.65,
				maxTokens: 4096,
			});
		});

		const presetApplyBtn = screen.getByTestId(
			NEXT_TESTIDS.capsulePresetApplyBtn,
		) as HTMLButtonElement;
		await waitFor(() => {
			expect(presetApplyBtn.disabled).toBe(false);
		});
		fireEvent.click(presetApplyBtn);
		await waitFor(() => {
			expect(applyPresetSpy).toHaveBeenCalledWith("s-1", {
				preset: SAMPLE_PRESET_DETAIL.rawJson,
				name: "长篇悬疑预设",
				presetLibraryId: SAMPLE_PRESET_DETAIL.id,
			});
			expect(getSettingsSpy).toHaveBeenCalledWith("s-1");
		});

		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.capsulePersonaSelect), {
			target: { value: "per-2" },
		});
		await waitFor(() => {
			expect(updateSettingsSpy).toHaveBeenCalledWith("s-1", {
				persona: "夜班电报员",
			});
		});
		expect(updatedRecords.length).toBeGreaterThanOrEqual(4);
	});

	it("桌面和手机顶栏都有「更多 ▾」，手机主按钮预算 <= 4，胶囊/助手收拢到更多菜单", () => {
		const html = renderToStaticMarkup(
			<ToastProvider>
				<OverlayStackProvider>
					<NextPlayTopbar
						storyId="s-1"
						title="雾港来信"
						canonInfo={null}
						stageMode="book"
						zenMode={false}
						undoCount={0}
						alertMessage={null}
						isMobile
						settings={SAMPLE_SETTINGS}
						onToggleBranch={() => {}}
						onSetStageMode={() => {}}
						onToggleZen={() => {}}
						onToggleTypo={() => {}}
						onUndo={() => {}}
						onToggleWorkbench={() => {}}
						onOpenInspector={() => {}}
						onOpenAssistant={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);
		const buttonCount = (html.match(/<button\b/g) ?? []).length;
		expect(buttonCount).toBeLessThanOrEqual(4);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.topbarMoreBtn}"`);
		expect(html).toContain("更多 ▾");
		expect(html).not.toContain(
			`data-testid="${NEXT_TESTIDS.topbarAssistantBtn}"`,
		);

		const desktopHtml = renderToStaticMarkup(
			<ToastProvider>
				<OverlayStackProvider>
					<NextPlayTopbar
						storyId="s-1"
						title="雾港来信"
						canonInfo={null}
						stageMode="book"
						zenMode={false}
						undoCount={0}
						alertMessage={null}
						settings={SAMPLE_SETTINGS}
						onToggleBranch={() => {}}
						onSetStageMode={() => {}}
						onToggleZen={() => {}}
						onToggleTypo={() => {}}
						onUndo={() => {}}
						onToggleWorkbench={() => {}}
						onOpenInspector={() => {}}
						onOpenAssistant={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);
		expect(desktopHtml).toContain(
			`data-testid="${NEXT_TESTIDS.topbarMoreBtn}"`,
		);
		expect(desktopHtml).toContain("更多 ▾");
	});

	it("桌面和手机点「更多」展示迁移项，点菜单按钮后关闭更多；桌面保留胶囊与助手外露", async () => {
		const setStageMode = vi.fn();
		const renderTopbar = (isMobile: boolean) => (
			<ToastProvider>
				<OverlayStackProvider active>
					<NextPlayTopbar
						storyId="s-1"
						title="雾港来信"
						canonInfo={null}
						stageMode="book"
						zenMode={false}
						undoCount={0}
						alertMessage={null}
						isMobile={isMobile}
						active
						settings={SAMPLE_SETTINGS}
						onToggleBranch={() => {}}
						onSetStageMode={setStageMode}
						onToggleZen={() => {}}
						onToggleTypo={() => {}}
						onUndo={() => {}}
						onToggleWorkbench={() => {}}
						onOpenInspector={() => {}}
						onOpenAssistant={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>
		);

		for (const isMobile of [false, true]) {
			const view = render(renderTopbar(isMobile));
			const moreButton = screen.getByTestId(NEXT_TESTIDS.topbarMoreBtn);
			expect(moreButton.textContent).toContain("更多 ▾");

			if (!isMobile) {
				const capsule = screen.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn);
				expect(capsule.textContent).toContain("模型与预设");
				expect(capsule.getAttribute("title")).toContain("温度");
				expect(capsule.getAttribute("title")).toContain("人设");
				expect(
					screen.getByTestId(NEXT_TESTIDS.topbarAssistantBtn),
				).toBeTruthy();
			} else {
				expect(screen.queryByTestId(NEXT_TESTIDS.topbarCapsuleBtn)).toBeNull();
				expect(
					screen.queryByTestId(NEXT_TESTIDS.topbarAssistantBtn),
				).toBeNull();
			}

			fireEvent.click(moreButton);
			const more = screen.getByTestId(NEXT_TESTIDS.topbarMorePopover);
			expect(
				within(more).getByTestId(NEXT_TESTIDS.stageToggleBook),
			).toBeTruthy();
			expect(
				within(more).getByTestId(NEXT_TESTIDS.stageToggleTheater),
			).toBeTruthy();
			expect(
				within(more).getByTestId(NEXT_TESTIDS.stageToggleZen).textContent,
			).toContain("专注阅读");
			expect(within(more).getByTestId(NEXT_TESTIDS.typographyBtn)).toBeTruthy();
			if (isMobile) {
				expect(
					within(more).getByTestId(NEXT_TESTIDS.topbarAssistantBtn),
				).toBeTruthy();
				expect(
					within(more).getByTestId(NEXT_TESTIDS.topbarCapsuleBtn).textContent,
				).toContain("模型与预设");
			}

			fireEvent.click(
				within(more).getByTestId(NEXT_TESTIDS.stageToggleTheater),
			);
			expect(setStageMode).toHaveBeenCalledWith("theater");
			expect(screen.queryByTestId(NEXT_TESTIDS.topbarMorePopover)).toBeNull();
			view.unmount();
		}
	});

	it("手机端点击「更多」中的顶栏胶囊后关闭更多菜单，胶囊浮层仍保持挂载与打开（回归 F1）", async () => {
		vi.spyOn(api, "getBackgroundHealth").mockResolvedValue({
			light: "green",
			paused: false,
			failures: 0,
			failedNodeId: null,
			failedFloorNo: null,
			kind: null,
			model: null,
			channel: null,
			error: null,
			at: null,
			pendingCount: 0,
			runningCount: 0,
			staleBranches: [],
			activeReplay: null,
			roles: [],
		});
		const getChannelsSpy = vi
			.spyOn(api, "getChannels")
			.mockResolvedValue(SAMPLE_CHANNELS);
		vi.spyOn(api, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(api, "listPersonas").mockResolvedValue(SAMPLE_PERSONAS);

		render(
			<ToastProvider>
				<OverlayStackProvider active>
					<NextPlayTopbar
						storyId="s-1"
						title="雾港来信"
						canonInfo={null}
						stageMode="book"
						zenMode={false}
						undoCount={0}
						alertMessage={null}
						isMobile
						active
						settings={SAMPLE_SETTINGS}
						onToggleBranch={() => {}}
						onSetStageMode={() => {}}
						onToggleZen={() => {}}
						onToggleTypo={() => {}}
						onUndo={() => {}}
						onToggleWorkbench={() => {}}
						onOpenInspector={() => {}}
						onOpenAssistant={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		expect(screen.queryByTestId(NEXT_TESTIDS.topbarCapsulePopover)).toBeNull();
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.topbarMoreBtn));
		expect(screen.getByTestId(NEXT_TESTIDS.topbarMorePopover)).toBeTruthy();

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn));
		expect(screen.queryByTestId(NEXT_TESTIDS.topbarMorePopover)).toBeNull();
		const capsulePopover = await screen.findByTestId(
			NEXT_TESTIDS.topbarCapsulePopover,
		);
		expect(capsulePopover.getAttribute("data-overlay-open")).toBe("1");
		await waitFor(() => {
			expect(getChannelsSpy).toHaveBeenCalledTimes(1);
		});

		fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
		expect(screen.queryByTestId(NEXT_TESTIDS.topbarCapsulePopover)).toBeNull();
	});

	it("快捷指令栏：按故事 > 角色 > 全局排序、支持直接发送、填入写作台与斜杠命令", async () => {
		vi.spyOn(api, "listQuickReplies").mockResolvedValue(SAMPLE_QUICK_REPLIES);

		const ordered = selectActiveQuickReplyItems(
			SAMPLE_QUICK_REPLIES.sets,
			"s-1",
			null,
		);
		expect(ordered.map((i) => i.id)).toEqual([
			"item-s-send",
			"item-s-push",
			"item-g-insert",
			"item-g-assist",
		]);

		const composerStore = createComposerStore({
			initialStoryId: "s-1",
			storage: null,
			debounceMs: 400,
		});
		const sent: string[] = [];
		const queued: string[] = [];
		const pushed: string[] = [];
		const assisted: (string | undefined)[] = [];

		render(
			<ToastProvider>
				<NextQuickReplyBar
					storyId="s-1"
					generating={false}
					composerStore={composerStore}
					onSend={(t) => sent.push(t)}
					onQueue={(t) => queued.push(t)}
					onPush={(p) => pushed.push(p)}
					onOpenAssistant={(p) => assisted.push(p)}
				/>
			</ToastProvider>,
		);

		const insertChip = await screen.findByTestId(
			`${NEXT_TESTIDS.quickReplyChipPrefix}item-g-insert`,
		);
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-other`),
		).toBeNull();

		fireEvent.click(insertChip);
		expect(composerStore.getSnapshot().text).toBe("我放慢脚步环顾四周。");
		expect(sent).toEqual([]);

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.quickReplyInsertPrefix}item-s-send`),
		);
		expect(composerStore.getSnapshot().text).toContain(
			"你刚才说的账本在哪里？",
		);

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-s-send`),
		);
		expect(sent).toEqual(["你刚才说的账本在哪里？"]);

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-s-push`),
		);
		expect(pushed).toEqual(["advance"]);

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-g-assist`),
		);
		expect(assisted).toEqual(["检查最近伏笔"]);
	});

	it("G7 Keep-Alive 守卫：Ctrl+Shift+A 仅在 active=true 时响应，且未打开过不挂载助手", () => {
		const toggleSpy = vi.fn();
		const view = render(
			<ToastProvider>
				<OverlayStackProvider>
					<NextPlayModals
						storyId="s-1"
						active={false}
						assistantOpen={false}
						branchOpen={false}
						typoOpen={false}
						quickCard={null}
						versionNode={null}
						entityUnderlines
						onCloseBranch={() => {}}
						onCloseTypo={() => {}}
						onToggleEntityUnderlines={() => {}}
						onCloseQuickCard={() => {}}
						onOpenMemory={() => {}}
						onCloseVersion={() => {}}
						onSelectHead={() => {}}
						onToggleAssistant={toggleSpy}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		fireEvent.keyDown(window, { ctrlKey: true, shiftKey: true, code: "KeyA" });
		expect(toggleSpy).toHaveBeenCalledTimes(0);

		view.rerender(
			<ToastProvider>
				<OverlayStackProvider>
					<NextPlayModals
						storyId="s-1"
						active
						assistantOpen={false}
						branchOpen={false}
						typoOpen={false}
						quickCard={null}
						versionNode={null}
						entityUnderlines
						onCloseBranch={() => {}}
						onCloseTypo={() => {}}
						onToggleEntityUnderlines={() => {}}
						onCloseQuickCard={() => {}}
						onOpenMemory={() => {}}
						onCloseVersion={() => {}}
						onSelectHead={() => {}}
						onToggleAssistant={toggleSpy}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		fireEvent.keyDown(window, { ctrlKey: true, shiftKey: true, code: "KeyA" });
		expect(toggleSpy).toHaveBeenCalledTimes(1);
	});

	it("工作台 5 签严格遵循 GLOSSARY 且支持故事设定快绑与打开助手按钮", async () => {
		expect(WORKBENCH_TABS.map((t) => [t.id, t.label])).toEqual([
			["memory", "记忆与状态"],
			["director", "导演"],
			["timeline", "时空"],
			["lore", "设定与写作"],
			["inspector", "检视器"],
		]);

		const wbHtml = renderToStaticMarkup(
			<ToastProvider>
				<OverlayStackProvider>
					<NextWorkbench
						storyId="s-1"
						storyTitle="雾港"
						headNodeId="n-1"
						open
						activeTab="lore"
						isDesktop
						isStreaming={false}
						settings={SAMPLE_SETTINGS}
						direction={null}
						onClose={() => {}}
						onSelectTab={() => {}}
						onSwitchHead={() => {}}
						onChangeMode={() => {}}
						onToggleStateLock={async () => {}}
						onOpenAssistant={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		expect(wbHtml).toContain("记忆与状态");
		expect(wbHtml).toContain("导演");
		expect(wbHtml).toContain("时空");
		expect(wbHtml).toContain("设定与写作");
		expect(wbHtml).toContain("检视器");
		expect(wbHtml).toContain("打开写作助手");
		expect(wbHtml).not.toContain(`${NEXT_TESTIDS.workbenchTabPrefix}assistant`);

		for (const forbidden of [
			"Swipe",
			"Raw",
			"Lore",
			"Codex",
			"MVU",
			"PromptPreset",
			"QuickReplies",
		]) {
			expect(wbHtml).not.toContain(forbidden);
		}

		vi.spyOn(api, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(api, "getPreset").mockResolvedValue(SAMPLE_PRESET_DETAIL);
		vi.spyOn(api, "listQuickReplies").mockResolvedValue(SAMPLE_QUICK_REPLIES);
		const applyPresetSpy = vi
			.spyOn(api, "applyStoryPreset")
			.mockResolvedValue(SAMPLE_PRESET_APPLY_RESULT);
		const getSettingsSpy = vi
			.spyOn(api, "getSettings")
			.mockResolvedValue(SAMPLE_SETTINGS);
		const updateQrSpy = vi
			.spyOn(api, "updateQuickReplySet")
			.mockResolvedValue(SAMPLE_QUICK_REPLIES.sets[0]);

		const mutatedSpy = vi.fn();
		render(
			<ToastProvider>
				<NextWorkbenchLoreTab
					storyId="s-1"
					storyTitle="雾港"
					settings={SAMPLE_SETTINGS}
					lore={null}
					onChangeMode={() => {}}
					onQuickRepliesMutated={mutatedSpy}
				/>
			</ToastProvider>,
		);

		const workbenchPresetBtn = (await screen.findByTestId(
			NEXT_TESTIDS.workbenchPresetApplyBtn,
		)) as HTMLButtonElement;
		await waitFor(() => {
			expect(workbenchPresetBtn.disabled).toBe(false);
		});
		fireEvent.click(workbenchPresetBtn);
		await waitFor(() => {
			expect(applyPresetSpy).toHaveBeenCalledTimes(1);
			expect(getSettingsSpy).toHaveBeenCalledWith("s-1");
		});

		const workbenchQrBindBtn = screen.getByTestId(
			NEXT_TESTIDS.workbenchQuickReplyBindBtn,
		) as HTMLButtonElement;
		await waitFor(() => {
			expect(workbenchQrBindBtn.disabled).toBe(false);
		});
		fireEvent.click(workbenchQrBindBtn);
		await waitFor(() => {
			expect(updateQrSpy).toHaveBeenCalledWith("qr-global", {
				scope: "story",
				scopeId: "s-1",
				enabled: true,
			});
			expect(mutatedSpy).toHaveBeenCalledTimes(1);
		});
	});

	it("返回预设库重新读取目标故事，读取失败不允许套用到旧目标", async () => {
		const store = createResourceStore({ defaultStaleTimeMs: 60000 });
		const studioApi = createAssetsApi(new HttpTransport());
		const story = {
			id: "new-story",
			title: "新航路",
			headNodeId: null,
			createdAt: "2026-01-01T00:00:00Z",
		};
		const list = vi
			.spyOn(studioApi, "listStories")
			.mockResolvedValueOnce([story])
			.mockRejectedValueOnce(new Error("读取失败"))
			.mockResolvedValue([]);
		store.seed(STUDIO_RESOURCE_KEYS.stories, []);
		store.seed(STUDIO_RESOURCE_KEYS.presets, SAMPLE_PRESETS);
		const show = () =>
			render(
				<StudioDepsContext.Provider value={{ api: studioApi, store }}>
					<PromptPresetStudio />
				</StudioDepsContext.Provider>,
			);
		const initial = show();
		await waitFor(() =>
			expect(
				(screen.getByLabelText("目标故事") as HTMLSelectElement).value,
			).toBe(story.id),
		);
		initial.unmount();
		show();
		const retry = await screen.findByRole("button", { name: "重新读取故事" });
		expect(
			(screen.getByTestId("studio-bind-story-btn") as HTMLButtonElement)
				.disabled,
		).toBe(true);
		fireEvent.click(retry);
		await screen.findByText("暂无故事");
		expect(list).toHaveBeenCalledTimes(3);
	});

	it("四大资产工作室支持选择目标故事、作用域筛选与「绑定并应用到当前故事」", async () => {
		const store = createResourceStore({ defaultStaleTimeMs: 60_000 });
		const studioApi: AssetsApi = createAssetsApi(new HttpTransport());

		const stories: StoryView[] = [
			{
				id: "s-1",
				title: "雾港",
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-1",
			},
		];
		const loreRes: LoreLibraryListResponse = {
			libraries: [
				{
					id: "lore-1",
					name: "雾港风物",
					description: "港口",
					entries: [],
					ext: {},
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		};
		const transformRes: TextTransformListResponse = {
			transforms: [
				{
					id: "tr-1",
					name: "折叠推理",
					findRegex: "<think>.*?</think>",
					replaceString: "",
					trimStrings: [],
					placement: ["display"],
					disabled: false,
					displayOnly: true,
					promptOnly: false,
					minDepth: null,
					maxDepth: null,
					macroMode: 0,
					sortOrder: 0,
					ext: {},
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		};

		store.seed(STUDIO_RESOURCE_KEYS.stories, stories);
		store.seed(STUDIO_RESOURCE_KEYS.presets, SAMPLE_PRESETS);
		store.seed(STUDIO_RESOURCE_KEYS.quickReplies, SAMPLE_QUICK_REPLIES);
		store.seed(STUDIO_RESOURCE_KEYS.loreLibraries, loreRes);
		store.seed(STUDIO_RESOURCE_KEYS.textTransforms, transformRes);

		vi.spyOn(studioApi, "listStories").mockResolvedValue(stories);
		vi.spyOn(studioApi, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(studioApi, "getPreset").mockResolvedValue(SAMPLE_PRESET_DETAIL);
		vi.spyOn(studioApi, "listQuickReplies").mockResolvedValue(
			SAMPLE_QUICK_REPLIES,
		);
		vi.spyOn(studioApi, "listLoreLibraries").mockResolvedValue(loreRes);
		vi.spyOn(studioApi, "listTextTransforms").mockResolvedValue(transformRes);
		const applyPresetSpy = vi
			.spyOn(studioApi, "applyStoryPreset")
			.mockResolvedValue(SAMPLE_PRESET_APPLY_RESULT);
		const updateQrSpy = vi
			.spyOn(studioApi, "updateQuickReplySet")
			.mockResolvedValue(SAMPLE_QUICK_REPLIES.sets[0]);
		vi.spyOn(studioApi, "listStoryLoreLibraries").mockResolvedValue({
			storyId: "s-1",
			links: [],
		});
		const bindLoreSpy = vi
			.spyOn(studioApi, "putStoryLoreLibraries")
			.mockResolvedValue({
				storyId: "s-1",
				links: [
					{
						storyId: "s-1",
						libraryId: "lore-1",
						enabled: true,
						priority: 0,
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
			});
		const updateTransformSpy = vi
			.spyOn(studioApi, "updateTextTransform")
			.mockResolvedValue(transformRes.transforms[0]);

		const wrap = (node: React.ReactNode) => (
			<MemoryRouter>
				<StudioDepsContext.Provider value={{ api: studioApi, store }}>
					<ToastProvider>{node}</ToastProvider>
				</StudioDepsContext.Provider>
			</MemoryRouter>
		);

		const view = render(wrap(<PromptPresetStudio />));
		const firstItem = () => {
			const el = view.container.querySelector(".studio-item");
			if (!el) throw new Error("找不到元素 .studio-item");
			return el;
		};

		const clickEnabledBindBtn = async () => {
			const btn = (await screen.findByTestId(
				"studio-bind-story-btn",
			)) as HTMLButtonElement;
			await waitFor(() => {
				expect(btn.disabled).toBe(false);
			});
			fireEvent.click(btn);
		};

		fireEvent.click(firstItem());
		await clickEnabledBindBtn();
		await waitFor(() => {
			expect(applyPresetSpy).toHaveBeenCalledWith(
				"s-1",
				expect.objectContaining({ name: "长篇悬疑预设" }),
			);
		});

		view.rerender(wrap(<QuickRepliesStudio />));
		expect(screen.getByTestId("studio-scope-filter")).toBeTruthy();
		fireEvent.click(firstItem());
		await clickEnabledBindBtn();
		await waitFor(() => {
			expect(updateQrSpy).toHaveBeenCalledWith(
				"qr-global",
				expect.objectContaining({
					scope: "story",
					scopeId: "s-1",
					enabled: true,
				}),
			);
		});

		view.rerender(wrap(<LoreLibrariesStudio />));
		fireEvent.click(firstItem());
		await clickEnabledBindBtn();
		await waitFor(() => {
			expect(bindLoreSpy).toHaveBeenCalledWith("s-1", {
				libraryId: "lore-1",
				enabled: true,
				priority: 0,
			});
		});

		view.rerender(wrap(<TextTransformsStudio />));
		expect(screen.getByTestId("studio-scope-filter")).toBeTruthy();
		fireEvent.click(firstItem());
		await clickEnabledBindBtn();
		await waitFor(() => {
			expect(updateTransformSpy).toHaveBeenCalledWith("tr-1", {
				disabled: false,
				ext: { storyIds: ["s-1"] },
			});
		});
	});
});
