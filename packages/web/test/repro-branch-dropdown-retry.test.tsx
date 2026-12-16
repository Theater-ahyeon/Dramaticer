import type { StoryTree } from "@dramaticer/protocol";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { NextBranchDropdown } from "../src/shell/NextPlayMenus";
import { NEXT_TESTIDS } from "../src/shell/testids";

const TREE: StoryTree = {
	storyId: "s-repro",
	headNodeId: "n-1",
	headRevision: 1,
	roots: ["n-1"],
	nodes: [
		{
			id: "n-1",
			parentId: null,
			role: "assistant",
			createdAt: "2026-12-13T00:00:00.000Z",
			preview: "雨夜开场",
			childIds: [],
		},
	],
};

describe("分支下拉加载失败后的恢复", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("加载失败后点击重试，再次成功后恢复正常分支列表", async () => {
		const getTree = vi
			.spyOn(api, "getTreeLazy")
			.mockRejectedValueOnce(new Error("读取分支树失败"))
			.mockResolvedValueOnce(TREE);
		render(
			<OverlayStackProvider>
				<NextBranchDropdown
					storyId="s-repro"
					open
					onClose={() => {}}
					onSelectHead={() => {}}
				/>
			</OverlayStackProvider>,
		);
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toContain("读取分支树失败");
		});
		expect(screen.queryByText("当前只有主线分支")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		await waitFor(() => {
			expect(getTree).toHaveBeenCalledTimes(2);
			expect(
				screen.getByTestId(`${NEXT_TESTIDS.branchOptionPrefix}0`),
			).toBeTruthy();
		});
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByText("当前只有主线分支")).toBeNull();
		expect(
			screen.getByTestId(`${NEXT_TESTIDS.branchOptionPrefix}0`).textContent,
		).toContain("雨夜开场");
	});
});
