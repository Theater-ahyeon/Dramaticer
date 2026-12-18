import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryBootstrapView,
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
			title: `离开故事界面验收 ${storyId}`,
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n-1",
		},
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId,
			cardName: "离开故事界面验收",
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

function hostBootstrapFor(storyId: string): StorySandboxHostBootstrapView {
	return {
		storyId,
		enabled: true,
		renderer: "st-card-sandbox",
		characterName: "离开故事界面验收卡",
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

function NavCapture() {
	const navigate = useNavigate();
	useEffect(() => {
		navigateRef = navigate;
	}, [navigate]);
	return null;
}

function PlayRoute() {
	const { storyId = "" } = useParams<{ storyId: string }>();
	return <NextPlayView storyId={storyId} active />;
}

function renderRoutes() {
	return (
		<MemoryRouter initialEntries={["/stories/s-repro/play"]}>
			<ToastProvider>
				<NextShellProvider active initialStoryId="s-repro">
					<NavCapture />
					<Routes>
						<Route path="/stories/:storyId/play" element={<PlayRoute />} />
						<Route path="/" element={<div>书架</div>} />
					</Routes>
				</NextShellProvider>
			</ToastProvider>
		</MemoryRouter>
	);
}

describe("离开故事界面时常驻宿主活跃状态", () => {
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

	async function waitForFrame(): Promise<HTMLIFrameElement> {
		let target: HTMLIFrameElement | null = null;
		await waitFor(
			() => {
				const frames = Array.from(document.body.querySelectorAll("iframe"));
				expect(frames.length).toBe(1);
				const frame = frames[0] ?? null;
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

	it("离开故事界面时宿主必然卸载，旧动作不写入；返回后发送只生效一次", async () => {
		render(renderRoutes());
		const oldFrame = await waitForFrame();
		const oldFrameWindow = oldFrame.contentWindow;
		if (oldFrameWindow === null) throw new Error("iframe contentWindow 不存在");
		await bridge(oldFrameWindow, 1, "fillInput", "出发前草稿");
		await waitFor(() => {
			expect(
				screen.getByTestId<HTMLTextAreaElement>(NEXT_TESTIDS.composerTextarea)
					.value,
			).toBe("出发前草稿");
		});
		expect(streamTurn).not.toHaveBeenCalled();
		dispatched.length = 0;

		act(() => {
			navigateRef?.("/");
		});
		await waitFor(() => {
			expect(document.body.querySelectorAll("iframe").length).toBe(0);
		});
		await bridge(oldFrameWindow, 2, "fillInput", "离开后不应写入");
		await bridge(oldFrameWindow, 3, "sendMessage", "离开后不应发送");
		expect(streamTurn).not.toHaveBeenCalled();
		expect(dispatched).toHaveLength(0);

		act(() => {
			navigateRef?.("/stories/s-repro/play");
		});
		const newFrame = await waitForFrame();
		await waitFor(() => {
			expect(
				screen.getByTestId<HTMLTextAreaElement>(NEXT_TESTIDS.composerTextarea)
					.value,
			).toBe("出发前草稿");
		});
		expect(streamTurn).not.toHaveBeenCalled();

		const newFrameWindow = newFrame.contentWindow;
		if (newFrameWindow === null) throw new Error("iframe contentWindow 不存在");
		await bridge(newFrameWindow, 4, "sendMessage", "返回后发送");
		await waitFor(() => {
			expect(streamTurn).toHaveBeenCalledTimes(1);
		});
		expect(streamTurn).toHaveBeenCalledWith(
			"s-repro",
			expect.objectContaining({ text: "返回后发送" }),
			expect.any(AbortSignal),
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(streamTurn).toHaveBeenCalledTimes(1);
	});

	it("切档期间不能把上个故事的温度和输出策略存入新故事", async () => {
		const first = bootstrapFor("s-repro");
		const second = bootstrapFor("s-other");
		let release: () => void = () => {
			throw new Error("尚未请求新故事");
		};
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		vi.mocked(api.getStoryBootstrap).mockImplementation(async (storyId) => {
			if (storyId === "s-repro")
				return {
					...first,
					settings: {
						...first.settings,
						temperature: 0.11,
						followModelOutputLimit: true,
					},
				};
			await pending;
			return second;
		});
		vi.spyOn(api, "listPersonas").mockResolvedValue({ personas: [] });
		const update = vi
			.spyOn(api, "updateSettings")
			.mockResolvedValue(second.settings);
		const trigger = () =>
			screen.getByTestId<HTMLButtonElement>(NEXT_TESTIDS.topbarCapsuleBtn);
		render(renderRoutes());
		await screen.findByText(first.story.title);
		fireEvent.click(trigger());
		expect(
			screen.getByTestId<HTMLInputElement>(NEXT_TESTIDS.capsuleTempInput).value,
		).toBe("0.11");
		expect(
			screen.getByLabelText<HTMLInputElement>("跟随模型上限").checked,
		).toBe(true);
		await act(async () => {
			await navigateRef?.("/stories/s-other/play");
		});
		await waitFor(() =>
			expect(api.getStoryBootstrap).toHaveBeenCalledWith(
				"s-other",
				expect.anything(),
			),
		);
		fireEvent.click(trigger());
		const save = screen.queryByTestId(NEXT_TESTIDS.capsuleSamplingSaveBtn);
		if (save) fireEvent.click(save);
		expect(update).not.toHaveBeenCalled();
		expect(trigger().disabled).toBe(true);
		expect(screen.queryByText(first.story.title)).toBeNull();
		await act(async () => {
			release();
			await pending;
		});
		await screen.findByText(second.story.title);
		expect(trigger().disabled).toBe(false);
		fireEvent.click(trigger());
		expect(
			screen.getByTestId<HTMLInputElement>(NEXT_TESTIDS.capsuleTempInput).value,
		).toBe("0.8");
		expect(
			screen.getByLabelText<HTMLInputElement>("跟随模型上限").checked,
		).toBe(false);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.capsuleSamplingSaveBtn));
		await waitFor(() =>
			expect(update).toHaveBeenCalledWith("s-other", {
				temperature: 0.8,
				maxTokens: 2048,
			}),
		);
	});
});
