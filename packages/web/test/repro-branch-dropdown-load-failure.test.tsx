import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { NextBranchDropdown } from "../src/shell/NextPlayMenus";

describe("分支下拉加载失败显示成只有主线复现", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("请求分支失败应显示失败提示，不得显示当前只有主线分支", async () => {
		const getTree = vi
			.spyOn(api, "getTreeLazy")
			.mockRejectedValue(new Error("读取分支树失败"));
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
			expect(getTree).toHaveBeenCalledWith("s-repro");
			expect(screen.queryByText("加载分支摘要…")).toBeNull();
		});
		expect(screen.queryByText("当前只有主线分支")).toBeNull();
		expect(screen.getByRole("alert").textContent).toContain("读取分支树失败");
	});
});
