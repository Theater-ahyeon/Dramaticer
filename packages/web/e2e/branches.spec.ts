import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import {
	DB_PATH,
	createImportedStory,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
	totalNodeCount,
} from "./helpers";

async function openBranchTree(page: Page): Promise<void> {
	const isCompact = (page.viewportSize()?.width ?? 1440) <= 768;
	if (!isCompact) {
		await page.getByRole("button", { name: "打开分支树" }).click();
		return;
	}
	await page.getByRole("button", { name: "故事菜单" }).click();
	await page.getByRole("menuitem", { name: "打开分支树" }).click();
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

// 旧「分支」面板拆除后（ui-v2/05），分支在故事页标题旁的下拉里切换。
// 编辑与改写都新建楼层（I4），旧楼层保留在树里。
test("编辑与改写新建分支，旧楼层保留，故事页的分支下拉能切换回去", async ({
	page,
}, testInfo) => {
	const isMobile = testInfo.project.name === "mobile";
	const storyId = await createImportedStory(page, "分支端到端");
	const first = await latestAssistantNodeId(page, storyId);
	const before = await totalNodeCount(page, storyId);

	const edited = await page.request.post(`/api/nodes/${first}/edit`, {
		data: { text: "编辑出来的新分支" },
	});
	expect(edited.ok()).toBeTruthy();
	const swiped = await page.request.post(`/api/nodes/${first}/swipe`, {
		data: { text: "改写出来的分支" },
	});
	expect(swiped.ok()).toBeTruthy();
	expect(await totalNodeCount(page, storyId)).toBe(before + 2);

	await page.goto(`/stories/${storyId}/play`);
	if (isMobile) {
		await openBranchTree(page);
		const drawer = page.getByRole("dialog", { name: "分支树" });
		await expect(drawer).toBeVisible();
		await drawer
			.locator(".branchtree-node", { hasText: "编辑出来的新分支" })
			.click();
		await expect(drawer).toHaveCount(0);
		await expect(page.locator("#script")).toContainText("编辑出来的新分支");

		await openBranchTree(page);
		await expect(drawer).toBeVisible();
		await drawer.locator(".branchtree-node", { hasText: "门外的雨" }).click();
		await expect(drawer).toHaveCount(0);
		await expect(page.locator("#script")).toContainText("门外的雨下了一整夜");
		await expect(page.locator("#script")).not.toContainText("编辑出来的新分支");
	} else {
		const branch = page.getByRole("combobox", { name: "分支" });
		await expect(branch).toBeVisible();
		const options = branch.locator("option");
		await expect(options.filter({ hasText: "编辑出来的新分支" })).toHaveCount(
			1,
		);
		await expect(options.filter({ hasText: "改写出来的分支" })).toHaveCount(1);

		const editedValue = await options
			.filter({ hasText: "编辑出来的新分支" })
			.getAttribute("value");
		await branch.selectOption(editedValue ?? "");
		await expect(page.locator("#script")).toContainText("编辑出来的新分支");

		const originalValue = await options
			.filter({ hasText: "门外的雨" })
			.getAttribute("value");
		await branch.selectOption(originalValue ?? "");
		await expect(page.locator("#script")).toContainText("门外的雨下了一整夜");
		await expect(page.locator("#script")).not.toContainText("编辑出来的新分支");
	}
	await expectNoHorizontalOverflow(page);
});

test("25 个同楼冷候选分页懒加载、展开第 #22/#15/#2 候选用自己全文、切页与新增候选", async ({
	page,
}) => {
	const storyId = await createImportedStory(page, "冷候选分页端到端");
	const first = await latestAssistantNodeId(page, storyId);
	for (let i = 2; i <= 25; i += 1) {
		const res = await page.request.post(`/api/nodes/${first}/swipe`, {
			data: {
				text: `候选内容-${i}：${"甲".repeat(180)}【完整正文尾标-${i}】`,
			},
		});
		expect(res.ok()).toBeTruthy();
	}

	await page.goto(`/stories/${storyId}/play`);
	const swipeNav = page.locator(".swipe-nav").first();
	const allBtn = swipeNav.getByRole("button", { name: "查看全部 25 个候选" });
	await expect(allBtn).toContainText("25 / 25");

	await swipeNav.getByRole("button", { name: "上一个候选" }).click();
	await expect(allBtn).toContainText("24 / 25");
	await expect(page.locator("#script")).toContainText("候选内容-24：");

	await swipeNav.getByRole("button", { name: "下一个候选" }).click();
	await expect(allBtn).toContainText("25 / 25");

	await allBtn.click();
	const dialog = page.getByRole("dialog", { name: "同楼候选列表" });
	await expect(dialog).toBeVisible();
	await expect(dialog.locator("h2")).toContainText("同楼候选 · 共 25 项");
	await expect(dialog.locator(".candidate-pager")).toContainText("第 3 / 3 页");
	await expect(dialog.locator(".candidate-item")).toHaveCount(5);

	const item22 = dialog
		.locator(".candidate-item")
		.filter({ hasText: "候选 #22" });
	await expect(item22.locator(".candidate-body")).toContainText(
		"候选内容-22：",
	);
	await expect(item22.locator(".candidate-body")).not.toContainText(
		"【完整正文尾标-22】",
	);
	await item22.getByRole("button", { name: "展开全文" }).click();
	await expect(item22.locator(".candidate-body")).toContainText(
		"【完整正文尾标-22】",
	);
	await expect(item22.locator(".candidate-body")).not.toContainText(
		"门外的雨下了一整夜",
	);
	await expect(item22.getByRole("button", { name: "收起全文" })).toBeVisible();

	await dialog.getByRole("button", { name: "上一页" }).click();
	await expect(dialog.locator(".candidate-pager")).toContainText("第 2 / 3 页");
	await expect(dialog.locator(".candidate-item")).toHaveCount(10);

	const item15 = dialog
		.locator(".candidate-item")
		.filter({ hasText: "候选 #15" });
	await item15.getByRole("button", { name: "展开全文" }).click();
	await expect(item15.locator(".candidate-body")).toContainText(
		"【完整正文尾标-15】",
	);
	await expect(item15.locator(".candidate-body")).not.toContainText(
		"门外的雨下了一整夜",
	);

	await dialog.getByRole("button", { name: "上一页" }).click();
	await expect(dialog.locator(".candidate-pager")).toContainText("第 1 / 3 页");
	const item2 = dialog
		.locator(".candidate-item")
		.filter({ hasText: "候选 #2" });
	await item2.getByRole("button", { name: "展开全文" }).click();
	await expect(item2.locator(".candidate-body")).toContainText(
		"【完整正文尾标-2】",
	);
	await expect(item2.locator(".candidate-body")).not.toContainText(
		"门外的雨下了一整夜",
	);

	await dialog.getByRole("button", { name: "下一页" }).click();
	await expect(dialog.locator(".candidate-pager")).toContainText("第 2 / 3 页");
	await item15.getByRole("button", { name: "切换到此候选" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.locator("#script")).toContainText("【完整正文尾标-15】");
	await expect(
		page.getByRole("button", { name: "查看全部 25 个候选" }),
	).toContainText("15 / 25");

	await page.locator(".flr-acts").first().locator(".flr-more-btn").click();
	await page.getByRole("menuitem", { name: "新增版本" }).first().click();
	const createDialog = page.getByRole("dialog", { name: "新增候选" });
	await expect(createDialog).toBeVisible();
	await createDialog.getByLabel("新候选正文").fill("界面新增的第26个候选");
	await createDialog.getByRole("button", { name: "保存为新候选" }).click();
	await expect(createDialog).toHaveCount(0);
	await expect(page.locator("#script")).toContainText("界面新增的第26个候选");
	await expect(
		page.getByRole("button", { name: "查看全部 26 个候选" }),
	).toContainText("26 / 26");
	await expectNoHorizontalOverflow(page);
});

test("BranchTreeDrawer 懒加载打开、筛选、切到中段非叶节点并从分支树恢复到分支末端", async ({
	page,
}, testInfo) => {
	const isMobile = testInfo.project.name === "mobile";
	const storyId = await createImportedStory(page, "分支树中段切换端到端");
	const r1 = await latestAssistantNodeId(page, storyId);

	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		const u1 = `n-${randomUUID()}`;
		const a1 = `n-${randomUUID()}`;
		const u2 = `n-${randomUUID()}`;
		const a1b = `n-${randomUUID()}`;
		const a2 = `n-${randomUUID()}`;
		const insert = db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
		);
		const base = Date.now() + 1_000;
		const ts = (offsetMs: number) => new Date(base + offsetMs).toISOString();
		insert.run(u1, storyId, r1, "user", "推门进屋", ts(1));
		insert.run(a1, storyId, u1, "assistant", "中段节点标记", ts(2));
		insert.run(u2, storyId, a1, "user", "继续往里走", ts(3));
		insert.run(a1b, storyId, u2, "assistant", "分支一末端标记", ts(4));
		insert.run(a2, storyId, u1, "assistant", "分支二末端标记", ts(5));
		db.prepare(
			"UPDATE stories SET head_node_id = ?, head_revision = head_revision + 5 WHERE id = ?",
		).run(a1b, storyId);
	} finally {
		db.close();
	}

	await page.goto(`/stories/${storyId}/play`);
	await openBranchTree(page);
	const drawer = page.getByRole("dialog", { name: "分支树" });
	await expect(drawer).toBeVisible();
	await expect(drawer.locator(".branchtree-list")).toBeVisible();
	await expect(drawer.locator(".branchtree-meta")).toContainText("2 条分支");

	// 搜索无匹配时展示明确空态与重置按钮
	await drawer.getByLabel("筛选分支楼层").fill("绝不存在的分支关键词");
	await expect(drawer).toContainText("没有匹配的分支节点");
	await drawer.getByRole("button", { name: "重置筛选" }).click();
	await expect(drawer.locator(".branchtree-list")).toBeVisible();

	await drawer.getByRole("button", { name: "分叉与端点" }).click();
	await expect(
		drawer.getByRole("button", { name: "分叉与端点" }),
	).toHaveAttribute("aria-pressed", "true");
	await drawer.getByRole("button", { name: "全部楼层" }).click();

	await drawer.locator(".branchtree-node", { hasText: "中段节点标记" }).click();
	if (isMobile) {
		await expect(drawer).toHaveCount(0);
	}
	await expect(page.locator("#script")).toContainText("中段节点标记");
	await expect(page.locator("#script")).not.toContainText("分支一末端标记");
	if (!isMobile) {
		await expect(page.getByRole("combobox", { name: "分支" })).toHaveValue("");
	}

	if (isMobile) {
		await openBranchTree(page);
		await expect(drawer).toBeVisible();
	}
	await expect(drawer.locator(".branchtree-meta")).toContainText(
		"当前停在中段",
	);
	await expect(
		drawer.locator('.branchtree-node[aria-current="location"]'),
	).toContainText("当前 · 中段");

	await drawer
		.locator(".branchtree-node", { hasText: "分支一末端标记" })
		.click();
	if (isMobile) {
		await expect(drawer).toHaveCount(0);
	} else {
		await expect(drawer.locator(".branchtree-meta")).not.toContainText(
			"当前停在中段",
		);
		await expect(
			drawer.locator('.branchtree-node[aria-current="location"]'),
		).toContainText("当前位置");
		await drawer.getByRole("button", { name: "关闭" }).click();
		await expect(drawer).toHaveCount(0);
	}
	await expect(page.locator("#script")).toContainText("分支一末端标记");
	if (!isMobile) {
		await expect(page.getByRole("combobox", { name: "分支" })).not.toHaveValue(
			"",
		);
	}
	await expectNoHorizontalOverflow(page);
});
