import type { GlobalPluginsView } from "@dramaticer/protocol";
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
	useLocation,
	useNavigate,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	emptyLore,
	emptyMemory,
	emptyTree,
	makeStoryBootstrap,
} from "./helpers/next-shell-fixtures";

let currentPath = "";
let navigateRef: NavigateFunction | null = null;

function RouterProbe() {
	const location = useLocation();
	const navigate = useNavigate();
	useEffect(() => {
		navigateRef = navigate;
	}, [navigate]);
	useEffect(() => {
		currentPath = location.pathname;
	}, [location.pathname]);
	return null;
}

function renderShellAt(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<RouterProbe />
			<NextShellRoot />
		</MemoryRouter>,
	);
}

function stubStoryApis(): void {
	vi.spyOn(api, "getStoryBootstrap").mockImplementation(async (storyId) =>
		makeStoryBootstrap(storyId, `验收故事 ${storyId}`),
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
}

async function waitTabSelected(tab: string): Promise<void> {
	await waitFor(
		() => {
			expect(
				screen
					.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}${tab}`)
					.getAttribute("aria-selected"),
			).toBe("true");
		},
		{ timeout: 5000 },
	);
}

describe("工作台导航扩展验收", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		sessionStorage.setItem("dramaticer.next.onboarding.dismissed", "1");
		currentPath = "";
		navigateRef = null;
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1440,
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

	it("从 /play 打开工作台后关闭，回到 /play 且工作台收起", async () => {
		stubStoryApis();
		renderShellAt("/stories/s-wb/play");
		await screen.findByTestId(NEXT_TESTIDS.playView, {}, { timeout: 5000 });
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.workbenchToggleBtn));
		await screen.findByTestId(NEXT_TESTIDS.workbench, {}, { timeout: 5000 });
		await waitTabSelected("memory");
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.workbenchCloseBtn));
		await waitFor(() => {
			expect(screen.queryByTestId(NEXT_TESTIDS.workbench)).toBeNull();
			expect(currentPath).toBe("/stories/s-wb/play");
		});
	});

	it("从 /play 打开工作台后刷新仍保持工作台与当前面板", async () => {
		stubStoryApis();
		const rendered = renderShellAt("/stories/s-wb/play");
		await screen.findByTestId(NEXT_TESTIDS.playView, {}, { timeout: 5000 });
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.workbenchToggleBtn));
		await screen.findByTestId(NEXT_TESTIDS.workbench, {}, { timeout: 5000 });
		await waitTabSelected("memory");
		const openPath = currentPath;
		rendered.unmount();
		renderShellAt(openPath);
		await screen.findByTestId(NEXT_TESTIDS.workbench, {}, { timeout: 5000 });
		await waitTabSelected("memory");
	});

	it("已映射面板切换后前进后退与刷新按意图返回，关闭回到 /play", async () => {
		stubStoryApis();
		const rendered = renderShellAt("/stories/s-wb/memory");
		await waitTabSelected("memory");
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`),
		);
		await waitFor(() => {
			expect(currentPath).toBe("/stories/s-wb/outline");
		});
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}lore`),
		);
		await waitFor(() => {
			expect(currentPath).toBe("/stories/s-wb/lore");
		});
		await waitTabSelected("lore");
		act(() => {
			navigateRef?.(-1);
		});
		await waitFor(() => {
			expect(currentPath).toBe("/stories/s-wb/outline");
		});
		await waitTabSelected("director");
		act(() => {
			navigateRef?.(1);
		});
		await waitFor(() => {
			expect(currentPath).toBe("/stories/s-wb/lore");
		});
		await waitTabSelected("lore");
		const refreshPath = currentPath;
		rendered.unmount();
		renderShellAt(refreshPath);
		await waitTabSelected("lore");
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.workbenchCloseBtn));
		await waitFor(() => {
			expect(currentPath).toBe("/stories/s-wb/play");
			expect(screen.queryByTestId(NEXT_TESTIDS.workbench)).toBeNull();
		});
	});

	it("不同故事之间切换面板与关闭不会串写旧故事路径", async () => {
		stubStoryApis();
		renderShellAt("/stories/story-a/outline");
		await waitTabSelected("director");
		act(() => {
			navigateRef?.("/stories/story-b/memory");
		});
		await waitFor(() => {
			expect(currentPath).toBe("/stories/story-b/memory");
		});
		await waitTabSelected("memory");
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`),
		);
		await waitFor(() => {
			expect(currentPath).toBe("/stories/story-b/outline");
		});
		await waitTabSelected("director");
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.workbenchCloseBtn));
		await waitFor(() => {
			expect(currentPath).toBe("/stories/story-b/play");
			expect(screen.queryByTestId(NEXT_TESTIDS.workbench)).toBeNull();
		});
	});

	it("从 /memory 切到时空后刷新应恢复时空，不回到记忆", async () => {
		stubStoryApis();
		const rendered = renderShellAt("/stories/s-wb/memory");
		await waitTabSelected("memory");
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}timeline`),
		);
		await waitTabSelected("timeline");
		const pathAfterTimeline = currentPath;
		rendered.unmount();
		renderShellAt(pathAfterTimeline);
		await waitTabSelected("timeline");
	});

	it("从 /memory 切到检视器后刷新应恢复检视器，不回到记忆", async () => {
		stubStoryApis();
		const rendered = renderShellAt("/stories/s-wb/memory");
		await waitTabSelected("memory");
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`),
		);
		await waitTabSelected("inspector");
		const pathAfterInspector = currentPath;
		rendered.unmount();
		renderShellAt(pathAfterInspector);
		await waitTabSelected("inspector");
	});

	it("从 /memory 依次切时空与检视器后，后退应回到时空面板", async () => {
		stubStoryApis();
		renderShellAt("/stories/s-wb/memory");
		await waitTabSelected("memory");
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}timeline`),
		);
		await waitTabSelected("timeline");
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`),
		);
		await waitTabSelected("inspector");
		act(() => {
			navigateRef?.(-1);
		});
		await waitTabSelected("timeline");
	});
});
