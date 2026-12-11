import { type Page, expect, test } from "@playwright/test";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
	readPreferenceCounts,
	sendTurn,
} from "./helpers";

// 原「聊天」旧面板的覆盖面迁到故事页（ui-v2/05）：思考折叠、状态块、选项偏好、
// 读取工具、深度写法的运行中追加要求、检视器里的运行记录、场面控制。

const floors = (page: Page) =>
	page.locator('#script article.flr[id^="floor-"]');

test.describe("故事页：旧聊天页迁来的功能", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("思考折叠、状态块、选项记成偏好、读取工具", async ({ page }) => {
		const storyId = await createImportedStory(page, "故事页迁移");
		await page.goto(`/stories/${storyId}/play`);
		await expect(floors(page)).toHaveCount(1);

		await sendTurn(page, storyId, "第一次行动");
		const last = floors(page).last();
		const thinking = last.locator("details").first();
		await expect(thinking).toBeVisible();
		await expect(thinking).not.toHaveAttribute("open");
		await expect(last.locator(".statusline")).toContainText("体力");

		// 选项点一下直接发出去，同时记一条选择偏好。
		const count = await floors(page).count();
		await page.locator(".opts .chip", { hasText: "推门进去" }).click();
		await expect(floors(page)).toHaveCount(count + 1, { timeout: 60_000 });
		await expect
			.poll(() => readPreferenceCounts(storyId).get("choice") ?? 0)
			.toBe(1);

		await sendTurn(page, storyId, "读取状态");
		await expect(floors(page).last()).toContainText("读取状态");
		await expectNoHorizontalOverflow(page);
	});

	test("深度写法：故事锁定时默认选中，运行中能追加要求，检视器里看运行记录", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "深度追加");
		const locked = await page.request.put(`/api/stories/${storyId}/settings`, {
			data: { turnMode: "deep" },
		});
		expect(locked.ok()).toBeTruthy();
		await page.goto(`/stories/${storyId}/play`);
		await page.getByRole("button", { name: "本轮选项" }).click();
		await expect(
			page.getByRole("group", { name: "写法" }).getByRole("button", {
				name: "深度",
			}),
		).toHaveAttribute("aria-pressed", "true");

		const steers: unknown[] = [];
		page.on("request", (request) => {
			if (request.method() === "POST" && request.url().includes("/steer")) {
				steers.push(request.postDataJSON());
			}
		});
		const input = page.locator(".say textarea");
		await input.fill("深回合草稿：写下开场");
		await page.getByRole("button", { name: "发送" }).click();
		await input.fill("让门外的脚步停下来");
		await page
			.getByRole("button", { name: "追加", exact: true })
			.click({ timeout: 15_000 });
		await expect.poll(() => steers.length).toBe(1);
		await expect(floors(page).last()).toContainText(
			"草稿：门在风里响了一声。",
			{ timeout: 30_000 },
		);

		await page.keyboard.press("Control+.");
		const run = page.getByRole("region", { name: "运行记录" });
		await expect(run).toContainText("模型请求");
		await expect(run).toContainText("工具调用");
		await expect(run).toContainText("草稿提交");
		await expect(run).toContainText("追加要求");
	});

	test("场面控制：结束这一场、切场、跳到某个时间", async ({ page }) => {
		const storyId = await createImportedStory(page, "场面控制");
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "读取状态");

		const results: { scenes: { endNodeId: string | null }[] }[] = [];
		page.on("response", async (response) => {
			if (!response.url().includes("/scene-control")) return;
			results.push(await response.json());
		});
		await page.getByRole("button", { name: "本轮选项" }).click();
		await page.getByRole("button", { name: "结束当前场" }).click();
		await expect.poll(() => results.length).toBe(1);
		expect(
			results[0]?.scenes.filter((scene) => scene.endNodeId !== null),
		).toHaveLength(1);

		const jump = page.getByLabel("跳到的时间");
		await jump.fill("三天后的清晨");
		await jump.press("Enter");
		await expect.poll(() => results.length).toBe(2);

		await jump.fill("次日入夜");
		await page.getByRole("button", { name: "切入新场景", exact: true }).click();
		await expect.poll(() => results.length).toBe(3);
		await expectNoHorizontalOverflow(page);
	});

	test("选段浮动工具条局部重写：创建兄弟节点并支持 swipe 切回原稿 (I4)", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, "选段局部重写");
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "推门查看灯影");

		const lastFloor = floors(page).last();
		const targetPara = lastFloor.locator(".prose p", {
			hasText: "风从门缝里灌进来，灯影摇了一下。",
		});
		await expect(targetPara).toBeVisible();
		await targetPara.scrollIntoViewIfNeeded();

		await targetPara.evaluate((el) => {
			const textNode = el.firstChild;
			if (!textNode) throw new Error("missing text node");
			const range = document.createRange();
			range.setStart(textNode, 0);
			range.setEnd(textNode, (textNode.textContent ?? "").length);
			const sel = window.getSelection();
			sel?.removeAllRanges();
			sel?.addRange(range);
			el.closest(".prose")?.dispatchEvent(
				new MouseEvent("mouseup", { bubbles: true }),
			);
		});

		const pop = page.locator(".sel-rewrite-pop");
		await expect(pop).toBeVisible();
		await expect(pop.getByRole("button", { name: "改这句" })).toBeEnabled();
		await expect(
			pop.getByRole("button", { name: "从此处截断续写" }),
		).toBeEnabled();
		await expect(pop.getByRole("button", { name: "复制" })).toBeEnabled();

		await pop.getByRole("button", { name: "改这句" }).click();
		const fixBox = page.locator("form.fixbox");
		await expect(fixBox).toBeVisible();
		await fixBox.getByLabel("改成什么样").fill("改成屋内安静无风");

		const correctResPromise = page.waitForResponse(
			(res) =>
				res.url().includes("/correct") && res.request().method() === "POST",
		);
		await fixBox.getByRole("button", { name: "只改这一段" }).click();
		const correctRes = await correctResPromise;
		expect(correctRes.status()).toBe(201);

		const updatedFloor = floors(page).last();
		await expect(updatedFloor).toContainText("改过的这一段。");

		const acts = page.locator(".flr-acts").last();
		await expect(acts.locator(".swipe-count")).toHaveText("2 / 2");
		await acts.getByRole("button", { name: "上一个候选" }).click();
		await expect(floors(page).last()).toContainText(
			"风从门缝里灌进来，灯影摇了一下。",
		);
	});
});
