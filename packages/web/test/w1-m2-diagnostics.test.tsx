import { DEFAULT_STORY_SETTINGS_VALUES } from "@dramaticer/core";
import {
	DEFAULT_IMAGE_CONFIG,
	type StoryBootstrapView,
	type StoryCompatDiagnosticView,
	type StorySandboxView,
	type StorySettings,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, storyDiagnosticsApi } from "../src/api";
import { loadRuntimeComputeProfile } from "../src/lib/compute-profile";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextWorkbench } from "../src/shell/NextWorkbench";
import { NextWorkbenchDiagnosticsSlot } from "../src/shell/NextWorkbenchSlots";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

import { MiniDocument, MiniElement, MiniNode } from "./helpers/mini-dom";

function installMiniDom() {
	const store = new Map<string, string>();
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLIFrameElement: globalThis.HTMLIFrameElement,
		HTMLStyleElement: globalThis.HTMLStyleElement,
		Node: globalThis.Node,
		localStorage: globalThis.localStorage,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const doc = new MiniDocument();
	const winListeners = new Map<string, Set<EventListener>>();
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/stories/s-diag" },
		innerWidth: 1440,
		innerHeight: 900,
		visualViewport: null,
		matchMedia: () => ({
			matches: false,
			media: "",
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
		}),
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
		addEventListener: (type: string, fn: EventListener) => {
			let set = winListeners.get(type);
			if (!set) {
				set = new Set();
				winListeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener: (type: string, fn: EventListener) => {
			winListeners.get(type)?.delete(fn);
		},
		dispatchEvent: () => true,
		navigator: { userAgent: "vitest" },
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		HTMLStyleElement: MiniElement,
		Node: MiniNode,
	};
	doc.defaultView = win;
	const localStorageMock: Storage = {
		get length() {
			return store.size;
		},
		clear: () => store.clear(),
		getItem: (k) => store.get(k) ?? null,
		key: (i) => [...store.keys()][i] ?? null,
		removeItem: (k) => {
			store.delete(k);
		},
		setItem: (k, v) => {
			store.set(k, v);
		},
	};
	Object.assign(globalThis, {
		window: win,
		document: doc,
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		HTMLStyleElement: MiniElement,
		Node: MiniNode,
		localStorage: localStorageMock,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		localStorageMock,
		restore: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function byTestId(root: MiniNode, testId: string): MiniElement {
	const walk = (node: MiniNode): MiniElement | null => {
		if (
			node instanceof MiniElement &&
			node.getAttribute("data-testid") === testId
		) {
			return node;
		}
		for (const child of node.childNodes) {
			const hit = walk(child);
			if (hit) return hit;
		}
		return null;
	};
	const found = walk(root);
	if (!found) throw new Error(`找不到元素 data-testid="${testId}"`);
	return found;
}

async function clickEl(el: MiniElement): Promise<void> {
	await act(async () => {
		for (const key of Object.keys(el)) {
			if (key.startsWith("__reactProps$")) {
				const props = (
					el as unknown as Record<string, { onClick?: (e: unknown) => void }>
				)[key];
				if (props?.onClick) {
					props.onClick({
						target: el,
						currentTarget: el,
						preventDefault: () => {},
						stopPropagation: () => {},
					});
					await Promise.resolve();
					await Promise.resolve();
					return;
				}
			}
		}
		el.dispatchEvent({ type: "click" });
	});
}

const SAMPLE_SETTINGS: StorySettings = {
	...DEFAULT_STORY_SETTINGS_VALUES,
	storyId: "s-diag",
	cardName: "雾港测试卡",
	characterPrompt: null,
	persona: "冷静的码头调查员",
	templateId: null,
	model: null,
	temperature: 0.8,
	maxTokens: 2048,
	turnMode: "fast",
	viewpoint: null,
	imageConfig: DEFAULT_IMAGE_CONFIG,
	updatedAt: "2026-12-13T00:00:00.000Z",
};

const SAMPLE_SANDBOX_VIEW: StorySandboxView = {
	storyId: "s-diag",
	allowedDomains: ["cdn.example.org"],
	allowedDomainGroups: { media: [], cdn: ["cdn.example.org"], api: [] },
	detectedDomains: ["cdn.example.org"],
	detectedDomainSuggestions: [],
	grantedCapabilities: ["writeState"],
	sandboxEnabled: true,
	allowDynamicEval: false,
	renderers: [],
};

const VIEW_TIER2: StoryCompatDiagnosticView = {
	storyId: "s-diag",
	tier: "tier2_limited",
	tierLabel: "受限运行",
	summaryLines: [
		"运行状态：受限运行（当前档位：原生模式，版本 r2）",
		"卡片资产：检测到 2 段扩展脚本、3 条显示规则，另有 1 个公共资源待放行。",
		"可逆建议：可随时在下方一键热切换运行档位，绝不修改楼层原文或丢失已导入资产。",
	],
	currentProfileId: "next-gen-native",
	rawCordisProfileId: "next-gen-native",
	recommendedProfileId: "st-full-compat",
	scopeRevision: 2,
	hasCardFrontend: true,
	sandboxEnabled: false,
	regexRuleCount: 3,
	scriptCount: 2,
	unsupportedItems: [
		{
			code: "xiaobaix-tasks-not-executed",
			title: "检测到定时任务扩展（仅记录不执行）",
			detail: "定时任务扩展已标记为暂不支持",
			severity: "warning",
		},
	],
	actionHints: [
		{
			kind: "switch-profile",
			label: "切换为「酒馆全兼容」",
			description: "推荐使用酒馆全兼容",
			targetProfileId: "st-full-compat",
		},
		{
			kind: "trust-public-assets",
			label: "启用原卡界面并放行公共资源",
			description: "安全放行公共资源域名",
			domains: ["cdn.example.org"],
		},
		{
			kind: "authorize-sandbox",
			label: "授权扩展脚本",
			description: "授予 writeState 权限",
			capability: "writeState",
		},
		{
			kind: "configure-channel",
			label: "配置模型渠道",
			description: "前往模型渠道设置",
		},
	],
	pendingPublicDomains: ["cdn.example.org"],
	pendingApiDomains: [],
	missingCapabilities: ["writeState"],
	channelsConfigured: true,
	updatedAt: "2026-12-13T00:00:00.000Z",
};

const VIEW_TIER1: StoryCompatDiagnosticView = {
	...VIEW_TIER2,
	tier: "tier1_ok",
	tierLabel: "完全就绪",
	currentProfileId: "st-full-compat",
	rawCordisProfileId: "full-st-verbatim",
	scopeRevision: 3,
	sandboxEnabled: true,
	unsupportedItems: [],
	pendingPublicDomains: [],
	missingCapabilities: [],
	actionHints: [],
	summaryLines: [
		"运行状态：完全就绪（当前档位：酒馆全兼容，版本 r3）",
		"卡片资产：检测到 2 段扩展脚本、3 条显示规则。",
		"可逆建议：可随时在下方一键热切换运行档位，绝不修改楼层原文或丢失已导入资产。",
	],
};

describe("W1-M2 检视器导入体检与 Cordis 模式热切换 UI", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("在工作台检视器槽位静态渲染导入体检与模式卡且不依赖 NextShellProvider", () => {
		const html = renderToStaticMarkup(
			<ToastProvider>
				<OverlayStackProvider>
					<NextWorkbench
						storyId="s-diag"
						storyTitle="雾港测试卡"
						headNodeId="n-1"
						open
						activeTab="inspector"
						isDesktop
						isStreaming={false}
						settings={SAMPLE_SETTINGS}
						direction={null}
						onClose={() => {}}
						onSelectTab={() => {}}
						onSwitchHead={() => {}}
						onChangeMode={() => {}}
						onToggleStateLock={async () => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);
		expect(html).toContain(NEXT_TESTIDS.workbenchDiagnosticsSlot);
		expect(html).toContain(NEXT_TESTIDS.workbenchDiagnosticsCard);
		expect(html).toContain("导入体检与模式卡");
	});

	it("展示三层状态、暂不支持提示，并支持一键热切换档位、一键修复动作与后台算力档位选择", async () => {
		const env = installMiniDom();
		const getDiagSpy = vi
			.spyOn(storyDiagnosticsApi, "getStoryDiagnostics")
			.mockResolvedValueOnce(VIEW_TIER2)
			.mockResolvedValue(VIEW_TIER1);
		const switchSpy = vi
			.spyOn(storyDiagnosticsApi, "switchStoryCompatProfile")
			.mockResolvedValue(VIEW_TIER1);
		const trustSpy = vi
			.spyOn(api, "trustSandboxPublicAssets")
			.mockResolvedValue({
				sandbox: SAMPLE_SANDBOX_VIEW,
				sandboxEnabled: true,
				allowedMedia: [],
				allowedCdn: ["cdn.example.org"],
				skippedApiDomains: [],
			});
		const capSpy = vi
			.spyOn(api, "updateSandboxCapability")
			.mockResolvedValue(SAMPLE_SANDBOX_VIEW);
		const getSettingsSpy = vi
			.spyOn(api, "getSettings")
			.mockResolvedValue(SAMPLE_SETTINGS);
		const onSettingsUpdated = vi.fn();
		const onConfigureChannel = vi.fn();

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextWorkbenchDiagnosticsSlot
							storyId="s-diag"
							settings={SAMPLE_SETTINGS}
							onSettingsUpdated={onSettingsUpdated}
							onConfigureChannel={onConfigureChannel}
						/>
					</ToastProvider>,
				);
			});
			await act(async () => {
				await Promise.resolve();
				await Promise.resolve();
			});

			expect(getDiagSpy).toHaveBeenCalledWith("s-diag");
			const card = byTestId(container, NEXT_TESTIDS.workbenchDiagnosticsCard);
			expect(card.textContent).toContain("受限运行 · r2");
			expect(card.textContent).toContain("检测到定时任务扩展（仅记录不执行）");

			// 1. 点击配置模型渠道提示
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.diagnosticsActionHintPrefix}configure-channel`,
				),
			);
			expect(onConfigureChannel).toHaveBeenCalledTimes(1);

			// 2. 点击授权扩展脚本提示
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.diagnosticsActionHintPrefix}authorize-sandbox`,
				),
			);
			expect(capSpy).toHaveBeenCalledWith("s-diag", "writeState", true);

			// 3. 重新渲染一个 Tier2 卡测试放行公共资源与一键热切换档位
			getDiagSpy.mockResolvedValueOnce(VIEW_TIER2);
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextWorkbenchDiagnosticsSlot
							storyId="s-diag-2"
							settings={SAMPLE_SETTINGS}
							onSettingsUpdated={onSettingsUpdated}
							onConfigureChannel={onConfigureChannel}
						/>
					</ToastProvider>,
				);
			});
			await act(async () => {
				await Promise.resolve();
				await Promise.resolve();
			});

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.diagnosticsActionHintPrefix}trust-public-assets`,
				),
			);
			expect(trustSpy).toHaveBeenCalledWith("s-diag-2", {
				domains: ["cdn.example.org"],
			});

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}st-full-compat`,
				),
			);
			expect(switchSpy).toHaveBeenCalledWith("s-diag-2", "st-full-compat");
			expect(getSettingsSpy).toHaveBeenCalled();
			expect(onSettingsUpdated).toHaveBeenCalled();
			expect(
				byTestId(container, NEXT_TESTIDS.diagnosticsTierBadge).textContent,
			).toContain("完全就绪 · r3");

			// 4. 切换后台算力档位（I11 手动切换）
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.diagnosticsComputeProfilePrefix}rich`,
				),
			);
			expect(loadRuntimeComputeProfile("s-diag-2", env.localStorageMock)).toBe(
				"rich",
			);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("热切换至 native-brain-st-ui / st-full-compat 或放行公共资源后无需刷新即激活原卡前端（回归 F2）", async () => {
		const env = installMiniDom();
		const baseBoot: StoryBootstrapView = {
			story: {
				id: "s-diag-hot",
				title: "热切换测试卡",
				createdAt: "2026-12-13T00:00:00.000Z",
				headNodeId: "n-1",
			},
			settings: {
				...SAMPLE_SETTINGS,
				storyId: "s-diag-hot",
				pluginOverrides: {
					switches: {
						"native.stage-panel": true,
						"compat.st-card-sandbox": false,
						"compat.st-mvu": false,
					},
					config: {},
				},
			},
			features: {
				storyId: "s-diag-hot",
				tier: "lite",
				groups: [],
			},
			path: {
				storyId: "s-diag-hot",
				headNodeId: "n-1",
				headRevision: 1,
				hasMore: false,
				nodes: [
					{
						id: "n-1",
						storyId: "s-diag-hot",
						parentId: null,
						role: "assistant",
						raw: "第一楼正文",
						createdAt: "2026-12-13T00:00:00.000Z",
						images: [],
					},
				],
			},
			floors: { storyId: "s-diag-hot", headNodeId: "n-1", floors: [] },
			activeTurn: {
				storyId: "s-diag-hot",
				active: false,
				runId: null,
				deepRunId: null,
				userNodeId: null,
				status: "idle",
				mode: null,
				lastSeq: 0,
				firstSeq: 0,
				startedAt: null,
				firstTokenMs: null,
				finishedAt: null,
			},
			plugins: {
				storyId: "s-diag-hot",
				profileId: "next-gen-native",
				plugins: [
					{ id: "native.stage-panel", enabled: true },
					{ id: "compat.st-card-sandbox", enabled: false },
					{ id: "compat.st-mvu", enabled: false },
				],
			} as unknown as StoryBootstrapView["plugins"],
			dock: {
				storyId: "s-diag-hot",
				present: [],
				secrets: [],
				soon: [],
				sceneGoal: null,
				recap: null,
			},
			greetings: {
				storyId: "s-diag-hot",
				greetings: [],
				current: null,
				atOpening: false,
			},
			direction: {
				storyId: "s-diag-hot",
				nodeId: "n-1",
				spoilers: "hide",
				wants: [],
				opens: [],
				pushDirections: [],
				hidden: null,
				maxOpenPromises: 5,
				canAdd: true,
				canon: null,
			},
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
			assistantSummary: {
				running: false,
				failed: false,
				pendingActions: 0,
				conversationId: null,
			},
		};

		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(baseBoot);
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		vi.spyOn(api, "getStoryStagePanel").mockResolvedValue({
			storyId: "s-diag-hot",
			enabled: true,
			panels: [],
		} as never);
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as never);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as never);

		const getSandboxSpy = vi
			.spyOn(api, "getStorySandbox")
			.mockResolvedValue(SAMPLE_SANDBOX_VIEW);
		const renderFloorsSpy = vi.spyOn(api, "renderFloors").mockResolvedValue({
			storyId: "s-diag-hot",
			renderer: "st-card-sandbox",
			floors: [
				{
					nodeId: "n-1",
					renderer: "st-card-sandbox",
					html: "<div data-card='1'>Card UI</div>",
					styles: [],
					scripts: [],
				},
			],
		} as never);

		vi.spyOn(storyDiagnosticsApi, "getStoryDiagnostics").mockResolvedValue({
			...VIEW_TIER2,
			storyId: "s-diag-hot",
		});
		vi.spyOn(
			storyDiagnosticsApi,
			"switchStoryCompatProfile",
		).mockImplementation(async (_sid, profileId) => ({
			...VIEW_TIER1,
			storyId: "s-diag-hot",
			currentProfileId: profileId,
			sandboxEnabled: profileId !== "next-gen-native",
		}));
		const getSettingsSpy = vi.spyOn(api, "getSettings");

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<MemoryRouter initialEntries={["/stories/s-diag-hot/play"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextPlayView
									storyId="s-diag-hot"
									active
									initialWorkbenchTab="inspector"
								/>
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await new Promise((r) => setTimeout(r, 25));
			});

			// 初始原生模式：未调用原卡沙箱与楼层渲染，也未显示原卡交互面板开关
			expect(getSandboxSpy).not.toHaveBeenCalled();
			expect(renderFloorsSpy).not.toHaveBeenCalled();

			// 热切换至 st-full-compat：返回更新后的 pluginOverrides.switches
			getSettingsSpy.mockResolvedValueOnce({
				...baseBoot.settings,
				pluginOverrides: {
					switches: {
						"native.stage-panel": false,
						"compat.st-card-sandbox": true,
						"compat.st-mvu": true,
					},
					config: {},
				},
			});
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}st-full-compat`,
				),
			);
			await act(async () => {
				await new Promise((r) => setTimeout(r, 25));
			});

			expect(getSandboxSpy).toHaveBeenCalledWith("s-diag-hot");
			expect(renderFloorsSpy).toHaveBeenCalledWith("s-diag-hot", ["n-1"]);
			expect(byTestId(container, NEXT_TESTIDS.heavyCardToggleBtn)).toBeTruthy();

			// 切回原生模式：立刻停用原卡前端，不再保留 heavyCardToggleBtn
			getSettingsSpy.mockResolvedValueOnce({
				...baseBoot.settings,
				pluginOverrides: {
					switches: {
						"native.stage-panel": true,
						"compat.st-card-sandbox": false,
						"compat.st-mvu": false,
					},
					config: {},
				},
			});
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}next-gen-native`,
				),
			);
			await act(async () => {
				await new Promise((r) => setTimeout(r, 25));
			});

			let missingHeavyBtn = false;
			try {
				byTestId(container, NEXT_TESTIDS.heavyCardToggleBtn);
			} catch {
				missingHeavyBtn = true;
			}
			expect(missingHeavyBtn).toBe(true);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});
});
