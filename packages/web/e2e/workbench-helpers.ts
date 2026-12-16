import { type Page, expect } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";

/** 打开工作台并切到指定签。手机上工作台是抽屉，桌面是常驻侧栏，两种都先点顶栏按钮。 */
export async function openWorkbenchTab(
	page: Page,
	tab: "memory" | "director" | "timeline" | "lore" | "inspector",
): Promise<void> {
	const tabBtn = page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}${tab}`);
	if (!(await tabBtn.isVisible())) {
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	}
	await expect(tabBtn).toBeVisible();
	await tabBtn.click();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}${tab}`),
	).toBeVisible();
}
