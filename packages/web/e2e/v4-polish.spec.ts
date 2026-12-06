import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import {
	expectNoHorizontalOverflow,
	login,
	pathNodeCount,
	readPreferenceCounts,
	totalNodeCount,
} from "./helpers";

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description: "旧宅的守夜人，习惯在门厅点一盏灯。",
		first_mes: "门外的雨下了一整夜。",
		character_book: {
			name: "旧宅",
			entries: [
				{
					id: 1,
					keys: ["门厅"],
					comment: "门厅",
					content: "门厅的灯总是亮着，直到有人敲门。",
					enabled: true,
				},
			],
		},
	},
};

async function createStory(page: Page, storyId: string): Promise<void> {
	const created = await page.request.post("/api/stories", {
		data: { id: storyId, title: `全流程 ${storyId}` },
	});
	expect(created.ok()).toBeTruthy();
}

async function palette(page: Page, text: string): Promise<void> {
	await page.keyboard.press("Control+K");
	const input = page.locator(".pal input");
	await expect(input).toBeFocused();
	await input.fill(text);
	await expect(page.locator(".pal li").first()).toContainText(text);
	await page.keyboard.press("Enter");
	await expect(page.locator(".pal")).toHaveCount(0);
}

test.describe("命令面板与手机全流程", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("Ctrl K 跳转与执行动作，窄屏完成导入、推进、重写与改记忆", async ({
		page,
	}) => {
		const storyId = `e2e-polish-${randomUUID()}`;
		await createStory(page, storyId);

		// 导入：在窄屏上选卡、提交，并看到卡片自身的数量统计。
		await page.goto(`/stories/${storyId}/lore`);
		await page.getByRole("button", { name: "导入", exact: true }).click();
		const form = page.getByRole("region", { name: "导入" });
		await form.getByLabel("角色卡文件").setInputFiles({
			name: "lin-xue.json",
			mimeType: "application/json",
			buffer: Buffer.from(JSON.stringify(CARD), "utf8"),
		});
		await form.getByRole("button", { name: "导入", exact: true }).click();
		await expect(form.locator(".import-result h2")).toHaveText("林雪");
		await expectNoHorizontalOverflow(page);

		// 命令面板：先跳到剧情走向，再回到故事页。
		await palette(page, "打开剧情走向");
		await expect(page.locator('[data-view="direction"]')).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/outline$`));
		await palette(page, "当前故事");
		await expect(page.locator('[data-view="play"]')).toBeVisible();
		await expect(page.locator(".cmp")).toBeVisible();

		const viewport = page.viewportSize();
		if (viewport !== null && viewport.width <= 760) {
			const rail = page.locator(".rail");
			await expect(rail.getByRole("link", { name: "故事" })).toBeVisible();
			const box = await rail.boundingBox();
			expect(box).not.toBeNull();
			expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(
				viewport.height - 80,
			);
		}

		// 命令面板执行动作：继续生成，正文与状态都落在这个故事上。
		const beforePush = await pathNodeCount(page, storyId);
		await palette(page, "继续生成");
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(beforePush);
		await expect(
			page.locator(".notes .fno").filter({ hasText: /^第 \d+ 楼$/ }),
		).toHaveCount(1, { timeout: 60_000 });

		// 手机输入台：写一句自己的行动并发送。
		const beforeSay = await pathNodeCount(page, storyId);
		await page.locator(".cmp textarea").fill("我推门进去，问门外的人是谁。");
		await page.locator(".cmp").getByRole("button", { name: "发送" }).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(beforeSay);
		await expectNoHorizontalOverflow(page);

		// 重写：选中原因后才发出请求，旧楼层留在树里。
		const beforeReroll = await totalNodeCount(page, storyId);
		const rewrite = page.getByRole("button", { name: "重写", exact: true });
		await expect(rewrite).toBeEnabled({ timeout: 60_000 });
		await rewrite.click();
		await expect(page.locator(".why")).toBeVisible();
		await page.locator(".why .chip", { hasText: "太短" }).click();
		await expect
			.poll(() => readPreferenceCounts(storyId).get("swipe") ?? 0, {
				timeout: 60_000,
			})
			.toBe(1);
		await expect
			.poll(() => totalNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(beforeReroll);

		// 改记忆：这一轮记下的状态可以就地改，改完显示已锁定。
		await page.goto(`/stories/${storyId}/memory?tab=state`);
		const memory = page.locator('[data-view="memory"]');
		const stateRow = memory
			.locator(".tbl tbody tr")
			.filter({ hasText: "状态" })
			.first();
		await expect(stateRow).toBeVisible();
		const cell = stateRow.locator("td").nth(2);
		await cell.click();
		await cell.fill("戒备");
		await memory.locator("h1").click();
		await expect(cell).toHaveText("戒备");
		await expect(
			stateRow.locator(".pill", { hasText: "已锁定" }),
		).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});

	test("P2 打磨：左对齐正文、停靠栏预算占比、结构化局面、空约束收起、悬停暂停撤销与 Esc 中断", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const storyId = `e2e-p2-${randomUUID()}`;
		await createStory(page, storyId);

		// 导入卡并在故事页推一楼以生成上下文构成
		await page.goto(`/stories/${storyId}/lore`);
		await page.getByRole("button", { name: "导入", exact: true }).click();
		const form = page.getByRole("region", { name: "导入" });
		await form.getByLabel("角色卡文件").setInputFiles({
			name: "lin-xue.json",
			mimeType: "application/json",
			buffer: Buffer.from(JSON.stringify(CARD), "utf8"),
		});
		await form.getByRole("button", { name: "导入", exact: true }).click();
		await expect(form.locator(".import-result h2")).toHaveText("林雪");

		await page.goto(`/stories/${storyId}/play`);
		const before = await pathNodeCount(page, storyId);
		await page.getByRole("button", { name: /^继续生成/ }).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(before);
		await expect(
			page.locator(".notes .fno").filter({ hasText: /^第 \d+ 楼$/ }),
		).toHaveCount(1, { timeout: 60_000 });

		const viewport = page.viewportSize();
		const isMobile = viewport !== null && viewport.width <= 760;

		if (!isMobile) {
			// 桌面正文居中（最大宽度 700px），无 text-indent: 2em 偏移
			const prose = page.locator("#script .prose").first();
			const sheet = page.locator("#sheet").first();
			const proseBox = await prose.boundingBox();
			const sheetBox = await sheet.boundingBox();
			expect(proseBox).not.toBeNull();
			expect(sheetBox).not.toBeNull();
			expect(proseBox?.width ?? 0).toBeLessThanOrEqual(701);
			const leftMargin = (proseBox?.x ?? 0) - (sheetBox?.x ?? 0);
			const rightMargin =
				(sheetBox?.x ?? 0) +
				(sheetBox?.width ?? 0) -
				((proseBox?.x ?? 0) + (proseBox?.width ?? 0));
			expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(4);
			const indent = await prose
				.locator("p")
				.first()
				.evaluate((el) => getComputedStyle(el).textIndent);
			expect(indent).toBe("0px");
		} else {
			// P2-9：移动底栏文字 >= 11.5px 且含可见「工具」标签，零横向溢出
			const navFont = await page
				.locator(".rail a.nav")
				.first()
				.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
			expect(navFont).toBeGreaterThanOrEqual(11.5);
			await expect(page.locator(".rail .toolsbtn")).toContainText("工具");
			await expectNoHorizontalOverflow(page);
		}

		// P2-10 & P2-14 & P2-2：停靠栏导演空约束收起 + 上下文预算占比与分类百分比
		if (isMobile) {
			await page.locator(".dockbtn").click();
			await expect(page.locator(".dockclose")).toContainText("收起");
			await expect(
				page.getByRole("button", { name: "收起停靠栏" }),
			).toBeVisible();
		}
		const dock = page.locator("#dock");
		await dock.getByRole("tab", { name: "导演" }).click();
		const addConstraints = dock.getByRole("button", {
			name: "＋ 添加剧情约束",
		});
		await expect(addConstraints).toBeVisible();
		await expect(dock.locator('.dirrow[data-id^="premise:"]')).toHaveCount(0);
		await addConstraints.click();
		await expect(dock.locator('.dirrow[data-id^="premise:"]')).toHaveCount(3);

		await dock.getByRole("tab", { name: "上下文" }).click();
		await expect(dock.locator(".ctxhead-acts .num")).toContainText("字量");
		await expect(dock.locator(".ctxhead-acts .num")).toContainText("%");
		await expect(dock.locator(".ctxlegend")).toContainText("%");
		await expect(dock).not.toContainText("token");

		if (isMobile) {
			await page.getByRole("button", { name: "收起停靠栏" }).click();
			await expect(dock).toBeHidden();
		}

		// P2-13：生成中按 Escape 中断（无弹窗/抽屉打开时），且「停下」带 Esc 提示
		await page.getByRole("button", { name: /^继续生成/ }).click();
		const stopBtn = page.getByRole("button", { name: "停下" });
		await expect(stopBtn).toBeVisible();
		await expect(stopBtn).toHaveAttribute("aria-keyshortcuts", "Escape");
		await page.keyboard.press("Escape");
		await expect(stopBtn).toHaveCount(0, { timeout: 15_000 });

		// P2-3 & P2-5 & P2-11：结构化此刻局面、移动端卡片式台账无横向溢出、悬停暂停撤销 toast 超过 6 秒
		await page.goto(`/stories/${storyId}/memory?tab=state`);
		const memory = page.locator('[data-view="memory"]');
		const situationList = memory.locator(".situation .situation-list");
		await expect(situationList).toBeVisible();
		await expect(situationList).not.toContainText(/^- /m);
		await expectNoHorizontalOverflow(page);

		const stateRow = memory
			.locator(".tbl tbody tr")
			.filter({ hasText: "状态" })
			.first();
		const cell = stateRow.locator("td").nth(2);
		await cell.click();
		await cell.fill("戒备");
		await memory.locator("h1").click();
		const toast = page.locator(".toast");
		await expect(toast).toBeVisible();
		if (isMobile) {
			await toast.getByRole("button", { name: "撤销" }).focus();
			await page.waitForTimeout(6300);
			await expect(toast).toBeVisible();
			await memory.locator("h1").click();
		} else {
			await toast.hover();
			await page.waitForTimeout(6300);
			await expect(toast).toBeVisible();
			await page.mouse.move(0, 0);
		}
		await expect(toast).toHaveCount(0, { timeout: 10_000 });
	});
});
