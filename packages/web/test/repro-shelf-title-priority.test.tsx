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

function renderShelf() {
	return render(
		<MemoryRouter initialEntries={["/"]}>
			<ToastProvider>
				<NextShellProvider active initialStoryId={null}>
					<NextShelfView />
				</NextShellProvider>
			</ToastProvider>
		</MemoryRouter>,
	);
}

async function openNewStoryPreview() {
	const details = await screen.findByTestId(NEXT_TESTIDS.onboardingPreviewCard);
	expect(details.tagName).toBe("DETAILS");
	expect(details.hasAttribute("open")).toBe(false);
	const summary = within(details).getByText("新建故事", { exact: true });
	expect(summary.tagName).toBe("SUMMARY");
	fireEvent.click(summary);
	expect(details.hasAttribute("open")).toBe(true);
	return details;
}

function stubShelfApis(createStory = vi.fn()) {
	vi.spyOn(api, "listStories").mockResolvedValue([]);
	vi.spyOn(api, "listCanonBooks").mockResolvedValue([]);
	vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
		plugins: [],
		switches: { "native.canon": false },
	} as unknown as GlobalPluginsView);
	vi.spyOn(api, "createStory").mockImplementation(async (req) => {
		createStory(req);
		const story: StoryView = {
			id: "s-created",
			title: req.title,
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n-0",
		};
		return story;
	});
	return createStory;
}

describe("书架书名的预览与手填优先级", () => {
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

	it("手填书名优先于预览书名，并显示在预览行和新建空白故事中", async () => {
		const createStory = stubShelfApis();
		renderShelf();
		await openNewStoryPreview();
		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`,
			),
		);
		const input = screen.getByTestId<HTMLInputElement>(
			NEXT_TESTIDS.shelfNewStoryTitle,
		);
		fireEvent.change(input, { target: { value: "手填书名" } });
		expect(
			screen.getByTestId(NEXT_TESTIDS.onboardingFloorZero).textContent,
		).toContain("第 0 楼 · 手填书名");
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfNewStorySubmit));
		await waitFor(() => {
			expect(createStory).toHaveBeenCalledWith({ title: "手填书名" });
		});
	});

	it("手填书名优先于预览书名，并作为预览开局的标题", async () => {
		const createStory = stubShelfApis();
		renderShelf();
		await openNewStoryPreview();
		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`,
			),
		);
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle), {
			target: { value: "手填开局" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.onboardingStartBtn));
		await waitFor(() => {
			expect(createStory).toHaveBeenCalledWith({
				title: "手填开局",
				openingText: expect.stringContaining("雾笛响了第三遍"),
			});
		});
	});

	it("仅空白的手填内容回退到当前预览书名", async () => {
		const createStory = stubShelfApis();
		renderShelf();
		await openNewStoryPreview();
		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`,
			),
		);
		const input = screen.getByTestId<HTMLInputElement>(
			NEXT_TESTIDS.shelfNewStoryTitle,
		);
		fireEvent.change(input, { target: { value: "   " } });
		expect(
			screen.getByTestId(NEXT_TESTIDS.onboardingFloorZero).textContent,
		).toContain("第 0 楼 · 雾港电报站");
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfNewStorySubmit));
		await waitFor(() => {
			expect(createStory).toHaveBeenCalledWith({ title: "雾港电报站" });
		});
	});
});
