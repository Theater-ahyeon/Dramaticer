import { expect, test } from "@playwright/test";
import { createImportedStory, login } from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("检视器与助手在故事、记事、设定页都能叫出；一级界面不出现 token 与耗时", async ({
	page,
}, testInfo) => {
	const storyId = await createImportedStory(page, "检视器");
	await page.goto(`/stories/${storyId}/play`);
	const floors = page.locator('#script article.flr[id^="floor-"]');
	await expect(floors).toHaveCount(1);
	await page.getByRole("button", { name: /^继续生成/ }).click();
	await expect(floors).toHaveCount(2, { timeout: 60_000 });

	// 一级界面：正文、输入台与停靠栏里都没有 token、缓存命中、耗时数字。
	await page.getByRole("button", { name: "本轮选项" }).click();
	const firstLevel = await page.locator(".main").innerText();
	expect(firstLevel).not.toMatch(/token|缓存|等了 .* 秒|\d+(\.\d+)?k 入/i);
	// 主线 B2 去重：输入台抽屉和顶栏不再重复放置检视器/助手按钮。
	await expect(
		page.locator(".meta").getByRole("button", { name: "检视器" }),
	).toHaveCount(0);
	await expect(
		page.locator(".sheet-head").getByRole("button", { name: "打开检视器" }),
	).toHaveCount(0);

	// 检视器桌面端从左侧栏唯一入口打开，移动端从底栏「工具」菜单打开，数字都在这里。
	if (testInfo.project.name === "desktop") {
		await page.getByRole("button", { name: "打开检视器" }).click();
	} else {
		await page.getByRole("button", { name: "工具", exact: true }).click();
		await page.getByRole("menuitem", { name: "检视器" }).click();
	}
	const inspector = page.getByRole("dialog", { name: "检视器" });
	await expect(inspector).toBeVisible();
	for (const name of ["本轮", "上下文", "后台任务", "拒收", "渠道体检"]) {
		await expect(inspector.getByRole("region", { name })).toBeVisible();
	}
	await expect(inspector.getByRole("region", { name: "本轮" })).toContainText(
		"输入",
	);
	await expect(inspector).toContainText("重写率");
	await expect(
		inspector.getByRole("region", { name: "后台任务" }),
	).toContainText("每楼调用");
	await page.keyboard.press("Escape");
	await expect(inspector).toHaveCount(0);

	// 记事页与设定页：快捷键叫出检视器与助手（手机上没有键盘快捷键的导航按钮，也走快捷键）。
	for (const view of ["memory", "lore"]) {
		await page.goto(`/stories/${storyId}/${view}`);
		await expect(page.locator(`[data-view="${view}"]`)).toBeVisible();
		if (testInfo.project.name === "desktop") {
			await page.getByRole("button", { name: "打开检视器" }).click();
		} else {
			await page.keyboard.press("Control+.");
		}
		await expect(inspector).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(inspector).toHaveCount(0);

		if (testInfo.project.name === "desktop") {
			await page.getByRole("button", { name: "打开助手" }).click();
		} else {
			await page.keyboard.press("Control+Shift+A");
		}
		await expect(page.locator(".assistant-drawer")).toBeVisible();
		await page.getByRole("button", { name: "关闭助手" }).click();
		await expect(page.locator(".assistant-drawer")).toBeHidden();
	}
});
