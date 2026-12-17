import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	latestAssistantNodeId,
	login,
	openStoryCardManagement,
	sendTurn,
} from "./helpers";

test.describe("写作台与固定导航布局", () => {
	test("回复达到上限后能调整本故事的输出，刷新保留提示，正常回复不再提示", async ({
		page,
	}) => {
		await login(page);
		const id = await createImportedStory(page, "灯塔");
		await page.goto(`/stories/${id}/play`);
		const notice = page.getByRole("button", { name: "调整输出上限" });
		await expect(notice).toHaveCount(0);
		await sendTurn(page, id, "测试输出达到上限");
		await expect(notice).toBeVisible();
		await page.reload();
		await expect(notice).toBeVisible();
		const draft = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		await draft.fill("我停下脚步。");
		await notice.click();
		const limit = page.getByTestId(NEXT_TESTIDS.capsuleMaxTokensInput);
		await expect(limit).toBeFocused();
		await limit.fill("1200");
		const saved = page.waitForResponse(
			(r) =>
				r.url().endsWith(`/stories/${id}/settings`) &&
				r.request().method() === "PUT",
		);
		await page.getByTestId(NEXT_TESTIDS.capsuleSamplingSaveBtn).click();
		expect((await saved).ok()).toBe(true);
		await page.keyboard.press("Escape");
		await expect(draft).toHaveValue("我停下脚步。");
		await expect(
			page.getByTestId(NEXT_TESTIDS.floorList).locator("article"),
		).toHaveCount(3);
		await sendTurn(page, id, "我停下脚步。");
		await expect(notice).toHaveCount(0);
	});
	test("待发消息在前一轮落库后只提交一次并携带附件", async ({ page }) => {
		await login(page);
		const id = await createImportedStory(page, "连续发言");
		const gate = Promise.withResolvers<void>();
		const sent: string[] = [];
		await page.route(`**/api/stories/${id}/turns`, async (route) => {
			sent.push(route.request().postDataJSON().text);
			await gate.promise;
			await route.continue();
		});
		await page.goto(`/stories/${id}/play`);
		const input = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		const send = page.getByTestId(NEXT_TESTIDS.composerSendBtn);
		try {
			await input.fill("我推开门");
			await send.click();
			await expect(send).toHaveText("排队");
			await input.fill("下一句");
			await page.getByTestId(NEXT_TESTIDS.composerAttachInput).setInputFiles({
				name: "note.txt",
				mimeType: "text/plain",
				buffer: Buffer.from("纸条"),
			});
			await expect(
				page.getByTestId(NEXT_TESTIDS.composerAttachList),
			).toContainText("note.txt");
			await send.click();
			await expect(
				page.getByTestId(NEXT_TESTIDS.composerQueueChip),
			).toContainText("下一句");
		} finally {
			gate.resolve();
		}
		await expect.poll(() => sent.length).toBe(2);
		await expect(send).toHaveText("发送");
		expect(sent).toEqual(["我推开门", "下一句\n[附件: note.txt]"]);
		const path = await (
			await page.request.get(`/api/stories/${id}/path`)
		).json();
		expect(path.nodes).toHaveLength(5);
	});
	test("发送中可以取回排队的文字和附件，焦点回到输入框", async ({ page }) => {
		await login(page);
		const id = await createImportedStory(page, "待发消息");
		const gate = Promise.withResolvers<void>();
		await page.route(`**/api/stories/${id}/turns`, async (route) => {
			await gate.promise;
			await route.continue();
		});
		await page.goto(`/stories/${id}/play`);
		const input = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		const send = page.getByTestId(NEXT_TESTIDS.composerSendBtn);
		try {
			await input.fill("我推开门");
			await send.click();
			await expect(send).toHaveText("排队");
			await input.fill("下一句");
			await page.getByTestId(NEXT_TESTIDS.composerAttachInput).setInputFiles({
				name: "note.txt",
				mimeType: "text/plain",
				buffer: Buffer.from("纸条"),
			});
			const files = page.getByTestId(NEXT_TESTIDS.composerAttachList);
			await expect(files).toContainText("note.txt");
			await send.click();
			await page.getByTestId(NEXT_TESTIDS.composerQueueCancelBtn).click();
			await expect(input).toHaveValue("下一句");
			await expect(files).toContainText("note.txt", { timeout: 2000 });
			await expect(input).toBeFocused();
		} finally {
			gate.resolve();
		}
		await expect(send).toHaveText("发送");
	});
	test("归档页加载失败时不会把进行中的故事显示为可彻底删除", async ({
		page,
	}) => {
		await login(page);
		const id = await createImportedStory(page, "仍在书架");
		await page.goto("/");
		await expect(
			page.getByTestId(NEXT_TESTIDS.shelfStoryOpenPrefix + id),
		).toBeVisible();
		await page.route("**/api/stories?archived=archived", (route) =>
			route.fulfill({
				status: 500,
				json: { error: { code: "internal", message: "读取归档失败" } },
			}),
		);
		await page.getByTestId(NEXT_TESTIDS.shelfFilterArchived).click();
		await expect(
			page.getByText("读取归档失败", { exact: false }).first(),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.shelfStoryPurgeBtnPrefix + id),
		).toHaveCount(0, { timeout: 2000 });
		await page.unroute("**/api/stories?archived=archived");
		await page.getByRole("button", { name: "重新加载书架" }).click();
		await expect(page.getByText("读取归档失败", { exact: false })).toHaveCount(
			0,
		);
	});
	test("写作工具按需展开，命令面板能直达故事设置且草稿保留", async ({
		page,
	}, info) => {
		await login(page);
		const story = await createImportedStory(page, "旧港的守夜人");
		await page.goto(`/stories/${story}/play`);
		const input = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		await input.fill("先别开门");
		if (info.project.name === "mobile") {
			const tools = page.getByRole("button", { name: "写作工具", exact: true });
			await expect(tools).toHaveAttribute("aria-expanded", "false", {
				timeout: 3000,
			});
			const toolBox = await tools.boundingBox();
			const modeBox = await page
				.getByTestId(NEXT_TESTIDS.composerModeSelect)
				.boundingBox();
			if (!toolBox || !modeBox) throw new Error("写作工具或写法不可见");
			expect(Math.abs(toolBox.y - modeBox.y)).toBeLessThanOrEqual(2);
			await expect(
				page.getByTestId(NEXT_TESTIDS.composerVoiceBtn),
			).toBeHidden();
			await tools.click();
			await expect(
				page.getByTestId(NEXT_TESTIDS.composerVoiceBtn),
			).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(tools).toBeFocused();
		}
		await input.focus();
		await page.keyboard.press("Control+k");
		await page.getByTestId(NEXT_TESTIDS.paletteInput).fill("上下文预算");
		await page.keyboard.press("Enter");
		await expect(
			page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput),
		).toBeVisible({ timeout: 3000 });
		await page.getByRole("link", { name: "返回故事" }).click();
		await expect(input).toHaveValue("先别开门");
	});

	test("置顶先响应，失败后恢复，归档后可直接撤销", async ({ page }) => {
		await login(page);
		const id = await createImportedStory(page, "归档后撤销");
		await page.goto("/");
		const pin = page.getByTestId(NEXT_TESTIDS.shelfStoryPinBtnPrefix + id);
		const gate = Promise.withResolvers<void>();
		await page.route(`**/api/stories/${id}/meta`, async (route) => {
			await gate.promise;
			await route.fulfill({
				status: 500,
				json: { error: { message: "置顶未保存", code: "internal" } },
			});
		});
		try {
			await pin.click();
			await expect(pin).toHaveText("取消置顶", { timeout: 3000 });
		} finally {
			gate.resolve();
		}
		await expect(pin).toHaveText("置顶");
		await openStoryCardManagement(page, id);
		await page
			.getByTestId(NEXT_TESTIDS.shelfStoryArchiveBtnPrefix + id)
			.click();
		await expect(pin).toHaveCount(0);
		await page
			.getByRole("status")
			.filter({ hasText: "已归档" })
			.getByRole("button", { name: "撤销" })
			.click();
		await expect(pin).toBeVisible();
		await page.reload();
		await expect(pin).toBeVisible();
	});
	test("超长开场后发送消息和重开故事都能在写作台上方读到末楼", async ({
		page,
	}) => {
		await login(page);
		const card = {
			name: "钟楼",
			description: "钟楼守夜人",
			first_mes: "钟声响过，雾气漫过长街。".repeat(240),
		};
		const imported = await page.request.post("/api/stories/from-card", {
			data: { card: { format: "json", data: JSON.stringify(card) } },
		});
		expect(imported.ok()).toBe(true);
		const storyId = (await imported.json()).story.id;
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			"钟声响过",
		);
		await sendTurn(page, storyId, "我敲了敲门。");
		const last = await latestAssistantNodeId(page, storyId);
		const floor = page.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${last}`);
		const composer = page.getByTestId(NEXT_TESTIDS.composer);
		for (const reload of [false, true]) {
			if (reload) {
				await page.evaluate(() => window.scrollTo(0, 0));
				await page.reload();
			}
			await expect(floor).toBeVisible();
			await expect
				.poll(
					async () => {
						const box = await floor.boundingBox();
						const input = await composer.boundingBox();
						return (
							box && input && box.y + box.height > 60 && box.y < input.y - 32
						);
					},
					{ timeout: 4000 },
				)
				.toBe(true);
		}
	});

	test("写作台避开导航且桌面侧栏不覆盖正文", async ({ page }, testInfo) => {
		await login(page);
		await page.goto("/");
		await page.getByTestId(NEXT_TESTIDS.shelfDemoBtn).click();
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.composer)).toBeVisible();
		await page.evaluate(() => {
			const { promise, resolve } = Promise.withResolvers<void>();
			requestAnimationFrame(resolve);
			return promise;
		});

		const composer = page.getByTestId(NEXT_TESTIDS.composer);
		const nav = page.getByTestId(NEXT_TESTIDS.navBar);
		const boxes = await Promise.all([
			composer.boundingBox(),
			nav.boundingBox(),
		]);
		expect(boxes[0]).not.toBeNull();
		expect(boxes[1]).not.toBeNull();
		const composerBox = boxes[0];
		const navBox = boxes[1];
		if (composerBox === null || navBox === null) return;

		if (testInfo.project.name === "mobile") {
			expect(
				navBox.y,
				`写作台 bottom=${composerBox.y + composerBox.height}，底栏 top=${navBox.y}`,
			).toBeGreaterThanOrEqual(composerBox.y + composerBox.height);
			expect(navBox.y + navBox.height).toBeLessThanOrEqual(844);
			return;
		}

		expect(
			composerBox.x,
			`桌面写作台 left=${composerBox.x}，侧栏 right=${navBox.x + navBox.width}`,
		).toBeGreaterThanOrEqual(navBox.x + navBox.width);
		expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(900);
	});
});
