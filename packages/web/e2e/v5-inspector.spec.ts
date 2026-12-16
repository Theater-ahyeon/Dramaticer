import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, login, sendTurn } from "./helpers";

// 旧「检视器」是独立 dialog（role=dialog name=检视器），内含「本轮 / 上下文 / 后台任务 /
// 拒收 / 渠道体检」五个 region，并从左侧栏与底栏「工具」菜单打开。
// NextShell 里检视器是工作台的第五签，内容为 Prompt 检视器 + 运行记录 + 导入体检 + 沙箱拒绝。
// 等价断言按真实地标重写；独立 dialog、五个 region 名称、左侧栏/工具菜单入口在现行壳没有等价物。
test.beforeEach(async ({ page }) => {
	await login(page);
});

test("检视器签给出本轮 Prompt 与运行记录，一级界面不出现 token 与耗时", async ({
	page,
}, testInfo) => {
	const storyId = await createImportedStory(page, `检视器 ${Date.now()}`);
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	// 发一轮深回合，才有 Trace 与运行记录可看。
	await sendTurn(page, storyId, "读取状态");

	// 一级界面：正文与输入台里没有 token、缓存命中、耗时数字。
	const firstLevel = await page.getByTestId(NEXT_TESTIDS.floorList).innerText();
	expect(firstLevel).not.toMatch(/token|缓存|等了 .* 秒|\d+(\.\d+)?k 入/i);

	// 检视器是工作台的一签，不是独立 dialog。
	await expect(page.getByRole("dialog", { name: "检视器" })).toHaveCount(0);
	const toggle = page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn);
	await toggle.click();
	await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`).click();
	const panel = page.getByTestId(
		`${NEXT_TESTIDS.workbenchPanelPrefix}inspector`,
	);
	await expect(panel).toBeVisible();

	// Prompt 检视器给出 CompiledTurnIR 与区块清单；数字都在这一签里。
	await expect(panel).toContainText("CompiledTurnIR");
	await expect(panel).toContainText("最终发送 Prompt 区块");
	await expect(panel).toContainText("运行记录");
	await expect(panel).toContainText("沙箱拒绝");

	// 关闭工作台后这一签不再可见。
	await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
	await expect(panel).toHaveCount(0);

	// 记事页与设定页同样能打开工作台并切到检视器签。
	for (const view of ["memory", "lore"] as const) {
		await page.goto(`/stories/${storyId}/${view}`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		const tab = page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`);
		if (!(await tab.isVisible())) {
			await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		}
		await tab.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}inspector`),
		).toBeVisible();
	}

	// 助手从工作台标题栏的按钮打开，不走左侧栏。
	await page.getByTestId(NEXT_TESTIDS.workbenchOpenAssistantBtn).click();
	await expect(page.locator(".assistant-drawer")).toBeVisible();
	await page.getByRole("button", { name: "关闭助手" }).click();
	await expect(page.locator(".assistant-drawer")).toBeHidden();
	expect(testInfo.project.name).toBeTruthy();
});
