import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import {
	DB_PATH,
	PASSWORD,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

async function createStory(
	page: Page,
	id: string,
	title: string,
): Promise<void> {
	const res = await page.request.post("/api/stories", { data: { id, title } });
	expect(res.ok()).toBeTruthy();
}

function seedFloors(storyId: string, lines: readonly string[]): string[] {
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	const ids: string[] = [];
	try {
		let parent: string | null = null;
		for (let i = 0; i < lines.length; i += 1) {
			const id = `${storyId}-n${i + 1}`;
			const role = i % 2 === 0 ? "assistant" : "user";
			db.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
			).run(
				id,
				storyId,
				parent,
				role,
				lines[i],
				new Date(Date.now() + i * 1000).toISOString(),
			);
			parent = id;
			ids.push(id);
		}
		if (parent !== null) {
			db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
				parent,
				storyId,
			);
		}
	} finally {
		db.close();
	}
	return ids;
}

test.describe("v5 阅读排版、搜楼书签、草稿防丢、斜杠指令、书架置顶与快捷键弹窗", () => {
	test.beforeEach(async ({ page }) => {
		await login(page, PASSWORD);
	});

	test("阅读排版持久化、楼层搜索与书签收藏、草稿跨刷新保留、斜杠指令与快捷键弹窗", async ({
		page,
	}) => {
		const stamp = Date.now();
		const storyId = `e2e-ux-${stamp}`;
		await createStory(page, storyId, `体验打磨 ${stamp}`);
		const ids = seedFloors(storyId, [
			"夜雾漫过石堤，门厅的铜灯轻轻摇晃。",
			"我推开门走了进去。",
			"林雪递来一把银钥匙，低声说今晚别靠近北塔。",
		]);

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator(`#floor-${ids[0]}`)).toBeVisible();
		await expectNoHorizontalOverflow(page);

		// 1. 草稿防丢：输入未发送内容并刷新，自动恢复
		const input = page.getByLabel("输入行动或对话");
		await input.fill("这是一段还没发出去的长草稿");
		await page.reload();
		await expect(page.getByLabel("输入行动或对话")).toHaveValue(
			"这是一段还没发出去的长草稿",
		);

		// 2. 斜杠指令：键入 /ooc 切换到导演提示模式
		await page.getByLabel("输入行动或对话").fill("/ooc");
		const slashMenu = page.getByRole("menu", { name: "斜杠快捷指令" });
		await expect(slashMenu).toBeVisible();
		await slashMenu.getByRole("menuitem", { name: /\/ooc/ }).click();
		await expect(page.getByLabel("输入行动或对话")).toHaveValue("");
		await expect(page.getByLabel("输入行动或对话")).toHaveAttribute(
			"placeholder",
			/导演提示/,
		);
		// 切回正文模式
		await page.getByLabel("输入行动或对话").fill("/ic");
		await page
			.getByRole("menu", { name: "斜杠快捷指令" })
			.getByRole("menuitem", { name: /\/ic/ })
			.click();

		// 3. 阅读排版：打开排版浮层调整字号与字体并验证刷新后仍生效
		const typeTrigger = page.getByRole("button", { name: "阅读排版" });
		if (await typeTrigger.isVisible()) {
			await typeTrigger.click();
		} else {
			await page.getByRole("button", { name: "故事菜单" }).click();
			await page.getByRole("menuitem", { name: "阅读排版" }).click();
		}
		const pop = page.getByRole("region", { name: "阅读排版设置" });
		await expect(pop).toBeVisible();
		await pop
			.getByRole("group", { name: "正文字号" })
			.getByRole("button", { name: "大", exact: true })
			.click();
		await pop
			.getByRole("group", { name: "正文字体" })
			.getByRole("button", { name: "书卷衬线" })
			.click();
		await expect
			.poll(() =>
				page.evaluate(() => ({
					size: document.documentElement.dataset.readSize,
					font: document.documentElement.dataset.proseFont,
				})),
			)
			.toEqual({ size: "lg", font: "serif" });
		await page.keyboard.press("Escape");
		await expect(pop).toHaveCount(0);

		// 4. 收藏书签 + 楼层搜索与跳楼
		const floor3 = page.locator(`#floor-${ids[2]}`);
		await floor3.locator(".flr-more-btn").click();
		await floor3
			.locator(".flr-more-menu")
			.getByRole("button", { name: "收藏书签" })
			.click();
		await expect(floor3.locator(".flr-bookmark-pill")).toBeVisible();

		await page.keyboard.press("Control+Shift+F");
		const searchBar = page.locator(".play-searchbar");
		await expect(searchBar).toBeVisible();
		const searchInput = searchBar.getByLabel("搜索剧情关键词或输入楼层号");
		await searchInput.fill("银钥匙");
		await expect(searchBar.locator(".play-search-count")).toHaveText("1 / 1");
		await searchInput.fill("#1");
		await searchBar.getByRole("button", { name: "跳到第 1 楼" }).click();
		await expect(page.locator(`#floor-${ids[0]}`)).toHaveClass(/is-jumped/);

		// 切到书签页，给书签加备注并回跳
		await searchBar.getByRole("tab", { name: /书签/ }).click();
		await expect(searchBar.locator(".bookmark-item")).toHaveCount(1);
		await searchBar.getByRole("button", { name: "备注" }).click();
		await searchBar.getByLabel("书签备注").fill("关键线索");
		await searchBar.getByRole("button", { name: "存" }).click();
		await expect(searchBar.locator(".bookmark-item")).toContainText("关键线索");
		await page.keyboard.press("Escape");
		await expect(searchBar).toHaveCount(0);

		// 5. 原生 <dialog> 快捷键一览（Ctrl+/ 打开，Esc 关闭）
		await page.keyboard.press("Control+/");
		const shortcuts = page.locator("dialog.shortcuts-dialog");
		await expect(shortcuts).toBeVisible();
		await expect(shortcuts).toContainText("键盘快捷键一览");
		await page.keyboard.press("Escape");
		await expect(shortcuts).toBeHidden();
		await expectNoHorizontalOverflow(page);
	});

	test("书架支持置顶与排序，刷新后保持置顶状态", async ({ page }) => {
		const stamp = Date.now();
		const idA = `e2e-pin-a-${stamp}`;
		const idB = `e2e-pin-b-${stamp}`;
		await createStory(page, idA, `甲故事 ${stamp}`);
		await createStory(page, idB, `乙故事 ${stamp}`);
		seedFloors(idA, ["第一楼内容"]);
		seedFloors(idB, ["第一楼", "我回应", "第三楼"]);

		await page.goto("/");
		const searchBox = page.getByLabel("搜索故事");
		await searchBox.fill(String(stamp));
		const sortSel = page.getByLabel("书架排序方式");
		await expect(sortSel).toBeVisible();
		await sortSel.selectOption("floors");
		await expect(page.locator(".hero h1")).toHaveText(`乙故事 ${stamp}`);

		// 置顶甲故事，它立刻跃升到顶部 Hero 卡，且刷新后仍在
		await page
			.getByRole("button", { name: `置顶故事：甲故事 ${stamp}` })
			.click();
		await expect(page.locator(".hero h1")).toHaveText(`甲故事 ${stamp}`);
		await page.reload();
		await page.getByLabel("搜索故事").fill(String(stamp));
		await expect(page.locator(".hero h1")).toHaveText(`甲故事 ${stamp}`);
		await expectNoHorizontalOverflow(page);
	});
});
