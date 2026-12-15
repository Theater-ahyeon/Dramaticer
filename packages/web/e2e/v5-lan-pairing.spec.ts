import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

test.describe("局域网访问默认关闭与单次配对码登录闭环", () => {
	test("设置页一键开启局域网、生成单次配对码并完成新设备配对与关闭断开", async ({
		page,
		browser,
	}) => {
		await login(page);
		await page.goto("/settings");

		const section = page.getByTestId(NEXT_TESTIDS.lanCard);
		await expect(section).toBeVisible();
		await expect(section).toContainText("未开启（仅本机回环）");
		await expectNoHorizontalOverflow(page);

		// 开启局域网访问
		await section.getByTestId(NEXT_TESTIDS.lanToggleBtn).click();
		const badge = section.getByTestId(NEXT_TESTIDS.lanStatusBadge);
		await expect(badge).toContainText(/已开启（端口\s+\d+）/);
		const badgeText = await badge.innerText();
		const portMatch = badgeText.match(/端口\s+(\d+)/);
		expect(portMatch).not.toBeNull();
		const lanPort = Number(portMatch?.[1]);
		const lanOrigin = `http://127.0.0.1:${lanPort}`;

		// 生成一次性配对码
		await section.getByTestId(NEXT_TESTIDS.lanGenTokenBtn).click();
		const tokenBox = section.getByTestId(NEXT_TESTIDS.lanTokenCode);
		await expect(tokenBox).toBeVisible();
		const token = (await tokenBox.innerText()).trim();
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
			await expect(peerPage.getByLabel("一次性配对码（可选）")).toHaveValue(
				token,
			);
			await peerPage.getByRole("button", { name: "登录" }).click();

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
		await section.getByTestId(NEXT_TESTIDS.lanToggleBtn).click();
		await expect(section).toContainText("未开启（仅本机回环）");
	});
});
