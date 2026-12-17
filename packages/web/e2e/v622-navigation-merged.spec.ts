import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
	openNewStoryPreview,
} from "./helpers";

async function openWorkbench(page: Page): Promise<void> {
	const workbench = page.getByTestId(NEXT_TESTIDS.workbench);
	if (!(await workbench.isVisible())) {
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	}
	await expect(workbench).toBeVisible();
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("五页签切换按路由同步，支持前进后退、刷新与收起", async ({
	page,
}, testInfo) => {
	const storyId = await createImportedStory(
		page,
		`导航页签验收 ${testInfo.project.name} ${Date.now()}`,
	);
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await openWorkbench(page);

	const tabs = [
		{ id: "memory", segment: "memory" },
		{ id: "director", segment: "outline" },
		{ id: "timeline", segment: "timeline" },
		{ id: "lore", segment: "lore" },
		{ id: "inspector", segment: "inspector" },
	] as const;
	for (const tab of tabs) {
		const tabButton = page.getByTestId(
			`${NEXT_TESTIDS.workbenchTabPrefix}${tab.id}`,
		);
		await expect(tabButton).toBeVisible();
		await tabButton.click();
		await expect(page).toHaveURL(
			new RegExp(`/stories/${storyId}/${tab.segment}$`),
		);
		await expect(tabButton).toHaveAttribute("aria-selected", "true");
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}${tab.id}`),
		).toBeVisible();
	}

	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/lore$`));
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}lore`),
	).toHaveAttribute("aria-selected", "true");
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`),
	).toBeVisible();

	await page.goForward();
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/inspector$`));
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`),
	).toHaveAttribute("aria-selected", "true");
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}inspector`),
	).toBeVisible();

	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toBeVisible();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`),
	).toHaveAttribute("aria-selected", "true");
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}inspector`),
	).toBeVisible();

	await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/play$`));
	await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toHaveCount(0);
	await expectNoHorizontalOverflow(page);
});

test("书架空标题可提交，手填书名优先于预览书名", async ({ page }, testInfo) => {
	const stories = async (): Promise<
		readonly { readonly id: string; readonly title: string }[]
	> =>
		(await (await page.request.get("/api/stories")).json()) as readonly {
			readonly id: string;
			readonly title: string;
		}[];

	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await expect(
		page.getByTestId(NEXT_TESTIDS.onboardingPreviewCard),
	).toBeVisible();
	await openNewStoryPreview(page);
	const preset = page.getByTestId(
		`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`,
	);
	await preset.click();
	await expect(
		page.getByTestId(NEXT_TESTIDS.onboardingFloorZero),
	).toContainText("第 0 楼 · 雾港电报站");
	const titleInput = page.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle);
	await expect(titleInput).toHaveValue("");
	await expect(
		page.getByTestId(NEXT_TESTIDS.shelfNewStorySubmit),
	).toBeEnabled();
	await page.getByTestId(NEXT_TESTIDS.shelfNewStorySubmit).click();
	await page.waitForURL(/\/stories\/[^/]+\/play$/);
	const emptyTitleStoryId =
		/\/stories\/([^/]+)\/play/.exec(page.url())?.[1] ?? "";
	expect(emptyTitleStoryId.length).toBeGreaterThan(0);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	expect(
		(await stories()).find((story) => story.id === emptyTitleStoryId)?.title,
	).toBe("雾港电报站");

	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await openNewStoryPreview(page);
	await page
		.getByTestId(`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`)
		.click();
	const manualTitle = `手填书名 ${testInfo.project.name}`;
	await page.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle).fill(manualTitle);
	await expect(
		page.getByTestId(NEXT_TESTIDS.onboardingFloorZero),
	).toContainText(`第 0 楼 · ${manualTitle}`);
	await page.getByTestId(NEXT_TESTIDS.onboardingStartBtn).click();
	await page.waitForURL(/\/stories\/[^/]+\/play$/);
	const manualStoryId = /\/stories\/([^/]+)\/play/.exec(page.url())?.[1] ?? "";
	expect(manualStoryId.length).toBeGreaterThan(0);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"雾笛响了第三遍",
	);
	expect(
		(await stories()).find((story) => story.id === manualStoryId)?.title,
	).toBe(manualTitle);
	await expectNoHorizontalOverflow(page);
});

test("命令面板方向键选择后 Enter 执行高亮项，Escape 关闭并把焦点还给触发按钮", async ({
	page,
}, testInfo) => {
	const storyId = await createImportedStory(
		page,
		`命令面板键盘验收 ${testInfo.project.name} ${Date.now()}`,
	);
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	await page.keyboard.press("Control+k");
	const dialog = page.getByTestId(NEXT_TESTIDS.paletteDialog);
	await expect(dialog).toBeVisible();
	const input = page.getByTestId(NEXT_TESTIDS.paletteInput);
	await expect(input).toBeFocused();
	await input.fill("工作台");
	const memoryItem = page.getByTestId(
		`${NEXT_TESTIDS.paletteItemPrefix}wb-memory`,
	);
	const directorItem = page.getByTestId(
		`${NEXT_TESTIDS.paletteItemPrefix}wb-director`,
	);
	await expect(memoryItem).toHaveAttribute("aria-current", "true");
	await page.keyboard.press("ArrowDown");
	await expect(directorItem).toHaveAttribute("aria-current", "true");
	await page.keyboard.press("Enter");
	await expect(dialog).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/outline$`));
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}director`),
	).toBeVisible();

	const trigger = page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn);
	await trigger.focus();
	await expect(trigger).toBeFocused();
	await page.keyboard.press("Control+k");
	await expect(dialog).toBeVisible();
	await expect(input).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(trigger).toBeFocused();
	await expectNoHorizontalOverflow(page);
});

test("离开故事后书架命令面板不提供故事专属命令，快捷键也不触发", async ({
	page,
}, testInfo) => {
	const storyId = await createImportedStory(
		page,
		`书架命令隔离 ${testInfo.project.name} ${Date.now()}`,
	);
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await page.keyboard.press("Control+k");
	const dialog = page.getByTestId(NEXT_TESTIDS.paletteDialog);
	await expect(dialog).toBeVisible();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.paletteItemPrefix}wb-memory`),
	).toHaveCount(1);
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.paletteItemPrefix}mode-deep`),
	).toHaveCount(1);
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.paletteItemPrefix}story-undo`),
	).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);

	await page.getByTestId(NEXT_TESTIDS.navShelf).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await page.keyboard.press("Control+k");
	await expect(dialog).toBeVisible();
	for (const item of [
		"wb-memory",
		"wb-director",
		"wb-timeline",
		"wb-settings",
		"wb-inspector",
		"open-assistant",
		"mode-fast",
		"mode-plan",
		"mode-deep",
		"story-undo",
	]) {
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.paletteItemPrefix}${item}`),
		).toHaveCount(0);
	}
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.paletteItemPrefix}nav-shelf`),
	).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await page.keyboard.press("Alt+2");
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toHaveCount(0);
	await expectNoHorizontalOverflow(page);
});

test("桌面与 390 宽工作台可操作，写作草稿离开重开与刷新后仍在", async ({
	page,
}, testInfo) => {
	const storyId = await createImportedStory(
		page,
		`写作草稿连续 ${testInfo.project.name} ${Date.now()}`,
	);
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const composer = page.getByTestId(NEXT_TESTIDS.composerTextarea);
	const draftText = `跨视口草稿 ${testInfo.project.name} ${Date.now()}`;
	await composer.fill(draftText);
	await expect
		.poll(() =>
			page.evaluate(
				(id) => localStorage.getItem(`dramaticer.draft.${id}`),
				storyId,
			),
		)
		.toContain(draftText);

	await openWorkbench(page);
	const memoryTab = page.getByTestId(
		`${NEXT_TESTIDS.workbenchTabPrefix}memory`,
	);
	await memoryTab.click();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}memory`),
	).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toHaveCount(0);

	await page.getByTestId(NEXT_TESTIDS.navShelf).click();
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	const openStory = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryOpenPrefix}${storyId}`,
	);
	await expect(openStory).toBeVisible();
	await openStory.click();
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/play$`));
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(composer).toHaveValue(draftText);

	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(composer).toHaveValue(draftText);
	await expectNoHorizontalOverflow(page);
});
