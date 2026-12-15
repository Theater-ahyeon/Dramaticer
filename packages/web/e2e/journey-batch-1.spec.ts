import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
	pathNodeCount,
	sendTurn,
} from "./helpers";

/** 含多角色、私密信息、世界书与多条开场白的合成卡。 */
const COMPLEX_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "沈青",
		description:
			"雾港档案社的登记员，习惯把每一份卷宗按年份倒着归档。左手无名指有一道旧伤。",
		personality: "克制、记性极好、对雨夜有说不清的戒心。",
		first_mes: "雾从码头漫上石阶时，沈青把最后一格抽屉推了回去。",
		alternate_greetings: [
			"档案室的铜铃响了两声，沈青没有抬头。",
			"雨停之后，沈青才把那盏灯吹熄。",
		],
		scenario: "雾港档案社，深夜。",
		mes_example:
			"<START>\n{{user}}: 这份卷宗是谁送来的？\n{{char}}: 一个没有留下名字的人。",
		creator_notes: "合成卡，仅用于端到端验证。",
		system_prompt: "保持克制冷静的短句节奏。",
		post_history_instructions: "不要跳场景。",
		tags: ["悬疑", "合成"],
		character_book: {
			name: "雾港档案社",
			entries: [
				{
					id: 1,
					keys: [],
					comment: "世界法则",
					content: "十点海雾宵禁，钟声十响后渡轮不得离岸。",
					enabled: true,
					constant: true,
				},
				{
					id: 2,
					keys: ["档案室"],
					comment: "地点",
					content: "档案室在地下二层，只有一盏油灯。",
					enabled: true,
				},
				{
					id: 3,
					keys: ["旧伤"],
					comment: "私密信息",
					content: "沈青的左手旧伤来自三年前的一场火。",
					enabled: true,
				},
			],
		},
		extensions: {
			depth_prompt: {
				prompt: "叙事保持第三人称限制视角。",
				depth: 4,
				role: "system",
			},
		},
	},
};

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("复杂卡导入后能开玩：导入成功提示、书架可见、进入游玩页能发出第一回合", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: "complex-card.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify(COMPLEX_CARD), "utf8"),
	});

	// 导入成功提示与自动进入游玩页。
	await expect(page.getByText("已导入角色卡「沈青」")).toBeVisible({
		timeout: 30_000,
	});
	await page.waitForURL(/\/stories\/[^/]+\/play/);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	const match = /\/stories\/([^/]+)\/play/.exec(page.url());
	expect(match).not.toBeNull();
	const storyId = decodeURIComponent(match?.[1] ?? "");
	expect(storyId.length).toBeGreaterThan(0);

	// 开场白与多角色设定都进了故事。
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"沈青把最后一格抽屉推了回去",
	);

	// 回到书架能看到这张卡生成的故事。
	await page.getByTestId(NEXT_TESTIDS.navShelf).click();
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${storyId}`),
	).toBeVisible();

	// 回到故事页发第一回合，能读到回复。
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const before = await pathNodeCount(page, storyId);
	await sendTurn(page, storyId, "我推开档案室的木门，问那份卷宗是谁送来的。");
	expect(await pathNodeCount(page, storyId)).toBeGreaterThan(before + 1);
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"我推开档案室的木门",
	);
	await expectNoHorizontalOverflow(page);
});

test("回合失败后点重试能回到可继续状态，且不留重复用户楼层或半截助手楼层", async ({
	page,
}) => {
	const storyId = await createImportedStory(page, "重试端到端");
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	// 让第一次回合在服务端失败。
	let failed = false;
	await page.route(`**/api/stories/${storyId}/turns`, async (route) => {
		if (failed) {
			await route.continue();
			return;
		}
		failed = true;
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({
				error: { code: "internal", message: "模拟回合失败" },
			}),
		});
	});

	const floors = page.getByTestId(NEXT_TESTIDS.floorList);
	const nodesBefore = await pathNodeCount(page, storyId);
	await page
		.getByTestId(NEXT_TESTIDS.composerTextarea)
		.fill("我敲了敲门厅的铜铃。");
	await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();

	// 失败提示与重试按钮出现。
	const retryBtn = page.getByTestId(NEXT_TESTIDS.streamingRetryBtn);
	await expect(retryBtn).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId(NEXT_TESTIDS.streamingSection)).toContainText(
		"模拟回合失败",
	);

	// 失败没有落盘任何楼层。
	expect(await pathNodeCount(page, storyId)).toBe(nodesBefore);
	await expect(
		floors.locator('[data-role="user"]', { hasText: "我敲了敲门厅的铜铃。" }),
	).toHaveCount(0);

	// 点重试：这一次放行，回合完成。
	await retryBtn.click();
	await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(0, {
		timeout: 40_000,
	});
	await expect
		.poll(() => pathNodeCount(page, storyId), { timeout: 40_000 })
		.toBe(nodesBefore + 2);

	// 用户楼层只有一条，助手楼层也只有一条。
	await expect(
		floors.locator('[data-role="user"]', { hasText: "我敲了敲门厅的铜铃。" }),
	).toHaveCount(1);
	const assistantTexts = await floors
		.locator('[data-role="assistant"]')
		.allInnerTexts();
	expect(assistantTexts.filter((t) => t.trim().length > 0)).toHaveLength(
		assistantTexts.length,
	);

	// 回到可继续状态：还能再发一轮。
	await sendTurn(page, storyId, "我退到门边，等雾散一点。");
	expect(await pathNodeCount(page, storyId)).toBe(nodesBefore + 4);
	await expectNoHorizontalOverflow(page);
});

test("两条分支上分别设玩家锁值互不覆盖，刷新后读回一致", async ({ page }) => {
	const storyId = await createImportedStory(page, "分支玩家锁端到端");
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await sendTurn(page, storyId, "我先去门厅。");

	const assistant = await latestAssistantNodeId(page, storyId);
	// 分支 A 的叶子就是刚写出来的这条助手楼层。
	const branchALeaf = assistant;

	// 分支 A：在助手楼层上写一条锁定的状态。台账 schema 要求 scene 路径以 places 或 current 开头。
	const lockPath = ["scene", "current", "atmosphere"];
	const lockA = await page.request.post(
		`/api/stories/${storyId}/memory/state`,
		{
			data: { path: lockPath, value: "分支A-暴雨", locked: true },
		},
	);
	expect(lockA.ok()).toBeTruthy();

	// 造出分支 B：从同一父节点再 swipe 一条助手楼层，并切过去。
	const swiped = await page.request.post(`/api/nodes/${assistant}/swipe`, {
		data: { text: "分支B：雨已经停了。" },
	});
	expect(swiped.ok()).toBeTruthy();
	const head = (await (
		await page.request.get(`/api/stories/${storyId}/path`)
	).json()) as { headNodeId: string | null };
	expect(head.headNodeId).not.toBeNull();

	// 分支 B 上写另一条锁定值。
	const lockB = await page.request.post(
		`/api/stories/${storyId}/memory/state`,
		{
			data: { path: lockPath, value: "分支B-小雨", locked: true },
		},
	);
	expect(lockB.ok()).toBeTruthy();

	// 分支 B 的当前值。
	const memB = (await (
		await page.request.get(`/api/stories/${storyId}/memory`)
	).json()) as {
		state: readonly {
			path: readonly string[];
			value: unknown;
			locked: boolean;
		}[];
	};
	const itemB = memB.state.find((s) => s.path.join("/") === lockPath.join("/"));
	expect(itemB?.value).toBe("分支B-小雨");
	expect(itemB?.locked).toBe(true);

	// 切回分支 A：锁值回到分支 A 的取值。
	const headA = await page.request.post(`/api/stories/${storyId}/head`, {
		data: { nodeId: branchALeaf },
	});
	expect(headA.ok()).toBeTruthy();
	const memA = (await (
		await page.request.get(`/api/stories/${storyId}/memory`)
	).json()) as {
		state: readonly {
			path: readonly string[];
			value: unknown;
			locked: boolean;
		}[];
	};
	const itemA = memA.state.find((s) => s.path.join("/") === lockPath.join("/"));
	expect(itemA?.value).toBe("分支A-暴雨");
	expect(itemA?.locked).toBe(true);

	// 刷新页面后读回一致（浏览器段）。
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`).click();
	const ledger = page.getByTestId(NEXT_TESTIDS.ledgerPanel);
	await expect(ledger).toBeVisible();
	await expect(ledger).toContainText("分支A-暴雨");
	await expect(ledger).not.toContainText("分支B-小雨");
	await expectNoHorizontalOverflow(page);
});
