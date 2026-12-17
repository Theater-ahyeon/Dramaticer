import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	GlobalPluginsView,
	ImageProvidersView,
	ImageWorkflowsView,
	NodeImage,
	NodeImageRecord,
	StageExpressionImportResult,
	StageExpressionsView,
	StageModeBackgroundActionResult,
	StageModeStateView,
	StoryBootstrapView,
	StorySettings,
	StoryVisualProfilesView,
	TtsFloorAttributionView,
	TtsStoryView,
} from "@dramaticer/protocol";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, syncAutoApi } from "../src/api";
import { stageExpressionsApi } from "../src/api/stage-expressions-api";
import { visualStageExtraApi } from "../src/api/visual-stage-extra-api";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextCompanionStageSlot } from "../src/shell/NextVisualStageSlot";
import { NextWorkbenchLoreTab } from "../src/shell/NextWorkbenchSlots";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

function makeFakeFile(name: string, bytes: Uint8Array, type = ""): File {
	return {
		name,
		type,
		size: bytes.byteLength,
		arrayBuffer: async () =>
			bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	} as unknown as File;
}

function stubSettingsQuietApis() {
	vi.spyOn(api, "getSyncOplog").mockResolvedValue({
		deviceId: "dev-vs",
		latestSeq: 0,
		latestHlc: "",
		entries: [],
	});
	vi.spyOn(syncAutoApi, "getSyncAutoStatus").mockResolvedValue({
		config: {
			enabled: false,
			hasPassphrase: false,
			debounceMs: 2_000,
			pollIntervalMs: 15_000,
			syncMediaOnPull: true,
			transport: null,
		},
		status: {
			enabled: false,
			running: false,
			state: "idle",
			deviceId: "dev-vs",
			transportKind: null,
			lastSyncAt: null,
			lastPushAt: null,
			lastPullAt: null,
			lastError: null,
			pendingConflictCount: 0,
			conflictRetryCount: 0,
			nextRetryAt: null,
			pushedSegments: 0,
			pulledSegments: 0,
			pushedBlobs: 0,
			pulledBlobs: 0,
		},
	});
	vi.spyOn(api.lan, "getStatus").mockResolvedValue({
		enabled: false,
		mode: "disabled",
		canManage: true,
		port: null,
		urls: [],
		activeTokenExpiresAt: null,
		activeSessions: 0,
		passwordEnabled: false,
		sessions: [],
	});
}

function makeBootstrap(visualPluginEnabled: boolean): StoryBootstrapView {
	return {
		story: {
			id: "s-vs-1",
			title: "雾港灯塔夜话",
			createdAt: "2026-01-01T00:00:00Z",
			headNodeId: "n-1",
			cardId: null,
		},
		settings: {
			storyId: "s-vs-1",
			turnMode: "fast",
			persona: "旅人",
			imageConfig: {
				mode: "off",
				workflowId: "",
				maxPerFloor: 1,
				minFloorsBetween: 3,
				trigger: "scene_end",
				recentPromptHistory: 3,
				replacementRules: [],
			},
		} as unknown as StorySettings,
		path: {
			storyId: "s-vs-1",
			headNodeId: "n-1",
			headRevision: 1,
			hasMore: false,
			nodes: [
				{
					id: "n-1",
					storyId: "s-vs-1",
					parentId: null,
					role: "assistant",
					raw: "雾气漫过石阶。\n林晚低声说道：「别靠近灯塔。」",
					createdAt: "2026-01-01T00:00:00Z",
					images: [],
				},
			],
		},
		floors: { floors: [] },
		direction: {
			wants: [],
			opens: [],
			pushDirections: [],
			canon: null,
		} as unknown as StoryBootstrapView["direction"],
		dock: {
			present: [{ name: "林晚", pageId: "ent-linwan" }],
		} as unknown as StoryBootstrapView["dock"],
		backgroundHealth: {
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
		},
		plugins: {
			storyId: "s-vs-1",
			profileId: "next-gen-native",
			scopeRevision: 1,
			profiles: [],
			plugins: visualPluginEnabled
				? [{ id: "native.visual-stage", enabled: true }]
				: [{ id: "native.visual-stage", enabled: false }],
			options: {},
			loreMigration: {
				totalCount: 0,
				migratedCount: 0,
				pendingCount: 0,
				migratedAt: null,
			},
		},
		activeTurn: { active: false, status: "idle", runId: null, mode: null },
		entities: [],
	} as unknown as StoryBootstrapView;
}

describe("W3-M2 按需视觉舞台与多角色配音（零首屏开销、真实立绘舞台、DNA 锁、生图与分段配音）", () => {
	const origVisualViewport = Object.getOwnPropertyDescriptor(
		window,
		"visualViewport",
	);
	const origAudio = Object.getOwnPropertyDescriptor(globalThis, "Audio");

	beforeEach(() => {
		Object.defineProperty(window, "visualViewport", {
			value: null,
			configurable: true,
			writable: true,
		});
	});

	afterEach(() => {
		if (origVisualViewport) {
			Object.defineProperty(window, "visualViewport", origVisualViewport);
		}
		if (origAudio) {
			Object.defineProperty(globalThis, "Audio", origAudio);
		}
		vi.restoreAllMocks();
	});

	it("默认关闭 native.visual-stage 时：Play 与工作台零视觉舞台 DOM、零假占位圆圈、零 visual-stage/TTS 请求", async () => {
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(makeBootstrap(false));
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });

		const getStageSpy = vi.spyOn(api, "getStoryStage");
		const getProfilesSpy = vi.spyOn(api, "getVisualProfiles");
		const getProvidersSpy = vi.spyOn(api, "getImageProviders");
		const getWorkflowsSpy = vi.spyOn(api, "getImageWorkflows");
		const getTtsSpy = vi.spyOn(api, "getStoryTts");
		const speakTtsSpy = vi.spyOn(api, "speakStoryTts");
		const listExprSpy = vi.spyOn(stageExpressionsApi, "listStageExpressions");

		const playView = render(
			<MemoryRouter initialEntries={["/stories/s-vs-1/play"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextPlayView storyId="s-vs-1" active />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		await waitFor(() => {
			expect(api.getStoryBootstrap).toHaveBeenCalled();
		});

		fireEvent.click(await playView.findByTestId(NEXT_TESTIDS.topbarMoreBtn));
		expect(playView.queryByTestId(NEXT_TESTIDS.companionToggleBtn)).toBeNull();
		expect(playView.queryByTestId("companion-stage")).toBeNull();
		expect(playView.queryByTestId(NEXT_TESTIDS.visualStageDrawer)).toBeNull();
		expect(playView.queryByTestId("visual-stage-workbench")).toBeNull();

		const wbView = render(
			<ToastProvider>
				<NextWorkbenchLoreTab
					storyId="s-vs-1"
					settings={makeBootstrap(false).settings}
					lore={null}
					onChangeMode={() => {}}
				/>
			</ToastProvider>,
		);

		expect(
			wbView.queryByTestId(NEXT_TESTIDS.workbenchVisualStageToggleBtn),
		).toBeNull();
		expect(wbView.queryByTestId("visual-stage-workbench")).toBeNull();

		expect(getStageSpy).not.toHaveBeenCalled();
		expect(getProfilesSpy).not.toHaveBeenCalled();
		expect(getProvidersSpy).not.toHaveBeenCalled();
		expect(getWorkflowsSpy).not.toHaveBeenCalled();
		expect(getTtsSpy).not.toHaveBeenCalled();
		expect(speakTtsSpy).not.toHaveBeenCalled();
		expect(listExprSpy).not.toHaveBeenCalled();
	});

	it("开启 native.visual-stage 后：显示真实表情立绘、懒加载工坊并完成 DNA 锁/NAI-ComfyUI 生图/表情导入/多角色 TTS 合成", async () => {
		const createdUrls: string[] = [];
		const revokedUrls: string[] = [];
		vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
			const u = `blob:tts-${createdUrls.length + 1}`;
			createdUrls.push(u);
			return u;
		});
		vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => {
			revokedUrls.push(u);
		});
		Object.defineProperty(globalThis, "Audio", {
			configurable: true,
			writable: true,
			value: class FakeAudio {
				onended: (() => void) | null = null;
				onerror: (() => void) | null = null;
				play() {
					queueMicrotask(() => this.onended?.());
					return Promise.resolve();
				}
				pause() {}
			},
		});

		stubSettingsQuietApis();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 1024,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		vi.spyOn(api, "updateGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "native.visual-stage": true },
		} as unknown as GlobalPluginsView);

		const boot = makeBootstrap(true);
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(boot);

		const stageView: StageModeStateView = {
			enabled: true,
			storyId: "s-vs-1",
			nodeId: "n-1",
			sceneKey: "harbor-rain",
			location: "雾港灯塔",
			weather: "细雨",
			atmosphere: "rain",
			moodTag: "rain",
			sceneSummary: null,
			sceneReviewNodeId: null,
			activeBackground: {
				id: "bg-1",
				storyId: "s-vs-1",
				sceneKey: "harbor-rain",
				location: "雾港灯塔",
				moodTag: "rain",
				promptSummary: "雾港灯塔, rain",
				mediaPath: "bg/1.png",
				mediaUrl: "/api/stories/s-vs-1/stage/background/bg-1/file",
				sourceNodeId: "n-1",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			},
			availableBackgrounds: [],
			characters: [
				{
					name: "林晚",
					entityId: "ent-linwan",
					portraitUrl: "/api/stories/s-vs-1/media/portrait/linwan::serious",
					outfit: "深青风衣",
					mood: "serious",
					posture: null,
					status: null,
					injuries: null,
					surfaceAttitude: null,
					lockedFields: ["hair"],
				},
			],
			pendingBackgroundJob: false,
		};
		vi.spyOn(api, "getStoryStage").mockResolvedValue(stageView);

		const profilesState: StoryVisualProfilesView = {
			storyId: "s-vs-1",
			profiles: [
				{
					storyId: "s-vs-1",
					character: "林晚",
					source: "player",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
					profile: {
						character: "林晚",
						base: ["black long hair", "amber eyes"],
						defaultOutfit: "深青风衣",
						outfitPath: null,
						negative: ["lowres"],
						seed: 42,
						backends: {},
						locked: false,
						lockedFields: ["hair"],
						slots: {
							face: {
								front: { clothed: [], bare: [] },
								back: { clothed: [], bare: [] },
							},
							upper: {
								front: { clothed: [], bare: [] },
								back: { clothed: [], bare: [] },
							},
							full: {
								front: { clothed: [], bare: [] },
								back: { clothed: [], bare: [] },
							},
						},
					},
				},
			],
		};
		vi.spyOn(api, "getVisualProfiles").mockResolvedValue(profilesState);
		const saveProfilesSpy = vi
			.spyOn(api, "saveVisualProfiles")
			.mockImplementation(async (_sid, nextProfiles) => ({
				storyId: "s-vs-1",
				profiles: nextProfiles.map((p) => ({
					storyId: "s-vs-1",
					character: p.character,
					profile: p,
					source: "player" as const,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:01:00Z",
				})),
			}));

		vi.spyOn(api, "getImageProviders").mockResolvedValue({
			providers: [
				{
					id: "nai-1",
					api: "novelai",
					baseUrl: "https://example.invalid/novelai",
					configured: true,
					timeoutMs: 30000,
					pollIntervalMs: 0,
				},
				{
					id: "comfy-1",
					api: "comfyui",
					baseUrl: "http://127.0.0.1:8188",
					configured: true,
					timeoutMs: 30000,
					pollIntervalMs: 1000,
				},
			],
		} satisfies ImageProvidersView);
		vi.spyOn(api, "getImageWorkflows").mockResolvedValue({
			workflows: [
				{
					id: "wf-nai",
					name: "NAI V4.5 叙事",
					provider: "nai-1",
					kind: "novelai",
					slots: null,
					payload: {} as never,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
				{
					id: "wf-comfy",
					name: "ComfyUI 纸墨插画",
					provider: "comfy-1",
					kind: "comfyui",
					slots: {} as never,
					payload: {} as never,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		} satisfies ImageWorkflowsView);
		const nodeImagesState: NodeImage[] = [];
		vi.spyOn(api, "getNodeImages").mockImplementation(async () => ({
			nodeId: "n-1",
			images: [...nodeImagesState],
		}));
		const updateSettingsSpy = vi
			.spyOn(api, "updateSettings")
			.mockImplementation(
				async (_sid, patch) =>
					({
						...boot.settings,
						...patch,
					}) as StorySettings,
			);
		const genImageSpy = vi
			.spyOn(visualStageExtraApi, "generateNodeImage")
			.mockImplementation(async (_nid, req) => {
				nodeImagesState.push({
					id: "img-1",
					nodeId: "n-1",
					ordinal: 1,
					status: "failed",
					url: null,
					width: null,
					height: null,
					error: "ComfyUI 队列繁忙",
					insertAfterParagraph: null,
					title: req.scene,
					prompt: req.scene,
					negativePrompt: null,
					workflowId: "wf-comfy",
					seed: 123,
				});
				return {
					id: "img-1",
					storyId: "s-vs-1",
					nodeId: "n-1",
					ordinal: 1,
					status: "pending",
					request: req,
					prompt: null,
					negativePrompt: null,
					insertAfterParagraph: null,
					title: null,
					organizerResult: null,
					promptEdited: false,
					workflowId: "wf-comfy",
					seed: 123,
					attempts: 0,
					fileName: null,
					mediaType: null,
					width: null,
					height: null,
					error: null,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				} satisfies NodeImageRecord;
			});
		const retryImageSpy = vi
			.spyOn(api, "retryImage")
			.mockImplementation(async (imageId) => {
				nodeImagesState[0] = {
					...nodeImagesState[0],
					status: "done",
					url: `/api/images/${imageId}/file`,
					error: null,
				};
				return {} as NodeImageRecord;
			});

		const exprState: StageExpressionsView = {
			storyId: "s-vs-1",
			totalExpressions: 1,
			characters: [
				{
					characterName: "林晚",
					defaultPortraitUrl: null,
					expressions: [
						{
							characterName: "林晚",
							emotion: "serious",
							mediaName: "林晚::serious",
							url: "/api/stories/s-vs-1/media/portrait/linwan::serious",
							mediaType: "image/png",
							byteSize: 128,
							source: "pack",
							createdAt: "2026-01-01T00:00:00Z",
						},
					],
				},
			],
		};
		vi.spyOn(stageExpressionsApi, "listStageExpressions").mockResolvedValue(
			exprState,
		);
		const importExprSpy = vi
			.spyOn(stageExpressionsApi, "importStageExpressions")
			.mockResolvedValue({
				storyId: "s-vs-1",
				characterName: "林晚",
				imported: [],
				skipped: [],
			} satisfies StageExpressionImportResult);
		const activeBg = stageView.activeBackground;
		if (!activeBg) throw new Error("missing activeBackground");
		const bgGenSpy = vi
			.spyOn(api, "saveStoryStageBackground")
			.mockResolvedValue({
				storyId: "s-vs-1",
				asset: activeBg,
				jobEnqueued: true,
			} satisfies StageModeBackgroundActionResult);

		let ttsView: TtsStoryView = {
			storyId: "s-vs-1",
			characters: [{ entityId: "ent-linwan", name: "林晚", aliases: [] }],
			settings: {
				enabled: true,
				mode: "endpoint",
				narrator: { voice: "narrator-zh", rate: 1, pitch: 1, lang: "zh-CN" },
				characters: [],
				endpoint: {
					baseUrl: "http://127.0.0.1:9880/v1/audio/speech",
					model: "gpt-sovits",
					apiKeyRef: "",
					responseFormat: "mp3",
					allowLocalhost: true,
				},
			},
		};
		vi.spyOn(api, "getStoryTts").mockImplementation(async () => ttsView);
		const saveTtsSpy = vi
			.spyOn(api, "saveStoryTts")
			.mockImplementation(async (_sid, req) => {
				ttsView = { ...ttsView, settings: req.settings };
				return ttsView;
			});
		const attrTtsSpy = vi.spyOn(api, "attributeStoryTts").mockResolvedValue({
			storyId: "s-vs-1",
			nodeId: "n-1",
			paragraphs: [
				{
					paragraphIndex: 1,
					text: "雾气漫过石阶。",
					speakerKind: "narrator",
					speakerName: "旁白",
					entityId: null,
					isDialogue: false,
				},
				{
					paragraphIndex: 2,
					text: "林晚低声说道：「别靠近灯塔。」",
					speakerKind: "character",
					speakerName: "林晚",
					entityId: "ent-linwan",
					isDialogue: true,
				},
			],
		} satisfies TtsFloorAttributionView);
		const speakTtsSpy = vi
			.spyOn(api, "speakStoryTts")
			.mockResolvedValue(
				new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }),
			);

		// 1. 设置页切换开启 native.visual-stage
		const settingsView = render(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const vsToggle = await settingsView.findByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.visual-stage`,
		);
		expect(vsToggle.getAttribute("aria-checked")).toBe("false");
		fireEvent.click(vsToggle);
		await waitFor(() => {
			expect(vsToggle.getAttribute("aria-checked")).toBe("true");
		});
		expect(localStorage.getItem("dramaticer.onDemandModules")).toBeNull();
		settingsView.unmount();

		// 2. Play 视图打开伴侣/视觉舞台，验证真实表情立绘而非占位圆圈
		render(
			<MemoryRouter initialEntries={["/stories/s-vs-1/play"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextPlayView storyId="s-vs-1" active />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		fireEvent.click(await screen.findByTestId(NEXT_TESTIDS.topbarMoreBtn));
		const companionBtn = await screen.findByTestId(
			NEXT_TESTIDS.companionToggleBtn,
		);
		fireEvent.click(companionBtn);
		expect(screen.queryByTestId(NEXT_TESTIDS.topbarMorePopover)).toBeNull();

		const stageEl = await screen.findByTestId("companion-stage");
		await waitFor(() => {
			expect(stageEl.querySelectorAll(".companion-sprite")).toHaveLength(1);
		});
		expect(
			stageEl.querySelector(".companion-sprite")?.getAttribute("src"),
		).toBe("/api/stories/s-vs-1/media/portrait/linwan::serious");
		expect(stageEl.querySelectorAll(".companion-monogram")).toHaveLength(0);

		// 3. 打开懒加载 VisualStageWorkbench
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.visualStageOpenBtn));
		const workbench = await screen.findByTestId("visual-stage-workbench");
		const wb = within(workbench);

		// 3a. Visual DNA & lockedFields 编辑保存
		fireEvent.change(await wb.findByTestId("visual-dna-base-input"), {
			target: { value: "black long hair, amber eyes, rain coat" },
		});
		fireEvent.click(wb.getByTestId("visual-dna-lock-outfit"));
		fireEvent.click(wb.getByTestId("visual-dna-save-btn"));
		await waitFor(() => {
			expect(saveProfilesSpy).toHaveBeenCalledTimes(1);
		});
		expect(saveProfilesSpy.mock.calls[0]?.[1]?.[0]?.lockedFields).toEqual([
			"hair",
			"outfit",
		]);
		expect(saveProfilesSpy.mock.calls[0]?.[1]?.[0]?.base).toEqual([
			"black long hair",
			"amber eyes",
			"rain coat",
		]);

		// 3b. NAI / ComfyUI 生图与真实错误/重试流
		fireEvent.click(wb.getByTestId("visual-stage-tab-imagegen"));
		fireEvent.change(await wb.findByTestId("visual-workflow-select"), {
			target: { value: "wf-comfy" },
		});
		fireEvent.change(wb.getByTestId("visual-scene-prompt-input"), {
			target: { value: "雨夜灯塔石阶" },
		});
		fireEvent.click(wb.getByTestId("visual-generate-image-btn"));

		await waitFor(() => {
			expect(updateSettingsSpy).toHaveBeenCalledWith("s-vs-1", {
				imageConfig: expect.objectContaining({
					mode: "manual",
					workflowId: "wf-comfy",
				}),
			});
			expect(genImageSpy).toHaveBeenCalledWith("n-1", {
				scene: "雨夜灯塔石阶",
				shot: "medium",
			});
		});
		const imgCard = await wb.findByTestId("visual-node-image-img-1");
		expect(imgCard.textContent).toContain("ComfyUI 队列繁忙");
		fireEvent.click(within(imgCard).getByRole("button", { name: "重试" }));
		await waitFor(() => {
			expect(retryImageSpy).toHaveBeenCalledWith("img-1");
			expect(imgCard.textContent).toContain("已完成");
		});

		// 3c. 表情立绘导入与背景生成
		fireEvent.click(wb.getByTestId("visual-stage-tab-expressions"));
		fireEvent.change(await wb.findByTestId("visual-expr-char-input"), {
			target: { value: "林晚" },
		});
		fireEvent.change(wb.getByTestId("visual-expr-import-input"), {
			target: {
				files: [
					makeFakeFile(
						"happy.png",
						new Uint8Array([137, 80, 78, 71]),
						"image/png",
					),
				],
			},
		});
		await waitFor(() => {
			expect(importExprSpy).toHaveBeenCalledWith("s-vs-1", {
				characterName: "林晚",
				files: [
					expect.objectContaining({
						fileName: "happy.png",
						dataBase64: expect.any(String),
					}),
				],
			});
		});
		fireEvent.click(wb.getByTestId("visual-stage-bg-generate-btn"));
		await waitFor(() => {
			expect(bgGenSpy).toHaveBeenCalledTimes(1);
		});

		// 3d. 多角色 TTS 配置、归因与真实音频合成播放
		fireEvent.click(wb.getByTestId("visual-stage-tab-tts"));
		const ttsEnabledCheck = (await wb.findByTestId(
			"visual-tts-enabled-check",
		)) as HTMLInputElement;
		if (!ttsEnabledCheck.checked) fireEvent.click(ttsEnabledCheck);
		fireEvent.change(wb.getByTestId("visual-tts-char-voice-input"), {
			target: { value: "voice-linwan-1" },
		});
		fireEvent.click(wb.getByTestId("visual-tts-char-bind-btn"));
		fireEvent.click(wb.getByTestId("visual-tts-save-btn"));
		await waitFor(() => {
			expect(saveTtsSpy).toHaveBeenCalledWith("s-vs-1", {
				settings: expect.objectContaining({
					enabled: true,
					characters: [
						expect.objectContaining({
							entityId: "ent-linwan",
							characterName: "林晚",
							config: expect.objectContaining({ voice: "voice-linwan-1" }),
						}),
					],
				}),
			});
		});

		fireEvent.click(wb.getByTestId("visual-tts-attribute-btn"));
		await waitFor(() => {
			expect(attrTtsSpy).toHaveBeenCalledWith("s-vs-1", { nodeId: "n-1" });
		});
		fireEvent.click(await wb.findByTestId("visual-tts-speak-seg-2"));
		await waitFor(() => {
			expect(speakTtsSpy).toHaveBeenCalledWith(
				"s-vs-1",
				expect.objectContaining({
					text: "林晚低声说道：「别靠近灯塔。」",
					speakerKind: "character",
					speakerName: "林晚",
					entityId: "ent-linwan",
				}),
				expect.any(Object),
			);
			expect(createdUrls.length).toBe(1);
			expect(revokedUrls).toEqual(createdUrls);
		});
	});

	it("D2 分层、懒加载边界、零假音频路径与零硬编码色值门禁", () => {
		for (const rel of [
			"../src/features/visual-stage/VisualStageWorkbench.tsx",
			"../src/features/visual-stage/VisualDnaTab.tsx",
			"../src/features/visual-stage/VisualImageGenTab.tsx",
			"../src/features/visual-stage/VisualWorkflowTemplateForm.tsx",
			"../src/features/visual-stage/VisualExpressionStageTab.tsx",
			"../src/features/visual-stage/VisualTtsTab.tsx",
		]) {
			const src = readFileSync(resolve(import.meta.dirname, rel), "utf8");
			expect(src, rel).not.toMatch(/from\s+["'][^"']*shell\//);
			expect(src, rel).not.toMatch(/\/audio\/[^"']+\.(?:mp3|wav|ogg)/);
		}

		for (const rel of [
			"../src/shell/NextVisualStageSlot.tsx",
			"../src/shell/NextWorkbenchSlots.tsx",
		]) {
			const src = readFileSync(resolve(import.meta.dirname, rel), "utf8");
			expect(src, rel).toContain("lazy(");
			expect(src, rel).toContain("VisualStageWorkbench");
			expect(src, rel).not.toMatch(
				/import\s*\{[^}]*VisualStageWorkbench[^}]*\}\s*from/,
			);
		}

		const css = readFileSync(
			resolve(
				import.meta.dirname,
				"../src/features/visual-stage/visual-stage.css",
			),
			"utf8",
		);
		expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(css).not.toMatch(/backdrop-filter/);
	});

	it("native.mcp 开关不触发 Cordis 全局插件接口；旧缓存 serverVisualStageEnabled=false 打开工坊前先幂等同步服务端开关", async () => {
		stubSettingsQuietApis();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 1024,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		const updateGlobalSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockResolvedValue({
				plugins: [],
				switches: { "native.visual-stage": true },
			} as unknown as GlobalPluginsView);
		const updateStoryPluginsSpy = vi
			.spyOn(api, "updateStoryPlugins")
			.mockResolvedValue({
				storyId: "s-vs-sync",
				profileId: "next-gen-native",
				scopeRevision: 2,
				profiles: [],
				plugins: [],
				options: {},
			} as unknown as Awaited<ReturnType<typeof api.updateStoryPlugins>>);
		const getProfilesSpy = vi
			.spyOn(api, "getVisualProfiles")
			.mockResolvedValue({
				storyId: "s-vs-sync",
				profiles: [],
			} as unknown as StoryVisualProfilesView);
		vi.spyOn(api, "getPath").mockResolvedValue({
			storyId: "s-vs-sync",
			headNodeId: null,
			headRevision: 1,
			hasMore: false,
			nodes: [],
		} as unknown as Awaited<ReturnType<typeof api.getPath>>);
		vi.spyOn(api, "listPresets").mockResolvedValue({
			presets: [],
		} as unknown as Awaited<ReturnType<typeof api.listPresets>>);
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({
			sets: [],
		} as unknown as Awaited<ReturnType<typeof api.listQuickReplies>>);

		const settingsView = render(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		fireEvent.click(
			await settingsView.findByTestId(
				`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.mcp`,
			),
		);
		expect(updateGlobalSpy).not.toHaveBeenCalled();

		fireEvent.click(
			settingsView.getByTestId(
				`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.visual-stage`,
			),
		);
		await waitFor(() => {
			expect(updateGlobalSpy).toHaveBeenCalledWith({
				switches: { "native.visual-stage": true },
			});
		});

		const wbView = render(
			<ToastProvider>
				<NextWorkbenchLoreTab
					storyId="s-vs-sync"
					settings={makeBootstrap(false).settings}
					lore={null}
					plugins={[{ id: "native.visual-stage", enabled: true }]}
					serverVisualStageEnabled={false}
					onChangeMode={() => {}}
				/>
			</ToastProvider>,
		);

		fireEvent.click(
			await wbView.findByTestId(NEXT_TESTIDS.workbenchVisualStageToggleBtn),
		);
		await wbView.findByTestId("visual-stage-workbench");

		await waitFor(() => {
			expect(updateStoryPluginsSpy).toHaveBeenCalledWith("s-vs-sync", {
				switches: { "native.visual-stage": true },
			});
			expect(getProfilesSpy).toHaveBeenCalledWith("s-vs-sync");
		});
	});

	it("视觉工坊首次同步开关失败时显示错误、不展开且保持关闭", async () => {
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		const updateStoryPluginsSpy = vi
			.spyOn(api, "updateStoryPlugins")
			.mockRejectedValue(new Error("同步视觉舞台开关失败"));

		const wbView = render(
			<ToastProvider>
				<NextWorkbenchLoreTab
					storyId="s-vs-sync"
					settings={makeBootstrap(false).settings}
					lore={null}
					plugins={[{ id: "native.visual-stage", enabled: true }]}
					serverVisualStageEnabled={false}
					onChangeMode={() => {}}
				/>
			</ToastProvider>,
		);

		const toggle = await wbView.findByTestId(
			NEXT_TESTIDS.workbenchVisualStageToggleBtn,
		);
		fireEvent.click(toggle);
		await waitFor(() => {
			expect(updateStoryPluginsSpy).toHaveBeenCalledWith("s-vs-sync", {
				switches: { "native.visual-stage": true },
			});
			expect(wbView.getByText("同步视觉舞台开关失败")).toBeTruthy();
		});
		expect(wbView.queryByTestId("visual-stage-workbench")).toBeNull();
		expect(toggle.textContent).toBe("打开视觉工坊");
		expect(wbView.queryByText("收起视觉工坊")).toBeNull();
	});

	it("Play 视图视觉工坊首次同步失败时显示错误、不展开且保持关闭", async () => {
		const updateStoryPluginsSpy = vi
			.spyOn(api, "updateStoryPlugins")
			.mockRejectedValue(new Error("同步视觉舞台开关失败"));

		const view = render(
			<ToastProvider>
				<NextCompanionStageSlot
					open
					visualStageEnabled
					serverVisualStageEnabled={false}
					storyId="s-vs-sync"
					sceneTitle="雨夜灯塔"
					cast={[]}
					hasVisualAssets={false}
					lastFloorRaw={null}
				/>
			</ToastProvider>,
		);

		const toggle = await view.findByTestId(NEXT_TESTIDS.visualStageOpenBtn);
		fireEvent.click(toggle);
		await waitFor(() => {
			expect(updateStoryPluginsSpy).toHaveBeenCalledWith("s-vs-sync", {
				switches: { "native.visual-stage": true },
			});
			expect(view.getByText("同步视觉舞台开关失败")).toBeTruthy();
		});
		expect(view.queryByTestId("visual-stage-workbench")).toBeNull();
		expect(toggle.textContent).toContain("视觉工坊（DNA");
		expect(view.queryByText("收起视觉工坊")).toBeNull();
	});
});
