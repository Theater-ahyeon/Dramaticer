import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, login, pathNodeCount } from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

async function openDrawer(page: Page): Promise<void> {
	// 助手挂在外壳上：任何页面都用同一个快捷键叫出来。
	await page.keyboard.press("Control+Shift+A");
	await expect(page.locator(".assistant-drawer")).toBeVisible();
}

async function isMobileConvBarVisible(page: Page): Promise<boolean> {
	return page.locator(".assistant-mobile-conv-bar").isVisible();
}

async function newConversation(page: Page): Promise<void> {
	if (await isMobileConvBarVisible(page)) {
		await page
			.locator(".assistant-mobile-conv-bar")
			.getByRole("button", { name: /新建/ })
			.click();
	} else {
		await page.getByRole("button", { name: "新建会话" }).click();
	}
	await expect(page.getByLabel("给助手的消息")).toBeVisible();
}

async function selectAssistantConversation(
	page: Page,
	title: string,
): Promise<void> {
	if (await isMobileConvBarVisible(page)) {
		const select = page.locator(".assistant-mobile-conv-bar select");
		await expect
			.poll(async () =>
				select.evaluate((el, needle) => {
					const opt = Array.from((el as HTMLSelectElement).options).find((o) =>
						(o.textContent ?? "").includes(needle),
					);
					return opt?.value ?? null;
				}, title),
			)
			.not.toBeNull();
		const value = await select.evaluate((el, needle) => {
			const opt = Array.from((el as HTMLSelectElement).options).find((o) =>
				(o.textContent ?? "").includes(needle),
			);
			return opt?.value ?? null;
		}, title);
		if (value !== null) await select.selectOption(value);
		return;
	}
	await page
		.locator(".assistant-conversation-open", { hasText: title })
		.click();
}

async function expectConversationListed(
	page: Page,
	title: string,
	present = true,
): Promise<void> {
	const locator = (await isMobileConvBarVisible(page))
		? page.locator(".assistant-mobile-conv-bar select")
		: page.locator(".assistant-conversation-list");
	if (present) {
		await expect(locator).toContainText(title);
	} else {
		await expect(locator).not.toContainText(title);
	}
}

async function sendAssistantMessage(page: Page, text: string): Promise<void> {
	const box = page.getByLabel("给助手的消息");
	await box.fill(text);
	const coarse = await page.evaluate(
		() => window.matchMedia("(pointer: coarse)").matches,
	);
	if (coarse) {
		await page
			.locator(".assistant-composer")
			.getByRole("button", { name: "发送" })
			.click();
	} else {
		await box.press("Enter");
	}
}

async function pathHead(page: Page, storyId: string): Promise<string | null> {
	const response = await page.request.get(`/api/stories/${storyId}/path`, {
		params: { limit: 200 },
	});
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as { headNodeId: string | null };
	return body.headNodeId;
}

test("打开、关闭后继续运行、路由切换与刷新后恢复会话", async ({ page }) => {
	const storyId = await createImportedStory(page, "助手抽屉");
	await page.goto(`/stories/${storyId}/play`);
	await page.getByTestId(NEXT_TESTIDS.playView).waitFor();
	const nodesBefore = await pathNodeCount(page, storyId);
	const headBefore = await pathHead(page, storyId);

	await page.keyboard.press("Control+Shift+A");
	await expect(page.locator(".assistant-drawer")).toBeVisible();
	await expect(page.getByRole("button", { name: "关闭助手" })).toBeFocused();

	await newConversation(page);
	await sendAssistantMessage(page, "慢速回答第一次");
	await expect(page.locator(".assistant-controls")).toContainText("运行中");

	await page.keyboard.press("Escape");
	await expect(page.locator(".assistant-drawer")).toBeHidden();
	// ADR-0193：跨路由运行徽标不恢复。手机端的助手入口是顶栏「更多」里的按钮，
	// 桌面端在工作台里；这里只断言收起后没有残留的运行徽标。
	await expect(page.locator(".assistant-badge")).toHaveCount(0);
	await expect(page.locator(".assistant-badge-count")).toHaveCount(0);

	// 切到书架再回来，运行状态不靠徽标跨路由传递。
	await page.getByTestId(NEXT_TESTIDS.navShelf).click();
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	await page.keyboard.press("Control+Shift+A");
	await expect(page.locator(".assistant-drawer")).toBeVisible();
	await expect(page.locator(".assistant-messages")).toContainText(
		"慢速助手的完整回答",
	);

	await page.getByRole("button", { name: "关闭助手" }).click();
	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await page.keyboard.press("Control+Shift+A");
	await expect(page.locator(".assistant-drawer")).toBeVisible();
	await expectConversationListed(page, "新会话");
	await expect(page.locator(".assistant-messages")).toContainText(
		"慢速助手的完整回答",
	);

	expect(await pathNodeCount(page, storyId)).toBe(nodesBefore);
	expect(await pathHead(page, storyId)).toBe(headBefore);
});

test("刷新后从 status 与 after 续读正在运行的助手", async ({ page }) => {
	const storyId = await createImportedStory(page, "助手重连");
	await page.goto(`/stories/${storyId}/play`);
	await page.getByTestId(NEXT_TESTIDS.playView).waitFor();
	await openDrawer(page);
	await newConversation(page);
	await sendAssistantMessage(page, "慢速回答重连");
	await expect(page.locator(".assistant-controls")).toContainText("运行中");

	// ADR-0193：跨路由运行徽标不恢复；刷新后仍能从助手抽屉读到完整回答。
	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await page.keyboard.press("Control+Shift+A");
	await expect(page.locator(".assistant-messages")).toContainText(
		"慢速助手的完整回答",
	);
	await expect(page.locator(".assistant-message-assistant")).toHaveCount(1);
});

test("用量环与手动压缩显示摘要与省略来源", async ({ page }) => {
	const storyId = "e2e-assistant-context";
	const conversationId = "e2e-assistant-context-conversation";
	await page.goto(`/stories/${storyId}/play`);
	await page.getByTestId(NEXT_TESTIDS.playView).waitFor();
	await openDrawer(page);
	await selectAssistantConversation(page, "上下文压缩测试");
	await expect(page.locator(".assistant-context")).toBeVisible();

	const before = await page.request.get(
		`/api/assistant/conversations/${conversationId}`,
	);
	expect(before.ok()).toBeTruthy();
	const beforeBody = (await before.json()) as {
		context: { used: number; budget: number };
	};
	await expect(page.locator(".assistant-context")).toContainText(
		`${beforeBody.context.used}/${beforeBody.context.budget}`,
	);

	await page.getByLabel("压缩要求").fill("保留排障结论");
	await page.getByRole("button", { name: "压缩上下文" }).click();
	await expect(page.locator(".assistant-compaction")).toContainText(
		"已压缩 2 条消息",
	);
	await expect(page.locator(".assistant-compaction")).toContainText(
		"上下文摘要",
	);

	const after = await page.request.get(
		`/api/assistant/conversations/${conversationId}`,
	);
	const afterBody = (await after.json()) as {
		compaction: { omittedMessageIds: number[]; summary: string };
		context: { used: number; budget: number };
	};
	expect(afterBody.compaction.omittedMessageIds).toEqual([1, 2]);
	expect(afterBody.compaction.summary).toContain("上下文摘要");
	await expect(page.locator(".assistant-context")).toContainText(
		`${afterBody.context.used}/${afterBody.context.budget}`,
	);
});

test("改名、搜索、删除与取消运行", async ({ page }) => {
	const storyId = await createImportedStory(page, "助手会话管理");
	await page.goto(`/stories/${storyId}/play`);
	await page.getByTestId(NEXT_TESTIDS.playView).waitFor();
	await openDrawer(page);

	await newConversation(page);
	const mobile = await isMobileConvBarVisible(page);
	if (mobile) {
		await page.getByRole("button", { name: "当前会话操作" }).click();
		await page.getByRole("menuitem", { name: "重命名会话" }).click();
		await page.getByLabel("重命名当前会话").fill("我的排障会话");
		await page
			.locator(".assistant-mobile-conv-bar .assistant-rename")
			.getByRole("button", { name: "保存" })
			.click();
	} else {
		await page
			.locator(".assistant-conversation-actions")
			.getByRole("button", { name: "改名" })
			.click();
		await page.getByLabel("会话标题").fill("我的排障会话");
		await page.getByRole("button", { name: "保存" }).click();
	}
	await expectConversationListed(page, "我的排障会话");

	if (!mobile) {
		await page.getByLabel("搜索会话").fill("我的排障");
		await page.getByRole("button", { name: "搜索" }).click();
		await expectConversationListed(page, "我的排障会话");
	}

	await sendAssistantMessage(page, "慢速取消运行");
	await expect(page.locator(".assistant-controls")).toContainText("运行中");
	await page.getByRole("button", { name: "取消运行" }).click();
	await expect(page.locator(".assistant-controls")).toContainText("已取消", {
		timeout: 20_000,
	});

	if (mobile) {
		await page.getByRole("button", { name: "当前会话操作" }).click();
		await page.getByRole("menuitem", { name: "删除会话" }).click();
		await page.getByRole("menuitem", { name: "确认删除" }).click();
	} else {
		await page
			.locator(".assistant-conversation-actions")
			.getByRole("button", { name: "删除" })
			.click();
		await page.getByRole("button", { name: "确定删除" }).click();
	}
	await expectConversationListed(page, "我的排障会话", false);
});

test("待确认面板审阅动作与台账卡并同步数量", async ({ page }) => {
	const storyId = `e2e-assistant-review-${test.info().project.name}`;
	await page.goto(`/stories/${storyId}/play`);
	await page.getByTestId(NEXT_TESTIDS.playView).waitFor();
	// ADR-0193：待确认数量以助手入口的 (N) 文案呈现；手机端入口在「更多」菜单里。
	if (await isMobileConvBarVisible(page)) {
		await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.topbarAssistantBtn)).toHaveText(
			"助手 (8)",
		);
		await page.keyboard.press("Escape");
	}

	await openDrawer(page);
	await page.getByRole("tab", { name: /待确认/ }).click();
	await expect(page.locator(".assistant-review-item")).toHaveCount(8);

	const channels = page.locator('.assistant-review-item[data-kind="channels"]');
	await expect(channels).toContainText("review-model");
	await expect(channels).toContainText("密钥已设置");
	await expect(channels).not.toContainText("E2E_SECRET_ENV");
	await expect(channels).not.toContainText("sk-");

	const ledger = page.locator('.assistant-review-item[data-kind="ledger"]');
	await expect(ledger).toContainText("character / 凛 / location");
	await expect(ledger).toContainText("走廊");
	await expect(ledger).toContainText("屋顶");

	const broken = page
		.locator(".assistant-review-item")
		.filter({ hasText: "模板还没准备好的修改" });
	await broken.getByRole("button", { name: "批准" }).click();
	await expect(broken.locator(".assistant-review-error")).toContainText(
		"模板不存在",
	);
	await expect(broken).toBeVisible();

	const settingsItem = page
		.locator(".assistant-review-item")
		.filter({ hasText: "把输出预算改成 1024" });
	await settingsItem.getByRole("button", { name: "批准" }).click();
	await expect(settingsItem).toHaveCount(0);

	const loreItem = page
		.locator(".assistant-review-item")
		.filter({ hasText: "加一条世界书" });
	await loreItem.getByRole("button", { name: "拒绝" }).click();
	await page.getByLabel("拒绝原因").fill("不需要这条世界书");
	await page.getByRole("button", { name: "确定拒绝" }).click();
	await expect(loreItem).toHaveCount(0);

	await ledger.getByRole("button", { name: "拒绝" }).click();
	await expect(ledger).toHaveCount(0);

	await expect(page.locator(".assistant-review-item")).toHaveCount(5);
	await page.getByRole("button", { name: "关闭助手" }).click();
	if (await isMobileConvBarVisible(page)) {
		await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.topbarAssistantBtn)).toHaveText(
			"助手 (5)",
		);
		await page.keyboard.press("Escape");
	}

	const settings = await page.request.get(`/api/stories/${storyId}/settings`);
	expect(settings.ok()).toBeTruthy();
	expect(((await settings.json()) as { maxTokens: number }).maxTokens).toBe(
		1024,
	);
	const actions = await page.request.get(
		`/api/assistant/actions?status=all&storyId=${storyId}`,
	);
	expect(actions.ok()).toBeTruthy();
	const actionsBody = (await actions.json()) as {
		actions: {
			summary: string;
			status: string;
			rejectionReason: string | null;
		}[];
	};
	const rejectedLore = actionsBody.actions.find(
		(action) => action.summary === "加一条世界书",
	);
	expect(rejectedLore?.status).toBe("rejected");
	expect(rejectedLore?.rejectionReason).toBe("不需要这条世界书");
	const proposals = await page.request.get(
		`/api/stories/${storyId}/proposals?status=rejected`,
	);
	expect(proposals.ok()).toBeTruthy();
	expect(
		((await proposals.json()) as { proposals: unknown[] }).proposals,
	).toHaveLength(1);
});
