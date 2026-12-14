import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { login } from "./helpers";

test.describe("写作台与固定导航布局", () => {
	test("写作台避开导航且桌面侧栏不覆盖正文", async ({ page }, testInfo) => {
		await login(page);
		await page.goto("/");
		await page.getByTestId(NEXT_TESTIDS.shelfDemoBtn).click();
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.composer)).toBeVisible();
		await page.evaluate(() => {
			const { promise, resolve } = Promise.withResolvers<void>();
			requestAnimationFrame(resolve);
			return promise;
		});

		const composer = page.getByTestId(NEXT_TESTIDS.composer);
		const nav = page.getByTestId(NEXT_TESTIDS.navBar);
		const boxes = await Promise.all([
			composer.boundingBox(),
			nav.boundingBox(),
		]);
		expect(boxes[0]).not.toBeNull();
		expect(boxes[1]).not.toBeNull();
		const composerBox = boxes[0];
		const navBox = boxes[1];
		if (composerBox === null || navBox === null) return;

		if (testInfo.project.name === "mobile") {
			expect(
				navBox.y,
				`写作台 bottom=${composerBox.y + composerBox.height}，底栏 top=${navBox.y}`,
			).toBeGreaterThanOrEqual(composerBox.y + composerBox.height);
			expect(navBox.y + navBox.height).toBeLessThanOrEqual(844);
			return;
		}

		expect(
			composerBox.x,
			`桌面写作台 left=${composerBox.x}，侧栏 right=${navBox.x + navBox.width}`,
		).toBeGreaterThanOrEqual(navBox.x + navBox.width);
		expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(900);
	});
});
