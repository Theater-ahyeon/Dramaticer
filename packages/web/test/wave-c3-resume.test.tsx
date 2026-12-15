import type { StoryBootstrapView } from "@dramaticer/protocol";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import type { SseEvent } from "../src/api/sse";
import type { PlayTurnStreaming } from "../src/lib/streaming-store";
import { ToastProvider } from "../src/lib/toast";
import { usePlaySession } from "../src/shell/usePlaySession";

const onActivateStory = () => {};

const wrapper = ({ children }: { readonly children: ReactNode }) => (
	<ToastProvider>{children}</ToastProvider>
);

function makeBoot(id: string): StoryBootstrapView {
	return {
		story: {
			id,
			title: `故事-${id}`,
			createdAt: "2026-01-01T00:00:00Z",
			headNodeId: null,
			headRevision: 0,
		},
		path: {
			storyId: id,
			headNodeId: null,
			headRevision: 0,
			nodes: [],
			hasMore: false,
		},
		floors: { storyId: id, headNodeId: null, floors: [] },
		activeTurn: {
			storyId: id,
			active: true,
			status: "running",
			runId: "run-1",
			deepRunId: null,
			userNodeId: null,
			mode: "fast",
			lastSeq: 0,
			firstSeq: 0,
			startedAt: null,
			firstTokenMs: null,
			finishedAt: null,
		},
		settings: {
			storyId: id,
			turnMode: "fast",
			budgetTokens: 4096,
			structuredOutput: "text-tags",
			viewpoint: "third",
			temperature: 0.7,
			reasoning: "off",
		} as unknown as StoryBootstrapView["settings"],
		features: {
			storyId: id,
			profile: "next-gen-native",
			switches: {},
		} as unknown as StoryBootstrapView["features"],
		plugins: {
			storyId: id,
			profileId: "next-gen-native",
			scopeRevision: 1,
			profiles: [],
			plugins: [],
			options: {},
			loreMigration: {
				hasLegacyPlugins: false,
				migratedAt: null,
				summary: null,
			},
		} as unknown as StoryBootstrapView["plugins"],
		dock: {
			storyId: id,
			headNodeId: null,
			present: [],
			soon: [],
			openClues: [],
			recentChanges: [],
			latestChange: null,
		} as unknown as StoryBootstrapView["dock"],
		greetings: { storyId: id, greetings: [], currentGreetingIndex: 0 },
		direction: { storyId: id, pushDirections: [], lines: [], canon: null },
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
	} as unknown as StoryBootstrapView;
}

function streaming(text: string, lastEventSeq = 0): PlayTurnStreaming {
	return {
		mode: "fast",
		said: null,
		pushLabel: null,
		text,
		thinking: "",
		blocks: null,
		stages: [],
		checks: [],
		error: null,
		runId: "run-1",
		streamId: "st-1",
		lastEventSeq,
	};
}

/** 模拟浏览器把页面切到后台再切回前台。 */
function setVisibility(state: "hidden" | "visible") {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		get: () => state,
	});
	act(() => {
		document.dispatchEvent(new Event("visibilitychange"));
	});
}

describe("切后台回到前台自动续传", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("回到前台时对未完成的活跃回合发起续传，并带上已收到的偏移", async () => {
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(makeBoot("s-vis"));
		const streamActiveTurnSpy = vi
			.spyOn(api, "streamActiveTurn")
			.mockImplementation(async function* () {
				yield {
					event: "text.delta",
					data: { delta: "续传正文" },
					id: 8,
				} as unknown as SseEvent;
			});

		const { result } = renderHook(
			() => usePlaySession({ storyId: "s-vis", active: true, onActivateStory }),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.settings).not.toBeNull());
		// bootstrap 命中活跃回合时会先续传一次；这里只关心切回前台那一次。
		await waitFor(() => expect(streamActiveTurnSpy).toHaveBeenCalled());
		act(() => {
			result.current.streamingStore.set(streaming("已收到的一半", 7));
		});
		setVisibility("hidden");

		streamActiveTurnSpy.mockClear();
		setVisibility("visible");

		await waitFor(() => expect(streamActiveTurnSpy).toHaveBeenCalled());
		expect(streamActiveTurnSpy).toHaveBeenCalledWith(
			"s-vis",
			7,
			expect.any(AbortSignal),
		);
	});

	it("页面仍在可见状态时重复派发 visibilitychange 不重复续传", async () => {
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(makeBoot("s-vis-2"));
		const streamActiveTurnSpy = vi
			.spyOn(api, "streamActiveTurn")
			.mockImplementation(async function* () {
				yield {
					event: "text.delta",
					data: { delta: "续传正文" },
					id: 4,
				} as unknown as SseEvent;
			});

		const { result } = renderHook(
			() =>
				usePlaySession({ storyId: "s-vis-2", active: true, onActivateStory }),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.settings).not.toBeNull());
		await waitFor(() => expect(streamActiveTurnSpy).toHaveBeenCalled());
		act(() => {
			result.current.streamingStore.set(streaming("已收到的一半", 3));
		});
		streamActiveTurnSpy.mockClear();

		setVisibility("visible");
		setVisibility("visible");

		await waitFor(() => expect(streamActiveTurnSpy).toHaveBeenCalledTimes(1));
	});
});

describe("断流后保留已收到的半截增量", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("流在中途断开时报错，但已收到的正文仍留在流式状态里", async () => {
		vi.spyOn(api, "getStoryBootstrap").mockRejectedValue(new Error("测试故事"));
		vi.spyOn(api, "streamTurn").mockImplementation(async function* () {
			yield {
				event: "turn.started",
				data: { storyId: "s-cut", runId: "run-1", streamId: "st-1" },
			} as unknown as SseEvent;
			yield {
				event: "text.delta",
				data: { delta: "雨夜窗棂微响，" },
			} as unknown as SseEvent;
			throw new Error("网络中断");
		});

		const { result } = renderHook(
			() => usePlaySession({ storyId: "s-cut", active: true, onActivateStory }),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.loadError).not.toBeNull());

		await act(async () => {
			await result.current.runTurnStream({ text: "继续" });
		});

		const snapshot = result.current.streamingStore.getSnapshot();
		expect(snapshot?.error).toBeTruthy();
		expect(snapshot?.text).toBe("雨夜窗棂微响，");
	});
});
