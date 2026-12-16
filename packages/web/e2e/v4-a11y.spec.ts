import { type Locator, type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, login, pathNodeCount } from "./helpers";

// 新壳的可访问性契约：键盘可达 / 焦点可见，减少动效时没有在跑的动画。
// 旧 v4 的 `article.page .st p` 就地编辑、`.pal` 命令面板与 `nav` 里的「记忆」链接
// 在新壳里不存在（`packages/web/src` 命中数为 0），对应表面换成了工作台记忆签的
// 台账面板 `ledgerRowPrefix` 与 `paletteDialog`。

/** 一直按 Tab，直到目标拿到焦点；顺便确认焦点有可见的标记（描边或光圈）。 */
async function tabTo(page: Page, target: Locator, max = 200): Promise<void> {
	for (let i = 0; i < max; i++) {
		await page.keyboard.press("Tab");
		const focused = await target
			.evaluate((el) => el === document.activeElement)
			.catch(() => false);
		if (!focused) continue;
		const ring = await target.evaluate((el) => {
			const style = getComputedStyle(el);
			const outline =
				style.outlineStyle !== "none" &&
				Number.parseFloat(style.outlineWidth) > 0;
			return outline || style.boxShadow !== "none";
		});
		expect(ring, "拿到焦点的元素要有可见的焦点标记").toBe(true);
		return;
	}
	throw new Error(`按了 ${max} 次 Tab 也没走到目标`);
}

test.describe("可访问性", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("只用键盘：书架 → 故事 → 推进 → 重写 → 记忆页修改", async ({
		page,
	}, info) => {
		test.skip(info.project.name !== "desktop", "键盘流程只在桌面上验");
		test.setTimeout(180_000);
		const id = await createImportedStory(page, `键盘 ${Date.now()}`);

		// 书架：Tab 到故事的「继续」按钮并回车。完整 61 spec 组合里书架上已累积
		// 一百多张故事卡（约 900 个可聚焦元素），所以 Tab 上限按整页规模给。
		await page.goto("/");
		await tabTo(
			page,
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryOpenPrefix}${id}`),
			1600,
		);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/stories/${id}/play`));
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// 故事：键盘推进一轮（继续生成 ▾ → 单段）。
		const before = await pathNodeCount(page, id);
		await tabTo(page, page.getByTestId(NEXT_TESTIDS.composerContinueBtn));
		await page.keyboard.press("Enter");
		const single = page.getByRole("button", { name: "单段", exact: true });
		await expect(single).toBeVisible();
		await tabTo(page, single);
		await page.keyboard.press("Enter");
		await expect
			.poll(() => pathNodeCount(page, id), { timeout: 60_000 })
			.toBeGreaterThan(before);
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{
				timeout: 60_000,
			},
		);

		// 重写：键盘展开原因菜单并选「太短」。
		await tabTo(page, page.getByTestId(NEXT_TESTIDS.floorRerollBtn));
		await page.keyboard.press("Enter");
		const option = page.getByTestId(
			`${NEXT_TESTIDS.floorRerollOptionPrefix}too-short`,
		);
		await expect(option).toBeVisible();
		const regenerated = page.waitForResponse(
			(response) =>
				response.request().method() === "POST" &&
				response.url().endsWith("/regenerate"),
		);
		await tabTo(page, option);
		await page.keyboard.press("Enter");
		expect((await regenerated).ok()).toBe(true);

		// 记忆：键盘打开工作台「记忆」签，在台账里就地改一句并回车保存。
		await tabTo(page, page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn));
		await page.keyboard.press("Enter");
		const memoryTab = page.getByTestId(
			`${NEXT_TESTIDS.workbenchTabPrefix}memory`,
		);
		await expect(memoryTab).toBeVisible();
		await tabTo(page, memoryTab);
		await page.keyboard.press("Enter");
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}memory`),
		).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toBeVisible();

		const editButton = page
			.locator(
				`[data-testid^="${NEXT_TESTIDS.ledgerRowPrefix}"] button[data-testid^="${NEXT_TESTIDS.ledgerEditBtnPrefix}"]`,
			)
			.first();
		await expect(editButton).toBeVisible();
		await tabTo(page, editButton);
		await page.keyboard.press("Enter");
		const input = page
			.locator(`input[data-testid^="${NEXT_TESTIDS.ledgerEditInputPrefix}"]`)
			.first();
		await expect(input).toBeVisible();
		await input.fill("戒备");
		await page.keyboard.press("Enter");
		await expect(
			page.locator(`[data-testid^="${NEXT_TESTIDS.ledgerRowPrefix}"]`).first(),
		).toContainText("戒备");
		await expect(
			page.locator(`[data-testid^="${NEXT_TESTIDS.ledgerRowPrefix}"]`).first(),
		).toContainText("已锁定");
	});

	test("减少动效时没有在跑的动画", async ({ page }) => {
		test.setTimeout(120_000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		const id = await createImportedStory(page, `动效 ${Date.now()}`);
		await page.goto(`/stories/${id}/play`);
		const before = await pathNodeCount(page, id);

		const running = () =>
			page.evaluate(
				() =>
					document
						.getAnimations()
						.filter(
							(animation) =>
								animation.playState === "running" &&
								Number(animation.effect?.getComputedTiming().duration ?? 0) > 1,
						).length,
			);

		// 正在写的时候：光标、呼吸灯、按钮都不动。
		await page.getByTestId(NEXT_TESTIDS.composerContinueBtn).click();
		await page.getByRole("button", { name: "单段", exact: true }).click();
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toBeVisible();
		expect(await running()).toBe(0);
		await expect
			.poll(() => pathNodeCount(page, id), { timeout: 60_000 })
			.toBeGreaterThan(before);
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{
				timeout: 60_000,
			},
		);

		// 换页到工作台记忆签、打开命令面板也一样。
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}memory`),
		).toBeVisible();
		expect(await running()).toBe(0);
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId(NEXT_TESTIDS.paletteDialog)).toBeVisible();
		expect(await running()).toBe(0);
	});
});
