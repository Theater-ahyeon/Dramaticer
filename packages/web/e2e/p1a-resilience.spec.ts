import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
	sendTurn,
} from "./helpers";

// 旧 v4 的 `#dock .dock-health` / `.bgnotice` 在新壳里不存在：健康状态改由
// `BackgroundHealthView` 接口与顶栏 `backgroundNotice`/`healthAlertBanner` 呈现，
// 后台重放走 `POST /api/stories/:id/background/replay`，台账记忆走 `/api/stories/:id/memory`。
interface StaleBranch {
	readonly branchHeadId: string;
	readonly startNodeId: string;
	readonly branchStartNodeId?: string | null;
	readonly onCurrentBranch?: boolean;
}

interface BackgroundHealthPayload {
	readonly light?: "green" | "yellow" | "red";
	readonly paused: boolean;
	readonly failures: number;
	readonly failedNodeId: string | null;
	readonly error: string | null;
	readonly pendingCount: number;
	readonly runningCount: number;
	readonly staleBranches?: readonly StaleBranch[];
}

interface ReplayResult {
	readonly status: string;
	readonly mode: string;
	readonly failedNodeId?: string | null;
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

async function resetFakeBackgroundRule(
	page: Page,
	fakeOrigin: string,
): Promise<void> {
	const res = await page.request.post(`${fakeOrigin}/__control/background`, {
		data: { mode: "ok" },
		headers: { connection: "close" },
	});
	expect(res.ok()).toBe(true);
	const state = await page.request.get(`${fakeOrigin}/__control/background`);
	expect(state.ok()).toBe(true);
	const rule = (await state.json()) as {
		readonly mode?: string;
		readonly patterns?: readonly string[];
	};
	expect(rule.mode).toBe("ok");
	expect(rule.patterns ?? []).toEqual([]);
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
				const res = await page.request.get(
					`/api/stories/${storyId}/background/health`,
				);
				if (!res.ok()) return false;
				latest = (await res.json()) as BackgroundHealthPayload;
				return predicate(latest);
			},
			{ timeout: 30_000 },
		)
		.toBe(true);
	return latest as BackgroundHealthPayload;
}

async function replay(
	page: Page,
	storyId: string,
	startNodeId: string,
	mode: "deterministic" | "llm",
): Promise<ReplayResult> {
	const res = await page.request.post(
		`/api/stories/${storyId}/background/replay`,
		{ data: { startNodeId, mode } },
	);
	expect(res.ok()).toBe(true);
	return (await res.json()) as ReplayResult;
}

async function memoryJson(page: Page, storyId: string): Promise<string> {
	const res = await page.request.get(`/api/stories/${storyId}/memory`);
	expect(res.ok()).toBe(true);
	return JSON.stringify(await res.json());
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
			await resetFakeBackgroundRule(page, fakeOrigin);
		}
	});

	test("后台连续失败横幅、失败楼层、前台不阻塞与 0-LLM 确定性重算", async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const storyId = await createImportedStory(page, `后台韧性-${Date.now()}`);
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		// 新导入故事会常驻 1 条 pending 的 director_plan（设计如此），初始健康基线看无失败、无运行中任务。
		await pollHealth(
			page,
			storyId,
			(h) =>
				h.paused === false &&
				h.failures === 0 &&
				h.runningCount === 0 &&
				h.activeReplay === null,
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
			await sendTurn(
				page,
				storyId,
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

		// 前台仍可正常继续发言，不受后台连续失败阻塞。
		await sendTurn(page, storyId, "后台暂停后继续前台对话：我点燃随身火折子。");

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

		// 刷新生效：顶栏健康横幅与后台连续失败横幅都出现。
		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		const notice = page.getByTestId(NEXT_TESTIDS.backgroundNotice);
		await expect(notice).toBeVisible();
		await expect(notice).toContainText("后台任务连续失败");
		await expect(notice).toContainText("402 后台渠道额度不足");
		const alert = page.getByTestId(NEXT_TESTIDS.healthAlertBanner);
		await expect(alert).toBeVisible();
		await expect(alert).toContainText("后台整理已暂停");

		// 失败的楼层确实在当前路径上。
		const path = (await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json()) as { nodes: readonly { id: string }[] };
		expect(path.nodes.some((node) => node.id === failedNodeId)).toBe(true);

		// 0-LLM 确定性重算：提交成功且未解决的 LLM 失败仍保持红灯。
		const deterministic = await replay(
			page,
			storyId,
			failedNodeId,
			"deterministic",
		);
		expect(deterministic.status).toBe("committed");
		expect(deterministic.mode).toBe("deterministic");
		const afterReplay = await pollHealth(
			page,
			storyId,
			(h) => h.runningCount === 0,
		);
		expect(afterReplay.light).toBe("red");
		await expectNoHorizontalOverflow(page);
	});

	test("分叉树共享祖先 N-LLM 重放（中途失败隔离、兄弟分支 stale 与切过去恢复绿灯）", async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const storyId = await createImportedStory(page, `分叉重放-${Date.now()}`);
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// 1. 首轮正常完成，确认初始绿灯
		await sendTurn(page, storyId, "开篇定锚：我推开茶馆木门。");
		await pollHealth(
			page,
			storyId,
			(h) =>
				h.paused === false &&
				h.failures === 0 &&
				h.runningCount === 0 &&
				h.activeReplay === null,
		);

		// 2. 在共享祖先注入失败，再分出成功兄弟分支，使祖先落定为 failed。
		await setFakeBackgroundRule(page, fakeOrigin, {
			mode: "fail-match",
			patterns: ["祖先节点失败标记"],
			status: 402,
			message: "402 祖先楼层后台失败",
		});
		await sendTurn(page, storyId, "祖先节点失败标记：我在柜台发现铜钥匙。");
		const ancestorId = await latestAssistantNodeId(page, storyId);
		await sendTurn(page, storyId, "旁支探索：我推开后门走向院子。");
		await pollHealth(
			page,
			storyId,
			(h) =>
				h.runningCount === 0 &&
				h.light === "red" &&
				h.failedNodeId === ancestorId,
		);

		// 3. 回到共享祖先分叉创建主线两楼（与原 v4 从楼层菜单「从这里分支」等价：切 head 后继续写）。
		const switched = await page.request.post(`/api/stories/${storyId}/head`, {
			data: { nodeId: ancestorId },
		});
		expect(switched.ok()).toBe(true);
		// 外部接口切了 head，重载让客户端与当前分支同步。
		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		await sendTurn(page, storyId, "主线推进：我走近柜台检查锁孔。");
		await sendTurn(page, storyId, "主线中途失败标记：镜子里多了一个影子。");
		const aA2Id = await latestAssistantNodeId(page, storyId);
		await pollHealth(
			page,
			storyId,
			(h) =>
				h.runningCount === 0 &&
				h.light === "red" &&
				h.failedNodeId === ancestorId,
		);

		// 4. 采集重放前已提交记忆基线
		const baseline = await memoryJson(page, storyId);

		// 5. 注入重放中途失败（A_A2 匹配 503）：staging/failed 不污染已提交记忆。
		await setFakeBackgroundRule(page, fakeOrigin, {
			mode: "fail-match",
			patterns: ["主线中途失败标记"],
			status: 503,
			message: "503 模拟重放中途失败",
		});
		const midFail = await replay(page, storyId, ancestorId, "llm");
		expect(midFail.status).toBe("failed");
		expect(midFail.failedNodeId).toBe(aA2Id);
		expect(await memoryJson(page, storyId)).toBe(baseline);

		// 6. 恢复渠道，从共享祖先重放：解开全部失败并把兄弟分支标为待重放。
		await setFakeBackgroundRule(page, fakeOrigin, { mode: "ok" });
		const recover = await replay(page, storyId, ancestorId, "llm");
		expect(recover.status).toBe("committed");

		const staleHealth = await pollHealth(
			page,
			storyId,
			(h) =>
				h.runningCount === 0 &&
				h.light !== "red" &&
				h.failedNodeId === null &&
				(h.staleBranches?.length ?? 0) === 1,
		);
		expect(staleHealth.light).toBe("yellow");
		const stale = (staleHealth.staleBranches as readonly StaleBranch[])[0];
		expect(stale).toBeDefined();
		await expectNoHorizontalOverflow(page);

		// 7. 切到受影响兄弟分支末端：确认看到旁支正文，再从该分支重放清除 stale。
		const toSibling = await page.request.post(`/api/stories/${storyId}/head`, {
			data: { nodeId: stale.branchHeadId },
		});
		expect(toSibling.ok()).toBe(true);
		const branchPath = (await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json()) as { nodes: readonly { raw: string }[] };
		expect(
			branchPath.nodes.some((node) =>
				node.raw.includes("旁支探索：我推开后门走向院子。"),
			),
		).toBe(true);

		const siblingRecover = await replay(
			page,
			storyId,
			stale.branchHeadId,
			"llm",
		);
		expect(siblingRecover.status).toBe("committed");
		const green = await pollHealth(
			page,
			storyId,
			(h) =>
				h.light !== "red" &&
				h.runningCount === 0 &&
				h.paused === false &&
				(h.staleBranches?.length ?? 0) === 0,
		);
		expect(green.paused).toBe(false);
		expect(green.failedNodeId).toBeNull();
		await expectNoHorizontalOverflow(page);
	});
});
