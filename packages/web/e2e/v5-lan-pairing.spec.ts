import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

test.describe("局域网访问默认关闭与单次配对码登录闭环", () => {
	test("设置页一键开启局域网、生成单次配对码并完成新设备配对与关闭断开", async ({
		page,
		browser,
	}) => {
		await login(page);
		await page.goto("/settings");
		await page.getByRole("button", { name: "局域网配对" }).click();

		const section = page.locator('[data-section="lan-access"]');
		await expect(section).toBeVisible();
		await expect(section).toContainText("已关闭（仅本机 127.0.0.1）");
		await expectNoHorizontalOverflow(page);

		// 开启局域网访问
		await section.getByRole("button", { name: "开启局域网访问" }).click();
		const badge = section.locator(".lan-badge.on");
		await expect(badge).toBeVisible();
		const badgeText = await badge.innerText();
		const portMatch = badgeText.match(/端口\s+(\d+)/);
		expect(portMatch).not.toBeNull();
		const lanPort = Number(portMatch?.[1]);
		const lanOrigin = `http://127.0.0.1:${lanPort}`;

		// 生成一次性配对码
		await section.getByRole("button", { name: /生成一次性配对码/ }).click();
		const tokenBox = section.locator('[data-testid="lan-pairing-token"]');
		await expect(tokenBox).toBeVisible();
		const token = (
			await tokenBox.locator(".lan-token-code code").innerText()
		).trim();
		expect(token).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

		// 模拟新局域网设备打开带 ?pair= 的登录页
		const peerContext = await browser.newContext();
		try {
			const peerPage = await peerContext.newPage();
			const unauthRes = await peerPage.request.get(`${lanOrigin}/api/stories`);
			expect(unauthRes.status()).toBe(401);

			await peerPage.goto(
				`${lanOrigin}/login?pair=${encodeURIComponent(token)}`,
			);
			await expect(peerPage.locator("#pair-token")).toHaveValue(token);
			await peerPage.getByRole("button", { name: "配对登录" }).click();

			// 配对后可进入书架并读取故事列表，但不可调用局域网管理接口（403）
			await peerPage.waitForURL(`${lanOrigin}/`);
			const authedRes = await peerPage.request.get(`${lanOrigin}/api/stories`);
			expect(authedRes.status()).toBe(200);
			const manageRes = await peerPage.request.get(
				`${lanOrigin}/api/lan/status`,
			);
			expect(manageRes.status()).toBe(403);
		} finally {
			await peerContext.close();
		}

		// 关闭局域网访问，清理现场
		await section.getByRole("button", { name: "关闭局域网访问" }).click();
		await expect(section).toContainText("已关闭（仅本机 127.0.0.1）");
	});
});
