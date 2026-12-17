import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryBootstrapView,
	type StorySandboxHostBootstrapView,
	type StorySandboxView,
} from "@dramaticer/protocol";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
	type MockInstance,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

function bootstrap(): StoryBootstrapView {
	return {
		story: {
			id: "s-repro",
			title: "常驻宿主按钮复现",
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n-1",
		},
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId: "s-repro",
			cardName: "常驻宿主按钮复现",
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
		features: { storyId: "s-repro", tier: "lite", groups: [] },
		path: {
			storyId: "s-repro",
			headNodeId: "n-1",
			headRevision: 1,
			hasMore: false,
			nodes: [
				{
					id: "n-1",
					storyId: "s-repro",
					parentId: null,
					role: "assistant",
					raw: "开场",
					createdAt: "2026-12-13T00:00:00.000Z",
					images: [],
				},
			],
		},
		floors: { storyId: "s-repro", headNodeId: "n-1", floors: [] },
		activeTurn: {
			storyId: "s-repro",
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
			storyId: "s-repro",
			profileId: "next-gen-native",
			scopeRevision: 1,
			profiles: [],
			plugins: [],
			options: {},
			loreMigration: {
				totalCount: 0,
				migratedCount: 0,
				pendingCount: 0,
				stagedAxiomCount: 0,
			},
		},
		dock: {
			storyId: "s-repro",
			present: [],
			secrets: [],
			soon: [],
			sceneGoal: null,
			recap: null,
		},
		greetings: {
			storyId: "s-repro",
			greetings: [],
			current: null,
			atOpening: false,
		},
		direction: {
			storyId: "s-repro",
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
	} as StoryBootstrapView;
}

const HOST_BOOTSTRAP: StorySandboxHostBootstrapView = {
	storyId: "s-repro",
	enabled: true,
	renderer: "st-card-sandbox",
	characterName: "宿主复现卡",
	permissions: ["fillInput", "sendMessage"],
	grantedCapabilities: ["sendMessage"],
	allowedDomainGroups: { media: [], cdn: [], api: [] },
	allowDynamicEval: false,
	bootNonce: "nonce-repro",
	headNodeId: "n-1",
	headRevision: 1,
	storageQuotaBytes: 65536,
	mvuState: {},
	nativeProjection: {},
	floorsWindow: [],
	loreEntries: [],
	events: {},
	vendorAssetUrls: {
		jqueryJs: "/vendor/jquery.js",
		lodashJs: "/vendor/lodash.js",
		toastrJs: "/vendor/toastr.js",
		toastrCss: "/vendor/toastr.css",
	},
	storyAssets: [],
	inlineScripts: [],
	storageSnapshot: { local: {}, session: {} },
};

const SANDBOX_VIEW: StorySandboxView = {
	storyId: "s-repro",
	allowedDomains: [],
	allowedDomainGroups: { media: [], cdn: [], api: [] },
	detectedDomains: [],
	detectedDomainSuggestions: [],
	grantedCapabilities: ["sendMessage"],
	allowDynamicEval: false,
	sandboxEnabled: true,
	hasCardFrontend: true,
	regexRuleCount: 0,
	renderers: [],
};

describe("常驻重卡宿主按钮 sendMessage / fillInput 复现", () => {
	let streamTurn: MockInstance<typeof api.streamTurn>;
	let dispatched: CustomEvent[];

	beforeEach(() => {
		cleanup();
		dispatched = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("单元测试禁止网络访问");
			}),
		);
		Object.defineProperty(window, "visualViewport", {
			configurable: true,
			value: {
				height: window.innerHeight,
				offsetTop: 0,
				addEventListener: () => undefined,
				removeEventListener: () => undefined,
			},
		});
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(bootstrap());
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		vi.spyOn(api, "getStorySandboxHost").mockResolvedValue(HOST_BOOTSTRAP);
		vi.spyOn(api, "getStorySandbox").mockResolvedValue(SANDBOX_VIEW);
		streamTurn = vi
			.spyOn(api, "streamTurn")
			.mockImplementation(async function* () {});
		const originalDispatch = window.dispatchEvent.bind(window);
		vi.spyOn(window, "dispatchEvent").mockImplementation((event: Event) => {
			if (
				event.type === "dramaticer:sandbox-composer-action" &&
				event instanceof CustomEvent
			) {
				dispatched.push(event);
			}
			return originalDispatch(event);
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	async function mountHostAndGetFrame(): Promise<HTMLIFrameElement> {
		render(
			<MemoryRouter initialEntries={["/stories/s-repro/play"]}>
				<ToastProvider>
					<NextShellProvider active initialStoryId="s-repro">
						<NextPlayView storyId="s-repro" active />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		await waitFor(
			() => {
				expect(api.getStorySandboxHost).toHaveBeenCalledWith("s-repro");
				expect(document.body.querySelectorAll("iframe").length).toBe(1);
			},
			{ timeout: 3_000 },
		);
		const iframe = document.body.querySelector("iframe");
		if (iframe === null) throw new Error("常驻宿主 iframe 未渲染");
		await waitFor(() => {
			expect(iframe.contentWindow).not.toBeNull();
		});
		return iframe;
	}

	async function bridge(
		iframe: HTMLIFrameElement,
		id: number,
		method: "fillInput" | "sendMessage",
		text: string,
	): Promise<void> {
		const frameWindow = iframe.contentWindow;
		if (frameWindow === null) throw new Error("iframe contentWindow 不存在");
		await act(async () => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: { type: "floor:bridge", id, method, args: [text] },
					source: frameWindow,
					origin: "null",
				}),
			);
			await Promise.resolve();
		});
	}

	it("fillInput 应进入写作台草稿（当前宿主只派发事件，没有消费者）", async () => {
		const iframe = await mountHostAndGetFrame();
		await bridge(iframe, 1, "fillInput", "填入写作台的草稿");
		await waitFor(() => {
			expect(dispatched).toHaveLength(1);
		});
		expect(dispatched[0]?.detail).toEqual({
			storyId: "s-repro",
			kind: "fillInput",
			text: "填入写作台的草稿",
		});
		const textarea = screen.getByTestId<HTMLTextAreaElement>(
			NEXT_TESTIDS.composerTextarea,
		);
		expect(textarea.value).toBe("填入写作台的草稿");
	});

	it("sendMessage 应发起回合（当前宿主只派发事件，没有消费者）", async () => {
		const iframe = await mountHostAndGetFrame();
		await bridge(iframe, 2, "sendMessage", "从卡内按钮发送");
		await waitFor(() => {
			expect(dispatched).toHaveLength(1);
		});
		expect(dispatched[0]?.detail).toEqual({
			storyId: "s-repro",
			kind: "sendMessage",
			text: "从卡内按钮发送",
		});
		await waitFor(() => {
			expect(streamTurn).toHaveBeenCalledWith(
				"s-repro",
				expect.objectContaining({ text: "从卡内按钮发送" }),
				expect.any(AbortSignal),
			);
		});
	});
});
