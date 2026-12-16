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

function stubStoryShellApis(storyId: string): void {
	vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(
		makeStoryBootstrap(storyId, "命令面板验收故事"),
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
}

function pressCtrlK(): void {
	window.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "k",
			code: "KeyK",
			ctrlKey: true,
			bubbles: true,
			cancelable: true,
		}),
	);
}

describe("命令面板键盘操作与焦点", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.setItem("dramaticer.next.onboarding.dismissed", "1");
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

	function renderStory(storyId = "s-palette") {
		stubStoryShellApis(storyId);
		return render(
			<MemoryRouter initialEntries={[`/stories/${storyId}/play`]}>
				<NextShellRoot />
			</MemoryRouter>,
		);
	}

	it("Ctrl+K 过滤后用方向键切换高亮，Enter 执行当前高亮项", async () => {
		renderStory();
		await screen.findByTestId(NEXT_TESTIDS.playView, undefined, {
			timeout: 5000,
		});
		act(() => {
			pressCtrlK();
		});
		const input = await screen.findByTestId<HTMLInputElement>(
			NEXT_TESTIDS.paletteInput,
			undefined,
			{ timeout: 5000 },
		);
		await waitFor(() => {
			expect(document.activeElement).toBe(input);
		});
		fireEvent.change(input, { target: { value: "工作台" } });
		await waitFor(() => {
			expect(
				screen.getByTestId(`${NEXT_TESTIDS.paletteItemPrefix}wb-memory`),
			).toBeTruthy();
		});
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(
			() => {
				const panel =
					screen.queryByTestId(
						`${NEXT_TESTIDS.workbenchPanelPrefix}director`,
					) ??
					screen.queryByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}memory`);
				expect(panel).not.toBeNull();
			},
			{ timeout: 5000 },
		);
		expect(
			screen
				.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`)
				.getAttribute("aria-selected"),
		).toBe("true");
	});

	it("Escape 关闭命令面板并把输入焦点还给打开前的控件", async () => {
		renderStory();
		await screen.findByTestId(NEXT_TESTIDS.playView, undefined, {
			timeout: 5000,
		});
		const trigger = screen.getByTestId<HTMLButtonElement>(
			NEXT_TESTIDS.paletteTrigger,
		);
		trigger.focus();
		expect(document.activeElement).toBe(trigger);
		act(() => {
			pressCtrlK();
		});
		const input = await screen.findByTestId<HTMLInputElement>(
			NEXT_TESTIDS.paletteInput,
			undefined,
			{ timeout: 5000 },
		);
		await waitFor(() => {
			expect(document.activeElement).toBe(input);
		});
		fireEvent.keyDown(input, {
			key: "Escape",
			code: "Escape",
		});
		await waitFor(() => {
			expect(screen.queryByTestId(NEXT_TESTIDS.paletteDialog)).toBeNull();
		});
		expect(document.activeElement).toBe(trigger);
	});
});
