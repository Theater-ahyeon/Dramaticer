import { type Page, expect } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";

/** 刷新工作台路由时抽屉会自行展开，提前点击切换按钮会将它关掉。 */
export async function openWorkbenchTab(
	page: Page,
	tab: "memory" | "director" | "timeline" | "lore" | "inspector",
): Promise<void> {
	const tabBtn = page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}${tab}`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	if (
		new URL(page.url()).pathname.endsWith("/play") &&
		!(await tabBtn.isVisible())
	) {
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	}
	await expect(tabBtn).toBeVisible();
	await tabBtn.click();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}${tab}`),
	).toBeVisible();
}
