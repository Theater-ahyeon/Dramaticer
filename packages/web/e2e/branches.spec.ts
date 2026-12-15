import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	createImportedStory,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
	pathNodeCount,
	sendTurn,
	totalNodeCount,
} from "./helpers";

/** 顶栏「支线 ▾」打开分支下拉；桌面与移动端共用同一个入口。 */
async function openBranchMenu(page: Page): Promise<void> {
	await page.getByTestId(NEXT_TESTIDS.branchDropdownBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.branchDropdownMenu)).toBeVisible();
}

/** 分支树（时空树抽屉）在分支下拉里打开。 */
async function openBranchDag(page: Page): Promise<void> {
	await openBranchMenu(page);
	await page.getByTestId(NEXT_TESTIDS.branchDagOpenBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.branchDagDrawer)).toBeVisible();
}

/** 路径上唯一一个同楼候选徽标（第 0 楼没有兄弟，不渲染）。 */
function swipeBadge(page: Page) {
	return page
		.getByTestId(NEXT_TESTIDS.floorList)
		.locator(
			`[data-testid^="${NEXT_TESTIDS.floorSwipeBadgePrefix}"]:not([data-testid^="${NEXT_TESTIDS.floorSwipePrevPrefix}"]):not([data-testid^="${NEXT_TESTIDS.floorSwipeNextPrefix}"])`,
		);
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

// 旧「分支」面板拆除后，分支在故事页顶栏的「支线 ▾」下拉里切换。
// 编辑与改写都新建楼层（I4），旧楼层保留在树里。
test("编辑与改写新建分支，旧楼层保留，故事页的分支下拉能切换回去", async ({
	page,
}) => {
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
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await openBranchMenu(page);

	const menu = page.getByTestId(NEXT_TESTIDS.branchDropdownMenu);
	const editedOption = menu
		.getByRole("menuitem")
		.filter({ hasText: "编辑出来的新分支" });
	await expect(editedOption).toHaveCount(1);
	await expect(
		menu.getByRole("menuitem").filter({ hasText: "改写出来的分支" }),
	).toHaveCount(1);

	await editedOption.click();
	await expect(menu).toHaveCount(0);
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"编辑出来的新分支",
	);

	// 当前分支指示：下拉里恰好有一项带「当前」徽标，且它随切换后的 head 变化。
	await openBranchMenu(page);
	const currentBadges = menu.getByRole("menuitem").filter({ hasText: "当前" });
	await expect(currentBadges).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);

	await openBranchMenu(page);
	await menu
		.getByRole("menuitem")
		.filter({ hasText: "门外的雨" })
		.first()
		.click();
	await expect(menu).toHaveCount(0);
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"门外的雨下了一整夜",
	);
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).not.toContainText(
		"编辑出来的新分支",
	);
	await expectNoHorizontalOverflow(page);
});

test("25 个同楼冷候选在版本抽屉里分页懒加载、展开第 #22/#15/#2 候选用自己全文、切页与新增候选", async ({
	page,
}) => {
	const storyId = await createImportedStory(page, "冷候选分页端到端");
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await sendTurn(page, storyId, "我推开门厅的门。");

	// 第 0 楼没有兄弟，对回合后的助手楼层做同楼候选。
	const assistant = await latestAssistantNodeId(page, storyId);
	for (let i = 2; i <= 25; i += 1) {
		const res = await page.request.post(`/api/nodes/${assistant}/swipe`, {
			data: {
				text: `候选内容-${i}：${"甲".repeat(180)}【完整正文尾标-${i}】`,
			},
		});
		expect(res.ok).toBeTruthy();
	}

	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	// 楼层内的候选徽标显示「当前第 N 个，共 25 个」，点它打开版本抽屉。
	await expect(swipeBadge(page)).toHaveCount(1);
	await expect(swipeBadge(page)).toHaveAttribute("aria-label", /共 25 个/);
	await expect(swipeBadge(page)).toContainText("25/25");

	// 楼层内的左右步进按候选顺序切换，正文随之换成那条候选。
	const floors = page.getByTestId(NEXT_TESTIDS.floorList);
	const prevBtn = floors.getByRole("button", { name: "上一个版本" });
	await prevBtn.click();
	await expect(swipeBadge(page)).toContainText("24/25");
	await expect(floors).toContainText("候选内容-24：");
	await floors.getByRole("button", { name: "下一个版本" }).click();
	await expect(swipeBadge(page)).toContainText("25/25");

	await swipeBadge(page).click();

	const drawer = page.getByTestId(NEXT_TESTIDS.versionDrawer);
	await expect(drawer).toBeVisible();
	await expect(drawer).toContainText("本楼全部版本（25）");

	// 第 3 / 3 页：5 条候选。
	const pager = page.getByTestId(NEXT_TESTIDS.versionDrawerPager);
	await expect(pager).toContainText("第 3 / 3 页");
	const items = page.getByTestId(NEXT_TESTIDS.versionDrawerItems);
	await expect(items.locator(".candidate-item")).toHaveCount(5);

	const item22 = items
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

	// 第 2 / 3 页：10 条候选。
	await page.getByTestId(NEXT_TESTIDS.versionDrawerPrevPageBtn).click();
	await expect(pager).toContainText("第 2 / 3 页");
	await expect(items.locator(".candidate-item")).toHaveCount(10);

	const item15 = items
		.locator(".candidate-item")
		.filter({ hasText: "候选 #15" });
	await item15.getByRole("button", { name: "展开全文" }).click();
	await expect(item15.locator(".candidate-body")).toContainText(
		"【完整正文尾标-15】",
	);
	await expect(item15.locator(".candidate-body")).not.toContainText(
		"门外的雨下了一整夜",
	);

	// 第 1 / 3 页：10 条候选。
	await page.getByTestId(NEXT_TESTIDS.versionDrawerPrevPageBtn).click();
	await expect(pager).toContainText("第 1 / 3 页");
	await expect(items.locator(".candidate-item")).toHaveCount(10);

	const item2 = items.locator(".candidate-item").filter({ hasText: "候选 #2" });
	await item2.getByRole("button", { name: "展开全文" }).click();
	await expect(item2.locator(".candidate-body")).toContainText(
		"【完整正文尾标-2】",
	);
	await expect(item2.locator(".candidate-body")).not.toContainText(
		"门外的雨下了一整夜",
	);

	// 回第 2 页，切到候选 #15。
	await page.getByTestId(NEXT_TESTIDS.versionDrawerNextPageBtn).click();
	await expect(pager).toContainText("第 2 / 3 页");
	await item15.getByRole("button", { name: "切换到此候选" }).click();
	await expect(drawer).toHaveCount(0);
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"【完整正文尾标-15】",
	);
	await expect(swipeBadge(page)).toHaveAttribute("aria-label", /共 25 个/);

	// 新增版本直接重新生成一条同楼候选，候选总数 +1（第 26 条）。
	await page.getByTestId(NEXT_TESTIDS.floorAddCandidateBtn).first().click();
	await expect(swipeBadge(page)).toHaveAttribute("aria-label", /共 26 个/, {
		timeout: 40_000,
	});
	await expectNoHorizontalOverflow(page);
});

test("时空树抽屉懒加载打开、搜索、切到中段非叶节点并从分支树恢复到分支末端", async ({
	page,
}) => {
	const storyId = await createImportedStory(page, "分支树中段切换端到端");
	const r1 = await latestAssistantNodeId(page, storyId);

	const u1 = `n-${randomUUID()}`;
	const a1 = `n-${randomUUID()}`;
	const u2 = `n-${randomUUID()}`;
	const a1b = `n-${randomUUID()}`;
	const a2 = `n-${randomUUID()}`;
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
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
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await openBranchDag(page);

	const drawer = page.getByTestId(NEXT_TESTIDS.branchDagDrawer);
	await expect(drawer).toContainText("共 6 个楼层节点");
	await expect(drawer).toContainText("2 条支线");

	// 搜索命中数随关键词变化，清空后回到全部节点。
	const search = page.getByTestId(NEXT_TESTIDS.branchDagSearchInput);
	await search.fill("中段节点标记");
	await expect(
		page.getByTestId(NEXT_TESTIDS.branchDagSearchCount),
	).toContainText("匹配 1 / 6");
	// 无匹配时空态由命中数徽标表达（「匹配 0 / N」），抽屉里没有单独的「没有匹配」文案。
	await search.fill("绝不可能命中的节点标记");
	await expect(
		page.getByTestId(NEXT_TESTIDS.branchDagSearchCount),
	).toContainText("匹配 0 / 6");
	await page.getByTestId(NEXT_TESTIDS.branchDagSearchClearBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.branchDagSearchCount)).toHaveCount(
		0,
	);

	// 切到中段之前，当前楼层标记在分支一的末端 a1b 上。
	const nodeA1 = page.getByTestId(`${NEXT_TESTIDS.branchDagNodePrefix}${a1}`);
	const nodeA1b = page.getByTestId(`${NEXT_TESTIDS.branchDagNodePrefix}${a1b}`);
	await expect(nodeA1b).toHaveAttribute("data-head", "true");
	await expect(nodeA1b).toContainText("当前楼层");
	await expect(nodeA1).not.toHaveAttribute("data-head", "true");

	// 切到中段节点后，正文只剩到中段为止的内容，当前楼层标记随之移动。
	await nodeA1.click();
	await page.getByTestId(NEXT_TESTIDS.branchDagSwitchBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"中段节点标记",
	);
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).not.toContainText(
		"分支一末端标记",
	);
	await expect(nodeA1).toHaveAttribute("data-head", "true");
	await expect(nodeA1b).not.toHaveAttribute("data-head", "true");

	// 再从分支树切回末端。
	await nodeA1b.click();
	await page.getByTestId(NEXT_TESTIDS.branchDagSwitchBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"分支一末端标记",
	);
	await expect(nodeA1b).toHaveAttribute("data-head", "true");
	await expect(nodeA1).not.toHaveAttribute("data-head", "true");
	await page.getByRole("button", { name: "关闭" }).first().click();
	await expect(page.getByTestId(NEXT_TESTIDS.branchDagDrawer)).toHaveCount(0);
	await expectNoHorizontalOverflow(page);
});
