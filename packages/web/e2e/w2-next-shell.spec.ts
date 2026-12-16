import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/shell/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

declare global {
	interface Window {
		__dramaticerCls?: number;
		__dramaticerClsSources?: string[];
		__resetDramaticerCls?: () => void;
	}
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
		await expect(
			page.getByTestId(NEXT_TESTIDS.onboardingPreviewCard),
		).toBeVisible();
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

		if (isMobileProject) {
			const topbarButtons = page
				.getByTestId(NEXT_TESTIDS.playTopbar)
				.locator("button:visible");
			expect(await topbarButtons.count()).toBeLessThanOrEqual(4);
			await expectNoHorizontalOverflow(page);

			await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
			const morePopover = page.getByTestId(NEXT_TESTIDS.topbarMorePopover);
			await expect(morePopover).toBeVisible();
			await expect(morePopover).toHaveAttribute("data-overlay-open", "1");
			await expectNoHorizontalOverflow(page);
			await page.keyboard.press("Escape");
			await expect(morePopover).toHaveCount(0);
		}

		// 3. 发送一轮实时对话：断言单轮 HTTP ≤ 3、/tree 请求 = 0、CLS = 0
		// 首屏舞台 HUD 可能晚于楼层首帧挂载；等它完成首次渲染并消费完首屏布局位移，再清零测量窗口。
		await expect(page.getByTestId(NEXT_TESTIDS.stagePanelHud)).toBeVisible();
		await page.waitForTimeout(100);
		await page.evaluate(() => window.__resetDramaticerCls?.());
		trackTurnWindow = true;
		await page
			.getByTestId(NEXT_TESTIDS.composerTextarea)
			.fill("我推开茶馆木门，询问青铜徽记的下落。");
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
		if (isMobileProject) {
			await page.getByTestId(NEXT_TESTIDS.composerWorldBtn).click();
		} else {
			await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		}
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
});
