import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, latestAssistantNodeId, login } from "./helpers";

const FLOOR_LIST = `[data-testid="${NEXT_TESTIDS.floorList}"]`;
const COMPOSER_INPUT = `[data-testid="${NEXT_TESTIDS.composerTextarea}"]`;
const COMPOSER_SEND = `[data-testid="${NEXT_TESTIDS.composerSendBtn}"]`;

async function navigateInApp(page: Page, href: string): Promise<void> {
	const link = page
		.locator(`[data-testid="${NEXT_TESTIDS.navBar}"] a[href="${href}"]`)
		.first();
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

		// 让 POST /turns 一次性吐出 100 个片段，覆盖高频增量渲染路径。
		await page.route(
			(url) => url.pathname === `/api/stories/${storyId}/turns`,
			async (route) => {
				const encoder = new TextEncoder();
				const chunks: string[] = [];
				chunks.push(
					`id: 1\nevent: turn.started\ndata: ${JSON.stringify({
						storyId,
						runId: "run-a3",
						streamId: "st-a3",
						mode: "fast",
					})}\n\n`,
				);
				let seq = 2;
				for (let i = 0; i < 100; i += 1) {
					chunks.push(
						`id: ${seq}\nevent: text.delta\ndata: ${JSON.stringify({
							delta: `片段-${i}；`,
						})}\n\n`,
					);
					seq += 1;
				}
				const fullRaw = Array.from(
					{ length: 100 },
					(_, i) => `片段-${i}；`,
				).join("");
				chunks.push(
					`id: ${seq}\nevent: turn.completed\ndata: ${JSON.stringify({
						storyId,
						userNode: {
							id: "u-a3",
							storyId,
							parentId: firstId,
							role: "user",
							raw: "请连续输出 100 个片段",
							createdAt: new Date().toISOString(),
						},
						node: {
							id: "a-a3",
							storyId,
							parentId: "u-a3",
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
				// 编码器仅为保持与真实流相同的字符串拼装路径。
				void encoder;
			},
		);

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator(FLOOR_LIST)).toContainText("门外的雨下了一整夜");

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

		await page.locator(COMPOSER_INPUT).fill("请连续输出 100 个片段");
		await page.locator(COMPOSER_SEND).click();

		await expect(page.locator(FLOOR_LIST)).toContainText("片段-99", {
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

	test("2. 末楼多候选状态下可用徽标左右按钮切换候选版本", async ({ page }) => {
		const storyId = await createImportedStory(page, `键盘切候选 ${Date.now()}`);
		const firstId = await latestAssistantNodeId(page, storyId);
		const swiped = await page.request.post(`/api/nodes/${firstId}/swipe`, {
			data: { text: "第二个候选版本：雾从门缝里钻了进来。" },
		});
		expect(swiped.ok()).toBeTruthy();

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator(FLOOR_LIST)).toContainText("第二个候选版本");
		const badge = page.locator(
			`[data-testid^="${NEXT_TESTIDS.floorSwipeBadgePrefix}"][aria-label*="切换版本"]`,
		);
		await expect(badge.first()).toHaveAttribute("aria-label", /共 2 个/);

		// 键盘路径：ArrowLeft / ArrowRight 走与徽标按钮同一条候选切换路径。
		await page.locator("body").click();
		await page.keyboard.press("ArrowLeft");
		await expect(page.locator(FLOOR_LIST)).toContainText("门外的雨下了一整夜");
		await page.keyboard.press("ArrowRight");
		await expect(page.locator(FLOOR_LIST)).toContainText("第二个候选版本");

		// 徽标左右按钮同样可切换候选版本。
		await page
			.locator(
				`[data-testid^="${NEXT_TESTIDS.floorSwipePrevPrefix}"][aria-label*="上一个版本"]`,
			)
			.first()
			.click();
		await expect(page.locator(FLOOR_LIST)).toContainText("门外的雨下了一整夜");

		await page
			.locator(
				`[data-testid^="${NEXT_TESTIDS.floorSwipeNextPrefix}"][aria-label*="下一个版本"]`,
			)
			.first()
			.click();
		await expect(page.locator(FLOOR_LIST)).toContainText("第二个候选版本");
	});

	test("3. 保活路由从 /play 切到 /memory 后，按 ? 与 Escape 不触发隐藏 Play 弹窗，且长故事楼数显示真实深度", async ({
		page,
	}) => {
		// 分页长故事（130 楼）显示真实深度而非分页长度
		await page.goto("/stories/e2e-pagination/play");
		await expect(page.locator(FLOOR_LIST)).toBeVisible();
		// 首屏只加载一页（60 楼），继续向上翻到最早一楼后窗口显示真实深度 130。
		const olderBtn = page.locator(
			`[data-testid="${NEXT_TESTIDS.floorWindowLoadOlderBtn}"]`,
		);
		await expect(olderBtn).toBeVisible();
		// 每点一次等这一页落地：按钮要么恢复可点，要么随 hasMore=false 整块消失。
		// 状态必须在页内一次读取：`count()` 与 `isEnabled()` 之间按钮可能正好卸载，而
		// `locator.isEnabled()` 会等元素出现（自动等待），把「已消失」变成永久挂起。
		for (let round = 0; round < 10; round += 1) {
			if ((await olderBtn.count()) === 0) break;
			await olderBtn.click();
			await expect
				.poll(
					() =>
						page.evaluate((testId) => {
							const el = document.querySelector(`[data-testid="${testId}"]`);
							if (el === null) return "gone";
							return (el as HTMLButtonElement).disabled ? "loading" : "ready";
						}, NEXT_TESTIDS.floorWindowLoadOlderBtn),
					{ timeout: 20_000, intervals: [100, 200, 300] },
				)
				.not.toBe("loading");
		}
		await expect(page.locator(FLOOR_LIST)).toContainText("共 130 楼");

		// 从 /play 保活切到 /memory
		await navigateInApp(page, "/stories/e2e-pagination/memory");
		await expect(
			page.locator(`[data-testid="${NEXT_TESTIDS.navStory}"]`),
		).toBeVisible();

		// 按 ? 不得唤醒隐藏 Play 的快捷键弹窗
		await page.keyboard.press("?");
		await expect(page.locator('[data-testid="shortcuts-dialog"]')).toHaveCount(
			0,
		);
		await page.keyboard.press("Escape");
		await expect(page.locator('[data-testid="shortcuts-dialog"]')).toHaveCount(
			0,
		);

		// 在 /memory 页触发 selectionchange 不得唤醒隐藏楼层的划词改写浮层
		await page.evaluate(() => {
			document.dispatchEvent(new Event("selectionchange"));
		});
		await expect(page.locator(".sel-rewrite-pop")).toHaveCount(0);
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
