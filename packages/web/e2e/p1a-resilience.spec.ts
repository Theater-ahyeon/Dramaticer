import { type Locator, type Page, expect, test } from "@playwright/test";
import {
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
} from "./helpers";

const SYNTHETIC_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description: "旧宅的守夜人，习惯在门厅点一盏灯。",
		first_mes: "门外的雨下了一整夜。",
		character_book: {
			name: "旧宅",
			entries: [
				{
					id: 1,
					keys: ["门厅"],
					comment: "门厅",
					content: "门厅的灯总是亮着，直到有人敲门。",
					enabled: true,
				},
			],
		},
	},
} as const;

interface BackgroundHealthPayload {
	readonly light?: "green" | "yellow" | "red";
	readonly paused: boolean;
	readonly failures: number;
	readonly failedNodeId: string | null;
	readonly failedFloorNo: number | null;
	readonly error: string | null;
	readonly pendingCount: number;
	readonly runningCount: number;
	readonly staleBranches?: readonly {
		readonly branchHeadId: string;
		readonly startNodeId: string;
		readonly branchStartNodeId?: string | null;
		readonly startFloorNo?: number | null;
		readonly onCurrentBranch?: boolean;
	}[];
	readonly activeReplay?: {
		readonly status: "staging" | "committed" | "failed";
		readonly failedNodeId?: string | null;
	} | null;
}

const FORBIDDEN_PRIMARY_KEYS = [
	"token",
	"budget-dropped",
	"missing-slot",
	"condition-false",
	"mvu.",
	"note_prompt",
	"turnmode",
	"replay_generation",
	"branch_path_hash",
	"needs_replay",
	"exempt_replay",
	"staging",
	"committed",
	"failed",
	"deterministic",
	"llm",
	"nodeid",
] as const;

async function assertPrimaryUiClean(locator: Locator): Promise<void> {
	const raw = await locator.innerText();
	const text = raw.toLowerCase();
	for (const key of FORBIDDEN_PRIMARY_KEYS) {
		expect(text, `一级界面不应暴露英文内部键 ${key}`).not.toContain(key);
	}
}

async function discoverFakeOrigin(page: Page): Promise<string> {
	const res = await page.request.get("/api/channels");
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as {
		readonly channels: readonly {
			readonly id: string;
			readonly baseUrl: string;
		}[];
	};
	const bg = body.channels.find((channel) => channel.id === "background");
	expect(bg).toBeDefined();
	return new URL((bg as { readonly baseUrl: string }).baseUrl).origin;
}

async function setFakeBackgroundRule(
	page: Page,
	fakeOrigin: string,
	rule: {
		readonly mode: "ok" | "fail-all" | "fail-match";
		readonly status?: number;
		readonly message?: string;
		readonly patterns?: readonly string[];
	},
): Promise<void> {
	const res = await page.request.post(`${fakeOrigin}/__control/background`, {
		data: rule,
	});
	expect(res.ok()).toBe(true);
}

async function createStoryViaUi(page: Page, title: string): Promise<string> {
	await page.getByRole("button", { name: "＋ 新建故事" }).click();
	const dialog = page.getByRole("dialog", { name: "新建故事" });
	await expect(dialog).toBeVisible();
	await dialog.getByLabel("角色卡文件").setInputFiles({
		name: "synthetic-card.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify(SYNTHETIC_CARD), "utf8"),
	});
	await dialog.getByLabel("标题").fill(title);
	await dialog.getByRole("button", { name: "开始" }).click();
	await expect(page).toHaveURL(/\/stories\/([^/]+)\/play/);
	await expect(page.locator('[data-view="play"]')).toBeVisible();
	const match = /\/stories\/([^/]+)\/play/.exec(page.url());
	expect(match).not.toBeNull();
	return (match as RegExpExecArray)[1];
}

async function openDock(page: Page): Promise<void> {
	const opener = page.locator(".dockbtn");
	const dockWrap = page.locator(".dockwrap");
	const alreadyOpen = await dockWrap.evaluate((el) =>
		el.classList.contains("open"),
	);
	if ((await opener.isVisible()) && !alreadyOpen) {
		await opener.click();
		await expect(dockWrap).toHaveClass(/open/);
	}
	await expect(page.locator("#dock")).toBeVisible();
}

async function closeDockIfMobile(page: Page): Promise<void> {
	const closer = page.locator(".dockclose");
	if (await closer.isVisible()) {
		await closer.click();
		await expect(page.locator(".dockwrap")).not.toHaveClass(/open/);
	}
}

async function sendTurnViaUi(page: Page, text: string): Promise<void> {
	const assistantFloors = page.locator('#script article.flr[id^="floor-"]');
	const beforeCount = await assistantFloors.count();
	const input = page.locator(".say textarea");
	await input.fill(text);
	await page.getByRole("button", { name: "发送" }).click();
	await expect(assistantFloors).toHaveCount(beforeCount + 1, {
		timeout: 60_000,
	});
	await expect(page.getByRole("button", { name: "停下" })).toHaveCount(0, {
		timeout: 60_000,
	});
	await input.blur();
}

async function goViaRail(page: Page, label: string): Promise<void> {
	await closeDockIfMobile(page);
	const input = page.locator(".say textarea");
	if ((await input.count()) > 0) {
		await input.blur();
	}
	const direct = page
		.locator("nav.rail")
		.getByRole("link", { name: new RegExp(label) })
		.first();
	if ((await direct.count()) > 0 && (await direct.isVisible())) {
		await direct.click();
		return;
	}
	await page.locator("nav.rail .toolsbtn").click();
	await page
		.locator(".toolmenu")
		.getByRole("menuitem", { name: new RegExp(label) })
		.first()
		.click();
}

async function pollHealth(
	page: Page,
	storyId: string,
	predicate: (health: BackgroundHealthPayload) => boolean,
): Promise<BackgroundHealthPayload> {
	let latest: BackgroundHealthPayload | null = null;
	await expect
		.poll(
			async () => {
				const res = await page.request
					.get(`/api/stories/${storyId}/background/health`)
					.catch(() => null);
				if (res === null || !res.ok()) return false;
				latest = (await res.json()) as BackgroundHealthPayload;
				return predicate(latest);
			},
			{ timeout: 30_000 },
		)
		.toBe(true);
	return latest as BackgroundHealthPayload;
}

async function reloadAndWaitForHealth(
	page: Page,
	storyId: string,
): Promise<void> {
	const waitHealth = page.waitForResponse((response) => {
		const pathname = new URL(response.url()).pathname;
		return (
			pathname.endsWith(`/api/stories/${storyId}/bootstrap`) ||
			pathname.endsWith(`/api/stories/${storyId}/background/health`)
		);
	});
	await page.reload();
	expect((await waitHealth).ok()).toBe(true);
	await expect(page.locator('[data-view="play"]')).toBeVisible();
}

async function captureMemoryBaseline(
	page: Page,
	storyId: string,
): Promise<{
	readonly situationText: string;
	readonly stateRowsText: string;
	readonly timelineCount: number;
	readonly timelineText: string;
}> {
	await goViaRail(page, "记忆");
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/memory`));
	const memoryView = page.locator('[data-view="memory"]');
	await expect(memoryView).toBeVisible();

	await memoryView.getByRole("tab", { name: "此刻局面" }).click();
	const situation = memoryView.locator(".situation");
	await expect(situation).toBeVisible();
	const situationText = await situation.innerText();
	const stateRowsText = await memoryView.locator("table.tbl").innerText();
	await assertPrimaryUiClean(memoryView);
	await expectNoHorizontalOverflow(page);

	await memoryView.getByRole("tab", { name: "时间线" }).click();
	const timelineSpine = memoryView.locator(".spine");
	await expect(timelineSpine).toBeVisible();
	const timelineCount = await timelineSpine.locator("details").count();
	const timelineText = await timelineSpine.innerText();
	await assertPrimaryUiClean(memoryView);
	await expectNoHorizontalOverflow(page);

	return { situationText, stateRowsText, timelineCount, timelineText };
}

test.describe("P1-a 后台健康灯、连续失败横幅与共享祖先安全重放", () => {
	let fakeOrigin = "";

	test.beforeEach(async ({ page }) => {
		await login(page);
		fakeOrigin = await discoverFakeOrigin(page);
		await setFakeBackgroundRule(page, fakeOrigin, { mode: "ok" });
	});

	test.afterEach(async ({ page }) => {
		if (fakeOrigin !== "") {
			await setFakeBackgroundRule(page, fakeOrigin, { mode: "ok" });
		}
	});

	test("后台连续失败横幅、Dock 红灯定位失败楼层、前台不阻塞与 0-LLM 确定性重算", async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const storyId = await createStoryViaUi(page, `后台韧性-${Date.now()}`);
		await pollHealth(
			page,
			storyId,
			(h) =>
				h.light === "green" && h.pendingCount === 0 && h.runningCount === 0,
		);
		await setFakeBackgroundRule(page, fakeOrigin, {
			mode: "fail-all",
			status: 402,
			message: "402 后台渠道额度不足",
		});

		const paddingLines = [
			"长廊尽头的油灯在雨夜里轻轻晃动，木地板发出细碎响声。",
			"我沿着墙边缓缓走过，留意每一扇紧闭房门前的积水脚印。",
			"窗外雨势未歇，风声夹着远处钟摆的回响穿进门厅。",
		].join("\n");

		for (let i = 1; i <= 5; i += 1) {
			await sendTurnViaUi(
				page,
				`第${i}轮长段输入：检查门厅灯盏。\n${paddingLines}`,
			);
		}

		await pollHealth(
			page,
			storyId,
			(h) =>
				h.paused === true &&
				h.light === "red" &&
				h.failures >= 3 &&
				h.runningCount === 0 &&
				h.failedNodeId !== null,
		);

		// 前台仍可正常继续发言，不受后台连续失败阻塞
		await sendTurnViaUi(page, "后台暂停后继续前台对话：我点燃随身火折子。");

		const health = await pollHealth(
			page,
			storyId,
			(h) =>
				h.paused === true &&
				h.light === "red" &&
				h.failures >= 3 &&
				h.runningCount === 0 &&
				h.failedNodeId !== null,
		);
		const failedNodeId = health.failedNodeId as string;

		await reloadAndWaitForHealth(page, storyId);

		const notice = page.locator(".bgnotice");
		await expect(notice).toBeVisible();
		await expect(notice).toContainText("后台任务连续失败");
		await expect(notice).toContainText("402 后台渠道额度不足");
		await expect(
			notice.getByRole("button", { name: "定位失败楼层" }),
		).toBeVisible();
		await assertPrimaryUiClean(notice);

		await openDock(page);
		const dockHealth = page.locator("#dock .dock-health");
		await expect(dockHealth).toHaveClass(/is-red/);
		await expect(dockHealth.locator(".health-dot")).toHaveClass(/is-red/);
		await expect(dockHealth).toContainText("后台已暂停");
		await expect(dockHealth.locator(".dock-health-err")).toContainText(
			"402 后台渠道额度不足",
		);
		await assertPrimaryUiClean(page.locator("#dock"));
		await expectNoHorizontalOverflow(page);

		// 先把页面滚动到远离目标楼层的一端，确保定位点击真的触发滚动
		await closeDockIfMobile(page);
		const failedFloor = page.locator(`#floor-${failedNodeId}`);
		await expect(failedFloor).toBeVisible();
		const targetTop = await failedFloor.evaluate(
			(el) => el.getBoundingClientRect().top + window.scrollY,
		);
		const docHeight = await page.evaluate(
			() => document.documentElement.scrollHeight,
		);
		await page.evaluate(
			({ goBottom, maxH }) => window.scrollTo(0, goBottom ? maxH : 0),
			{ goBottom: targetTop < docHeight / 2, maxH: docHeight },
		);
		await expect(failedFloor).not.toBeInViewport();

		await openDock(page);
		await dockHealth.getByRole("button", { name: "定位失败楼层" }).click();
		await expect(page.locator(".dockwrap")).not.toHaveClass(/open/);
		await expect(page).toHaveURL(new RegExp(`node=${failedNodeId}`));
		await expect(failedFloor).toBeInViewport();

		// 触发 0-LLM 确定性重算：应成功提交且未解决的 LLM 失败仍保持红灯
		await openDock(page);
		const replayWait = page.waitForResponse(
			(res) =>
				res.url().endsWith(`/api/stories/${storyId}/background/replay`) &&
				res.request().method() === "POST",
		);
		await dockHealth.getByRole("button", { name: "重新计算" }).click();
		const replayRes = await replayWait;
		expect(replayRes.status()).toBe(200);
		const replayJson = (await replayRes.json()) as {
			readonly status: string;
			readonly mode: string;
		};
		expect(replayJson.status).toBe("committed");
		expect(replayJson.mode).toBe("deterministic");

		await expect(dockHealth).toHaveClass(/is-red/);
		await assertPrimaryUiClean(page.locator('[data-view="play"]'));
		await expectNoHorizontalOverflow(page);
	});

	test("分叉树共享祖先 N-LLM 重放（中途失败隔离、兄弟分支 stale 提示与切过去重放恢复绿灯）", async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const storyId = await createStoryViaUi(page, `分叉重放-${Date.now()}`);

		// 1. 首轮正常完成，确认初始绿灯
		await sendTurnViaUi(page, "开篇定锚：我推开茶馆木门。");
		await pollHealth(
			page,
			storyId,
			(h) =>
				h.light === "green" && h.pendingCount === 0 && h.runningCount === 0,
		);

		// 2. 在共享祖先 A2 注入失败，并从 A2 分出成功兄弟分支 A_B 使 A2 落定为 failed
		await setFakeBackgroundRule(page, fakeOrigin, {
			mode: "fail-match",
			patterns: ["祖先节点失败标记"],
			status: 402,
			message: "402 祖先楼层后台失败",
		});
		await sendTurnViaUi(page, "祖先节点失败标记：我在柜台发现铜钥匙。");
		const ancestorId = await latestAssistantNodeId(page, storyId);

		await sendTurnViaUi(page, "旁支探索：我推开后门走向院子。");
		await pollHealth(
			page,
			storyId,
			(h) =>
				h.pendingCount === 0 &&
				h.runningCount === 0 &&
				h.light === "red" &&
				h.failedNodeId === ancestorId,
		);

		// 3. 回到共享祖先 A2 分叉创建主线 A_A1、A_A2
		const ancestorActs = page.locator(
			`.flr-acts[data-node-id="${ancestorId}"]`,
		);
		await ancestorActs.locator(".flr-more-btn").click();
		await ancestorActs.getByRole("menuitem", { name: "从这里分支" }).click();
		await expect(page.locator("#script")).not.toContainText("旁支探索");

		await sendTurnViaUi(page, "主线推进：我走近柜台检查锁孔。");
		await sendTurnViaUi(page, "主线中途失败标记：镜子里多了一个影子。");
		const aA2Id = await latestAssistantNodeId(page, storyId);

		await pollHealth(
			page,
			storyId,
			(h) =>
				h.pendingCount === 0 &&
				h.runningCount === 0 &&
				h.light === "red" &&
				h.failedNodeId === ancestorId,
		);

		// 4. 采集重放前已提交记忆基线
		const baseline = await captureMemoryBaseline(page, storyId);
		await goViaRail(page, "故事");
		await expect(page.locator('[data-view="play"]')).toBeVisible();

		// 5. 注入重放中途失败（A_A2 抛出 503），验证 staging/failed 不污染已提交记忆
		await setFakeBackgroundRule(page, fakeOrigin, {
			mode: "fail-match",
			patterns: ["主线中途失败标记"],
			status: 503,
			message: "503 模拟重放中途失败",
		});
		await openDock(page);
		const dockHealth = page.locator("#dock .dock-health");
		const midFailWait = page.waitForResponse(
			(res) =>
				res.url().endsWith(`/api/stories/${storyId}/background/replay`) &&
				res.request().method() === "POST",
		);
		await dockHealth.getByRole("button", { name: "重新提取" }).click();
		const midFailRes = await midFailWait;
		expect(midFailRes.status()).toBe(200);
		const midFailJson = (await midFailRes.json()) as {
			readonly status: string;
			readonly failedNodeId?: string | null;
		};
		expect(midFailJson.status).toBe("failed");
		expect(midFailJson.failedNodeId).toBe(aA2Id);

		await expect(dockHealth).toHaveClass(/is-red/);
		await expect(dockHealth.locator(".dock-health-err")).toContainText(
			"503 模拟重放中途失败",
		);

		const afterFailMemory = await captureMemoryBaseline(page, storyId);
		expect(afterFailMemory.situationText).toBe(baseline.situationText);
		expect(afterFailMemory.stateRowsText).toBe(baseline.stateRowsText);
		expect(afterFailMemory.timelineCount).toBe(baseline.timelineCount);
		expect(afterFailMemory.timelineText).toBe(baseline.timelineText);

		await goViaRail(page, "故事");
		await expect(page.locator('[data-view="play"]')).toBeVisible();

		// 6. 恢复后台渠道，先解开 A_A2 中途失败，再从共享祖先 A2 重放并把兄弟分支 A_B 标为待重放
		await setFakeBackgroundRule(page, fakeOrigin, { mode: "ok" });
		await openDock(page);

		const firstRecoverWait = page.waitForResponse(
			(res) =>
				res.url().endsWith(`/api/stories/${storyId}/background/replay`) &&
				res.request().method() === "POST",
		);
		await dockHealth.getByRole("button", { name: "重新提取" }).click();
		const firstRecoverRes = await firstRecoverWait;
		expect(firstRecoverRes.status()).toBe(200);
		expect(
			((await firstRecoverRes.json()) as { readonly status: string }).status,
		).toBe("committed");

		await pollHealth(
			page,
			storyId,
			(h) => h.light === "red" && h.failedNodeId === ancestorId,
		);

		const secondRecoverWait = page.waitForResponse(
			(res) =>
				res.url().endsWith(`/api/stories/${storyId}/background/replay`) &&
				res.request().method() === "POST",
		);
		await dockHealth.getByRole("button", { name: "重新提取" }).click();
		const secondRecoverRes = await secondRecoverWait;
		expect(secondRecoverRes.status()).toBe(200);
		expect(
			((await secondRecoverRes.json()) as { readonly status: string }).status,
		).toBe("committed");

		await expect(dockHealth).toHaveClass(/is-yellow/);
		await expect(dockHealth).toContainText("有待同步分支（1 条）");
		await expect(dockHealth).toContainText("分叉自第");
		await assertPrimaryUiClean(page.locator("#dock"));
		await expectNoHorizontalOverflow(page);

		// 7. 切到受影响兄弟分支 A_B，确认显示待重放提示后执行重放，健康灯恢复绿色
		await dockHealth.getByRole("button", { name: "切换查看" }).click();
		await expect(page.locator("#script")).toContainText(
			"旁支探索：我推开后门走向院子。",
		);

		await openDock(page);
		await expect(dockHealth).toHaveClass(/is-yellow/);
		await expect(dockHealth).toContainText("有待同步分支（1 条）");
		await expect(dockHealth).toContainText("当前分支");

		const siblingRecoverWait = page.waitForResponse(
			(res) =>
				res.url().endsWith(`/api/stories/${storyId}/background/replay`) &&
				res.request().method() === "POST",
		);
		await dockHealth.getByRole("button", { name: "重新提取" }).click();
		const siblingRecoverRes = await siblingRecoverWait;
		expect(siblingRecoverRes.status()).toBe(200);
		expect(
			((await siblingRecoverRes.json()) as { readonly status: string }).status,
		).toBe("committed");

		await expect(dockHealth).toHaveClass(/is-green/);
		await expect(dockHealth).toContainText("后台正常");
		await assertPrimaryUiClean(page.locator('[data-view="play"]'));
		await expectNoHorizontalOverflow(page);
	});
});
