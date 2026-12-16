import { expect, test } from "@playwright/test";
import { PASSWORD } from "./helpers";

const MAIN_ENTRY = /\/assets\/index-[^/]+\.js$/;
const STARTUP_NOTICE = "Dramaticer 尚未加载完成";

test.describe("启动依赖脚本加载失败提示", () => {
	test("正常路径：带 next 查询参数的登录页可用且启动提示不残留", async ({
		page,
	}) => {
		const startup = page.locator("#startup");
		await page.goto("/login?next=/assets/presets");
		await expect(page.getByLabel("访问密码")).toBeVisible();
		await expect(startup).toBeHidden();

		await page.getByLabel("访问密码").fill(PASSWORD);
		await page.getByRole("button", { name: "登录" }).click();
		await page.waitForURL("**/assets/presets");
		await expect(page.getByTestId("studio-presets")).toBeVisible();
		await expect(startup).toBeHidden();
	});

	test("故障注入：首个启动依赖模块请求失败时提示未加载并可重新加载", async ({
		page,
	}) => {
		let blockedFirstEntry = false;
		await page.route(MAIN_ENTRY, async (route) => {
			if (!blockedFirstEntry) {
				blockedFirstEntry = true;
				await route.abort("failed");
				return;
			}
			await route.continue();
		});

		const startup = page.locator("#startup");
		await page.goto("/login?next=/assets/presets");
		const loginUrl = page.url();
		const notice = page.getByText(STARTUP_NOTICE, { exact: true });
		await expect(notice).toBeVisible();
		const reloadLink = page.getByRole("link", {
			name: "重新加载",
			exact: true,
		});
		await expect(reloadLink).toBeVisible();

		await reloadLink.click();
		await expect(page).toHaveURL(loginUrl);
		await expect(page.getByLabel("访问密码")).toBeVisible();
		await expect(notice).toHaveCount(0);
		await expect(startup).toBeHidden();

		await page.getByLabel("访问密码").fill(PASSWORD);
		await page.getByRole("button", { name: "登录" }).click();
		await page.waitForURL("**/assets/presets");
		await expect(page.getByTestId("studio-presets")).toBeVisible();
		await expect(notice).toHaveCount(0);
		await expect(startup).toBeHidden();
	});
});
