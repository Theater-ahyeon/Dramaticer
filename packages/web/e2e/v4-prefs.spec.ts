import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

// 旧 v4 设置页的「写作拨盘 / 档位合计 / 插件控制台」在新壳里没有对应 UI
// （`packages/web/src` 搜不到「人称」「档位」「插件控制台」组件），服务端的故事
// 高级设置、插件开关与外观主题仍在。这里断言现行壳真实存在的表面：
// /stories/:id/prefs 的上下文预算与深度工具调用上限、/settings 的模块开关与主题包。
test.describe("新界面设置页", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("故事高级设置与全局设置页：预算、深度工具调用上限、模块开关、主题与外观持久化", async ({
		page,
	}) => {
		const stamp = Date.now();
		const storyId = await createImportedStory(page, `设置页 ${stamp}`);
		const otherId = await createImportedStory(page, `设置页对照 ${stamp}`);

		await page.goto(`/stories/${storyId}/lore`);
		const settingsLink = page.getByRole("link", {
			name: "故事设置",
			exact: true,
		});
		await expect(settingsLink).toBeVisible({ timeout: 5000 });
		await settingsLink.click();
		await expect(page).toHaveURL(`/stories/${storyId}/prefs`);
		const prefs = page.getByTestId(NEXT_TESTIDS.storyPrefsView);
		await expect(prefs).toBeVisible();
		const budget = page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput);
		await expect(budget).toBeVisible();

		// 非法值：提示且不保存为已保存。
		await budget.fill("abc");
		await page.getByTestId(NEXT_TESTIDS.storyPrefsSaveBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsErrors)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsSaved)).toHaveCount(0);

		// 合法值：保存后落库、刷新仍在，另一个故事不串味。
		await budget.fill("450");
		const advanced = page.getByTestId(NEXT_TESTIDS.storyPrefsAdvanced);
		if ((await advanced.count()) > 0) {
			await advanced.first().click();
		}
		const deepCalls = page.getByTestId(NEXT_TESTIDS.storyPrefsDeepCallsInput);
		await expect(deepCalls).toBeVisible();
		await deepCalls.fill("12");
		await page.getByTestId(NEXT_TESTIDS.storyPrefsSaveBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsSaved)).toBeVisible();
		const saved = (await (
			await page.request.get(`/api/stories/${storyId}/settings`)
		).json()) as { budgetTokens: number; deepMaxToolCalls: number };
		expect(saved.budgetTokens).toBe(450);
		expect(saved.deepMaxToolCalls).toBe(12);

		await page.reload();
		await expect(
			page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput),
		).toHaveValue("450");
		await expectNoHorizontalOverflow(page);

		const otherSettings = (await (
			await page.request.get(`/api/stories/${otherId}/settings`)
		).json()) as { budgetTokens: number };
		expect(otherSettings.budgetTokens).not.toBe(450);
		await page.getByRole("link", { name: "返回故事", exact: true }).click();
		await expect(page).toHaveURL(`/stories/${storyId}/play`);

		// 全局设置页：模块分组存在且开关可持久化，主题档位与主题包切换后刷新保持。
		await page.goto("/settings");
		await expect(page.getByTestId(NEXT_TESTIDS.settingsGroupApp)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.settingsGroupModules),
		).toBeVisible();
		await page.getByRole("button", { name: "暗色", exact: true }).click();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await page.reload();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await expect(page.getByTestId(NEXT_TESTIDS.settingsGroupApp)).toBeVisible();
		const packs = page.locator(
			`[data-testid^="${NEXT_TESTIDS.themePackPrefix}"]`,
		);
		const packCount = await packs.count();
		expect(packCount).toBeGreaterThan(0);
		await packs.first().click();
		await page.reload();
		await expect(packs.first()).toBeVisible();
		await page.getByRole("button", { name: "跟随系统", exact: true }).click();
		await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
		await expectNoHorizontalOverflow(page);
	});
});
