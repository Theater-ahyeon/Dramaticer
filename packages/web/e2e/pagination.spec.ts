import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

/**
 * 现行壳的分页语义（`lib/play-path-paging.ts`）：
 * - 首屏请求 `limit = PLAY_PATH_DEFAULT_PAGE`（60）楼；
 * - 「加载更早楼层」用 `before` 游标再拉 60 楼，按 nodeId 去重拼接到前面，`hasMore` 归服务端；
 * - 拉到最早一楼后 `hasMore` 变 false，按钮整块消失。
 * 所以按钮点击改变的是「已加载路径前缀长度」，不是 DOM 挂载窗口（那是 `NextFloorWindow` 的虚拟滚动职责）。
 */
test.beforeEach(async ({ page }) => {
	await login(page);
});

test("故事页向上加载更早楼层，最早楼层可以看到", async ({ page }) => {
	await page.goto("/stories/e2e-pagination/play");
	const floors = page.getByTestId(NEXT_TESTIDS.floorList).locator("article");
	await floors.first().waitFor();

	const older = page.getByTestId(NEXT_TESTIDS.floorWindowLoadOlderBtn);
	await expect(older).toBeVisible();
	await expect(older).toBeEnabled();

	// 首屏 60 楼：130 楼的故事，最早一楼还不在已加载路径里。
	await expect(page.getByText("楼层-1-user")).toHaveCount(0);

	// 一直往上翻到头：每次分页结束后按钮要么恢复可点，要么随 hasMore=false 整块消失。
	// 状态必须在页内一次读取：`count()` 与 `isEnabled()` 之间按钮可能正好卸载，而
	// `locator.isEnabled()` 会等元素出现（自动等待），把「已消失」变成永久挂起。
	for (let round = 0; round < 10; round += 1) {
		if ((await older.count()) === 0) break;
		await older.click();
		await expect
			.poll(
				() =>
					page.evaluate((testId) => {
						const el = document.querySelector(`[data-testid="${testId}"]`);
						if (el === null) return "gone";
						return (el as HTMLButtonElement).disabled ? "loading" : "ready";
					}, NEXT_TESTIDS.floorWindowLoadOlderBtn),
				{ timeout: 20_000, intervals: [100, 200, 300] },
			)
			.not.toBe("loading");
	}

	// 前插历史会保持阅读位置，虚拟窗口只挂载附近的楼层。先核对完整路径，再跳到首楼。
	await expect(older).toHaveCount(0, { timeout: 20_000 });
	await expect(
		page.getByTestId(NEXT_TESTIDS.floorWindowViewport),
	).toHaveAttribute("data-total-floors", "130");
	await page.getByTestId(NEXT_TESTIDS.floorWindowJumpTop).click();
	await expect(page.getByText("楼层-1-user").first()).toBeVisible({
		timeout: 20_000,
	});
	await expectNoHorizontalOverflow(page);
});
