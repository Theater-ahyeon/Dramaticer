import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	clickTopbarMoreAction,
	expectNoHorizontalOverflow,
	login,
	openNewStoryPreview,
	openStoryCardManagement,
	openTopbarMore,
} from "./helpers";

declare global {
	interface Window {
		__dramaticerCls?: number;
		__dramaticerClsSources?: string[];
		__resetDramaticerCls?: () => void;
	}
}

type Box = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

function expectBoxStable(before: Box | null, after: Box | null): void {
	expect(before).not.toBeNull();
	expect(after).not.toBeNull();
	if (!before || !after) return;
	expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
	expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
	expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1);
	expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(1);
}

test.describe("W3-A 默认新壳端到端闭环与性能门禁", () => {
	test("R4 0-LLM 第 0 楼预览 → 示例故事 Play 单轮 HTTP≤3 /tree=0 CLS=0 → 分支/工作台/资产库 → 零报错零溢出", async ({
		page,
	}, testInfo) => {
		const isMobileProject = testInfo.project.name === "mobile";
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];

		page.on("console", (msg) => {
			if (msg.type() === "error") {
				consoleErrors.push(msg.text());
			}
		});
		page.on("pageerror", (err) => {
			pageErrors.push(err.message);
		});

		await page.addInitScript(() => {
			window.__dramaticerCls = 0;
			window.__dramaticerClsSources = [];
			window.__resetDramaticerCls = () => {
				window.__dramaticerCls = 0;
				window.__dramaticerClsSources = [];
			};
			if (typeof PerformanceObserver !== "undefined") {
				try {
					const obs = new PerformanceObserver((list) => {
						for (const entry of list.getEntries()) {
							const ls = entry as PerformanceEntry & {
								readonly value?: number;
								readonly hadRecentInput?: boolean;
								readonly sources?: readonly {
									readonly node?: Element | null;
								}[];
							};
							if (!ls.hadRecentInput && typeof ls.value === "number") {
								window.__dramaticerCls =
									(window.__dramaticerCls ?? 0) + ls.value;
								const names = (ls.sources ?? []).map((s) =>
									s.node instanceof Element
										? (s.node.getAttribute("data-testid") ??
											s.node.className ??
											s.node.tagName)
										: (s.node?.nodeName ?? "unknown"),
								);
								window.__dramaticerClsSources?.push(
									`${ls.value.toFixed(6)}:[${names.join(",")}]`,
								);
							}
						}
					});
					obs.observe({ type: "layout-shift", buffered: true });
				} catch {
					// 忽略不支持 layout-shift 的环境
				}
			}
		});

		await login(page);

		const prePlayTurnRequests: string[] = [];
		let treeRequestsBeforeInspect = 0;
		let trackTurnWindow = false;
		const singleTurnApiRequests: string[] = [];

		page.on("request", (req) => {
			const url = req.url();
			if (!url.includes("/api/")) return;
			const pathname = new URL(url).pathname;
			if (pathname.endsWith("/turns")) {
				prePlayTurnRequests.push(pathname);
			}
			if (pathname.endsWith("/tree")) {
				treeRequestsBeforeInspect += 1;
			}
			if (trackTurnWindow && !pathname.endsWith("/events")) {
				singleTurnApiRequests.push(`${req.method()} ${pathname}`);
			}
		});

		// 1. 直接进入默认 `/` 书架（无需 ?ui=next），验证 R4 0-LLM 第 0 楼本地预览
		await page.goto("/");
		await expect(page.getByTestId(NEXT_TESTIDS.shellRoot)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.navBar)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		const initialPreviewCard = page.getByTestId(
			NEXT_TESTIDS.onboardingPreviewCard,
		);
		await expect(initialPreviewCard).toBeVisible();
		await expect(initialPreviewCard).not.toHaveAttribute("open", "");
		await openNewStoryPreview(page);
		await expect(
			page.getByTestId(NEXT_TESTIDS.onboardingFloorZero),
		).toContainText("第 0 楼");

		await page
			.getByTestId(`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`)
			.click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.onboardingFloorZero),
		).toContainText("雾港电报站");
		expect(prePlayTurnRequests).toHaveLength(0);
		await expectNoHorizontalOverflow(page);

		// 2. 一键体验示例故事 → 进入 Play 舞台
		await page.getByTestId(NEXT_TESTIDS.shelfDemoBtn).click();
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();
		const floorsLocator = page.locator(
			`[data-testid^="${NEXT_TESTIDS.floorItemPrefix}"]`,
		);
		await expect(floorsLocator.first()).toBeVisible();
		const initialFloorCount = await floorsLocator.count();
		expect(initialFloorCount).toBeGreaterThan(0);
		expect(treeRequestsBeforeInspect).toBe(0);

		const moreButton = page.getByTestId(NEXT_TESTIDS.topbarMoreBtn);
		await expect(moreButton).toBeVisible();
		await expect(moreButton).toHaveText("更多 ▾");
		if (isMobileProject) {
			const topbarButtons = page
				.getByTestId(NEXT_TESTIDS.playTopbar)
				.locator("button:visible");
			expect(await topbarButtons.count()).toBeLessThanOrEqual(4);
			await expectNoHorizontalOverflow(page);
		} else {
			const capsule = page.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn);
			await expect(capsule).toContainText("模型与预设");
			await expect(capsule).toHaveAttribute("title", /温度 .*人设/);
			await expect(
				page.getByTestId(NEXT_TESTIDS.topbarAssistantBtn),
			).toBeVisible();
		}

		const topbar = page.getByTestId(NEXT_TESTIDS.playTopbar);
		const firstFloor = floorsLocator.first();
		const topbarBeforeMore = await topbar.boundingBox();
		const firstFloorBeforeMore = await firstFloor.boundingBox();
		const morePopover = await openTopbarMore(page);
		await expect(morePopover).toHaveAttribute("data-overlay-open", "1");
		await expect(
			morePopover.getByTestId(NEXT_TESTIDS.stageToggleBook),
		).toHaveText("书卷");
		await expect(
			morePopover.getByTestId(NEXT_TESTIDS.stageToggleTheater),
		).toHaveText("剧场排版");
		await expect(
			morePopover.getByTestId(NEXT_TESTIDS.stageToggleZen),
		).toHaveText("专注阅读");
		await expect(
			morePopover.getByTestId(NEXT_TESTIDS.typographyBtn),
		).toBeVisible();
		if (isMobileProject) {
			await expect(
				morePopover.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn),
			).toContainText("模型与预设");
			await expect(
				morePopover.getByTestId(NEXT_TESTIDS.topbarAssistantBtn),
			).toBeVisible();
		} else {
			await expect(
				morePopover.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn),
			).toHaveCount(0);
			await expect(
				morePopover.getByTestId(NEXT_TESTIDS.topbarAssistantBtn),
			).toHaveCount(0);
		}
		expectBoxStable(topbarBeforeMore, await topbar.boundingBox());
		expectBoxStable(firstFloorBeforeMore, await firstFloor.boundingBox());
		await expectNoHorizontalOverflow(page);

		await morePopover.getByTestId(NEXT_TESTIDS.typographyBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.topbarMorePopover)).toHaveCount(
			0,
		);
		await expect(
			page.getByTestId(NEXT_TESTIDS.typographyPopover),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId(NEXT_TESTIDS.typographyPopover)).toHaveCount(
			0,
		);
		await openTopbarMore(page);
		await page.keyboard.press("Escape");
		await expect(page.getByTestId(NEXT_TESTIDS.topbarMorePopover)).toHaveCount(
			0,
		);

		// 3. 发送一轮实时对话：断言单轮 HTTP ≤ 3、/tree 请求 = 0、CLS = 0
		// 首屏舞台 HUD 可能晚于楼层首帧挂载；等它完成首次渲染并消费完首屏布局位移，再清零测量窗口。
		await expect(page.getByTestId(NEXT_TESTIDS.stagePanelHud)).toBeVisible();
		await page.waitForTimeout(100);
		await page.evaluate(() => window.__resetDramaticerCls?.());
		trackTurnWindow = true;
		const composer = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		if (isMobileProject) {
			await expect(composer).not.toHaveAttribute("title", /Enter/);
		} else {
			await expect(composer).toHaveAttribute(
				"title",
				"Enter 发送，Shift+Enter 换行",
			);
		}
		await expect(composer).toHaveAttribute("placeholder", /行动或对白…/);
		await expect(composer).not.toHaveAttribute("placeholder", /Enter|发送/);
		await composer.fill("我推开茶馆木门，询问青铜徽记的下落。");
		await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();

		await expect(floorsLocator).toHaveCount(initialFloorCount + 2, {
			timeout: 30_000,
		});
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{
				timeout: 30_000,
			},
		);
		trackTurnWindow = false;

		expect(singleTurnApiRequests.length).toBeLessThanOrEqual(3);
		expect(treeRequestsBeforeInspect).toBe(0);

		const clsInfo = await page.evaluate(() => ({
			cls: window.__dramaticerCls ?? 0,
			sources: window.__dramaticerClsSources ?? [],
		}));
		expect(
			clsInfo.cls,
			`layout-shift sources: ${clsInfo.sources.join("; ")}`,
		).toBe(0);
		await expectNoHorizontalOverflow(page);

		// 4. 分支下拉（此时才懒加载 /tree）与 Esc 优先关闭顶层浮层
		await page.getByTestId(NEXT_TESTIDS.branchDropdownBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.branchDropdownMenu),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId(NEXT_TESTIDS.branchDropdownMenu)).toHaveCount(
			0,
		);

		// 5. 统一工作台（桌面右栏 / 手机底屉）5 签巡检
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		const workbench = page.getByTestId(NEXT_TESTIDS.workbench);
		await expect(workbench).toBeVisible();
		await expect(workbench).toHaveAttribute(
			"data-layout",
			isMobileProject ? "drawer" : "panel",
		);
		for (const tabId of [
			"memory",
			"director",
			"timeline",
			"lore",
			"inspector",
		] as const) {
			await page
				.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}${tabId}`)
				.click();
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}${tabId}`),
			).toBeVisible();
		}
		await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
		await expect(workbench).toHaveCount(0);

		// 6. 资产库工作室（直接复用 W1-A features/studios）
		await page.getByTestId(NEXT_TESTIDS.navAssets).click();
		await expect(page.getByTestId("assets-studio-page")).toBeVisible();
		await expectNoHorizontalOverflow(page);

		// 7. 设置页 3 组结构
		await page.getByTestId(NEXT_TESTIDS.navSettings).click();
		await expect(page.getByTestId(NEXT_TESTIDS.settingsView)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.settingsGroupModels),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.settingsGroupAssets),
		).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.settingsGroupApp)).toBeVisible();
		await expectNoHorizontalOverflow(page);

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
	});

	test("顶栏更多与书架新建故事 details 默认收起，展开不挤占顶栏与书架", async ({
		page,
	}, testInfo) => {
		const isMobileProject = testInfo.project.name === "mobile";
		await login(page);
		await page.goto("/");
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();

		const initialDetails = page.getByTestId(NEXT_TESTIDS.onboardingPreviewCard);
		await expect(initialDetails).toBeVisible();
		await expect(initialDetails).not.toHaveAttribute("open", "");
		await openNewStoryPreview(page);
		await expect(
			page.getByTestId(NEXT_TESTIDS.onboardingFloorZero),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.shelfWorldsmithLink),
		).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfDropzone)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfDemoBtn)).toBeVisible();

		await page.getByTestId(NEXT_TESTIDS.shelfDemoBtn).click();
		await page.waitForURL(/\/stories\/([^/]+)\/play/);
		const storyId = /\/stories\/([^/]+)\/play/.exec(page.url())?.[1] ?? "";
		expect(storyId).not.toBe("");
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		const topbar = page.getByTestId(NEXT_TESTIDS.playTopbar);
		const firstFloor = page
			.locator(`[data-testid^="${NEXT_TESTIDS.floorItemPrefix}"]`)
			.first();
		await expect(firstFloor).toBeVisible();
		const topbarBefore = await topbar.boundingBox();
		const floorBefore = await firstFloor.boundingBox();
		const more = await openTopbarMore(page);
		await expect(more.getByTestId(NEXT_TESTIDS.stageToggleBook)).toBeVisible();
		await expect(
			more.getByTestId(NEXT_TESTIDS.stageToggleTheater),
		).toBeVisible();
		await expect(more.getByTestId(NEXT_TESTIDS.stageToggleZen)).toHaveText(
			"专注阅读",
		);
		await expect(more.getByTestId(NEXT_TESTIDS.typographyBtn)).toBeVisible();
		if (isMobileProject) {
			await expect(
				more.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn),
			).toContainText("模型与预设");
			await expect(
				more.getByTestId(NEXT_TESTIDS.topbarAssistantBtn),
			).toBeVisible();
		} else {
			await expect(
				page.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn),
			).toBeVisible();
			await expect(
				page.getByTestId(NEXT_TESTIDS.topbarAssistantBtn),
			).toBeVisible();
			await expect(more.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn)).toHaveCount(
				0,
			);
		}
		expectBoxStable(topbarBefore, await topbar.boundingBox());
		expectBoxStable(floorBefore, await firstFloor.boundingBox());
		await clickTopbarMoreAction(page, NEXT_TESTIDS.stageToggleBook);
		await expect(page.getByTestId(NEXT_TESTIDS.topbarMorePopover)).toHaveCount(
			0,
		);

		await page.getByTestId(NEXT_TESTIDS.navShelf).click();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		const populatedDetails = page.getByTestId(
			NEXT_TESTIDS.onboardingPreviewCard,
		);
		await expect(populatedDetails).not.toHaveAttribute("open", "");

		const shelfList = page.locator('[aria-label="故事书架列表"]');
		const firstCard = page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCardPrefix}${storyId}`,
		);
		await expect(firstCard).toBeVisible();
		const shelfBefore = await shelfList.boundingBox();
		const cardBefore = await firstCard.boundingBox();
		await openNewStoryPreview(page);
		await expect(
			page.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.onboardingFloorZero),
		).toBeVisible();
		expectBoxStable(shelfBefore, await shelfList.boundingBox());
		expectBoxStable(cardBefore, await firstCard.boundingBox());

		await expect(
			page.getByTestId(NEXT_TESTIDS.shelfWorldsmithLink),
		).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfDropzone)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfDemoBtn)).toBeVisible();
		await populatedDetails.locator(":scope > summary").click();
		await expect(populatedDetails).not.toHaveAttribute("open", "");

		const renameButtonId = `${NEXT_TESTIDS.shelfStoryRenameBtnPrefix}${storyId}`;
		const manageDetails = firstCard.locator("details", {
			has: page.getByTestId(renameButtonId),
		});
		await expect(manageDetails).toHaveCount(1);
		await expect(manageDetails).not.toHaveAttribute("open", "");
		await expect(manageDetails.locator(":scope > summary")).toHaveText("管理");
		await expect(
			firstCard.getByTestId(`${NEXT_TESTIDS.shelfStoryOpenPrefix}${storyId}`),
		).toBeVisible();
		await expect(
			firstCard.getByTestId(`${NEXT_TESTIDS.shelfStoryPinBtnPrefix}${storyId}`),
		).toBeVisible();
		await expect(
			firstCard.getByTestId(
				`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${storyId}`,
			),
		).toBeVisible();
		await openStoryCardManagement(page, storyId);
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryRenameBtnPrefix}${storyId}`),
		).toBeVisible();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}${storyId}`),
		).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});
});
