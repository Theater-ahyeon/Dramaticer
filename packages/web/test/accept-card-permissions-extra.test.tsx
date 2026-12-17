import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type FloorRenderView,
	type GlobalPluginsView,
	type SandboxBridgeCapability,
	type StoryBootstrapView,
	type StoryCompatDiagnosticView,
	type StorySandboxHostBootstrapView,
	type StorySandboxView,
} from "@dramaticer/protocol";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, storyDiagnosticsApi } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import {
	emptyLore,
	emptyMemory,
	emptyTree,
	makeStoryBootstrap,
} from "./helpers/next-shell-fixtures";

const STORY = "s-perm-extra";
const WRITE_LABEL = /修改角色状态与变量/;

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

function bootstrap(storyId: string): StoryBootstrapView {
	const base = makeStoryBootstrap(storyId, "权限追加复验");
	return {
		...base,
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId,
			cardName: "权限追加复验",
			characterPrompt: null,
			persona: null,
			templateId: null,
			model: null,
			temperature: 0.8,
			maxTokens: 2048,
			turnMode: "fast",
			viewpoint: null,
			imageConfig: DEFAULT_IMAGE_CONFIG,
			pluginOverrides: {
				config: {},
				switches: { "compat.st-card-sandbox": true },
			},
			updatedAt: "2026-12-13T00:00:00.000Z",
		},
	};
}

function hostBootstrap(
	storyId: string,
	granted: readonly SandboxBridgeCapability[],
): StorySandboxHostBootstrapView {
	return {
		storyId,
		enabled: true,
		renderer: "card-renderer",
		characterName: "权限追加角色",
		bootNonce: "nonce-extra",
		vendorAssetUrls: null,
		storyAssets: [],
		inlineScripts: [],
		allowedDomainGroups: { media: [], cdn: [], api: [] },
		grantedCapabilities: [...granted],
		allowDynamicEval: false,
		permissions: (["writeState", "sendMessage"] as const).filter((cap) =>
			granted.includes(cap),
		),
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

function sandboxView(
	storyId: string,
	granted: readonly SandboxBridgeCapability[],
): StorySandboxView {
	return {
		storyId,
		allowedDomains: [],
		allowedDomainGroups: { media: [], cdn: [], api: [] },
		detectedDomains: [],
		detectedDomainSuggestions: [],
		grantedCapabilities: [...granted],
		allowDynamicEval: false,
		sandboxEnabled: true,
		hasCardFrontend: true,
		regexRuleCount: 0,
		renderers: [],
	};
}

function diagnosticsView(storyId: string): StoryCompatDiagnosticView {
	return {
		storyId,
		currentProfileId: "st-full-compat",
		recommendedProfileId: "st-full-compat",
		tier: "tier1_ok",
		tierLabel: "完全就绪",
		summaryLines: [],
		diagnostics: [],
		hasCardFrontend: true,
		sandboxEnabled: true,
		compatEnabled: true,
		nativeProjectionEnabled: false,
		pluginOverrides: {},
		pluginThresholds: [],
		unsupportedItems: [],
		actionHints: [],
		pendingPublicDomains: [],
		pendingApiDomains: [],
		missingCapabilities: [],
		channelsConfigured: true,
		updatedAt: "2026-12-13T00:00:00.000Z",
	} as unknown as StoryCompatDiagnosticView;
}

function deferredFrame(titlePrefix: string): Promise<HTMLIFrameElement> {
	return waitFor(
		() => {
			const frame =
				Array.from(document.querySelectorAll("iframe")).find((item) =>
					item.title.startsWith(titlePrefix),
				) ?? null;
			expect(frame).not.toBeNull();
			expect(frame?.contentWindow).not.toBeNull();
			return frame as HTMLIFrameElement;
		},
		{ timeout: 4000 },
	);
}

async function bridgeWrite(
	frame: HTMLIFrameElement,
	id: number,
): Promise<void> {
	const frameWindow = frame.contentWindow;
	if (frameWindow === null) throw new Error("当前楼层 frame 无 contentWindow");
	await act(async () => {
		window.dispatchEvent(
			new MessageEvent("message", {
				data: {
					type: "floor:bridge",
					id,
					method: "writeState",
					args: [{ path: ["hp"], op: "set", value: 8 }],
				},
				source: frameWindow,
				origin: "null",
			}),
		);
		await Promise.resolve();
	});
}

function createHarness(): {
	readonly calls: Array<{
		readonly storyId: string;
		readonly capability: SandboxBridgeCapability;
		readonly granted: boolean;
	}>;
	readonly granted: Set<SandboxBridgeCapability>;
} {
	const granted = new Set<SandboxBridgeCapability>();
	const calls: Array<{
		readonly storyId: string;
		readonly capability: SandboxBridgeCapability;
		readonly granted: boolean;
	}> = [];
	vi.spyOn(api, "getStoryBootstrap").mockImplementation(async (storyId) =>
		bootstrap(storyId),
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
		switches: {},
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
	vi.spyOn(api, "renderFloors").mockImplementation(async (storyId) => ({
		storyId,
		floors: [FLOOR_RENDER],
	}));
	vi.spyOn(api, "getSettings").mockImplementation(
		async (storyId) => bootstrap(storyId).settings,
	);
	vi.spyOn(api, "getStorySandboxHost").mockImplementation(async (storyId) =>
		hostBootstrap(storyId, [...granted]),
	);
	vi.spyOn(api, "getStorySandbox").mockImplementation(async (storyId) =>
		sandboxView(storyId, [...granted]),
	);
	vi.spyOn(storyDiagnosticsApi, "getStoryDiagnostics").mockImplementation(
		async (storyId) => diagnosticsView(storyId),
	);
	vi.spyOn(api, "updateSandboxCapability").mockImplementation(
		async (storyId, capability, nextGranted) => {
			calls.push({ storyId, capability, granted: nextGranted });
			if (nextGranted) granted.add(capability);
			else granted.delete(capability);
			return sandboxView(storyId, [...granted]);
		},
	);
	vi.spyOn(api, "writeSandboxState").mockImplementation(async (storyId) => ({
		storyId,
		nodeId: "n-1",
		written: 1,
	}));
	vi.spyOn(api, "recordSandboxRejection").mockResolvedValue({
		id: 1,
		nodeId: "n-1",
		renderer: "card-renderer",
		kind: "bridge",
		target: "writeState",
		reason: "高权限沙箱能力 writeState 默认关闭，尚未获得玩家显式授权",
		createdAt: "2026-12-13T00:00:00.000Z",
	});
	vi.spyOn(api, "streamTurn").mockImplementation(async function* () {});
	return { calls, granted };
}

function writeCheckbox(): HTMLInputElement {
	const label = screen.queryAllByText(WRITE_LABEL)[0];
	if (label === undefined) throw new Error("未找到修改角色状态与变量标签");
	const input = label.closest("label")?.querySelector("input[type='checkbox']");
	if (!(input instanceof HTMLInputElement)) throw new Error("未找到权限复选框");
	return input;
}

describe("原卡权限追加覆盖", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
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

	it("先授予再撤回，用当前真实楼层 frame 读回权限并在撤回后拒绝写入", async () => {
		const harness = createHarness();
		render(
			<MemoryRouter initialEntries={[`/stories/${STORY}/inspector`]}>
				<ToastProvider>
					<NextShellRoot />
				</ToastProvider>
			</MemoryRouter>,
		);
		await deferredFrame("故事级原卡交互沙箱");
		await waitFor(
			() => {
				expect(screen.queryAllByText(WRITE_LABEL).length).toBeGreaterThan(0);
				expect(writeCheckbox().disabled).toBe(false);
			},
			{ timeout: 4000 },
		);
		const initialFrame = await deferredFrame("楼层渲染：");
		await bridgeWrite(initialFrame, 1);
		expect(api.writeSandboxState).not.toHaveBeenCalled();

		fireEvent.click(writeCheckbox());
		await waitFor(() => {
			expect(harness.calls).toContainEqual({
				storyId: STORY,
				capability: "writeState",
				granted: true,
			});
		});
		await waitFor(
			() => {
				const hostFrame = Array.from(document.querySelectorAll("iframe")).find(
					(item) => item.title.startsWith("故事级原卡交互沙箱"),
				);
				expect(hostFrame?.getAttribute("srcdoc")).toMatch(
					/"permissions":\[[^\]]*"writeState"/,
				);
			},
			{ timeout: 3000 },
		);
		const grantedFrame = await deferredFrame("楼层渲染：");
		await bridgeWrite(grantedFrame, 2);
		await waitFor(() => {
			expect(api.writeSandboxState).toHaveBeenCalledTimes(1);
		});

		await waitFor(
			() => {
				expect(writeCheckbox().disabled).toBe(false);
			},
			{ timeout: 3000 },
		);
		fireEvent.click(writeCheckbox());
		await waitFor(() => {
			expect(harness.calls).toContainEqual({
				storyId: STORY,
				capability: "writeState",
				granted: false,
			});
		});
		await waitFor(
			() => {
				const hostFrame = Array.from(document.querySelectorAll("iframe")).find(
					(item) => item.title.startsWith("故事级原卡交互沙箱"),
				);
				const srcdoc = hostFrame?.getAttribute("srcdoc") ?? "";
				expect(srcdoc).not.toMatch(/"permissions":\[[^\]]*"writeState"/);
			},
			{ timeout: 3000 },
		);
		const revokedFrame = await deferredFrame("楼层渲染：");
		await bridgeWrite(revokedFrame, 3);
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(api.writeSandboxState).toHaveBeenCalledTimes(1);
	});
});
