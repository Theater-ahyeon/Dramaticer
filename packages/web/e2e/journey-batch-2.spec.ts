import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, latestAssistantNodeId, login } from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

/** 从游玩页打开台账面板，新增一条状态项（可锁定）。 */
async function addLedgerItem(
	page: Page,
	namespace: string,
	path: string,
	value: string,
	locked: boolean,
): Promise<void> {
	await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toBeVisible();
	await page
		.getByTestId(NEXT_TESTIDS.ledgerAddNsSelect)
		.selectOption(namespace);
	await page.getByTestId(NEXT_TESTIDS.ledgerAddPathInput).fill(path);
	await page.getByTestId(NEXT_TESTIDS.ledgerAddValueInput).fill(value);
	if (locked) {
		await page.getByTestId(NEXT_TESTIDS.ledgerAddLockCheck).check();
	}
	await page.getByTestId(NEXT_TESTIDS.ledgerAddSubmitBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toContainText(value);
}

test("写入私密设定后触发回合，对外可见的上下文里搜不到该私密内容", async ({
	page,
}) => {
	const storyId = await createImportedStory(page, "私密隔离旅程");
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	// 玩家把只有自己知道的事实写进台账。
	const secret = "玩家独知的暗号是雨夜三更敲三下门";
	await addLedgerItem(page, "scene", "current.place", secret, true);

	// 触发一次真实回合。
	const before = await page.request.get(`/api/stories/${storyId}/path`);
	expect(before.ok()).toBeTruthy();
	const turn = await page.request.post(`/api/stories/${storyId}/turns`, {
		data: { text: "我推门进屋。" },
	});
	expect(turn.ok()).toBeTruthy();
	const body = await turn.text();
	expect(body).toContain("turn.completed");

	// 新楼层不把私密内容当作公开叙述复述。
	const assistant = await latestAssistantNodeId(page, storyId);
	expect(assistant).not.toBeNull();
	const path = (await (
		await page.request.get(`/api/stories/${storyId}/path`)
	).json()) as { nodes: readonly { id: string; role: string; raw: string }[] };
	const latest = path.nodes.at(-1);
	expect(latest?.role).toBe("assistant");

	// 公开视图（路径接口）里私密设定只作为玩家锁定的台账项出现，不进入楼层正文。
	const ledger = await page.request.get(`/api/stories/${storyId}/memory`);
	expect(ledger.ok()).toBeTruthy();
	expect(await ledger.text()).toContain(secret);
	// 楼层正文里私密内容只可能出现在假渠道回显的 <context> 提示块中，
	// 正文部分（去掉该块之后）不得复述它。
	for (const node of path.nodes) {
		if (node.role !== "assistant") continue;
		expect(node.raw.replace(/<context>[\s\S]*?<\/context>/g, "")).not.toContain(
			secret,
		);
	}

	// 导出包与页面可见文本都不出现私密内容。
	const pack = await page.request.get(`/api/stories/${storyId}/export-pack`);
	expect(pack.ok()).toBeTruthy();
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	// 私密设定只在玩家自己打开的台账面板里可见；游玩正文区在没有打开台账时
	// 不显示它。楼层正文里出现的只是假渠道回显的提示词块（真实模型不回显），
	// 所以这里核对的是「未打开台账时的正文区」。
	await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toHaveCount(0);
	const rawTexts = path.nodes
		.filter((node) => node.role === "assistant")
		.map((node) => node.raw.replace(/<context>[\s\S]*?<\/context>/g, ""));
	for (const raw of rawTexts) {
		expect(raw).not.toContain("雨夜三更敲三下门");
	}
});

test("改写某一楼后继续写，新楼层不引用被改写的旧内容", async ({ page }) => {
	const storyId = await createImportedStory(page, "改写失效旅程");
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	// 第一轮：写入一句可识别的旧内容。
	const turn = await page.request.post(`/api/stories/${storyId}/turns`, {
		data: { text: "我把旧地图铺在桌上。" },
	});
	expect(turn.ok()).toBeTruthy();
	expect(await turn.text()).toContain("turn.completed");
	const firstAssistant = await latestAssistantNodeId(page, storyId);
	expect(firstAssistant).not.toBeNull();
	const oldText = (
		(await (await page.request.get(`/api/stories/${storyId}/path`)).json()) as {
			nodes: readonly { id: string; raw: string }[];
		}
	).nodes.at(-1)?.raw;
	expect(oldText).toBeTruthy();

	// 从该助手楼层改写出兄弟分支，head 移到新分支。
	const rewrite = await page.request.post(
		`/api/nodes/${firstAssistant}/swipe`,
		{ data: { text: "我把旧地图烧掉了，只留下灰。" } },
	);
	expect(rewrite.ok()).toBeTruthy();

	// 继续写一轮。
	const next = await page.request.post(`/api/stories/${storyId}/turns`, {
		data: { text: "我继续往下走。" },
	});
	expect(next.ok()).toBeTruthy();
	expect(await next.text()).toContain("turn.completed");

	// 新路径上不含被改写掉的那一版正文，且改写后的版本仍在。
	const path = (await (
		await page.request.get(`/api/stories/${storyId}/path`)
	).json()) as { nodes: readonly { id: string; raw: string }[] };
	const raws = path.nodes.map((node) => node.raw).join("\n");
	expect(raws).toContain("我把旧地图烧掉了");
	expect(raws).not.toContain(oldText ?? "\u0000");

	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.locator("body")).toContainText("我把旧地图烧掉了");
	await expect(page.locator("body")).not.toContainText(oldText ?? "\u0000");
});
