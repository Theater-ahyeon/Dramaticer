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

		// 2. 斜杠指令：键入 /ooc 切换到 OOC 模式
		await page.getByLabel("输入行动或对话").fill("/ooc");
		const slashMenu = page.getByRole("menu", { name: "斜杠快捷指令" });
		await expect(slashMenu).toBeVisible();
		await slashMenu.getByRole("menuitem", { name: /\/ooc/ }).click();
		await expect(page.getByLabel("输入行动或对话")).toHaveValue("");
		await expect(page.getByLabel("输入行动或对话")).toHaveAttribute(
			"placeholder",
			/OOC/,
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
			.getByRole("menuitem", { name: "收藏书签" })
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
		try {
			seedFloors(idA, ["第一楼内容"]);
			seedFloors(idB, ["第一楼", "我回应", "第三楼"]);

			await page.goto("/");
			const searchBox = page.getByLabel("搜索故事");
			await searchBox.fill(String(stamp));
			const sortSel = page.getByLabel("书架排序方式");
			await expect(sortSel).toBeVisible();
			await sortSel.selectOption("floors");
			// 搜索或非最近排序时主动收起顶部 Hero，所有匹配故事按排序排入 .shelf
			const firstShelfTitle = page.locator(".shelf .book h2").first();
			await expect(firstShelfTitle).toContainText(`乙故事 ${stamp}`);

			// 置顶甲故事，它立刻跃升到书架首位，且刷新后仍在
			await page
				.getByRole("button", { name: `置顶故事：甲故事 ${stamp}` })
				.click();
			await expect(firstShelfTitle).toContainText(`甲故事 ${stamp}`);
			await page.reload();
			await page.getByLabel("搜索故事").fill(String(stamp));
			await expect(firstShelfTitle).toContainText(`甲故事 ${stamp}`);
			await expectNoHorizontalOverflow(page);
		} finally {
			// 清理置顶与临时故事，避免污染共享 E2E 数据库中后续用例的顶部 Hero 归属
			await page.request
				.patch(`/api/stories/${idA}/meta`, { data: { pinned: false } })
				.catch(() => {});
			await page.request.delete(`/api/stories/${idA}`).catch(() => {});
			await page.request.delete(`/api/stories/${idB}`).catch(() => {});
		}
	});

	test("Wave F 游玩交互：富文本渲染、输入快捷键与上键回填、候选并排对比与分支树搜索、末尾用户楼生成回复按钮", async ({
		page,
	}) => {
		const stamp = Date.now();
		const storyId = `e2e-wavef-${stamp}`;
		await createStory(page, storyId, `WaveF 体验 ${stamp}`);

		// 构造带候选分叉 + 富文本 Markdown + 末尾用户楼（测试生成回复 CTA）
		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		const n1 = `${storyId}-n1`;
		const n2 = `${storyId}-n2`;
		const n3a = `${storyId}-n3a`;
		const n3b = `${storyId}-n3b`;
		const n4 = `${storyId}-n4`;
		try {
			const base = Date.now();
			const stmt = db.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
			);
			stmt.run(
				n1,
				storyId,
				null,
				"assistant",
				"## 夜雨石堤\n> 不要回头。\n林雪递出 **银钥匙** 与 `A-07`。",
				new Date(base).toISOString(),
			);
			stmt.run(
				n2,
				storyId,
				n1,
				"user",
				"我接过银钥匙，推开北塔的铁门。",
				new Date(base + 1000).toISOString(),
			);
			stmt.run(
				n3a,
				storyId,
				n2,
				"assistant",
				"门后是一条点着煤油灯的石阶，风从塔顶吹下来。",
				new Date(base + 2000).toISOString(),
			);
			stmt.run(
				n3b,
				storyId,
				n2,
				"assistant",
				"铁门刚拉开一条缝，一只灰雀便掠过肩头飞进夜雾，楼梯尽头传来低沉钟声。",
				new Date(base + 3000).toISOString(),
			);
			stmt.run(
				n4,
				storyId,
				n3a,
				"user",
				"我举起灯往前走了一步。",
				new Date(base + 4000).toISOString(),
			);
			db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
				n4,
				storyId,
			);
		} finally {
			db.close();
		}

		await page.goto(`/stories/${storyId}/play`);
		const floor1 = page.locator(`#floor-${n1}`);
		await expect(floor1).toBeVisible();
		await expect(floor1.locator("h4.prose-h")).toHaveText("夜雨石堤");
		await expect(floor1.locator("blockquote.prose-quote")).toContainText(
			"不要回头",
		);
		await expect(floor1.locator("strong")).toHaveText("银钥匙");
		await expect(floor1.locator("code.prose-inline-code")).toHaveText("A-07");

		// 末尾用户楼应露出「生成回复」CTA，且空输入框底部按钮统一为「生成回复」避免重复塞入用户气泡
		const floor4 = page.locator(`#floor-${n4}`);
		await expect(
			floor4.getByRole("button", { name: "生成回复" }),
		).toBeVisible();
		await expect(
			page.locator(".cmp").getByRole("button", { name: "生成回复" }),
		).toBeVisible();

		// 候选抽屉支持字数徽标与双栏并排「对比当前」
		const floor3 = page.locator(`#floor-${n3a}`);
		await floor3.locator(".swipe-count").click();
		const drawer = page.getByRole("dialog", { name: "同楼候选列表" });
		await expect(drawer).toBeVisible();
		await expect(drawer.locator(".candidate-chars").first()).toContainText(
			"字",
		);
		await drawer.getByRole("button", { name: "对比当前" }).first().click();
		const compare = drawer.getByRole("region", { name: "候选并排对比" });
		await expect(compare).toBeVisible();
		await expect(compare).toContainText("当前版本");
		await expect(compare).toContainText("灰雀");
		await drawer.getByRole("button", { name: "关闭", exact: true }).click();

		// 输入框：空框按 ArrowUp 回填上一条发言，Ctrl+B 包裹粗体，放大编辑器
		const input = page.getByLabel("输入行动或对话");
		await input.click();
		await input.press("ArrowUp");
		await expect(input).toHaveValue("我举起灯往前走了一步。");
		await input.fill("钥匙");
		await input.selectText();
		await input.press("Control+b");
		await expect(input).toHaveValue("**钥匙**");
		await page.getByRole("button", { name: "展开长文编辑框" }).click();
		await expect(
			page.getByRole("button", { name: "收起长文编辑框" }),
		).toHaveAttribute("aria-pressed", "true");
		await page.getByRole("button", { name: "收起长文编辑框" }).click();

		// 斜杠命令 /tree 打开分支树并支持搜索 + 定位当前
		await input.fill("/tree");
		await page
			.getByRole("menu", { name: "斜杠快捷指令" })
			.getByRole("menuitem", { name: /\/tree/ })
			.click();
		const treeDialog = page.getByRole("dialog", { name: "分支树" });
		await expect(treeDialog).toBeVisible();
		await treeDialog.getByLabel("筛选分支楼层").fill("灰雀");
		await expect(treeDialog.locator(".branchtree-item")).toHaveCount(1);
		await expect(treeDialog).toContainText("灰雀");
		await treeDialog.getByRole("button", { name: "关闭" }).click();
		await expectNoHorizontalOverflow(page);
	});

	test("B1 空白故事去重：同屏只保留一个开局设定入口，且不重复弹横幅", async ({
		page,
	}) => {
		await page.goto("/");
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		const dialog = page.getByRole("dialog", { name: "新建故事" });
		await expect(dialog).toBeVisible();
		await dialog.getByRole("button", { name: "空白开局" }).click();
		await dialog.getByLabel("标题").fill(`空白去重-${Date.now()}`);
		await dialog.getByRole("button", { name: "开始" }).click();
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);

		await expect(page.locator(".play-welcome")).toBeVisible();
		await expect(page.locator(".sz-banner")).toHaveCount(0);
		await expect(page.getByRole("button", { name: "开局设定" })).toHaveCount(1);
		await expectNoHorizontalOverflow(page);
	});
});
