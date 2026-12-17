import type { GlobalPluginsView, StoryView } from "@dramaticer/protocol";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextShelfView } from "../src/shell/NextShelfView";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

describe("书架新建故事留空书名", () => {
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

	it("输入框为空时应按界面承诺使用当前预览书名提交新建空白故事", async () => {
		vi.spyOn(api, "listStories").mockResolvedValue([]);
		vi.spyOn(api, "listCanonBooks").mockResolvedValue([]);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "native.canon": false },
		} as unknown as GlobalPluginsView);
		const createStory = vi
			.spyOn(api, "createStory")
			.mockImplementation(async (req) => {
				const story: StoryView = {
					id: "s-new-from-preview",
					title: req.title,
					createdAt: "2026-12-13T00:00:00.000Z",
					headNodeId: "n-0",
				};
				return story;
			});
		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active initialStoryId={null}>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		const previewDetails = await screen.findByTestId(
			NEXT_TESTIDS.onboardingPreviewCard,
		);
		expect(previewDetails.tagName).toBe("DETAILS");
		expect(previewDetails.hasAttribute("open")).toBe(false);
		const summary = within(previewDetails).getByText("新建故事", {
			exact: true,
		});
		expect(summary.tagName).toBe("SUMMARY");
		fireEvent.click(summary);
		expect(previewDetails.hasAttribute("open")).toBe(true);
		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`,
			),
		);
		expect(
			screen.getByTestId(NEXT_TESTIDS.onboardingFloorZero).textContent,
		).toContain("第 0 楼 · 雾港电报站");
		const input = screen.getByTestId<HTMLInputElement>(
			NEXT_TESTIDS.shelfNewStoryTitle,
		);
		expect(input.value).toBe("");
		const submit = screen.getByTestId<HTMLButtonElement>(
			NEXT_TESTIDS.shelfNewStorySubmit,
		);
		expect(submit.disabled).toBe(false);
		fireEvent.click(submit);
		await waitFor(() => {
			expect(createStory).toHaveBeenCalledTimes(1);
		});
		expect(createStory).toHaveBeenCalledWith({ title: "雾港电报站" });
	});
});
