import type {
	FloorRenderView,
	GlobalPluginsView,
	SandboxBridgeCapability,
	StoryBootstrapView,
	StoryCompatDiagnosticView,
	StoryCompatProfileId,
	StoryPluginsView,
	StorySandboxHostBootstrapView,
	StorySandboxView,
	StorySettings,
} from "@dramaticer/protocol";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import {
	MemoryRouter,
	type NavigateFunction,
	useNavigate,
} from "react-router-dom";
import {
	type MockInstance,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { api, storyDiagnosticsApi } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	emptyLore,
	emptyMemory,
	emptyTree,
	makeStoryBootstrap,
} from "./helpers/next-shell-fixtures";

const STORY_A = "s-profile-a";
const STORY_B = "s-profile-b";
const FULL_COMPAT = "st-full-compat" as const;
const NATIVE = "next-gen-native" as const;
const PROFILE_LABEL_FULL = /酒馆全兼容/;
const PROFILE_LABEL_NATIVE = /^原生模式/;
const HEAVY_CARD_ENTRY = "原卡交互面板";
const HOST_IFRAME_TITLE = "故事级原卡交互沙箱";

type ProfileKind = "native" | "full";

interface StoryServerState {
	readonly profile: ProfileKind;
	readonly scopeRevision: number;
}

interface Deferred<T> {
	readonly promise: Promise<T>;
	readonly resolve: (value: T) => void;
}

interface ProfileHarness {
	readonly states: Map<string, StoryServerState>;
	readonly failSwitch: Set<string>;
	readonly switchCalls: Array<{
		readonly storyId: string;
		readonly profileId: StoryCompatProfileId;
	}>;
	readonly getStorySandboxHostSpy: MockInstance<typeof api.getStorySandboxHost>;
	readonly updateCapabilitySpy: MockInstance<
		typeof api.updateSandboxCapability
	>;
	deferSwitch(storyId: string): Deferred<void>;
}

const FLOOR_RENDER: FloorRenderView = {
	nodeId: "n-1",
	renderer: "card-renderer",
	name: "原卡楼层渲染器",
	html: "<div class='card'>HP 10</div>",
	script: null,
	style: null,
	permissions: ["writeState", "sendMessage"],
	failures: [],
};

const navigateRef: { current: NavigateFunction | null } = { current: null };

function RouterProbe(): null {
	navigateRef.current = useNavigate();
	return null;
}

function createDeferred<T>(): Deferred<T> {
	const deferred = Promise.withResolvers<T>();
	return { promise: deferred.promise, resolve: deferred.resolve };
}

function pluginsView(
	storyId: string,
	profile: ProfileKind,
	scopeRevision: number,
): StoryPluginsView {
	const full = profile === "full";
	return {
		storyId,
		profileId: full ? "full-st-verbatim" : "next-gen-native",
		scopeRevision,
		profiles: [],
		plugins: [
			{ id: "compat.st-card-sandbox", enabled: full },
			{ id: "compat.st-helper-host", enabled: full },
			{ id: "compat.st-mvu", enabled: full },
		],
		options: {},
		loreMigration: {
			totalCount: 0,
			migratedCount: 0,
			pendingCount: 0,
			stagedAxiomCount: 0,
		},
	} as unknown as StoryPluginsView;
}

const STORY_TITLES: Readonly<Record<string, string>> = {
	[STORY_A]: "切档验收故事 A",
	[STORY_B]: "切档验收故事 B",
};

function bootstrapFor(
	storyId: string,
	profile: ProfileKind,
	scopeRevision: number,
): StoryBootstrapView {
	const title = STORY_TITLES[storyId] ?? storyId;
	const base = makeStoryBootstrap(storyId, title);
	return {
		...base,
		settings: {
			...base.settings,
			storyId,
			cardName: title,
			pluginOverrides: { config: {}, switches: {} },
		},
		plugins: pluginsView(storyId, profile, scopeRevision),
	};
}

function settingsFor(storyId: string): StorySettings {
	const title = STORY_TITLES[storyId] ?? storyId;
	const base = makeStoryBootstrap(storyId, title);
	return {
		...base.settings,
		storyId,
		cardName: title,
		pluginOverrides: { config: {}, switches: {} },
	};
}

function diagnosticsFor(
	storyId: string,
	profile: ProfileKind,
	scopeRevision: number,
): StoryCompatDiagnosticView {
	const full = profile === "full";
	const resolvedPlugins = [
		{ id: "compat.st-card-sandbox", enabled: full },
		{ id: "compat.st-helper-host", enabled: full },
		{ id: "compat.st-mvu", enabled: full },
	];
	return {
		storyId,
		tier: full ? "tier1_ok" : "tier2_limited",
		tierLabel: full ? "完全就绪" : "受限运行",
		summaryLines: [
			full
				? `运行状态：完全就绪（当前档位：酒馆全兼容，版本 r${scopeRevision}）`
				: `运行状态：受限运行（当前档位：原生模式，版本 r${scopeRevision}）`,
		],
		currentProfileId: full ? "st-full-compat" : "next-gen-native",
		rawCordisProfileId: full ? "full-st-verbatim" : "next-gen-native",
		recommendedProfileId: "st-full-compat",
		scopeRevision,
		hasCardFrontend: full,
		sandboxEnabled: full,
		regexRuleCount: full ? 1 : 0,
		scriptCount: full ? 1 : 0,
		unsupportedItems: [],
		actionHints: [],
		pendingPublicDomains: [],
		pendingApiDomains: [],
		missingCapabilities: [],
		channelsConfigured: true,
		updatedAt: "2026-12-13T00:00:00.000Z",
		resolvedPlugins,
	} as unknown as StoryCompatDiagnosticView;
}

function sandboxView(storyId: string, profile: ProfileKind): StorySandboxView {
	const full = profile === "full";
	return {
		storyId,
		allowedDomains: [],
		allowedDomainGroups: { media: [], cdn: [], api: [] },
		detectedDomains: [],
		detectedDomainSuggestions: [],
		grantedCapabilities: [],
		allowDynamicEval: false,
		sandboxEnabled: full,
		hasCardFrontend: full,
		regexRuleCount: full ? 1 : 0,
		renderers: [],
	};
}

function hostBootstrapFor(
	storyId: string,
	profile: ProfileKind,
): StorySandboxHostBootstrapView {
	const full = profile === "full";
	const granted: readonly SandboxBridgeCapability[] = [];
	return {
		storyId,
		enabled: full,
		renderer: full ? "card-renderer" : null,
		characterName: "切档验收角色",
		bootNonce: `nonce-${storyId}`,
		vendorAssetUrls: null,
		storyAssets: [],
		inlineScripts: [],
		allowedDomainGroups: { media: [], cdn: [], api: [] },
		grantedCapabilities: [...granted],
		allowDynamicEval: false,
		permissions: [],
		storageQuotaBytes: 65536,
		storageSnapshot: { local: {}, session: {} },
		mvuState: {},
		nativeProjection: {},
		floorsWindow: [],
		headNodeId: "n-1",
		headRevision: 1,
		loreEntries: [],
		events: {},
	};
}

function createHarness(
	initial: Readonly<Record<string, ProfileKind>>,
): ProfileHarness {
	const states = new Map<string, StoryServerState>();
	for (const [storyId, profile] of Object.entries(initial)) {
		states.set(storyId, { profile, scopeRevision: 1 });
	}
	const failSwitch = new Set<string>();
	const switchCalls: ProfileHarness["switchCalls"] = [];
	const pendingSwitches = new Map<string, Deferred<void>>();

	const stateOf = (storyId: string): StoryServerState => {
		const state = states.get(storyId);
		if (state === undefined) {
			throw new Error(`测试故事状态不存在：${storyId}`);
		}
		return state;
	};
	const applyProfile = (
		storyId: string,
		profileId: StoryCompatProfileId,
	): StoryServerState => {
		const current = stateOf(storyId);
		const next: StoryServerState = {
			profile:
				profileId === FULL_COMPAT || profileId === "native-brain-st-ui"
					? "full"
					: "native",
			scopeRevision: current.scopeRevision + 1,
		};
		states.set(storyId, next);
		return next;
	};

	vi.spyOn(api, "getStoryBootstrap").mockImplementation(async (storyId) => {
		const state = stateOf(storyId);
		return bootstrapFor(storyId, state.profile, state.scopeRevision);
	});
	vi.spyOn(api, "getStoryPlugins").mockImplementation(async (storyId) => {
		const state = stateOf(storyId);
		return pluginsView(storyId, state.profile, state.scopeRevision);
	});
	vi.spyOn(api, "getSettings").mockImplementation(async (storyId) =>
		settingsFor(storyId),
	);
	vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
	vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
	vi.spyOn(api, "getChannels").mockResolvedValue({
		channels: [],
		models: [],
		roles: { writer: null, settler: null, planner: null },
		warnings: [],
	} as never);
	vi.spyOn(api, "listStories").mockResolvedValue([]);
	vi.spyOn(api, "listCanonBooks").mockResolvedValue([]);
	vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
		plugins: [],
		switches: { "native.canon": false },
	} as unknown as GlobalPluginsView);
	vi.spyOn(api, "getStoryMemory").mockImplementation(async (storyId) =>
		emptyMemory(storyId),
	);
	vi.spyOn(api, "getLore").mockImplementation(async (storyId) =>
		emptyLore(storyId),
	);
	vi.spyOn(api, "getTreeLazy").mockImplementation(async (storyId) =>
		emptyTree(storyId),
	);
	vi.spyOn(api, "getSandboxRejections").mockImplementation(async (storyId) => ({
		storyId,
		rejections: [],
	}));
	vi.spyOn(api, "renderFloors").mockImplementation(
		async (storyId) =>
			({
				storyId,
				renderer: "card-renderer",
				floors: [FLOOR_RENDER],
			}) as never,
	);
	vi.spyOn(api, "getStorySandbox").mockImplementation(async (storyId) =>
		sandboxView(storyId, stateOf(storyId).profile),
	);
	const getStorySandboxHostSpy = vi
		.spyOn(api, "getStorySandboxHost")
		.mockImplementation(async (storyId) =>
			hostBootstrapFor(storyId, stateOf(storyId).profile),
		);
	const updateCapabilitySpy = vi
		.spyOn(api, "updateSandboxCapability")
		.mockImplementation(async (storyId) =>
			sandboxView(storyId, stateOf(storyId).profile),
		);
	vi.spyOn(api, "streamTurn").mockImplementation(async function* () {});

	vi.spyOn(storyDiagnosticsApi, "getStoryDiagnostics").mockImplementation(
		async (storyId) => {
			const state = stateOf(storyId);
			return diagnosticsFor(storyId, state.profile, state.scopeRevision);
		},
	);
	vi.spyOn(storyDiagnosticsApi, "switchStoryCompatProfile").mockImplementation(
		async (storyId, profileId) => {
			switchCalls.push({ storyId, profileId });
			const pending = pendingSwitches.get(storyId);
			if (pending !== undefined) {
				pendingSwitches.delete(storyId);
				await pending.promise;
			}
			if (failSwitch.has(storyId)) {
				throw new Error("档位切换失败：插件组合冲突");
			}
			const next = applyProfile(storyId, profileId);
			return diagnosticsFor(storyId, next.profile, next.scopeRevision);
		},
	);

	return {
		states,
		failSwitch,
		switchCalls,
		getStorySandboxHostSpy,
		updateCapabilitySpy,
		deferSwitch(storyId: string) {
			const deferred = createDeferred<void>();
			pendingSwitches.set(storyId, deferred);
			return deferred;
		},
	};
}

function renderShellAt(path: string): void {
	render(
		<MemoryRouter initialEntries={[path]}>
			<ToastProvider>
				<RouterProbe />
				<NextShellRoot />
			</ToastProvider>
		</MemoryRouter>,
	);
}

function heavyCardEntry(): HTMLElement | null {
	return screen.queryByRole("button", { name: HEAVY_CARD_ENTRY });
}

async function findHostFrame(): Promise<HTMLIFrameElement> {
	let frame: HTMLIFrameElement | null = null;
	await waitFor(
		() => {
			frame = document.querySelector<HTMLIFrameElement>(
				`iframe[title="${HOST_IFRAME_TITLE}"]`,
			);
			expect(frame).not.toBeNull();
		},
		{ timeout: 4000 },
	);
	if (frame === null) throw new Error("原卡交互宿主 iframe 未渲染");
	return frame;
}

function hostFrame(): HTMLIFrameElement | null {
	return document.querySelector<HTMLIFrameElement>(
		`iframe[title="${HOST_IFRAME_TITLE}"]`,
	);
}

async function findProfileButton(label: string | RegExp): Promise<HTMLElement> {
	let button: HTMLElement | null = null;
	await waitFor(
		() => {
			button = screen.queryByRole("button", { name: label });
			expect(button).not.toBeNull();
		},
		{ timeout: 5000 },
	);
	if (button === null) throw new Error(`未找到档位按钮：${String(label)}`);
	return button;
}

async function closeWorkbench(): Promise<void> {
	fireEvent.click(screen.getByRole("button", { name: "收起" }));
	await waitFor(
		() => {
			expect(screen.queryByTestId(NEXT_TESTIDS.workbench)).toBeNull();
		},
		{ timeout: 4000 },
	);
}

describe("档位热切换后原卡入口与宿主", () => {
	beforeEach(() => {
		navigateRef.current = null;
		localStorage.clear();
		sessionStorage.clear();
		sessionStorage.setItem("dramaticer.next.onboarding.dismissed", "1");
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1400,
		});
		Object.defineProperty(window, "visualViewport", {
			configurable: true,
			value: {
				height: window.innerHeight,
				offsetTop: 0,
				addEventListener: () => undefined,
				removeEventListener: () => undefined,
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("单元测试禁止网络访问");
			}),
		);
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("原生档位切到酒馆全兼容后，关闭工作台回到故事页仍当场出现入口并能读出当前宿主且未预写权限", async () => {
		const harness = createHarness({ [STORY_A]: "native" });
		renderShellAt(`/stories/${STORY_A}/inspector`);
		expect(heavyCardEntry()).toBeNull();
		expect(hostFrame()).toBeNull();
		expect(harness.getStorySandboxHostSpy).not.toHaveBeenCalled();
		const composer = await screen.findByTestId(
			NEXT_TESTIDS.composerTextarea,
			{},
			{ timeout: 4000 },
		);
		fireEvent.change(composer, { target: { value: "切档保留草稿" } });
		await waitFor(
			() => {
				expect(
					screen.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-1`),
				).toBeTruthy();
			},
			{ timeout: 4000 },
		);

		fireEvent.click(await findProfileButton(PROFILE_LABEL_FULL));

		await waitFor(
			() => {
				expect(harness.switchCalls).toContainEqual({
					storyId: STORY_A,
					profileId: FULL_COMPAT,
				});
				expect(heavyCardEntry()).not.toBeNull();
			},
			{ timeout: 4000 },
		);

		const permissions = await screen.findByRole(
			"region",
			{ name: "原卡权限" },
			{ timeout: 4000 },
		);
		await waitFor(
			() => {
				const checkboxes = within(permissions).getAllByRole("checkbox");
				expect(checkboxes).toHaveLength(5);
				for (const checkbox of checkboxes) {
					expect((checkbox as HTMLInputElement).checked).toBe(false);
				}
			},
			{ timeout: 4000 },
		);

		await closeWorkbench();

		expect(heavyCardEntry()).not.toBeNull();
		const frame = await findHostFrame();
		await waitFor(() => {
			expect(harness.getStorySandboxHostSpy).toHaveBeenCalledWith(STORY_A);
		});
		expect(frame.getAttribute("srcdoc") ?? "").toContain('"permissions":[]');
		expect(harness.updateCapabilitySpy).not.toHaveBeenCalled();
		expect(
			(screen.getByTestId(NEXT_TESTIDS.composerTextarea) as HTMLTextAreaElement)
				.value,
		).toBe("切档保留草稿");
		expect(
			screen.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-1`),
		).toBeTruthy();
	});

	it("酒馆全兼容切回原生档位后，入口与宿主都消失", async () => {
		const harness = createHarness({ [STORY_A]: "full" });
		renderShellAt(`/stories/${STORY_A}/inspector`);
		await findHostFrame();
		expect(heavyCardEntry()).not.toBeNull();
		expect(hostFrame()).not.toBeNull();
		const composer = await screen.findByTestId(
			NEXT_TESTIDS.composerTextarea,
			{},
			{ timeout: 4000 },
		);
		fireEvent.change(composer, { target: { value: "切回原生保留草稿" } });

		fireEvent.click(await findProfileButton(PROFILE_LABEL_NATIVE));

		await waitFor(
			() => {
				expect(harness.switchCalls).toContainEqual({
					storyId: STORY_A,
					profileId: NATIVE,
				});
				expect(heavyCardEntry()).toBeNull();
				expect(hostFrame()).toBeNull();
			},
			{ timeout: 4000 },
		);
		expect(harness.getStorySandboxHostSpy).toHaveBeenCalledWith(STORY_A);
		expect(
			(screen.getByTestId(NEXT_TESTIDS.composerTextarea) as HTMLTextAreaElement)
				.value,
		).toBe("切回原生保留草稿");
		expect(
			screen.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-1`),
		).toBeTruthy();
	});

	it("切换失败时保留切换前的入口与宿主，显示失败反馈且不翻转当前档位", async () => {
		const harness = createHarness({ [STORY_A]: "native" });
		renderShellAt(`/stories/${STORY_A}/inspector`);
		expect(heavyCardEntry()).toBeNull();
		expect(hostFrame()).toBeNull();

		fireEvent.click(await findProfileButton(PROFILE_LABEL_FULL));
		await findHostFrame();
		expect(heavyCardEntry()).not.toBeNull();

		harness.failSwitch.add(STORY_A);
		fireEvent.click(await findProfileButton(PROFILE_LABEL_NATIVE));

		await waitFor(
			() => {
				expect(harness.switchCalls).toEqual([
					{ storyId: STORY_A, profileId: FULL_COMPAT },
					{ storyId: STORY_A, profileId: NATIVE },
				]);
				expect(
					screen.getAllByText(/档位切换失败：插件组合冲突/).length,
				).toBeGreaterThan(0);
			},
			{ timeout: 4000 },
		);
		expect(
			screen
				.getByRole("button", { name: PROFILE_LABEL_FULL })
				.getAttribute("aria-pressed"),
		).toBe("true");
		expect(
			screen
				.getByRole("button", { name: PROFILE_LABEL_NATIVE })
				.getAttribute("aria-pressed"),
		).toBe("false");
		expect(heavyCardEntry()).not.toBeNull();
		expect(hostFrame()).not.toBeNull();
	});

	it("跨故事切换后，迟到的旧故事档位响应不覆盖新故事的原卡状态", async () => {
		const harness = createHarness({
			[STORY_A]: "full",
			[STORY_B]: "native",
		});
		renderShellAt(`/stories/${STORY_A}/inspector`);
		await findHostFrame();
		const lateSwitchA = harness.deferSwitch(STORY_A);
		fireEvent.click(await findProfileButton(PROFILE_LABEL_NATIVE));
		await waitFor(() => {
			expect(harness.switchCalls).toContainEqual({
				storyId: STORY_A,
				profileId: NATIVE,
			});
		});

		act(() => {
			navigateRef.current?.(`/stories/${STORY_B}/inspector`);
		});
		await waitFor(() => {
			expect(api.getStoryBootstrap).toHaveBeenCalledWith(STORY_B, {
				limit: 60,
			});
		});
		expect(heavyCardEntry()).toBeNull();
		expect(hostFrame()).toBeNull();

		fireEvent.click(await findProfileButton(PROFILE_LABEL_FULL));
		await waitFor(
			() => {
				expect(harness.switchCalls).toContainEqual({
					storyId: STORY_B,
					profileId: FULL_COMPAT,
				});
				expect(heavyCardEntry()).not.toBeNull();
			},
			{ timeout: 4000 },
		);
		const frame = await findHostFrame();
		expect(harness.getStorySandboxHostSpy).toHaveBeenCalledWith(STORY_B);

		lateSwitchA.resolve();
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(heavyCardEntry()).not.toBeNull();
		expect(hostFrame()).not.toBeNull();
		expect(frame.isConnected).toBe(true);
		expect(harness.getStorySandboxHostSpy).toHaveBeenCalledWith(STORY_B);
	});
});
