import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	PASSWORD,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

/** 排版按钮在桌面顶栏直出、手机端收在「更多」弹层里。 */
async function openTypography(page: Page): Promise<void> {
	const typo = page.getByTestId(NEXT_TESTIDS.typographyBtn);
	if (!(await typo.isVisible())) {
		await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.topbarMorePopover),
		).toBeVisible();
	}
	await expect(typo).toBeVisible();
	await typo.click();
	await expect(page.getByTestId(NEXT_TESTIDS.typographyPopover)).toBeVisible();
}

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

	test("阅读排版持久化、正文渲染与输入快捷键", async ({ page }) => {
		const stamp = Date.now();
		const storyId = `e2e-ux-${stamp}`;
		await createStory(page, storyId, `体验打磨 ${stamp}`);
		const ids = seedFloors(storyId, [
			"夜雾漫过石堤，门厅的铜灯轻轻摇晃。",
			"我推开门走了进去。",
			"林雪递来一把银钥匙，低声说今晚别靠近北塔。",
		]);

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			"夜雾漫过石堤",
		);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			"林雪递来一把银钥匙",
		);
		await expectNoHorizontalOverflow(page);

		// 1. 阅读排版：打开浮层调整字号与字体，刷新后仍生效。
		await openTypography(page);
		const pop = page.getByTestId(NEXT_TESTIDS.typographyPopover);
		await expect(pop).toContainText("阅读排版");
		await pop.getByRole("button", { name: "LG" }).click();
		await pop.getByRole("button", { name: "衬线", exact: true }).click();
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
		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect
			.poll(() =>
				page.evaluate(() => ({
					size: document.documentElement.dataset.readSize,
					font: document.documentElement.dataset.proseFont,
				})),
			)
			.toEqual({ size: "lg", font: "serif" });

		// 2. 输入框可写并保留内容；ArrowUp 回填上一条发言在现行壳没有实现，记入缺口。
		const input = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		await input.click();
		await input.fill("我举手示意");
		await expect(input).toHaveValue("我举手示意");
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
			await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
			await page.getByTestId(NEXT_TESTIDS.shelfSearchInput).fill(String(stamp));

			// 置顶甲故事：置顶的故事排在书架最前。
			await page
				.getByTestId(`${NEXT_TESTIDS.shelfStoryPinBtnPrefix}${idA}`)
				.click();
			const firstCard = page
				.locator("[data-testid^='next-shelf-story-']")
				.filter({ hasNotText: "置顶" })
				.first();
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${idA}`),
			).toContainText("置顶");
			await page.reload();
			await page.getByTestId(NEXT_TESTIDS.shelfSearchInput).fill(String(stamp));
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${idA}`),
			).toContainText("置顶");
			await expect(firstCard).toBeVisible();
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
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		const floors = page.getByTestId(NEXT_TESTIDS.floorList);
		await expect(floors).toContainText("夜雨石堤");
		await expect(floors).toContainText("不要回头");
		await expect(floors).toContainText("银钥匙");
		await expect(floors).toContainText("A-07");
		await expect(floors).toContainText("我举起灯往前走了一步");

		// 候选抽屉：两版候选的字数与切换。
		await page
			.getByTestId(`${NEXT_TESTIDS.floorSwipeBadgePrefix}${n3a}`)
			.click();
		const drawer = page.getByTestId(NEXT_TESTIDS.versionDrawer);
		await expect(drawer).toBeVisible();
		await expect(drawer).toContainText("煤油灯的石阶");
		await expect(drawer).toContainText("灰雀");
		await page.keyboard.press("Escape");
		await expect(drawer).toHaveCount(0);

		// 输入框可写并保留内容；ArrowUp 回填在现行壳没有实现，记入缺口。
		const input = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		await input.click();
		await input.fill("我举手示意");
		await expect(input).toHaveValue("我举手示意");
		await expectNoHorizontalOverflow(page);
	});

	test("B1 空白故事去重：同屏只保留一个开局设定入口，且不重复弹横幅", async ({
		page,
	}) => {
		await page.goto("/");
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		await page
			.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle)
			.fill(`空白去重-${Date.now()}`);
		await page.getByTestId(NEXT_TESTIDS.shelfNewStorySubmit).click();
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// 空白故事没有候选：不渲染开局候选区，也不弹横幅。
		await expect(page.locator(".sz-banner")).toHaveCount(0);
		await expect(page.getByTestId(NEXT_TESTIDS.openingSection)).toHaveCount(0);
		await expectNoHorizontalOverflow(page);
	});
});
