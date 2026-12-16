import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	expectNoHorizontalOverflow,
	login,
	pathNodeCount,
	readPreferenceCounts,
	totalNodeCount,
} from "./helpers";

// 旧 v4 的 `.rail`/`.subtabs`/`#dock`/`#script` 在现壳里不存在；本版按现壳真实表面断言：
// 命令面板 `paletteDialog`、工作台各签、楼层重写与台账编辑、正文版式与移动端底栏。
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

async function createStoryWithCard(page: Page): Promise<string> {
	const storyId = `e2e-polish-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id: storyId, title: `全流程 ${storyId}` },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${storyId}/import`, {
		data: { card: { format: "json", data: JSON.stringify(CARD) } },
	});
	expect(imported.ok()).toBeTruthy();
	return storyId;
}

async function paletteRun(page: Page, text: string): Promise<void> {
	await page.keyboard.press("Control+k");
	const dialog = page.getByTestId(NEXT_TESTIDS.paletteDialog);
	await expect(dialog).toBeVisible();
	const input = page.getByTestId(NEXT_TESTIDS.paletteInput);
	await expect(input).toBeFocused();
	await input.fill(text);
	await expect(
		page.locator(`[data-testid^="${NEXT_TESTIDS.paletteItemPrefix}"]`).first(),
	).toContainText(text);
	await page.keyboard.press("Enter");
	await expect(dialog).toHaveCount(0);
}

test.describe("命令面板与手机全流程", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("Ctrl K 跳转与执行动作，导入、推进、重写与改记忆", async ({ page }) => {
		const storyId = await createStoryWithCard(page);
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// 导入卡片的设定副本在台账层读回。
		const lore = (await (
			await page.request.get(`/api/stories/${storyId}/lore-copy`)
		).json()) as { entries: readonly { content: string }[] };
		expect(
			lore.entries.some((entry) => entry.content.includes("门厅的灯总是亮着")),
		).toBe(true);

		// 命令面板：先跳到工作台记忆签、再跳设定与写作签。
		await paletteRun(page, "工作台：记忆");
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}memory`),
		).toBeVisible();
		await paletteRun(page, "工作台：设定与写作");
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`),
		).toBeVisible();

		// 命令面板切回书架再返回故事。
		await paletteRun(page, "前往书架");
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// 窄屏底栏贴底且不含横向溢出。
		const viewport = page.viewportSize();
		if (viewport !== null && viewport.width <= 760) {
			const nav = page.getByTestId(NEXT_TESTIDS.navBar);
			await expect(nav).toBeVisible();
			const box = await nav.boundingBox();
			expect(box).not.toBeNull();
			expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(
				viewport.height - 80,
			);
		}

		// 推进：继续生成 ▾ → 单段。
		const beforePush = await pathNodeCount(page, storyId);
		await page.getByTestId(NEXT_TESTIDS.composerContinueBtn).click();
		await page.getByRole("button", { name: "单段", exact: true }).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(beforePush);
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{
				timeout: 60_000,
			},
		);

		// 重写：选中原因后才发出请求，旧楼层留在树里。
		const beforeReroll = await totalNodeCount(page, storyId);
		await page.getByTestId(NEXT_TESTIDS.floorRerollBtn).click();
		const option = page.getByTestId(
			`${NEXT_TESTIDS.floorRerollOptionPrefix}too-short`,
		);
		await expect(option).toBeVisible();
		await option.click();
		await expect
			.poll(() => readPreferenceCounts(storyId).get("swipe") ?? 0, {
				timeout: 60_000,
			})
			.toBe(1);
		await expect
			.poll(() => totalNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(beforeReroll);

		// 改记忆：台账里就地改一条，保存后显示已锁定。
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`).click();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toBeVisible();
		const firstRow = page
			.locator(`[data-testid^="${NEXT_TESTIDS.ledgerRowPrefix}"]`)
			.first();
		await expect(firstRow).toBeVisible();
		await firstRow
			.locator(`button[data-testid^="${NEXT_TESTIDS.ledgerEditBtnPrefix}"]`)
			.click();
		const input = page
			.locator(`input[data-testid^="${NEXT_TESTIDS.ledgerEditInputPrefix}"]`)
			.first();
		await input.fill("戒备");
		await input.press("Enter");
		await expect(firstRow).toContainText("戒备");
		await expect(firstRow).toContainText("已锁定");
		await expectNoHorizontalOverflow(page);
	});

	test("正文版式、移动端底栏、导演签新增剧情线与检视器", async ({
		page,
	}, info) => {
		test.setTimeout(120_000);
		const storyId = await createStoryWithCard(page);
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		const before = await pathNodeCount(page, storyId);
		await page.getByTestId(NEXT_TESTIDS.composerContinueBtn).click();
		await page.getByRole("button", { name: "单段", exact: true }).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(before);
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{
				timeout: 60_000,
			},
		);

		const isMobile = info.project.name === "mobile";
		if (!isMobile) {
			// 正文版心最大 700px、在内容区居中，首段没有 text-indent 偏移。
			const prose = page.locator("main.next-prose-stage").first();
			const main = page.locator(".next-main").first();
			const proseBox = await prose.boundingBox();
			const mainBox = await main.boundingBox();
			expect(proseBox).not.toBeNull();
			expect(mainBox).not.toBeNull();
			expect(proseBox?.width ?? 0).toBeLessThanOrEqual(701);
			const leftMargin = (proseBox?.x ?? 0) - (mainBox?.x ?? 0);
			const rightMargin =
				(mainBox?.x ?? 0) +
				(mainBox?.width ?? 0) -
				((proseBox?.x ?? 0) + (proseBox?.width ?? 0));
			expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(4);
			const indent = await page
				.locator(".next-floor-body p")
				.first()
				.evaluate((el) => getComputedStyle(el).textIndent);
			expect(indent).toBe("0px");
		} else {
			const nav = page.getByTestId(NEXT_TESTIDS.navBar);
			await expect(nav).toBeVisible();
			const navFont = await nav
				.locator("a")
				.first()
				.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
			expect(navFont).toBeGreaterThanOrEqual(11.5);
			await expectNoHorizontalOverflow(page);
		}

		// 导演签：新增一条想发生的剧情线并落定。
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page
			.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}director`),
		).toBeVisible();
		await page
			.getByTestId(NEXT_TESTIDS.wbDirectorAddWantInput)
			.fill("让沈青交出青铜徽记");
		await page.getByTestId(NEXT_TESTIDS.wbDirectorAddWantBtn).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}director`),
		).toContainText("让沈青交出青铜徽记");

		// 检视器签：能打开 CompiledTurnIR 与缓存分段。
		await page
			.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`)
			.click();
		await expect(page.getByTestId(NEXT_TESTIDS.promptInspector)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.promptInspector)).toContainText(
			"缓存",
		);
		await expectNoHorizontalOverflow(page);
	});
});
