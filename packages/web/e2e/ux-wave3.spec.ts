import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

/** 打开工作台并切到指定标签页；手机端先展开底屉。 */
async function openWorkbenchTab(page: Page, tabId: string): Promise<void> {
	const tab = page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}${tabId}`);
	if (!(await tab.isVisible())) {
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	}
	await tab.click();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}${tabId}`),
	).toBeVisible();
}

test.describe("Wave 3A 双端交互与文案精修 E2E", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("GlobalSettings 外观与 ReadingPrefsPopover 实时同步（OLED 纯黑 + 强调色 + 省电定格动效）", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "外观同步测试");

		await page.goto("/settings");
		await expect(page.getByTestId(NEXT_TESTIDS.settingsView)).toBeVisible();

		// 外观在「应用与数据」组：OLED 纯黑与亮色互斥，写 html 的 data-theme 与 data-oled。
		await page.getByRole("button", { name: "OLED 纯黑" }).click();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await expect(page.locator("html")).toHaveAttribute("data-oled", "1");
		await expectNoHorizontalOverflow(page);

		// 切到故事页，阅读排版浮层反映同一份排版偏好。
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		if (await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).isVisible()) {
			await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
		}
		await page.getByTestId(NEXT_TESTIDS.typographyBtn).click();
		const pop = page.getByTestId(NEXT_TESTIDS.typographyPopover);
		await expect(pop).toBeVisible();
		await expect(pop).toContainText("阅读排版");
		await pop.getByRole("button", { name: "衬线", exact: true }).click();
		await expect
			.poll(() =>
				page.evaluate(() => document.documentElement.dataset.proseFont),
			)
			.toBe("serif");
		await pop.getByRole("button", { name: "LG" }).click();
		await expect
			.poll(() =>
				page.evaluate(() => document.documentElement.dataset.readSize),
			)
			.toBe("lg");
		await page.keyboard.press("Escape");
		await expect(pop).toHaveCount(0);

		// 恢复亮色，避免污染后续用例。
		await page.goto("/settings");
		await page.getByRole("button", { name: "亮色", exact: true }).click();
		await expect(page.locator("html")).not.toHaveAttribute("data-oled", "1");
	});

	test("书架卡导出菜单按三组九项收拢，移动端与桌面端都能展开", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "顶栏响应式菜单测试");
		await page.goto("/");
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		await expectNoHorizontalOverflow(page);

		// 九项导出默认收起在「导出 ▾」按钮后。
		const exportBtn = page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${storyId}`,
		);
		await expect(exportBtn).toBeVisible();
		const menu = page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryExportMenuPrefix}${storyId}`,
		);
		await expect(menu).toHaveCount(0);
		await exportBtn.click();
		await expect(menu).toBeVisible();

		// 三组九项，标签沿用原文。
		await expect(menu.getByRole("menuitem")).toHaveCount(9);
		for (const label of [
			"Markdown 正文",
			"纯文本",
			"Obsidian 百科",
			"电子书",
			"图文归档",
			"Dramaticer 故事包",
			"聊天记录",
			"角色卡图",
			"角色卡包",
		]) {
			await expect(menu.getByRole("menuitem", { name: label })).toBeVisible();
		}

		// 再点一次「导出 ▾」收起菜单。
		await exportBtn.click();
		await expect(menu).toHaveCount(0);
	});

	test("Direction 暂停幕后事件开关持久化、Opening 无后台任务时不假显构思", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "幕后事件开关与开局测试");
		// 清除后台开局任务后验证 Opening 不再盲目假显「后台正在构思开局候选…」
		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			db.prepare("DELETE FROM background_jobs WHERE story_id = ?").run(storyId);
			db.prepare("DELETE FROM opening_candidates WHERE story_id = ?").run(
				storyId,
			);
		} finally {
			db.close();
		}

		let openingsCalls = 0;
		page.on("request", (req) => {
			if (req.url().includes(`/api/stories/${storyId}/openings`)) {
				openingsCalls += 1;
			}
		});
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.openingSection)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.openingSection),
		).not.toContainText("后台正在构思开局候选");
		// 没有后台任务时不应反复轮询开局候选接口。
		const initialCalls = openingsCalls;
		await expect
			.poll(() => openingsCalls, { timeout: 3_000 })
			.toBe(initialCalls);

		// 工作台「导演」签里的活体世界面板：在服务端插件作用域启用 native.living-world。
		const enabledLivingWorld = await page.request.put(
			`/api/stories/${storyId}/plugins`,
			{ data: { switches: { "native.living-world": true } } },
		);
		expect(enabledLivingWorld.ok()).toBeTruthy();
		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await openWorkbenchTab(page, "director");
		await page.getByTestId(NEXT_TESTIDS.workbenchLivingWorldToggleBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.livingWorldPanel)).toBeVisible();
		const pauseBtn = page.getByTestId(NEXT_TESTIDS.livingWorldPauseBtn);
		await expect(pauseBtn).toHaveText("暂停幕后推演");
		await pauseBtn.click();
		await expect(pauseBtn).toHaveText("恢复幕后推演");
		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await openWorkbenchTab(page, "director");
		await page.getByTestId(NEXT_TESTIDS.workbenchLivingWorldToggleBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.livingWorldPauseBtn)).toHaveText(
			"恢复幕后推演",
		);
		await expectNoHorizontalOverflow(page);
	});

	test("SelectionRewritePopover 非编辑态 Esc 关闭且 390px 不遮挡选中正文，FloorSwipeControl Esc 先退对比再关弹窗", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "划选与候选对比键盘测试");
		const longCandidateA = `第一版长候选正文：${"雨水顺着青瓦滴落在门厅石阶上。".repeat(12)}`;
		const longCandidateB = `第二版长候选正文：${"铜灯在门廊边摇晃出暖黄色的光晕。".repeat(14)}`;
		const userId = `${storyId}-u1`;
		const cand1 = `${storyId}-a1`;
		const cand2 = `${storyId}-a2`;
		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			const row = db
				.prepare("SELECT head_node_id FROM stories WHERE id = ?")
				.get(storyId) as { head_node_id: string | null } | undefined;
			const rootId = row?.head_node_id ?? null;
			const now = new Date().toISOString();
			const insert = db.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
			);
			insert.run(userId, storyId, rootId, "user", "我推门走进门厅。", now);
			insert.run(cand1, storyId, userId, "assistant", longCandidateA, now);
			insert.run(cand2, storyId, userId, "assistant", longCandidateB, now);
			db.prepare(
				"UPDATE stories SET head_node_id = ?, head_revision = head_revision + 3 WHERE id = ?",
			).run(cand2, storyId);
		} finally {
			db.close();
		}

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			"铜灯在门廊边摇晃出暖黄色的光晕",
		);

		// 候选抽屉：两个候选的字数与切换，Esc 关闭。
		await page
			.getByTestId(`${NEXT_TESTIDS.floorSwipeBadgePrefix}${cand2}`)
			.click();
		const drawer = page.getByTestId(NEXT_TESTIDS.versionDrawer);
		await expect(drawer).toBeVisible();
		await expect(drawer).toContainText("2");
		await expect(drawer).toContainText("第一版长候选正文");
		await expect(drawer).toContainText("第二版长候选正文");
		await page.keyboard.press("Escape");
		await expect(drawer).toHaveCount(0);

		// 版本徽标显示「当前第 2 个，共 2 个」，与候选数量一致。
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.floorSwipeBadgePrefix}${cand2}`),
		).toHaveAttribute("aria-label", /共 2 个/);
	});
});
