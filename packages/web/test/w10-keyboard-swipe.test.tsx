import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryBootstrapView,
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
import { NextShellProvider, useNextShell } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

function bootstrap(): StoryBootstrapView {
	return {
		story: {
			id: "s-keys",
			title: "键盘切候选",
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n-last",
		},
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId: "s-keys",
			cardName: "键盘切候选",
			characterPrompt: null,
			persona: null,
			templateId: null,
			model: null,
			temperature: 0.8,
			maxTokens: 2048,
			turnMode: "fast",
			viewpoint: null,
			imageConfig: DEFAULT_IMAGE_CONFIG,
			updatedAt: "2026-12-13T00:00:00.000Z",
		},
		features: { storyId: "s-keys", tier: "lite", groups: [] },
		path: {
			storyId: "s-keys",
			headNodeId: "n-last",
			headRevision: 2,
			hasMore: false,
			nodes: [
				{
					id: "n-user",
					storyId: "s-keys",
					parentId: null,
					role: "user",
					raw: "我推门。",
					createdAt: "2026-12-13T00:00:00.000Z",
					images: [],
				},
				{
					id: "n-last",
					storyId: "s-keys",
					parentId: "n-user",
					role: "assistant",
					raw: "门开了。",
					createdAt: "2026-12-13T00:00:01.000Z",
					images: [],
					candidateCount: 3,
					candidateIndex: 2,
				},
			],
		},
		floors: { storyId: "s-keys", headNodeId: "n-last", floors: [] },
		activeTurn: {
			storyId: "s-keys",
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
			storyId: "s-keys",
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
			storyId: "s-keys",
			present: [],
			secrets: [],
			soon: [],
			sceneGoal: null,
			recap: null,
		},
		greetings: {
			storyId: "s-keys",
			greetings: [],
			current: null,
			atOpening: false,
		},
		direction: {
			storyId: "s-keys",
			nodeId: "n-last",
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

interface PlayActions {
	swipeFocused?: (delta: -1 | 1) => void;
	isPushDirectionsVisible?: () => boolean;
}

function ActionProbe({
	onReady,
}: {
	readonly onReady: (ref: { current: PlayActions }) => void;
}) {
	const { playActionsRef } = useNextShell();
	onReady(playActionsRef);
	return null;
}

describe("键盘切候选版本", () => {
	let getNodeCandidates: MockInstance<typeof api.getNodeCandidates>;

	beforeEach(() => {
		cleanup();
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(bootstrap());
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		getNodeCandidates = vi.spyOn(api, "getNodeCandidates").mockResolvedValue({
			nodeId: "n-last",
			parentId: "n-user",
			storyId: "s-keys",
			total: 3,
			offset: 0,
			limit: 1,
			candidates: [],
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
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	async function mount() {
		const holder: { ref: { current: PlayActions } } = { ref: { current: {} } };
		render(
			<MemoryRouter initialEntries={["/stories/s-keys/play"]}>
				<ToastProvider>
					<NextShellProvider active initialStoryId="s-keys">
						<NextPlayView storyId="s-keys" active />
						<ActionProbe
							onReady={(ref) => {
								holder.ref = ref;
							}}
						/>
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		await waitFor(() => {
			expect(holder.ref.current.swipeFocused).toBeTypeOf("function");
			expect(
				screen.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-last`),
			).toBeTruthy();
		});
		return holder.ref;
	}

	it("ArrowLeft 派发到上一候选版本", async () => {
		const actionsRef = await mount();
		act(() => {
			actionsRef.current.swipeFocused?.(-1);
		});
		await waitFor(() => {
			expect(getNodeCandidates).toHaveBeenCalledTimes(1);
		});
		expect(getNodeCandidates.mock.calls[0]?.[0]).toBe("n-last");
		expect(getNodeCandidates.mock.calls[0]?.[1]).toMatchObject({
			offset: 0,
			limit: 1,
		});
	});

	it("ArrowRight 派发到下一候选版本", async () => {
		const actionsRef = await mount();
		act(() => {
			actionsRef.current.swipeFocused?.(1);
		});
		await waitFor(() => {
			expect(getNodeCandidates).toHaveBeenCalledTimes(1);
		});
		expect(getNodeCandidates.mock.calls[0]?.[0]).toBe("n-last");
		expect(getNodeCandidates.mock.calls[0]?.[1]).toMatchObject({
			offset: 2,
			limit: 1,
		});
	});
});
