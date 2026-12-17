import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	expectNoHorizontalOverflow,
	login,
	openNewStoryPreview,
	readPreferenceCounts,
	totalNodeCount,
} from "./helpers";

interface FloorRequest {
	readonly mode?: string;
	readonly push?: string;
	readonly text?: string;
	readonly features?: Record<string, unknown>;
}

declare global {
	interface Window {
		__stageLog?: string[];
	}
}

const FLOOR_LIST = `[data-testid="${NEXT_TESTIDS.floorList}"]`;
const PLAY_VIEW = `[data-testid="${NEXT_TESTIDS.playView}"]`;

async function createStory(
	page: Page,
	id: string,
	title: string,
): Promise<void> {
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
}

/** 一楼固定的正文、场次与一条状态批注；标题和开销由真实回合补上。 */
function seedFirstFloor(storyId: string): string {
	const nodeId = `${storyId}-head`;
	const createdAt = new Date().toISOString();
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
		).run(
			nodeId,
			storyId,
			"门厅里只剩一盏灯。林雪把那封信推回桌面，说先别看。",
			createdAt,
		);
		db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
			nodeId,
			storyId,
		);
		db.prepare(
			`INSERT INTO scene_logs (node_id, story_id, beat, present, scene_ends, bits, conditions, states, quote_submitted, quote_verified, repairs, created_at, scene_card)
			 VALUES (?, ?, '试探', ?, 0, '[]', '[]', '[]', 0, 0, '[]', ?, ?)`,
		).run(
			nodeId,
			storyId,
			JSON.stringify(["林雪"]),
			createdAt,
			JSON.stringify({
				present: [{ who: "林雪", want: "确认门外是谁" }],
				change: "雨声停了",
			}),
		);
		db.prepare(
			`INSERT INTO state_diffs (story_id, node_id, ordinal, path, op, value, reason, source, created_at)
			 VALUES (?, ?, 0, ?, 'set', ?, '听到门后的脚步', 'settler', ?)`,
		).run(
			storyId,
			nodeId,
			JSON.stringify(["character", "林雪", "status"]),
			JSON.stringify("警觉"),
			createdAt,
		);
	} finally {
		db.close();
	}
	return nodeId;
}

/** 记录写作期间出现过的阶段；阶段条写完就消失，只在页面上观察。 */
async function observeStages(page: Page): Promise<void> {
	await page.evaluate((selector) => {
		window.__stageLog = [];
		const root = document.querySelector(selector);
		if (root === null) throw new Error("找不到流式区容器");
		const record = (): void => {
			const seen = window.__stageLog ?? [];
			for (const item of document.querySelectorAll(
				`${selector} [data-stage], ${selector} .next-stage`,
			)) {
				const text = (item.textContent ?? "").trim();
				if (text !== "" && !seen.includes(text)) seen.push(text);
			}
			window.__stageLog = seen;
		};
		new MutationObserver(record).observe(root, {
			childList: true,
			subtree: true,
			attributes: true,
			characterData: true,
		});
	}, PLAY_VIEW);
}

/** 读写作期间出现过的阶段；阶段条写完就消失，所以同时看现场和观察记录。 */
async function stageLog(page: Page): Promise<readonly string[]> {
	return page.evaluate((selector) => {
		const seen = window.__stageLog ?? [];
		for (const item of document.querySelectorAll(
			`${selector} [data-stage], ${selector} .next-stage`,
		)) {
			const text = (item.textContent ?? "").trim();
			if (text !== "" && !seen.includes(text)) seen.push(text);
		}
		window.__stageLog = seen;
		return seen;
	}, PLAY_VIEW);
}

async function resetStageLog(page: Page): Promise<void> {
	await page.evaluate(() => {
		window.__stageLog = [];
	});
}

async function assistantFloorCount(page: Page): Promise<number> {
	return page.locator(`${FLOOR_LIST} [data-role="assistant"]`).count();
}

test.describe("故事页：正文与输入台", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("推进三档、写法进度与重写原因在桌面和手机上都能用", async ({ page }) => {
		const stamp = Date.now();
		const title = `夜航手记 ${stamp}`;
		const storyId = `e2e-v4-story-${stamp}`;
		await createStory(page, storyId, title);
		seedFirstFloor(storyId);

		const turnBodies: FloorRequest[] = [];
		const rerollBodies: unknown[] = [];
		page.on("request", (request) => {
			if (request.method() !== "POST") return;
			const path = new URL(request.url()).pathname;
			if (path === `/api/stories/${storyId}/turns`) {
				turnBodies.push(request.postDataJSON() as FloorRequest);
			}
			if (path.endsWith("/regenerate")) {
				rerollBodies.push(request.postDataJSON());
			}
		});

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator(FLOOR_LIST)).toBeVisible();

		// 书页式正文与场次条（人话，不显示内部路径）。
		await expect(page.locator(FLOOR_LIST)).toContainText("门厅里只剩一盏灯");
		await expect(page.locator(FLOOR_LIST)).toContainText("林雪");
		await expectNoHorizontalOverflow(page);
		await observeStages(page);

		// 继续生成的步长在「继续生成 ▾」弹出菜单里单选，点选即发出。
		const pushWith = async (label: string) => {
			await page.getByTestId(NEXT_TESTIDS.composerContinueBtn).click();
			await page.getByRole("button", { name: label, exact: true }).click();
		};
		const before = await assistantFloorCount(page);

		// 快速写法：继续生成「本场」把档位带进请求。
		await resetStageLog(page);
		await pushWith("本场");
		await expect
			.poll(() => assistantFloorCount(page), { timeout: 60_000 })
			.toBe(before + 1);
		expect(turnBodies.at(-1)).toMatchObject({
			mode: "fast",
			push: "quick",
		});
		// 开销数字只在检视器里。
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page
			.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}inspector`),
		).toContainText("120");
		await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();

		// 规划写法：未手动开启 native.plan-mode 时拒绝写入，手动启用后请求带 plan。
		const rejectedPlan = await page.request.put(
			`/api/stories/${storyId}/settings`,
			{
				data: { turnMode: "plan" },
			},
		);
		expect(rejectedPlan.status()).toBe(400);
		const enabledPlanPlugin = await page.request.put(
			`/api/stories/${storyId}/plugins`,
			{
				data: { switches: { "native.plan-mode": true } },
			},
		);
		expect(enabledPlanPlugin.ok()).toBe(true);
		await page.request.put(`/api/stories/${storyId}/settings`, {
			data: { turnMode: "plan" },
		});
		await page.reload();
		await expect(
			page.getByTestId(NEXT_TESTIDS.composerContinueBtn),
		).toBeVisible();
		await observeStages(page);
		await resetStageLog(page);
		// 写作台可先于正文恢复，必须确认重载前的楼层已经读回。
		const beforePlan = before + 1;
		await expect.poll(() => assistantFloorCount(page)).toBe(beforePlan);
		await pushWith("跳转");
		await expect
			.poll(() => assistantFloorCount(page), { timeout: 60_000 })
			.toBe(beforePlan + 1);
		expect(turnBodies.at(-1)).toMatchObject({
			mode: "plan",
			push: "jump",
		});

		// 深度写法：请求带 deep。
		await page.request.put(`/api/stories/${storyId}/settings`, {
			data: { turnMode: "deep" },
		});
		await page.reload();
		await expect(
			page.getByTestId(NEXT_TESTIDS.composerContinueBtn),
		).toBeVisible();
		await observeStages(page);
		await resetStageLog(page);
		const beforeDeep = beforePlan + 1;
		await expect.poll(() => assistantFloorCount(page)).toBe(beforeDeep);
		await pushWith("单段");
		await expect
			.poll(() => assistantFloorCount(page), { timeout: 60_000 })
			.toBe(beforeDeep + 1);
		expect(turnBodies.at(-1)).toMatchObject({
			mode: "deep",
			push: "advance",
		});

		// 重写：原因带进请求，也写进偏好信号（末楼已有真实回合楼层）。
		const beforeReroll = await totalNodeCount(page, storyId);
		await page.getByTestId(NEXT_TESTIDS.floorRerollBtn).last().click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.floorRerollMenu).first(),
		).toBeVisible();
		await page
			.getByTestId(`${NEXT_TESTIDS.floorRerollOptionPrefix}too-short`)
			.click();
		await expect
			.poll(() => rerollBodies.length, { timeout: 30_000 })
			.toBeGreaterThan(0);
		expect(rerollBodies.at(-1)).toMatchObject({
			reason: "too-short",
			expectedHeadId: expect.any(String),
			expectedRevision: expect.any(Number),
		});
		await expect
			.poll(() => readPreferenceCounts(storyId).get("swipe") ?? 0, {
				timeout: 30_000,
			})
			.toBe(1);
		await expect
			.poll(() => totalNodeCount(page, storyId), { timeout: 60_000 })
			.toBeGreaterThan(beforeReroll);
	});

	test("手机 375px 单手可用，桌面 1440px 正文居中", async ({ page }) => {
		const stamp = Date.now();
		const storyId = `e2e-v4-layout-${stamp}`;
		await createStory(page, storyId, `排版 ${stamp}`);
		seedFirstFloor(storyId);

		// 桌面：正文可见且每行字数在可读区间。
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/stories/${storyId}/play`);
		const prose = page
			.locator(
				`${FLOOR_LIST} [data-testid^="${NEXT_TESTIDS.floorRichBodyPrefix}"]`,
			)
			.first();
		await expect(prose).toBeVisible();
		const proseBox = await prose.boundingBox();
		const fontSize = await prose.evaluate((el) =>
			Number.parseFloat(getComputedStyle(el).fontSize),
		);
		const perLine = (proseBox?.width ?? 0) / fontSize;
		expect(perLine).toBeGreaterThanOrEqual(20);
		expect(perLine).toBeLessThanOrEqual(60);

		// 手机：无横向溢出，输入台在视口内，主按钮够大。
		await page.setViewportSize({ width: 375, height: 667 });
		await page.goto(`/stories/${storyId}/play`);
		await expectNoHorizontalOverflow(page);
		const continueBox = await page
			.getByTestId(NEXT_TESTIDS.composerContinueBtn)
			.boundingBox();
		expect(continueBox?.height ?? 0).toBeGreaterThanOrEqual(32);
		expect(
			(continueBox?.y ?? 0) + (continueBox?.height ?? 0),
		).toBeLessThanOrEqual(667);
		await page.getByTestId(NEXT_TESTIDS.composerTextarea).fill("看看门外");
		await expect(page.getByTestId(NEXT_TESTIDS.composerSendBtn)).toBeVisible();
		await page.getByTestId(NEXT_TESTIDS.composerTextarea).fill("");
	});

	test("本轮临时开关只随下一次发送，发完清空", async ({ page }) => {
		const stamp = Date.now();
		const storyId = `e2e-v4-once-${stamp}`;
		await createStory(page, storyId, `本轮 ${stamp}`);
		seedFirstFloor(storyId);
		const bodies: FloorRequest[] = [];
		page.on("request", (request) => {
			if (
				request.method() === "POST" &&
				new URL(request.url()).pathname === `/api/stories/${storyId}/turns`
			) {
				bodies.push(request.postDataJSON() as FloorRequest);
			}
		});
		await page.goto(`/stories/${storyId}/play`);
		// 现行壳把「本轮临时开关」收在写作台的发送类型里：OOC 回合按本轮生效。
		await page
			.getByTestId(NEXT_TESTIDS.composerSendKindSelect)
			.selectOption("ooc");
		await page
			.getByTestId(NEXT_TESTIDS.composerTextarea)
			.fill("这一轮换个写法。");
		const before = await assistantFloorCount(page);
		await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
		await expect
			.poll(() => assistantFloorCount(page), { timeout: 60_000 })
			.toBe(before + 1);
		expect(bodies.at(-1)?.text).toBe("这一轮换个写法。");
	});

	test("书架新建空白故事后能直接开玩，刷新后仍可读", async ({ page }) => {
		await page.goto("/");
		await openNewStoryPreview(page);
		const title = `开局校准跳过-${Date.now()}`;
		await page.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle).fill(title);
		await page.getByTestId(NEXT_TESTIDS.shelfNewStorySubmit).click();
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);
		await expect(page.locator(PLAY_VIEW)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.composerTextarea)).toBeVisible();

		await page.reload();
		await expect(page.locator(PLAY_VIEW)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.composerTextarea)).toBeVisible();
	});
});
