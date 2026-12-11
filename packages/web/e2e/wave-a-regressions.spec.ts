import { type Page, expect, test } from "@playwright/test";
import { createImportedStory, latestAssistantNodeId, login } from "./helpers";

async function navigateInApp(page: Page, href: string): Promise<void> {
	const link = page.locator(`nav.rail a[href="${href}"]`).first();
	if ((await link.count()) > 0 && (await link.isVisible())) {
		await link.click();
		return;
	}
	await page.evaluate((target) => {
		window.history.pushState({}, "", target);
		window.dispatchEvent(new PopStateEvent("popstate"));
	}, href);
}

test.describe("Wave A3 回归验证", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("1. 100 段流式输出期间 Element.prototype.getClientRects 调用次数为 0", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `流式零回流 ${Date.now()}`);
		const firstId = await latestAssistantNodeId(page, storyId);

		await page.route(`**/api/stories/${storyId}/turns`, async (route) => {
			const chunks: string[] = [];
			chunks.push(
				`event: turn.started\ndata: ${JSON.stringify({
					runId: "run-a3-100",
					streamId: "stream-a3-100",
					mode: "fast",
				})}\n\n`,
			);
			for (let i = 0; i < 100; i += 1) {
				chunks.push(
					`id: ${i + 1}\nevent: text.delta\ndata: ${JSON.stringify({
						delta: `片段-${i} `,
					})}\n\n`,
				);
			}
			const fullRaw = Array.from({ length: 100 }, (_, i) => `片段-${i} `).join(
				"",
			);
			chunks.push(
				`event: turn.completed\ndata: ${JSON.stringify({
					userNode: {
						id: "u-a3-100",
						storyId,
						parentId: firstId,
						role: "user",
						raw: "继续",
						createdAt: new Date().toISOString(),
					},
					node: {
						id: "a-a3-100",
						storyId,
						parentId: "u-a3-100",
						role: "assistant",
						raw: fullRaw,
						createdAt: new Date().toISOString(),
					},
					firstTokenMs: 12,
					trace: { hooks: [] },
				})}\n\n`,
			);
			await route.fulfill({
				status: 200,
				headers: {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache",
				},
				body: chunks.join(""),
			});
		});

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator("#script")).toContainText("门外的雨下了一整夜");

		await page.evaluate(() => {
			const w = window as unknown as {
				__a3ClientRectsCount: number;
				__a3OrigGetClientRects?: typeof Element.prototype.getClientRects;
			};
			w.__a3ClientRectsCount = 0;
			const orig = Element.prototype.getClientRects;
			w.__a3OrigGetClientRects = orig;
			Element.prototype.getClientRects = function patchedGetClientRects() {
				w.__a3ClientRectsCount += 1;
				return orig.call(this);
			};
		});

		await page.locator(".say textarea").fill("请连续输出 100 个片段");
		await page.getByRole("button", { name: "发送" }).click();

		await expect(page.locator("#script")).toContainText("片段-99", {
			timeout: 15_000,
		});
		const count = await page.evaluate(() => {
			const w = window as unknown as {
				__a3ClientRectsCount: number;
				__a3OrigGetClientRects?: typeof Element.prototype.getClientRects;
			};
			if (w.__a3OrigGetClientRects !== undefined) {
				Element.prototype.getClientRects = w.__a3OrigGetClientRects;
			}
			return w.__a3ClientRectsCount;
		});
		expect(count).toBe(0);
	});

	test("2. 末楼多候选状态下键盘 ArrowLeft / ArrowRight 可正常切换候选版本", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `键盘切候选 ${Date.now()}`);
		const firstId = await latestAssistantNodeId(page, storyId);
		const swiped = await page.request.post(`/api/nodes/${firstId}/swipe`, {
			data: { text: "第二个候选版本：雾从门缝里钻了进来。" },
		});
		expect(swiped.ok()).toBeTruthy();

		await page.goto(`/stories/${storyId}/play`);
		const swipeNav = page.locator(".swipe-nav").first();
		await expect(swipeNav).toContainText("2 / 2");
		await expect(page.locator("#script")).toContainText("第二个候选版本");

		// 焦点不在输入框内
		await page.locator(".sheet-head h1").click();
		await page.keyboard.press("ArrowLeft");
		await expect(swipeNav).toContainText("1 / 2");
		await expect(page.locator("#script")).toContainText("门外的雨下了一整夜");

		await page.keyboard.press("ArrowRight");
		await expect(swipeNav).toContainText("2 / 2");
		await expect(page.locator("#script")).toContainText("第二个候选版本");
	});

	test("3. 保活路由从 /play 切到 /memory 后，按 ? 与 Escape 不触发隐藏 Play 弹窗，且长故事楼数显示真实深度", async ({
		page,
	}) => {
		// 分页长故事（130 楼）显示真实深度 130 而非分页长度 60
		await page.goto("/stories/e2e-pagination/play");
		await expect(page.locator("#script article.flr").first()).toBeVisible();
		await expect(page.locator(".head-floor-count")).toHaveText("第 130 楼");

		// 从 /play 保活切到 /memory
		await navigateInApp(page, "/stories/e2e-pagination/memory");
		await expect(page.locator('[data-view="memory"]')).toBeVisible();

		// 按 ? 不得唤醒隐藏 PlayHeader 的 ShortcutsDialog
		await page.keyboard.press("?");
		await expect(page.locator('[data-testid="shortcuts-dialog"]')).toHaveCount(
			0,
		);
		await page.keyboard.press("Escape");
		await expect(page.locator('[data-testid="shortcuts-dialog"]')).toHaveCount(
			0,
		);

		// 在 /memory 页触发 selectionchange 不得唤醒隐藏 PlayFloorList 的划词改写浮层
		await page.evaluate(() => {
			document.dispatchEvent(new Event("selectionchange"));
		});
		await page.waitForTimeout(200);
		await expect(page.locator(".sel-rewrite-pop")).toHaveCount(0);

		// 侧栏主题按钮循环保留 warm-paper / oled 状态
		await page.evaluate(() => {
			localStorage.setItem("dramaticer.theme", "light");
			localStorage.setItem("dramaticer.warmPaper", "1");
			localStorage.removeItem("dramaticer.oled");
			window.dispatchEvent(new Event("dramaticer:theme"));
		});
		await page.goto("/");
		await expect
			.poll(() =>
				page.evaluate(() => document.documentElement.dataset.warmPaper),
			)
			.toBe("1");
		const themeBtn = page.locator("nav.rail .themebtn");
		if ((await themeBtn.count()) > 0 && (await themeBtn.isVisible())) {
			// warm-paper -> auto -> dark -> oled -> light -> warm-paper
			for (let step = 0; step < 3; step += 1) {
				await themeBtn.click();
			}
			await expect
				.poll(() => page.evaluate(() => document.documentElement.dataset.oled))
				.toBe("1");
			for (let step = 0; step < 2; step += 1) {
				await themeBtn.click();
			}
			await expect
				.poll(() =>
					page.evaluate(() => document.documentElement.dataset.warmPaper),
				)
				.toBe("1");
		}
	});

	test("4. sw.js 拦截缺失 /assets/missing-hash.js 返回 200 text/html 时绝不写入 CacheStorage", async ({
		page,
	}) => {
		await page.goto("/");
		await page.evaluate(async () => {
			await navigator.serviceWorker.register("/sw.js");
			await navigator.serviceWorker.ready;
		});
		const hasCtrl = await page.evaluate(
			() => navigator.serviceWorker.controller !== null,
		);
		if (!hasCtrl) {
			await page.reload();
			await page.evaluate(() => navigator.serviceWorker.ready);
		}
		const swResult = await page.evaluate(async () => {
			const keysBefore = await caches.keys();
			for (const k of keysBefore) {
				const c = await caches.open(k);
				for (const req of await c.keys()) {
					if (req.url.includes("missing-hash.js")) {
						await c.delete(req);
					}
				}
			}

			const res = await fetch("/assets/missing-hash.js");
			const status = res.status;
			const contentType = res.headers.get("content-type") ?? "";
			await new Promise((r) => setTimeout(r, 150));

			let cachedMatches = 0;
			for (const k of await caches.keys()) {
				const c = await caches.open(k);
				for (const req of await c.keys()) {
					if (req.url.includes("missing-hash.js")) {
						cachedMatches += 1;
					}
				}
			}
			return {
				hasController: navigator.serviceWorker.controller !== null,
				status,
				contentType,
				cachedMatches,
			};
		});

		expect(swResult.hasController).toBe(true);
		expect(swResult.status).toBe(200);
		expect(swResult.contentType).toContain("text/html");
		expect(swResult.cachedMatches).toBe(0);
	});
});
