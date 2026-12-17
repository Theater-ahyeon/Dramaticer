import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryBootstrapView,
	type StorySandboxHostBootstrapView,
	type StorySandboxView,
} from "@dramaticer/protocol";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import {
	MemoryRouter,
	type NavigateFunction,
	Route,
	Routes,
	useNavigate,
	useParams,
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
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

function bootstrapFor(storyId: string): StoryBootstrapView {
	return {
		story: {
			id: storyId,
			title: `常驻宿主按钮补充验收 ${storyId}`,
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n-1",
		},
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId,
			cardName: "常驻宿主按钮补充验收",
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
		features: { storyId, tier: "lite", groups: [] },
		path: {
			storyId,
			headNodeId: "n-1",
			headRevision: 1,
			hasMore: false,
			nodes: [
				{
					id: "n-1",
					storyId,
					parentId: null,
					role: "assistant",
					raw: "开场",
					createdAt: "2026-12-13T00:00:00.000Z",
					images: [],
				},
			],
		},
		floors: { storyId, headNodeId: "n-1", floors: [] },
		activeTurn: {
			storyId,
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
			storyId,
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
			storyId,
			present: [],
			secrets: [],
			soon: [],
			sceneGoal: null,
			recap: null,
		},
		greetings: {
			storyId,
			greetings: [],
			current: null,
			atOpening: false,
		},
		direction: {
			storyId,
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

function hostBootstrapFor(
	storyId: string,
	grantedCapabilities: readonly ("sendMessage" | "fillInput")[] = [
		"sendMessage",
	],
): StorySandboxHostBootstrapView {
	return {
		storyId,
		enabled: true,
		renderer: "st-card-sandbox",
		characterName: "宿主补充验收卡",
		permissions: ["fillInput", "sendMessage"],
		grantedCapabilities,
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
}

function sandboxViewFor(storyId: string): StorySandboxView {
	return {
		storyId,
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
}

let navigateRef: NavigateFunction | null = null;

function PlayRoute() {
	const { storyId = "" } = useParams<{ storyId: string }>();
	const navigate = useNavigate();
	useEffect(() => {
		navigateRef = navigate;
	}, [navigate]);
	return <NextPlayView storyId={storyId} active />;
}

function renderPlay(storyId: string) {
	return (
		<MemoryRouter initialEntries={[`/stories/${storyId}/play`]}>
			<ToastProvider>
				<NextShellProvider active initialStoryId="s-repro">
					<Routes>
						<Route path="/stories/:storyId/play" element={<PlayRoute />} />
					</Routes>
				</NextShellProvider>
			</ToastProvider>
		</MemoryRouter>
	);
}

describe("常驻重卡宿主补充验收", () => {
	let streamTurn: MockInstance<typeof api.streamTurn>;
	let dispatched: CustomEvent[];

	beforeEach(() => {
		cleanup();
		localStorage.clear();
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
		vi.spyOn(api, "getStoryBootstrap").mockImplementation(async (storyId) =>
			bootstrapFor(storyId),
		);
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		vi.spyOn(api, "getStorySandboxHost").mockImplementation(async (storyId) =>
			hostBootstrapFor(storyId),
		);
		vi.spyOn(api, "getStorySandbox").mockImplementation(async (storyId) =>
			sandboxViewFor(storyId),
		);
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

	async function waitForFrame(
		storyId: string,
		previous?: HTMLIFrameElement | null,
	): Promise<HTMLIFrameElement> {
		await waitFor(
			() => {
				expect(api.getStorySandboxHost).toHaveBeenCalledWith(storyId);
			},
			{ timeout: 3_000 },
		);
		let target: HTMLIFrameElement | null = null;
		await waitFor(
			() => {
				const frames = Array.from(document.body.querySelectorAll("iframe"));
				expect(frames.length).toBe(1);
				const frame = frames[0] ?? null;
				expect(frame).not.toBeNull();
				expect(frame).not.toBe(previous ?? null);
				expect(frame?.contentWindow).not.toBeNull();
				target = frame;
			},
			{ timeout: 3_000 },
		);
		await act(async () => {
			await Promise.resolve();
		});
		if (target === null) throw new Error("常驻宿主 iframe 未渲染");
		return target;
	}

	async function bridge(
		frameWindow: Window,
		id: number,
		method: "fillInput" | "sendMessage",
		text: string,
	): Promise<void> {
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

	function frameWindowOf(iframe: HTMLIFrameElement): Window {
		const frameWindow = iframe.contentWindow;
		if (frameWindow === null) throw new Error("iframe contentWindow 不存在");
		return frameWindow;
	}

	it("fillInput 只填草稿不发回合，sendMessage 只触发一次回合", async () => {
		render(renderPlay("s-repro"));
		const iframe = await waitForFrame("s-repro");
		await bridge(frameWindowOf(iframe), 1, "fillInput", "只填入不发送");
		await waitFor(() => {
			expect(
				screen.getByTestId<HTMLTextAreaElement>(NEXT_TESTIDS.composerTextarea)
					.value,
			).toBe("只填入不发送");
		});
		expect(streamTurn).not.toHaveBeenCalled();

		await bridge(frameWindowOf(iframe), 2, "sendMessage", "只发送一次");
		await waitFor(() => {
			expect(streamTurn).toHaveBeenCalledTimes(1);
		});
		expect(streamTurn).toHaveBeenCalledWith(
			"s-repro",
			expect.objectContaining({ text: "只发送一次" }),
			expect.any(AbortSignal),
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(streamTurn).toHaveBeenCalledTimes(1);
	});

	it("切换故事后旧宿主不向新故事串消息，新宿主仍可填入", async () => {
		render(renderPlay("s-repro"));
		const oldFrame = await waitForFrame("s-repro");
		const oldFrameWindow = frameWindowOf(oldFrame);
		await bridge(oldFrameWindow, 1, "fillInput", "旧故事草稿");
		await waitFor(() => {
			expect(
				screen.getByTestId<HTMLTextAreaElement>(NEXT_TESTIDS.composerTextarea)
					.value,
			).toBe("旧故事草稿");
		});

		act(() => {
			navigateRef?.("/stories/s-other/play");
		});
		await waitFor(() => {
			expect(api.getStoryBootstrap).toHaveBeenCalledWith("s-other", {
				limit: 60,
			});
		});
		const newFrame = await waitForFrame("s-other", oldFrame);
		await waitFor(() => {
			expect(
				screen.getByTestId<HTMLTextAreaElement>(NEXT_TESTIDS.composerTextarea)
					.value,
			).toBe("");
		});
		await bridge(oldFrameWindow, 2, "sendMessage", "旧故事不应发送");
		await act(async () => {
			await Promise.resolve();
		});
		expect(streamTurn).not.toHaveBeenCalled();

		await bridge(frameWindowOf(newFrame), 3, "fillInput", "新故事草稿");
		await waitFor(() => {
			expect(
				screen.getByTestId<HTMLTextAreaElement>(NEXT_TESTIDS.composerTextarea)
					.value,
			).toBe("新故事草稿");
		});
		expect(streamTurn).not.toHaveBeenCalled();
	});

	it("卸载后旧宿主事件不再触发回合", async () => {
		const view = render(renderPlay("s-repro"));
		const frame = await waitForFrame("s-repro");
		const frameWindow = frameWindowOf(frame);
		view.unmount();
		await bridge(frameWindow, 1, "sendMessage", "卸载后不应发送");
		expect(streamTurn).not.toHaveBeenCalled();
		expect(dispatched).toHaveLength(0);
	});

	it("未授权 sendMessage 保持被拒绝，fillInput 仍受普通权限控制", async () => {
		vi.spyOn(api, "getStorySandboxHost").mockImplementation(async (storyId) =>
			hostBootstrapFor(storyId, []),
		);
		render(renderPlay("s-repro"));
		const iframe = await waitForFrame("s-repro");
		await bridge(frameWindowOf(iframe), 1, "sendMessage", "未授权发送");
		await act(async () => {
			await Promise.resolve();
		});
		expect(streamTurn).not.toHaveBeenCalled();
		expect(dispatched).toHaveLength(0);

		await bridge(frameWindowOf(iframe), 2, "fillInput", "仍可填入");
		await waitFor(() => {
			expect(
				screen.getByTestId<HTMLTextAreaElement>(NEXT_TESTIDS.composerTextarea)
					.value,
			).toBe("仍可填入");
		});
		expect(streamTurn).not.toHaveBeenCalled();
		expect(dispatched).toHaveLength(1);
	});
});
