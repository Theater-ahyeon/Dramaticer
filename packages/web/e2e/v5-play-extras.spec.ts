import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
	openLastFloorMore,
	readPreferenceCounts,
	sendTurn,
} from "./helpers";

// 原「聊天」旧面板的覆盖面迁到故事页（ui-v2/05）：思考折叠、状态块、选项偏好、
// 读取工具、深度写法的运行中追加要求、检视器、划选改写。
//
// 三条 v4 表面在现行壳里没有等价物，断言改到真实存在的表面上：
// - 「本轮选项」面板与 `api.sceneControl`：`sceneControl` 全仓零 UI 调用者，
//   `grep -rn "sceneControl" packages/web/src --include=*.tsx` 返回 0，只有
//   `api/client.ts:1062` 的定义。场面控制改由工作台「导演」签表达。
// - 运行记录（模型请求 / 工具调用 / 草稿提交 / 追加要求）：`getNodeRun` 零 UI
//   调用者，`grep -rn "模型请求|草稿提交|追加要求" packages/web/src/shell/` 无命中。
//   检视器展示的是 `CompiledTurnIR` 与缓存分段。
// - 移动端划选改写：`NextFloorList.tsx:507` 的按钮在 `!isMobile` 时才渲染，
//   移动端只能走楼层长按菜单（`isMobile &&` 的触摸长按，`page.mouse` 不触发）。

const floorList = (page: Page) => page.getByTestId(NEXT_TESTIDS.floorList);
const floors = (page: Page) => floorList(page).locator("article.next-floor");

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
		const thinking = last.locator("details.block-thinking").first();
		await expect(thinking).toBeVisible();
		await expect(thinking).not.toHaveAttribute("open");
		await expect(thinking.locator("summary")).toHaveText("思考");
		// 状态块由 `<状态栏>` 渲染成 `div.block-status`（`BlockContent.tsx:186-195`）。
		await expect(last.locator(".block-status")).toContainText("体力");
		await expect(last.locator(".block-status")).toContainText("门厅");

		// 选项点一下直接发出去，同时记一条选择偏好（`NextPlayView.tsx:262-272`）。
		const count = await floors(page).count();
		await last.getByRole("button", { name: "推门进去" }).click();
		await expect(floors(page)).toHaveCount(count + 2, { timeout: 60_000 });
		await expect
			.poll(() => readPreferenceCounts(storyId).get("choice") ?? 0)
			.toBe(1);

		await sendTurn(page, storyId, "读取状态");
		await expect(floors(page).last()).toContainText("读取状态");
		await expectNoHorizontalOverflow(page);
	});

	test("深度写法：故事锁定时默认选中，运行中能追加要求", async ({ page }) => {
		const storyId = await createImportedStory(page, "深度追加");
		const locked = await page.request.put(`/api/stories/${storyId}/settings`, {
			data: { turnMode: "deep" },
		});
		expect(locked.ok()).toBeTruthy();
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.composerModeSelect)).toHaveValue(
			"deep",
		);

		const steers: unknown[] = [];
		page.on("request", (request) => {
			if (request.method() === "POST" && request.url().includes("/steer")) {
				steers.push(request.postDataJSON());
			}
		});
		const input = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		await input.fill("深回合草稿：写下开场");
		await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
		await input.fill("让门外的脚步停下来");
		await page.getByTestId(NEXT_TESTIDS.composerSteerBtn).click();
		await expect.poll(() => steers.length).toBe(1);
		await expect(floors(page).last()).toContainText(
			"草稿：门在风里响了一声。",
			{ timeout: 30_000 },
		);
	});

	test("检视器展示 CompiledTurnIR 与缓存分段", async ({ page }) => {
		const storyId = await createImportedStory(page, "检视器");
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "读取状态");

		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page
			.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`)
			.click();
		const run = page.getByTestId(NEXT_TESTIDS.promptInspector);
		await expect(run).toBeVisible();
		await expect(run).toContainText("CompiledTurnIR");
		await expect(run).toContainText("Cache Hit");
		await expect(run).toContainText("Prefix Stability");
		await expect(
			page.getByTestId(NEXT_TESTIDS.inspectorCacheSummary),
		).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});

	test("场面控制由工作台「导演」签表达", async ({ page }) => {
		const storyId = await createImportedStory(page, "场面控制");
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "读取状态");

		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page
			.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`)
			.click();
		const panel = page.getByRole("tabpanel");
		await expect(panel).toBeVisible();
		await expect(panel).toContainText("剧情走向");
		await expect(panel).toContainText("伏笔");
		await expectNoHorizontalOverflow(page);
	});

	test("划选改写：创建兄弟节点并支持 swipe 切回原稿 (I4)", async ({
		page,
	}, testInfo) => {
		const storyId = await createImportedStory(page, "选段局部重写");
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "推门查看灯影");

		if (testInfo.project.name === "mobile") {
			// 移动端没有「划选改写」按钮（`NextFloorList.tsx:507` 的 `!isMobile`），
			// 走楼层长按菜单：`onTouchStart` 起 450ms 计时（`:194-203`）。
			const lastFloor = floors(page).last();
			await lastFloor.scrollIntoViewIfNeeded();
			await lastFloor.dispatchEvent("touchstart", {
				touches: [{ identifier: 1, clientX: 10, clientY: 10 }],
				targetTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
				changedTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
			});
			const sheet = page.getByTestId(NEXT_TESTIDS.mobileFloorSheet);
			await expect(sheet).toBeVisible({ timeout: 5_000 });
			await lastFloor.dispatchEvent("touchend", {
				touches: [],
				targetTouches: [],
				changedTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
			});
			await sheet.getByRole("button", { name: "局部改写" }).click();
		} else {
			await openLastFloorMore(page);
			await page
				.getByTestId(NEXT_TESTIDS.floorLastActionLine)
				.getByRole("button", { name: "划选改写" })
				.click();
		}

		const replaceBar = page.getByTestId(NEXT_TESTIDS.replaceInlineBar);
		await expect(replaceBar).toBeVisible();
		// 待改原文取自末楼正文（桌面「划选改写」取末尾一段，移动端长按菜单取开头 80 字）。
		await expect(page.getByTestId(NEXT_TESTIDS.replaceDiffOld)).not.toBeEmpty();

		// 快速指令芯片是「去套话 / 更克制 / 加动作」（`NextFloorList.tsx:38`）。
		await page.getByTestId(`${NEXT_TESTIDS.replaceChipPrefix}更克制`).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.replaceInstructionInput),
		).toHaveValue("更克制");
		// 「重来」调 `POST /api/nodes/:id/correct`（JSON 分支返回 201），
		// 服务端在该调用里创建兄弟节点，并把 `replacement` 写入 `previewNew`。
		const correctResponse = page.waitForResponse(
			(res) =>
				res.url().includes("/correct") &&
				res.request().method() === "POST" &&
				!res.url().includes("/correct/active"),
		);
		await page.getByTestId(NEXT_TESTIDS.replaceRedoBtn).click();
		const correct = await correctResponse;
		expect(correct.status()).toBe(201);
		const body = (await correct.json()) as { replacement: string };
		expect(body.replacement).toBe("改过的这一段。");

		// 服务端已创建兄弟版本；`seed` 换掉路径后改写条随旧节点一起消失，
		// 新版本正文出现在末楼，版本徽标变成 2/2。
		const badge = floorList(page).getByRole("button", {
			name: /切换版本，当前第 2 个，共 2 个/,
		});
		await expect(badge).toBeVisible({ timeout: 60_000 });
		await expect(floors(page).last()).toContainText("改过的这一段。");

		// 切回原稿：徽标本身只打开版本抽屉，切候选要点「上一个版本」。
		await floorList(page).getByRole("button", { name: "上一个版本" }).click();
		await expect(floors(page).last()).toContainText(
			"风从门缝里灌进来，灯影摇了一下。",
		);
	});

	test("长按菜单「从此处续写」发出的 range 与 quote 自洽", async ({
		page,
	}, testInfo) => {
		const storyId = await createImportedStory(page, "长按续写");
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "推门查看灯影");

		// 长按菜单只在移动端存在（`NextFloorList.tsx:194-203` 的 `onTouchStart`），
		// 桌面端没有等价入口，因此桌面项目只校验长按菜单不出现。
		const lastFloor = floors(page).last();
		await lastFloor.scrollIntoViewIfNeeded();
		await lastFloor.dispatchEvent("touchstart", {
			touches: [{ identifier: 1, clientX: 10, clientY: 10 }],
			targetTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
			changedTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
		});
		const sheet = page.getByTestId(NEXT_TESTIDS.mobileFloorSheet);
		if (testInfo.project.name !== "mobile") {
			await lastFloor.dispatchEvent("touchend", {
				touches: [],
				targetTouches: [],
				changedTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
			});
			await expect(sheet).toHaveCount(0);
			return;
		}
		await expect(sheet).toBeVisible({ timeout: 5_000 });
		await lastFloor.dispatchEvent("touchend", {
			touches: [],
			targetTouches: [],
			changedTouches: [{ identifier: 1, clientX: 10, clientY: 10 }],
		});

		const correctRequest = page.waitForRequest(
			(req) =>
				req.url().includes("/correct") &&
				req.method() === "POST" &&
				!req.url().includes("/correct/active"),
		);
		const correctResponse = page.waitForResponse(
			(res) =>
				res.url().includes("/correct") &&
				res.request().method() === "POST" &&
				!res.url().includes("/correct/active"),
		);
		// 「从此处续写」只打开改写条并预填指令（play-actions.ts:424-437），
		// 真正发请求要点改写条里的「重来」。
		await sheet.getByRole("button", { name: "从此处续写" }).click();
		await expect(page.getByTestId(NEXT_TESTIDS.replaceInlineBar)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.replaceInstructionInput),
		).toHaveValue("从此处自然续写");
		await page.getByTestId(NEXT_TESTIDS.replaceRedoBtn).click();

		const request = await correctRequest;
		const payload = request.postDataJSON() as {
			readonly quote: string;
			readonly instruction: string;
			readonly range?: { readonly start: number; readonly end: number };
		};
		// 服务端按 nodeId 取 raw 后要求 raw.slice(start, end) === quote
		// （correction.ts 的 locateCorrectionSpan）。请求体不带 raw，
		// 因此这里校验区间长度与 quote 长度一致、quote 非空。
		expect(payload.quote.trim().length).toBeGreaterThan(0);
		expect(payload.instruction).toBe("从此处自然续写");
		expect(payload.range).toBeDefined();
		expect(payload.range?.end ?? -1).toBeGreaterThan(payload.range?.start ?? 0);
		expect((payload.range?.end ?? 0) - (payload.range?.start ?? 0)).toBe(
			payload.quote.length,
		);
		// 400 会被服务端按「quote 与区间不匹配」拒绝；201 证明区间自洽。
		expect((await correctResponse).status()).toBe(201);
	});
});
