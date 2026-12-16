import type { GlobalPluginsView, StoryView } from "@dramaticer/protocol";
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

function stubStoryApis(storyId: string): void {
	vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(
		makeStoryBootstrap(storyId, "面板切换验收故事"),
	);
	vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
	vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
	vi.spyOn(api, "getChannels").mockResolvedValue({
		channels: [],
		models: [],
		roles: { writer: null, settler: null, planner: null },
		warnings: [],
	} as never);
	vi.spyOn(api, "listStories").mockResolvedValue([] as StoryView[]);
	vi.spyOn(api, "listCanonBooks").mockResolvedValue([]);
	vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
		plugins: [],
		switches: { "native.canon": false },
	} as unknown as GlobalPluginsView);
	vi.spyOn(api, "getStoryMemory").mockResolvedValue(emptyMemory(storyId));
	vi.spyOn(api, "getLore").mockResolvedValue(emptyLore(storyId));
	vi.spyOn(api, "getTreeLazy").mockResolvedValue(emptyTree(storyId));
}

describe("工作台面板切换、URL、刷新与后退", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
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
		sessionStorage.setItem("dramaticer.next.onboarding.dismissed", "1");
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

	it("直接打开 /outline 能按路由打开导演签", async () => {
		stubStoryApis("s-wb");
		renderShellAt("/stories/s-wb/outline");
		await waitFor(
			() => {
				expect(
					screen
						.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`)
						.getAttribute("aria-selected"),
				).toBe("true");
			},
			{ timeout: 5000 },
		);
	});

	it("点击切换面板应同步 URL，后退与刷新后按意图回到对应面板", async () => {
		stubStoryApis("s-wb");
		const rendered = renderShellAt("/stories/s-wb/memory");
		await waitFor(
			() => {
				expect(
					screen
						.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`)
						.getAttribute("aria-selected"),
				).toBe("true");
			},
			{ timeout: 5000 },
		);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`),
		);
		await waitFor(
			() => {
				expect(currentPath).toBe("/stories/s-wb/outline");
				expect(
					screen
						.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`)
						.getAttribute("aria-selected"),
				).toBe("true");
			},
			{ timeout: 5000 },
		);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}lore`),
		);
		await waitFor(
			() => {
				expect(currentPath).toBe("/stories/s-wb/lore");
				expect(
					screen
						.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}lore`)
						.getAttribute("aria-selected"),
				).toBe("true");
			},
			{ timeout: 5000 },
		);
		act(() => {
			navigateRef?.(-1);
		});
		await waitFor(
			() => {
				expect(currentPath).toBe("/stories/s-wb/outline");
				expect(
					screen
						.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`)
						.getAttribute("aria-selected"),
				).toBe("true");
			},
			{ timeout: 5000 },
		);

		const refreshPath = currentPath;
		rendered.unmount();
		renderShellAt(refreshPath);
		await waitFor(
			() => {
				expect(
					screen
						.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`)
						.getAttribute("aria-selected"),
				).toBe("true");
			},
			{ timeout: 5000 },
		);
	});
});
