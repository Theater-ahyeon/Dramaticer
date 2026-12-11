import { type Locator, type Page, expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

async function createDemoStory(page: Page): Promise<string> {
	const res = await page.request.post("/api/stories/demo", { data: {} });
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as {
		readonly story: { readonly id: string };
	};
	return body.story.id;
}

async function cleanupStory(page: Page, storyId: string | null): Promise<void> {
	if (storyId === null || storyId.length === 0) return;
	await page.request.delete(`/api/stories/${storyId}`).catch(() => {});
}

async function selectProseSubstring(
	floor: Locator,
	snippet: string,
): Promise<void> {
	await floor.evaluate((floorEl, targetText) => {
		const proseEl = floorEl.querySelector(".prose");
		if (!(proseEl instanceof HTMLElement)) {
			throw new Error("missing .prose container");
		}
		const walker = document.createTreeWalker(proseEl, NodeFilter.SHOW_TEXT);
		let foundNode: Text | null = null;
		let startOffset = -1;
		while (true) {
			const next = walker.nextNode();
			if (next === null) break;
			if (!(next instanceof Text)) continue;
			const parentEl = next.parentElement;
			if (parentEl?.closest('[data-non-prose="true"]') !== null) continue;
			const idx = (next.textContent ?? "").indexOf(targetText);
			if (idx >= 0) {
				foundNode = next;
				startOffset = idx;
				break;
			}
		}
		if (foundNode === null || startOffset < 0) {
			throw new Error(`snippet not found in prose: ${targetText}`);
		}
		foundNode.parentElement?.scrollIntoView({ block: "center" });
		const range = document.createRange();
		range.setStart(foundNode, startOffset);
		range.setEnd(foundNode, startOffset + targetText.length);
		const sel = window.getSelection();
		sel?.removeAllRanges();
		sel?.addRange(range);
		proseEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
	}, snippet);
}

test.describe("Wave B 直接操纵、导览与顶栏回归", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("1. 示例故事温和导览 DemoTourBanner 与正文实体就地速览卡 EntityQuickCard 编辑锁定持久化", async ({
		page,
	}) => {
		let demoStoryId: string | null = null;

		// 模拟未配置写作模型，验证示例故事展示温和交互导览而非红色错误告警
		await page.route("**/api/channels", async (route) => {
			if (route.request().method() !== "GET") {
				await route.continue();
				return;
			}
			const res = await route.fetch();
			const body = (await res.json()) as {
				readonly roles: Record<string, string | null>;
				readonly configuredRoles?: Record<string, string | null>;
			};
			await route.fulfill({
				response: res,
				json: {
					...body,
					roles: { ...body.roles, writer: null },
					configuredRoles: { ...(body.configuredRoles ?? {}), writer: null },
				},
			});
		});

		try {
			await page.goto("/");
			await expect(page.locator('[data-view="library"]')).toBeVisible();
			const demoBtn = page
				.getByRole("button", { name: "体验示例故事" })
				.first();
			await expect(demoBtn).toBeVisible();
			await demoBtn.click();

			await page.waitForURL(/\/stories\/[^/]+\/play$/);
			const match = /\/stories\/([^/]+)\/play$/.exec(page.url());
			expect(match).not.toBeNull();
			demoStoryId = decodeURIComponent(match?.[1] ?? "");

			const tour = page.getByTestId("demo-tour-banner");
			await expect(tour).toBeVisible();
			await expect(tour).toContainText("60 秒零成本上手");
			await expect(tour).toContainText("已完成 0 / 3 步");
			expect(await tour.getAttribute("role")).not.toBe("alert");
			await expect(
				page.locator('.play-setup-banner[role="alert"]'),
			).toHaveCount(0);

			// 收起后展示温和迷你条，并可重新展开
			await tour.getByRole("button", { name: "收起导览" }).click();
			const mini = page.getByTestId("demo-tour-mini");
			await expect(mini).toBeVisible();
			await mini.getByRole("button", { name: "展开交互导览" }).click();
			await expect(tour).toBeVisible();

			// 点击正文内带虚线的实体链接打开 EntityQuickCard
			const entityLink = page
				.locator("#script button.prose-entity-link", { hasText: "周明灯" })
				.first();
			await expect(entityLink).toBeVisible();
			await entityLink.click();

			const card = page.getByRole("dialog", { name: "周明灯 就地速览卡" });
			await expect(card).toBeVisible();
			await expect(card).toContainText("此刻状态（点击即改并锁定）");
			await expect(card).toContainText("TA 知道的 vs 误以为的");
			await expect(card).toContainText("走廊配电箱旁");

			// 就地修改位置并锁定
			await card
				.getByRole("button", { name: "走廊配电箱旁", exact: true })
				.click();
			const input = card.getByLabel("修改周明灯的位置");
			await expect(input).toBeVisible();
			await input.fill("二楼配电廊");

			const saveStatePromise = page.waitForResponse(
				(res) =>
					res.url().includes(`/api/stories/${demoStoryId}/memory/state`) &&
					res.request().method() === "POST",
			);
			await card.getByRole("button", { name: "锁定", exact: true }).click();
			const saveRes = await saveStatePromise;
			expect(saveRes.ok()).toBeTruthy();

			await expect(card).toContainText("二楼配电廊");
			await expect(card).toContainText("已锁");

			await card.getByRole("button", { name: "关闭实体浮卡" }).click();
			await expect(card).toHaveCount(0);

			// 刷新页面后再次打开实体浮卡，验证状态值与锁定标记持久保留
			await page.reload();
			const entityLinkAfterReload = page
				.locator("#script button.prose-entity-link", { hasText: "周明灯" })
				.first();
			await expect(entityLinkAfterReload).toBeVisible();
			await entityLinkAfterReload.click();

			const cardAfterReload = page.getByRole("dialog", {
				name: "周明灯 就地速览卡",
			});
			await expect(cardAfterReload).toBeVisible();
			await expect(cardAfterReload).toContainText("二楼配电廊");
			await expect(cardAfterReload).toContainText("已锁");
			await expectNoHorizontalOverflow(page);
		} finally {
			await cleanupStory(page, demoStoryId);
		}
	});

	test("2. 划词浮条包含「纠正事实并锁定」与「标记信息差穿帮」并支持一步锁定持久化", async ({
		page,
	}) => {
		const demoStoryId = await createDemoStory(page);
		try {
			await page.goto(`/stories/${demoStoryId}/play`);
			await expect(page.locator("#script")).toContainText("周明灯");

			// 选取第 4 楼纯正文片段唤起划词浮条
			const floor4 = page.locator('#script [id^="floor-"]').nth(3);
			await expect(floor4).toBeVisible();
			await selectProseSubstring(floor4, "黄铜锁芯干干净净");

			const pop = page.locator(".sel-rewrite-pop");
			await expect(pop).toBeVisible();
			const factBtn = pop.getByRole("button", { name: "纠正事实并锁定" });
			const leakBtn = pop.getByRole("button", { name: "标记信息差穿帮" });
			await expect(factBtn).toBeVisible();
			await expect(leakBtn).toBeVisible();

			// 1 步纠正事实并锁定到台账（不调用模型）
			await factBtn.click();
			await expect(pop.locator(".sel-fact-form")).toBeVisible();
			await pop.getByLabel("涉及实体").fill("周明灯");
			await pop.getByLabel("事实属性").selectOption("location");
			await pop.getByLabel("正确事实值").fill("天台钟楼");
			const rewriteCheckbox = pop.getByLabel("同时按纠正后的事实改写选中句");
			if (await rewriteCheckbox.isChecked()) {
				await rewriteCheckbox.uncheck();
			}

			const factSavePromise = page.waitForResponse(
				(res) =>
					res.url().includes(`/api/stories/${demoStoryId}/memory/state`) &&
					res.request().method() === "POST",
			);
			await pop.getByRole("button", { name: "保存并锁定" }).click();
			const factSaveRes = await factSavePromise;
			expect(factSaveRes.ok()).toBeTruthy();
			await expect(pop).toHaveCount(0);

			// 验证台账状态已写入并锁定，且刷新后保留
			await page.reload();
			const memRes = await page.request.get(
				`/api/stories/${demoStoryId}/memory`,
			);
			expect(memRes.ok()).toBeTruthy();
			const memBody = (await memRes.json()) as {
				readonly state: readonly {
					readonly path: readonly string[];
					readonly value: unknown;
					readonly locked?: boolean;
				}[];
			};
			const lockedLoc = memBody.state.find(
				(s) =>
					s.path.join(".") === "character.周明灯.location" &&
					s.value === "天台钟楼",
			);
			expect(lockedLoc).toBeDefined();
			expect(lockedLoc?.locked).toBe(true);

			// 再次划选第 6 楼并点击「标记信息差穿帮」
			const floor6 = page.locator('#script [id^="floor-"]').nth(5);
			await selectProseSubstring(floor6, "窗外恰有一记闷雷滚过海面");
			await expect(pop).toBeVisible();

			const secretPromise = page.waitForResponse(
				(res) =>
					res.url().includes(`/api/stories/${demoStoryId}/memory/edit`) &&
					res.request().method() === "POST",
			);
			const prefPromise = page.waitForResponse(
				(res) =>
					res.url().includes(`/api/stories/${demoStoryId}/memory/prefs`) &&
					res.request().method() === "POST",
			);
			await pop.getByRole("button", { name: "标记信息差穿帮" }).click();
			const [secretRes, prefRes] = await Promise.all([
				secretPromise,
				prefPromise,
			]);
			expect(secretRes.ok()).toBeTruthy();
			expect(prefRes.ok()).toBeTruthy();
			await expect(pop).toHaveCount(0);

			const memAfterLeak = (await (
				await page.request.get(`/api/stories/${demoStoryId}/memory`)
			).json()) as {
				readonly prefs: readonly { readonly text: string }[];
			};
			expect(
				memAfterLeak.prefs.some((p) => p.text.includes("严守信息差")),
			).toBe(true);
			await expectNoHorizontalOverflow(page);
		} finally {
			await cleanupStory(page, demoStoryId);
		}
	});

	test("3. PlayHeader 移动端 390×844 四锚点 >=44px 触控靶与「收起右栏 / 边栏」和「沉浸阅读」独立分离", async ({
		page,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		const demoStoryId = await createDemoStory(page);
		try {
			await page.goto(`/stories/${demoStoryId}/play`);
			await expect(page.locator(".sheet-head")).toBeVisible();
			await expectNoHorizontalOverflow(page);

			if (isMobile) {
				// 390×844 顶栏只保留 4 个干净主锚点，且触控热区全部 >= 44px
				const headAnchors = await page.evaluate(() => {
					const head = document.querySelector(".sheet-head");
					if (head === null) return [];
					const items = [...head.querySelectorAll("a, button")];
					return items
						.filter((el) => {
							const style = window.getComputedStyle(el);
							if (style.display === "none" || style.visibility === "hidden") {
								return false;
							}
							const rect = el.getBoundingClientRect();
							return rect.width > 0 && rect.height > 0;
						})
						.map((el) => {
							const rect = el.getBoundingClientRect();
							return {
								testId: el.getAttribute("data-testid"),
								className: el.className,
								width: rect.width,
								height: rect.height,
							};
						});
				});

				expect(headAnchors).toHaveLength(4);
				for (const item of headAnchors) {
					expect(item.width).toBeGreaterThanOrEqual(44);
					expect(item.height).toBeGreaterThanOrEqual(44);
				}

				// 边栏展开/收起独立于沉浸阅读（不触发 data-zen="1"）
				await page.locator("button.dockbtn").click();
				await expect(page.locator(".dockwrap.open")).toBeVisible();
				expect(
					await page.evaluate(() => document.documentElement.dataset.zen),
				).toBeUndefined();

				await page.locator("button.dockclose").click();
				await expect(page.locator(".dockwrap.open")).toHaveCount(0);
				expect(
					await page.evaluate(() => document.documentElement.dataset.zen),
				).toBeUndefined();
			} else {
				// 桌面端「收起右栏」独立于「沉浸阅读」
				const dockToggle = page.locator("button.head-dock-toggle");
				await expect(dockToggle).toBeVisible();
				await dockToggle.click();
				await expect(page.locator(".play.dock-collapsed")).toBeVisible();
				await expect(dockToggle).toHaveText("展开右栏");
				expect(
					await page.evaluate(() => document.documentElement.dataset.zen),
				).toBeUndefined();
				await dockToggle.click();
				await expect(page.locator(".play.dock-collapsed")).toHaveCount(0);
			}

			// 故事菜单里的「沉浸阅读」独立控制 html[data-zen="1"] 与退出按钮
			await page.getByRole("button", { name: "故事菜单" }).click();
			await page.getByTestId("play-menu-zen").click();
			await expect
				.poll(() =>
					page.evaluate(() => document.documentElement.dataset.zen ?? null),
				)
				.toBe("1");
			const zenExit = page.getByTestId("zen-exit-btn");
			await expect(zenExit).toBeVisible();
			await zenExit.click();
			await expect
				.poll(() =>
					page.evaluate(() => document.documentElement.dataset.zen ?? null),
				)
				.toBeNull();
			await expectNoHorizontalOverflow(page);
		} finally {
			await cleanupStory(page, demoStoryId);
		}
	});
});
