import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryBootstrapView,
} from "@dramaticer/protocol";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextShellProvider } from "../src/shell/next-context";

const captured = vi.hoisted(() => ({
	current: null as Record<string, unknown> | null,
}));

vi.mock("../src/shell/NextPlayStageExtras", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../src/shell/NextPlayStageExtras")>();
	return {
		...actual,
		NextHeavyCardSlot: (props: Record<string, unknown>) => {
			captured.current = props;
			return null;
		},
	};
});

function bootstrapFor(storyId: string): StoryBootstrapView {
	return {
		story: {
			id: storyId,
			title: "标题不得丢失的测试故事",
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n-1",
		},
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId,
			cardName: "标题不得丢失的测试故事",
			characterPrompt: null,
			persona: null,
			templateId: null,
			model: null,
			temperature: 0.8,
			maxTokens: 2048,
			turnMode: "fast",
			viewpoint: null,
			imageConfig: DEFAULT_IMAGE_CONFIG,
			pluginOverrides: { config: {}, switches: {} },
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

function TitleRoute() {
	const { storyId = "" } = useParams<{ storyId: string }>();
	return <NextPlayView storyId={storyId} active />;
}

describe("NextPlayView 向重卡宿主传标题", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		captured.current = null;
	});

	it("NextHeavyCardSlot 应继续收到当前故事标题", async () => {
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
		vi.spyOn(api, "getStoryBootstrap").mockImplementation(async (storyId) =>
			bootstrapFor(storyId),
		);
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		render(
			<MemoryRouter initialEntries={["/stories/s-title/play"]}>
				<ToastProvider>
					<NextShellProvider active initialStoryId="s-title">
						<Routes>
							<Route path="/stories/:storyId/play" element={<TitleRoute />} />
						</Routes>
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		await waitFor(() => {
			expect(captured.current?.storyId).toBe("s-title");
		});
		expect(captured.current?.title).toBe("标题不得丢失的测试故事");
		vi.unstubAllGlobals();
	});
});
