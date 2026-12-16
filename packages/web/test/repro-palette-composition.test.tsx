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

function stubStoryApis(storyId: string): void {
	vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(
		makeStoryBootstrap(storyId, "输入法验收故事"),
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
	vi.spyOn(api, "getSandboxRejections").mockResolvedValue({
		storyId,
		rejections: [],
	});
}

function pressCtrlK(): void {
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
}

describe("命令面板合成输入、无结果与焦点", () => {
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

	async function openOnStory(storyId: string) {
		stubStoryApis(storyId);
		render(
			<MemoryRouter initialEntries={[`/stories/${storyId}/play`]}>
				<NextShellRoot />
			</MemoryRouter>,
		);
		await screen.findByTestId(NEXT_TESTIDS.playView, {}, { timeout: 5000 });
		pressCtrlK();
		return screen.findByTestId<HTMLInputElement>(
			NEXT_TESTIDS.paletteInput,
			{},
			{ timeout: 5000 },
		);
	}

	it("中文输入法合成期间方向键与 Enter 不改变选择也不执行命令", async () => {
		const input = await openOnStory("s-ime");
		fireEvent.change(input, { target: { value: "工作台" } });
		await waitFor(
			() => {
				expect(
					screen.queryByTestId(`${NEXT_TESTIDS.paletteItemPrefix}wb-memory`),
				).not.toBeNull();
			},
			{ timeout: 5000 },
		);
		const composingArrow = new KeyboardEvent("keydown", {
			key: "ArrowDown",
			bubbles: true,
			cancelable: true,
		});
		Object.defineProperty(composingArrow, "isComposing", { value: true });
		input.dispatchEvent(composingArrow);
		const composingEnter = new KeyboardEvent("keydown", {
			key: "Enter",
			bubbles: true,
			cancelable: true,
		});
		Object.defineProperty(composingEnter, "isComposing", { value: true });
		input.dispatchEvent(composingEnter);
		expect(screen.queryByTestId(NEXT_TESTIDS.workbench)).toBeNull();
		expect(screen.queryByTestId(NEXT_TESTIDS.paletteDialog)).not.toBeNull();

		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "Enter" });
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

	it("过滤无结果时显示空态，方向键与 Enter 不执行，Escape 关闭并恢复焦点", async () => {
		stubStoryApis("s-empty");
		const rendered = render(
			<MemoryRouter initialEntries={["/stories/s-empty/play"]}>
				<NextShellRoot />
			</MemoryRouter>,
		);
		await screen.findByTestId(NEXT_TESTIDS.playView, {}, { timeout: 5000 });
		const trigger = screen.getByTestId<HTMLButtonElement>(
			NEXT_TESTIDS.paletteTrigger,
		);
		trigger.focus();
		expect(document.activeElement).toBe(trigger);
		pressCtrlK();
		const input = await screen.findByTestId<HTMLInputElement>(
			NEXT_TESTIDS.paletteInput,
			{},
			{ timeout: 5000 },
		);
		await waitFor(() => {
			expect(document.activeElement).toBe(input);
		});
		fireEvent.change(input, { target: { value: "不存在的命令zzzz" } });
		expect(await screen.findByText("没有匹配的命令")).toBeTruthy();
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "ArrowUp" });
		fireEvent.keyDown(input, { key: "Enter" });
		expect(screen.queryByTestId(NEXT_TESTIDS.workbench)).toBeNull();
		expect(screen.queryByTestId(NEXT_TESTIDS.paletteDialog)).not.toBeNull();
		fireEvent.keyDown(input, { key: "Escape", code: "Escape" });
		await waitFor(() => {
			expect(screen.queryByTestId(NEXT_TESTIDS.paletteDialog)).toBeNull();
			expect(document.activeElement).toBe(trigger);
		});
		rendered.unmount();
	});
});
