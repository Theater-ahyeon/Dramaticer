import {
	type CompatActionHint,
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
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, storyDiagnosticsApi } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { SandboxSettingsLink } from "../src/sandbox/StorySandboxChrome";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	emptyLore,
	emptyMemory,
	emptyTree,
	makeStoryBootstrap,
} from "./helpers/next-shell-fixtures";

const STORY_A = "s-perm-a";
const STORY_B = "s-perm-b";
const WRITE_STATE_LABEL = /修改角色状态与变量/;
const SEND_MESSAGE_LABEL = /代发对话消息/;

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
	const base = makeStoryBootstrap(storyId, "权限验收故事");
	return {
		...base,
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId,
			cardName: "权限验收故事",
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
		characterName: "权限验收角色",
		bootNonce: "nonce-perm",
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

function diagnosticsView(
	storyId: string,
	granted: readonly SandboxBridgeCapability[],
): StoryCompatDiagnosticView {
	const missing = (["writeState", "sendMessage"] as const).filter(
		(capability) => !granted.includes(capability),
	);
	const actionHints: CompatActionHint[] = missing.map((capability) => ({
		kind: "authorize-sandbox",
		label: "授权扩展脚本",
		description: `授予「${capability}」扩展脚本能力，立即生效。`,
		capability,
	}));
	return {
		storyId,
		tier: missing.length > 0 ? "tier2_limited" : "tier1_ok",
		tierLabel: missing.length > 0 ? "受限运行" : "完全就绪",
		summaryLines: ["运行状态：权限验收故事"],
		currentProfileId: "st-full-compat",
		rawCordisProfileId: "full-st-verbatim",
		recommendedProfileId: "st-full-compat",
		scopeRevision: 2,
		hasCardFrontend: true,
		sandboxEnabled: true,
		regexRuleCount: 0,
		scriptCount: 1,
		unsupportedItems: [],
		actionHints,
		pendingPublicDomains: [],
		pendingApiDomains: [],
		missingCapabilities: missing,
		channelsConfigured: true,
		updatedAt: "2026-12-13T00:00:00.000Z",
	};
}

interface DeferredStory {
	diagnostics: PromiseWithResolvers<StoryCompatDiagnosticView>;
	sandbox: PromiseWithResolvers<StorySandboxView>;
}

interface PermissionHarness {
	readonly granted: Map<string, Set<SandboxBridgeCapability>>;
	readonly calls: Array<{
		readonly storyId: string;
		readonly capability: SandboxBridgeCapability;
		readonly granted: boolean;
	}>;
	readonly fail: Set<SandboxBridgeCapability>;
	defer(storyId: string): void;
	resolveDeferred(
		storyId: string,
		capabilities: readonly SandboxBridgeCapability[],
	): void;
}

const navigateRef: { current: ((to: string) => void) | null } = {
	current: null,
};

function RouterProbe(): null {
	const navigate = useNavigate();
	navigateRef.current = navigate;
	return null;
}

function grantedSet(
	initial: Readonly<Record<string, readonly SandboxBridgeCapability[]>>,
	storyId: string,
): Set<SandboxBridgeCapability> {
	return new Set(initial[storyId] ?? []);
}

function createHarness(
	initial: Readonly<Record<string, readonly SandboxBridgeCapability[]>>,
): PermissionHarness {
	const granted = new Map<string, Set<SandboxBridgeCapability>>([
		[STORY_A, grantedSet(initial, STORY_A)],
		[STORY_B, grantedSet(initial, STORY_B)],
	]);
	const calls: PermissionHarness["calls"] = [];
	const fail = new Set<SandboxBridgeCapability>();
	const deferred = new Map<string, DeferredStory>();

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
	vi.spyOn(api, "renderFloors").mockImplementation(async (storyId) => ({
		storyId,
		floors: [FLOOR_RENDER],
	}));
	vi.spyOn(api, "getSettings").mockImplementation(
		async (storyId) => bootstrap(storyId).settings,
	);
	vi.spyOn(api, "getStorySandboxHost").mockImplementation(async (storyId) =>
		hostBootstrap(storyId, [...(granted.get(storyId) ?? [])]),
	);
	vi.spyOn(api, "getStorySandbox").mockImplementation(async (storyId) => {
		const pending = deferred.get(storyId)?.sandbox;
		if (pending !== undefined) return pending.promise;
		return sandboxView(storyId, [...(granted.get(storyId) ?? [])]);
	});
	vi.spyOn(storyDiagnosticsApi, "getStoryDiagnostics").mockImplementation(
		async (storyId) => {
			const pending = deferred.get(storyId)?.diagnostics;
			if (pending !== undefined) return pending.promise;
			return diagnosticsView(storyId, [...(granted.get(storyId) ?? [])]);
		},
	);
	vi.spyOn(api, "updateSandboxCapability").mockImplementation(
		async (storyId, capability, nextGranted) => {
			calls.push({ storyId, capability, granted: nextGranted });
			if (fail.has(capability)) {
				throw new Error("权限保存失败");
			}
			const set = granted.get(storyId) ?? new Set();
			if (nextGranted) set.add(capability);
			else set.delete(capability);
			granted.set(storyId, set);
			return sandboxView(storyId, [...set]);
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

	return {
		granted,
		calls,
		fail,
		defer(storyId: string) {
			deferred.set(storyId, {
				diagnostics: Promise.withResolvers<StoryCompatDiagnosticView>(),
				sandbox: Promise.withResolvers<StorySandboxView>(),
			});
		},
		resolveDeferred(storyId, capabilities) {
			const set = new Set(capabilities);
			granted.set(storyId, set);
			const pending = deferred.get(storyId);
			deferred.delete(storyId);
			pending?.diagnostics.resolve(diagnosticsView(storyId, [...set]));
			pending?.sandbox.resolve(sandboxView(storyId, [...set]));
		},
	};
}

function renderShell(entry: string, permissionLinkStoryId?: string): void {
	render(
		<MemoryRouter initialEntries={[entry]}>
			<ToastProvider>
				<NextShellRoot />
				<RouterProbe />
				{permissionLinkStoryId === undefined ? null : (
					<SandboxSettingsLink
						storyId={permissionLinkStoryId}
						label="原卡权限设置"
						onNavigate={() => {}}
					/>
				)}
			</ToastProvider>
		</MemoryRouter>,
	);
}

function visibleText(label: RegExp): HTMLElement | null {
	const matches = screen.queryAllByText(label).filter((element) => {
		return element.closest('[aria-hidden="true"]') === null;
	});
	return matches[0] ?? null;
}

function accessibleName(control: HTMLElement): string {
	const ariaLabel = control.getAttribute("aria-label");
	if (ariaLabel !== null && ariaLabel.length > 0) return ariaLabel;
	const labelledBy = control.getAttribute("aria-labelledby");
	if (labelledBy !== null) {
		const texts = labelledBy
			.split(/\s+/)
			.map((id) => document.getElementById(id)?.textContent ?? "")
			.join(" ");
		if (texts.length > 0) return texts;
	}
	const labeling = control.closest("label");
	if (labeling !== null && labeling.textContent !== null) {
		return labeling.textContent;
	}
	if (control.id.length > 0) {
		const forLabel = document.querySelector(`label[for="${control.id}"]`);
		if (forLabel !== null && forLabel.textContent !== null) {
			return forLabel.textContent;
		}
	}
	return control.textContent ?? "";
}

function allControls(): HTMLElement[] {
	return Array.from(
		document.querySelectorAll<HTMLElement>(
			'button, input, [role="checkbox"], [role="switch"], [role="button"]',
		),
	).filter((element) => element.closest('[aria-hidden="true"]') === null);
}

function permissionControls(label: RegExp): HTMLElement[] {
	const named = allControls().filter((control) =>
		label.test(accessibleName(control)),
	);
	if (named.length > 0) return named;
	const visible = visibleText(label);
	if (visible === null) return [];
	let node: HTMLElement | null = visible;
	for (let depth = 0; depth < 6 && node !== null; depth += 1) {
		const inside = Array.from(
			node.querySelectorAll<HTMLElement>(
				'button, input, [role="checkbox"], [role="switch"], [role="button"]',
			),
		);
		if (inside.length > 0) return inside;
		node = node.parentElement;
	}
	return [];
}

function isToggle(control: HTMLElement): boolean {
	return (
		control instanceof HTMLInputElement ||
		control.getAttribute("role") === "checkbox" ||
		control.getAttribute("role") === "switch" ||
		control.hasAttribute("aria-pressed") ||
		control.hasAttribute("aria-checked")
	);
}

function isOn(control: HTMLElement): boolean {
	if (control instanceof HTMLInputElement) {
		if (control.type === "checkbox" || control.type === "radio") {
			return control.checked;
		}
	}
	const ariaChecked = control.getAttribute("aria-checked");
	if (ariaChecked !== null) return ariaChecked === "true";
	const ariaPressed = control.getAttribute("aria-pressed");
	if (ariaPressed !== null) return ariaPressed === "true";
	const text = `${control.textContent ?? ""} ${accessibleName(control)}`;
	return /撤回|取消授权|关闭|停用|已授权|已授予|已开启|已启用/.test(text);
}

function isDisabled(control: HTMLElement): boolean {
	if (
		control instanceof HTMLButtonElement ||
		control instanceof HTMLInputElement
	) {
		return control.disabled;
	}
	return control.getAttribute("aria-disabled") === "true";
}

function permissionOn(label: RegExp): boolean {
	const controls = permissionControls(label);
	const toggle = controls.find(isToggle);
	if (toggle !== undefined) return isOn(toggle);
	return controls.some((control) => isOn(control));
}

async function clickPermission(label: RegExp, nextOn: boolean): Promise<void> {
	await waitFor(
		() => {
			expect(visibleText(label)).not.toBeNull();
			const controls = permissionControls(label);
			const toggle = controls.find(isToggle);
			const action = nextOn
				? /授予|开启|允许|启用/
				: /撤回|取消授权|关闭|停用|撤销/;
			const button = controls.find(
				(control) =>
					control.tagName === "BUTTON" && action.test(accessibleName(control)),
			);
			const target = toggle ?? button;
			expect(
				target,
				`找不到可用的权限控件（可见标签 ${String(label)}）`,
			).toBeDefined();
			if (target !== undefined) expect(isDisabled(target)).toBe(false);
		},
		{ timeout: 4000 },
	);
	const controls = permissionControls(label);
	const toggle = controls.find(isToggle);
	if (toggle !== undefined) {
		fireEvent.click(toggle);
		return;
	}
	const action = nextOn
		? /授予|开启|允许|启用/
		: /撤回|取消授权|关闭|停用|撤销/;
	const button = controls.find(
		(control) =>
			control.tagName === "BUTTON" && action.test(accessibleName(control)),
	);
	if (button === undefined) throw new Error("权限控件未找到");
	fireEvent.click(button);
}

async function waitForPermissionUi(): Promise<void> {
	await waitFor(
		() => {
			expect(visibleText(WRITE_STATE_LABEL)).not.toBeNull();
			expect(visibleText(SEND_MESSAGE_LABEL)).not.toBeNull();
			for (const label of [WRITE_STATE_LABEL, SEND_MESSAGE_LABEL]) {
				const toggle = permissionControls(label).find(isToggle);
				expect(toggle).toBeDefined();
				if (toggle !== undefined) expect(isDisabled(toggle)).toBe(false);
			}
		},
		{ timeout: 4000 },
	);
}

function activeFrame(titlePrefix: string): HTMLIFrameElement | null {
	return (
		Array.from(document.querySelectorAll("iframe")).find(
			(item) =>
				item.isConnected &&
				item.title.startsWith(titlePrefix) &&
				item.contentWindow !== null,
		) ?? null
	);
}

async function getFrame(titlePrefix: string): Promise<HTMLIFrameElement> {
	let frame: HTMLIFrameElement | null = null;
	await waitFor(
		() => {
			frame = activeFrame(titlePrefix);
			expect(frame).not.toBeNull();
		},
		{ timeout: 5000 },
	);
	if (frame === null) throw new Error("iframe 未渲染");
	return frame;
}

async function bridgeFloor(
	frame: HTMLIFrameElement,
	id: number,
	method: "writeState" | "sendMessage",
	args: readonly unknown[],
): Promise<void> {
	const frameWindow = frame.contentWindow;
	if (frameWindow === null) throw new Error("楼层 iframe contentWindow 不存在");
	await act(async () => {
		window.dispatchEvent(
			new MessageEvent("message", {
				data: { type: "floor:bridge", id, method, args },
				source: frameWindow,
				origin: "null",
			}),
		);
		await Promise.resolve();
	});
}

function statusText(): string {
	return screen
		.queryAllByRole("status")
		.map((element) => element.textContent ?? "")
		.join(" ");
}

function alertText(): string {
	return screen
		.queryAllByRole("alert")
		.map((element) => element.textContent ?? "")
		.join(" ");
}

describe("原卡权限修复后验收", () => {
	beforeEach(() => {
		navigateRef.current = null;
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

	it("授权刷新期间旧面板迟到的拒绝提示不会留在新面板", async () => {
		createHarness({});
		renderShell(`/stories/${STORY_A}/inspector`);
		const frame = await getFrame("故事级原卡交互沙箱");
		await waitForPermissionUi();
		const pending = Promise.withResolvers<StorySandboxHostBootstrapView>();
		const host = vi.mocked(api.getStorySandboxHost);
		host.mockClear();
		host.mockReturnValueOnce(pending.promise);
		await clickPermission(WRITE_STATE_LABEL, true);
		await waitFor(() => expect(host).toHaveBeenCalled());
		await bridgeFloor(frame, 77, "writeState", [
			{ path: ["hp"], op: "set", value: 1 },
		]);
		expect(api.recordSandboxRejection).toHaveBeenCalled();
		await act(async () =>
			pending.resolve(hostBootstrap(STORY_A, ["writeState"])),
		);
		await waitFor(() =>
			expect(frame.getAttribute("srcdoc")).toContain(
				'"permissions":["writeState"]',
			),
		);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.heavyCardToggleBtn));
		await waitFor(() =>
			expect(
				screen.getByTestId("story-sandbox-host").classList.contains("open"),
			).toBe(true),
		);
		expect(screen.queryByText("缺少权限：修改角色状态与变量")).toBeNull();
	});

	it("点击入口进入当前故事检视器，显示中文单项权限控件，可任选 sendMessage 授予并撤回且不影响 writeState", async () => {
		const harness = createHarness({});
		renderShell(`/stories/${STORY_A}/play`, STORY_A);
		const link = await screen.findByRole("link", { name: "原卡权限设置" });
		fireEvent.click(link);
		await waitFor(
			() => {
				expect(
					screen
						.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`)
						.getAttribute("aria-selected"),
				).toBe("true");
			},
			{ timeout: 3000 },
		);
		await waitForPermissionUi();
		expect(permissionOn(WRITE_STATE_LABEL)).toBe(false);
		expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(false);

		await clickPermission(SEND_MESSAGE_LABEL, true);
		await waitFor(() => {
			expect(harness.calls).toContainEqual({
				storyId: STORY_A,
				capability: "sendMessage",
				granted: true,
			});
			expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(true);
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(false);
		});
		expect(harness.calls.some((call) => call.capability === "writeState")).toBe(
			false,
		);
		await waitFor(() => {
			const feedback = `${statusText()} ${alertText()}`;
			expect(feedback).toMatch(/已授权|已授予|已开启|已启用/);
			expect(feedback).toMatch(/代发对话消息|sendMessage/);
		});

		await clickPermission(SEND_MESSAGE_LABEL, false);
		await waitFor(() => {
			expect(harness.calls).toContainEqual({
				storyId: STORY_A,
				capability: "sendMessage",
				granted: false,
			});
			expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(false);
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(false);
		});
		expect(harness.calls.some((call) => call.capability === "writeState")).toBe(
			false,
		);
	});

	it("未授权时楼层 writeState 被拒绝；授予 writeState 后宿主与楼层立即反映且不影响 sendMessage", async () => {
		const harness = createHarness({});
		renderShell(`/stories/${STORY_A}/inspector`);
		await getFrame("故事级原卡交互沙箱");
		await bridgeFloor(await getFrame("楼层渲染："), 1, "writeState", [
			{ path: ["hp"], op: "set", value: 9 },
		]);
		expect(api.writeSandboxState).not.toHaveBeenCalled();
		await waitForPermissionUi();
		expect(permissionOn(WRITE_STATE_LABEL)).toBe(false);
		expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(false);

		await clickPermission(WRITE_STATE_LABEL, true);
		await waitFor(() => {
			expect(harness.calls).toContainEqual({
				storyId: STORY_A,
				capability: "writeState",
				granted: true,
			});
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(true);
			expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(false);
		});
		expect(
			harness.calls.some((call) => call.capability === "sendMessage"),
		).toBe(false);
		await waitFor(
			() => {
				expect(
					activeFrame("故事级原卡交互沙箱")?.getAttribute("srcdoc"),
				).toMatch(/"permissions":\[[^\]]*"writeState"/);
			},
			{ timeout: 2500 },
		);
		await bridgeFloor(await getFrame("楼层渲染："), 2, "writeState", [
			{ path: ["hp"], op: "set", value: 8 },
		]);
		await waitFor(() => {
			expect(api.writeSandboxState).toHaveBeenCalledWith(
				STORY_A,
				expect.objectContaining({
					nodeId: "n-1",
					renderer: "card-renderer",
					write: { path: ["hp"], op: "set", value: 8 },
				}),
			);
		});
		expect(await getFrame("故事级原卡交互沙箱")).toBeTruthy();
	});

	it("单独授予 sendMessage 后宿主配置与楼层发送立即生效，writeState 仍未授权时被拒绝", async () => {
		const harness = createHarness({});
		renderShell(`/stories/${STORY_A}/inspector`);
		await getFrame("故事级原卡交互沙箱");
		await waitForPermissionUi();
		await clickPermission(SEND_MESSAGE_LABEL, true);
		await waitFor(() => {
			expect(harness.calls).toContainEqual({
				storyId: STORY_A,
				capability: "sendMessage",
				granted: true,
			});
			expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(true);
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(false);
		});
		expect(harness.calls.some((call) => call.capability === "writeState")).toBe(
			false,
		);
		await waitFor(
			() => {
				expect(
					activeFrame("故事级原卡交互沙箱")?.getAttribute("srcdoc"),
				).toMatch(/"permissions":\[[^\]]*"sendMessage"/);
			},
			{ timeout: 2500 },
		);
		await bridgeFloor(await getFrame("楼层渲染："), 3, "sendMessage", [
			"从卡内按钮发送",
		]);
		await waitFor(() => {
			expect(api.streamTurn).toHaveBeenCalledWith(
				STORY_A,
				expect.objectContaining({ text: "从卡内按钮发送" }),
				expect.any(AbortSignal),
			);
		});
		await bridgeFloor(await getFrame("楼层渲染："), 4, "writeState", [
			{ path: ["hp"], op: "set", value: 5 },
		]);
		expect(api.writeSandboxState).not.toHaveBeenCalled();
	});

	it("授权失败不翻转也不报成功；随后正常授予显示成功提示并更新宿主", async () => {
		const harness = createHarness({});
		renderShell(`/stories/${STORY_A}/inspector`);
		await getFrame("故事级原卡交互沙箱");
		await waitForPermissionUi();
		harness.fail.add("writeState");

		await clickPermission(WRITE_STATE_LABEL, true);
		await waitFor(() => {
			expect(harness.calls).toContainEqual({
				storyId: STORY_A,
				capability: "writeState",
				granted: true,
			});
			expect(`${statusText()} ${alertText()}`).toMatch(/权限保存失败/);
		});
		expect(permissionOn(WRITE_STATE_LABEL)).toBe(false);
		expect(`${statusText()} ${alertText()}`).not.toMatch(
			/已授权|已授予|已开启|已启用/,
		);
		expect(
			activeFrame("故事级原卡交互沙箱")?.getAttribute("srcdoc"),
		).not.toMatch(/"permissions":\[[^\]]*"writeState"/);

		harness.fail.delete("writeState");
		await clickPermission(WRITE_STATE_LABEL, true);
		await waitFor(() => {
			expect(
				harness.calls.filter(
					(call) =>
						call.storyId === STORY_A &&
						call.capability === "writeState" &&
						call.granted === true,
				),
			).toHaveLength(2);
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(true);
		});
		await waitFor(() => {
			const feedback = `${statusText()} ${alertText()}`;
			expect(feedback).toMatch(/已授权|已授予|已开启|已启用/);
			expect(feedback).toMatch(/writeState|修改角色状态与变量/);
		});
		await waitFor(
			() => {
				expect(
					activeFrame("故事级原卡交互沙箱")?.getAttribute("srcdoc"),
				).toMatch(/"permissions":\[[^\]]*"writeState"/);
			},
			{ timeout: 2500 },
		);
	});

	it("跨故事切换期间旧控件不可用，不把旧故事操作提交给新故事", async () => {
		const harness = createHarness({});
		renderShell(`/stories/${STORY_A}/inspector`);
		await waitForPermissionUi();
		harness.defer(STORY_B);
		act(() => {
			navigateRef.current?.(`/stories/${STORY_B}/inspector`);
		});
		await waitFor(() => {
			expect(api.getStoryBootstrap).toHaveBeenCalledWith(STORY_B, {
				limit: 60,
			});
		});
		const staleControls = [
			...permissionControls(WRITE_STATE_LABEL),
			...permissionControls(SEND_MESSAGE_LABEL),
		];
		for (const control of staleControls) {
			expect(isDisabled(control)).toBe(true);
			fireEvent.click(control);
		}
		await act(async () => {
			await Promise.resolve();
		});
		expect(harness.calls.some((call) => call.storyId === STORY_B)).toBe(false);
		harness.resolveDeferred(STORY_B, ["writeState"]);
		await waitFor(() => {
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(true);
			expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(false);
		});
		expect(harness.calls.some((call) => call.storyId === STORY_B)).toBe(false);
	});

	it("旧故事迟到的权限响应不覆盖新故事已显示的权限状态", async () => {
		const harness = createHarness({ [STORY_B]: ["writeState"] });
		harness.defer(STORY_A);
		renderShell(`/stories/${STORY_A}/inspector`);
		await waitFor(() => {
			expect(storyDiagnosticsApi.getStoryDiagnostics).toHaveBeenCalledWith(
				STORY_A,
			);
			expect(api.getStorySandbox).toHaveBeenCalledWith(STORY_A);
		});
		act(() => {
			navigateRef.current?.(`/stories/${STORY_B}/inspector`);
		});
		await waitForPermissionUi();
		await waitFor(() => {
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(true);
			expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(false);
		});
		await act(async () => {
			harness.resolveDeferred(STORY_A, ["sendMessage"]);
			await Promise.resolve();
			await Promise.resolve();
		});
		await waitFor(() => {
			expect(permissionOn(WRITE_STATE_LABEL)).toBe(true);
			expect(permissionOn(SEND_MESSAGE_LABEL)).toBe(false);
		});
	});
});
