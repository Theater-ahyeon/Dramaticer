import type { GlobalPluginsView } from "@dramaticer/protocol";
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
import { api } from "../src/api";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	emptyLore,
	emptyMemory,
	emptyTree,
	makeStoryBootstrap,
} from "./helpers/next-shell-fixtures";

describe("退回书架后的故事专属命令", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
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

	it("从故事页退回书架后，命令面板不再提供失效的故事专属命令", async () => {
		const storyId = "s-leave";
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(
			makeStoryBootstrap(storyId, "退回书架验收故事"),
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
		vi.spyOn(api, "getStoryMemory").mockResolvedValue(emptyMemory(storyId));
		vi.spyOn(api, "getLore").mockResolvedValue(emptyLore(storyId));
		vi.spyOn(api, "getTreeLazy").mockResolvedValue(emptyTree(storyId));
		render(
			<MemoryRouter initialEntries={[`/stories/${storyId}/play`]}>
				<NextShellRoot />
			</MemoryRouter>,
		);
		await screen.findByTestId(NEXT_TESTIDS.playView, undefined, {
			timeout: 5000,
		});
		await waitFor(() => {
			expect(
				screen.getByTestId(NEXT_TESTIDS.navStory).getAttribute("href"),
			).toBe(`/stories/${storyId}/play`);
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.navShelf));
		await screen.findByTestId(NEXT_TESTIDS.shelfNewStoryTitle, undefined, {
			timeout: 5000,
		});
		act(() => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "k",
					code: "KeyK",
					ctrlKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		await screen.findByTestId(NEXT_TESTIDS.paletteDialog, undefined, {
			timeout: 5000,
		});
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.paletteItemPrefix}mode-fast`),
		).toBeNull();
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.paletteItemPrefix}mode-plan`),
		).toBeNull();
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.paletteItemPrefix}mode-deep`),
		).toBeNull();
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.paletteItemPrefix}story-undo`),
		).toBeNull();
	});
});
