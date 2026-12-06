import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import {
	DB_PATH,
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

test.describe("Wave 3A 双端交互与文案精修 E2E", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("GlobalSettings 外观与 ReadingPrefsPopover 实时同步（OLED 纯黑 + 强调色 + 省电定格动效）", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "外观同步测试");

		await page.goto("/settings?section=appearance");
		const themeGroup = page.getByRole("group", { name: "外观" });
		await themeGroup.getByRole("button", { name: "OLED 纯黑" }).click();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await expect(page.locator("html")).toHaveAttribute("data-oled", "1");

		await page
			.getByRole("group", { name: "白名单强调色" })
			.getByRole("button", { name: "青黛" })
			.click();
		await expect(page.locator("html")).toHaveAttribute("data-accent", "indigo");

		const lowPowerSwitch = page.getByRole("switch", { name: "省电定格动效" });
		await lowPowerSwitch.click();
		await expect(lowPowerSwitch).toHaveAttribute("aria-checked", "true");
		await expect(page.locator("html")).toHaveAttribute("data-low-power", "1");
		await expectNoHorizontalOverflow(page);

		// 切到故事页打开阅读排版浮层，核对 3 项状态完全同步
		await page.goto(`/stories/${storyId}/play`);
		const isCompact = (page.viewportSize()?.width ?? 1440) <= 520;
		if (!isCompact) {
			await page.getByRole("button", { name: "阅读排版" }).click();
		} else {
			await page.getByRole("button", { name: "故事菜单" }).click();
			await page.getByRole("menuitem", { name: "阅读排版" }).click();
		}
		const pop = page.getByRole("region", { name: "阅读排版设置" });
		await expect(pop).toBeVisible();
		await expect(
			pop.getByRole("button", { name: "OLED 纯黑" }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(pop.getByRole("button", { name: "青黛" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(
			pop.getByRole("switch", { name: "省电定格动效" }),
		).toHaveAttribute("aria-checked", "true");

		// 恢复默认，避免污染后续用例
		await pop.getByRole("button", { name: "恢复默认" }).click();
		await expect(page.locator("html")).not.toHaveAttribute("data-oled", "1");
		await expect(page.locator("html")).not.toHaveAttribute(
			"data-low-power",
			"1",
		);
	});

	test("PlayHeader 菜单收拢导出子组、移动端提供切换正文模型与收拢分支树", async ({
		page,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		const storyId = await createImportedStory(page, "顶栏响应式菜单测试");
		await page.goto(`/stories/${storyId}/play`);
		await expectNoHorizontalOverflow(page);

		const directTreeBtn = page.getByRole("button", { name: "打开分支树" });
		if (isMobile) {
			await expect(directTreeBtn).toBeHidden();
		} else {
			await expect(directTreeBtn).toBeVisible();
		}

		await page.getByRole("button", { name: "故事菜单" }).click();
		const menu = page.getByRole("menu", { name: "故事菜单" });
		await expect(menu).toBeVisible();

		// 6 项导出默认收拢在「导出故事」子组内
		await expect(menu.getByRole("menuitem", { name: "导出正文" })).toHaveCount(
			0,
		);
		await menu.getByRole("menuitem", { name: "导出故事" }).click();
		await expect(
			menu.getByRole("menuitem", { name: "导出正文" }),
		).toBeVisible();
		await expect(
			menu.getByRole("menuitem", { name: "导出故事包" }),
		).toBeVisible();

		if (isMobile) {
			const modelSub = menu.getByRole("menuitem", { name: /切换正文模型/ });
			await expect(modelSub).toBeVisible();
			await modelSub.click();
			await expect(
				menu.getByRole("menuitem", { name: "前往模型设置" }),
			).toBeVisible();
			await expect(
				menu.getByRole("menuitem", { name: "打开分支树" }),
			).toBeVisible();
		}
		await page.keyboard.press("Escape");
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
		await expect(page.locator("#sheet")).toBeVisible();
		await expect(page.locator(".opening")).not.toContainText(
			"后台正在构思开局候选",
		);
		const initialCalls = openingsCalls;
		await page.waitForTimeout(3_200);
		expect(openingsCalls).toBe(initialCalls);

		// 前往剧情走向页，核对「幕后动态」文案与「暂停幕后事件」开关
		await page.goto(`/stories/${storyId}/outline`);
		await expect(page.locator('[data-view="direction"]')).toContainText(
			"幕后动态",
		);
		await expect(page.locator('[data-view="direction"]')).not.toContainText(
			"活体世界与幕后提案",
		);
		const pauseSwitch = page.getByRole("switch", { name: "暂停幕后事件" });
		await expect(pauseSwitch).toBeVisible();
		await expect(pauseSwitch).toHaveAttribute("aria-checked", "false");
		await pauseSwitch.click();
		await expect(pauseSwitch).toHaveAttribute("aria-checked", "true");
		await expect(page.locator('[data-view="direction"]')).toContainText(
			"已暂停推进",
		);
		await page.reload();
		await expect(
			page.getByRole("switch", { name: "暂停幕后事件" }),
		).toHaveAttribute("aria-checked", "true");
		await page.getByRole("switch", { name: "暂停幕后事件" }).click();
		await expect(
			page.getByRole("switch", { name: "暂停幕后事件" }),
		).toHaveAttribute("aria-checked", "false");
		await expectNoHorizontalOverflow(page);
	});

	test("SelectionRewritePopover 非编辑态 Esc 关闭且 390px 不遮挡选中正文，FloorSwipeControl Esc 先退对比再关弹窗", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "划选与候选对比键盘测试");
		const longCandidateA = `第一版长候选正文：${"雨水顺着青瓦滴落在门厅石阶上。".repeat(12)}`;
		const longCandidateB = `第二版长候选正文：${"铜灯在门廊边摇晃出暖黄色的光晕。".repeat(14)}`;
		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			const row = db
				.prepare("SELECT head_node_id FROM stories WHERE id = ?")
				.get(storyId) as { head_node_id: string | null } | undefined;
			const rootId = row?.head_node_id ?? null;
			const now = new Date().toISOString();
			const userId = `${storyId}-u1`;
			const cand1 = `${storyId}-a1`;
			const cand2 = `${storyId}-a2`;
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
		const proseP = page.locator("article.flr .prose p").last();
		await expect(proseP).toBeVisible();

		// 划选正文触发 SelectionRewritePopover
		const selRect = await proseP.evaluate((el) => {
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			const textNode = walker.nextNode();
			if (textNode === null) return null;
			const range = document.createRange();
			range.setStart(textNode, 0);
			range.setEnd(textNode, Math.min(12, textNode.textContent?.length ?? 0));
			const sel = window.getSelection();
			sel?.removeAllRanges();
			sel?.addRange(range);
			el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
			document.dispatchEvent(new Event("selectionchange"));
			const r = range.getBoundingClientRect();
			return { top: r.top, bottom: r.bottom };
		});
		expect(selRect).not.toBeNull();
		const pop = page.getByRole("toolbar", { name: "选段重写操作" });
		await expect(pop).toBeVisible();
		const popBox = await pop.boundingBox();
		expect(popBox).not.toBeNull();
		if (popBox !== null && selRect !== null) {
			// 浮条必须完整位于选区上方或下方，不能遮挡选中正文
			const aboveNoOverlap = popBox.y + popBox.height <= selRect.top + 2;
			const belowNoOverlap = popBox.y >= selRect.bottom - 2;
			expect(aboveNoOverlap || belowNoOverlap).toBe(true);
		}
		// 非编辑态按 Esc 关闭浮条
		await page.keyboard.press("Escape");
		await expect(pop).toHaveCount(0);

		// 打开候选抽屉，确认未展开候选显示真实完整字数（> 80 字）且 Esc 先退对比再关弹窗
		const moreBtn = page
			.locator("article.flr")
			.last()
			.getByRole("button", { name: /查看全部 \d+ 个候选/ });
		await moreBtn.click();
		const dialog = page.getByRole("dialog", { name: "同楼候选列表" });
		await expect(dialog).toBeVisible();
		const firstItemChars = dialog
			.locator(".candidate-item")
			.first()
			.locator(".candidate-chars");
		await expect(firstItemChars).toContainText(`${longCandidateA.length} 字`);

		await dialog
			.locator(".candidate-item")
			.first()
			.getByRole("button", { name: "对比当前" })
			.click();
		await expect(dialog.locator(".candidate-compare")).toBeVisible();
		// 第 1 次 Esc：退出对比模式，抽屉保持打开
		await page.keyboard.press("Escape");
		await expect(dialog.locator(".candidate-compare")).toHaveCount(0);
		await expect(dialog).toBeVisible();
		// 第 2 次 Esc：关闭整个候选弹窗
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
	});
});
