import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import {
	DB_PATH,
	expectNoHorizontalOverflow,
	login,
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
	await page.evaluate(() => {
		window.__stageLog = [];
		const script = document.querySelector("#script");
		if (script === null) throw new Error("找不到正文容器");
		const record = (): void => {
			const seen = window.__stageLog ?? [];
			for (const item of document.querySelectorAll("#script .stages span.on")) {
				const text = (item.textContent ?? "").trim();
				if (text !== "" && !seen.includes(text)) seen.push(text);
			}
			window.__stageLog = seen;
		};
		new MutationObserver(record).observe(script, {
			childList: true,
			subtree: true,
			attributes: true,
			characterData: true,
		});
	});
}

/** 读写作期间出现过的阶段；阶段条写完就消失，所以同时看现场和观察记录。 */
async function stageLog(page: Page): Promise<readonly string[]> {
	return page.evaluate(() => {
		const seen = window.__stageLog ?? [];
		for (const item of document.querySelectorAll("#script .stages span.on")) {
			const text = (item.textContent ?? "").trim();
			if (text !== "" && !seen.includes(text)) seen.push(text);
		}
		window.__stageLog = seen;
		return seen;
	});
}

async function resetStageLog(page: Page): Promise<void> {
	await page.evaluate(() => {
		window.__stageLog = [];
	});
}

test.describe("故事页：正文、批注与输入台", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("推进三档、写法进度、重写原因与批注开关在桌面和手机上都能用", async ({
		page,
	}) => {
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
		await expect(page.locator('[data-view="play"]')).toBeVisible();

		// 桌面端侧边记录直接可见；手机端收在「＋」里。侧边记录默认关，这里打开。
		const notesToggle = page.locator(".cmp .tog", { hasText: "侧边记录" });
		if (!(await notesToggle.isVisible())) {
			await page.getByRole("button", { name: "本轮选项" }).click();
		}
		await expect(notesToggle).toHaveAttribute("aria-pressed", "false");
		await notesToggle.click();

		// 书页式正文、场次条与页边批注（人话，不显示内部路径）。
		await expect(page.locator(".sheet-head h1")).toHaveText(title);
		await expect(page.locator("#script .prose p").first()).toContainText(
			"门厅里只剩一盏灯",
		);
		await expect(page.locator(".slate").first()).toContainText("第 1 场");
		await expect(page.locator(".slate").first()).toContainText("在场：林雪");
		// 手机上批注按楼折叠，这里只确认有批注且是人话。
		await expect(page.locator(".notes .note").first()).toBeAttached();
		await expect(page.locator(".notes").first()).not.toContainText(" · status");
		await expect(page.locator(".notes .fno").first()).toHaveText("第 1 楼");
		await expectNoHorizontalOverflow(page);
		await observeStages(page);

		// 继续生成的步长在下拉里单选切换（防误触，不直接发请求），点主按钮才发出。
		const pushWith = async (label: string) => {
			await page.getByRole("button", { name: "选择生成步长与方向" }).click();
			await page
				.getByRole("menuitemradio", { name: new RegExp(`^${label}`) })
				.click();
			await page.getByRole("button", { name: /^继续生成/ }).click();
		};
		const committed = page
			.locator(".notes .fno")
			.filter({ hasText: /^第 \d+ 楼$/ });

		// 快速写法：继续生成「本场」把档位带进请求，等待期间显示正文进度。
		await resetStageLog(page);
		await pushWith("本场");
		await expect
			.poll(() => stageLog(page), { timeout: 30_000 })
			.toEqual(expect.arrayContaining(["写正文"]));
		await expect(committed).toHaveCount(2, { timeout: 60_000 });
		expect(turnBodies.at(-1)).toMatchObject({
			mode: "fast",
			push: "quick",
		});
		// 开销数字只在检视器里。
		await page.keyboard.press("Control+.");
		const spent = page
			.getByRole("dialog", { name: "检视器" })
			.getByRole("region", { name: "本轮" });
		await expect(spent).toContainText("120");
		await expect(spent).toContainText("40");
		await page.keyboard.press("Escape");

		// 规划写法：未手动开启 native.plan-mode 时拒绝写入，手动启用后请求带 plan，进度按挑记忆、角色意图、定计划依次出现。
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
			page.getByRole("button", { name: "选择生成步长与方向" }),
		).toBeVisible();
		await observeStages(page);
		await resetStageLog(page);
		await pushWith("跳转");
		await expect
			.poll(() => stageLog(page), { timeout: 30_000 })
			.toEqual(
				expect.arrayContaining(["挑记忆", "角色意图", "定计划", "正文"]),
			);
		await expect(committed).toHaveCount(3, { timeout: 60_000 });
		expect(turnBodies.at(-1)).toMatchObject({
			mode: "plan",
			push: "jump",
		});

		// 深度写法：同样在设置里选，请求带 deep，自查项与阶段都随进度出现。
		await page.request.put(`/api/stories/${storyId}/settings`, {
			data: { turnMode: "deep" },
		});
		await page.reload();
		await expect(
			page.getByRole("button", { name: "选择生成步长与方向" }),
		).toBeVisible();
		await observeStages(page);
		await resetStageLog(page);
		await pushWith("单段");
		await expect
			.poll(() => stageLog(page), { timeout: 30_000 })
			.toEqual(expect.arrayContaining(["起草", "自查"]));
		await expect(committed).toHaveCount(4, { timeout: 60_000 });
		expect(turnBodies.at(-1)).toMatchObject({
			mode: "deep",
			push: "advance",
		});

		// 重写：原因带进请求，也写进偏好信号。
		const before = await totalNodeCount(page, storyId);
		await page.getByRole("button", { name: "重写", exact: true }).click();
		await expect(page.locator(".why")).toBeVisible();
		await page.locator(".why .chip", { hasText: "太短" }).click();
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
			.toBeGreaterThan(before);

		// 侧边记录整体关闭后再打开，正文仍然可读。
		if (!(await notesToggle.isVisible())) {
			await page.getByRole("button", { name: "本轮选项" }).click();
		}
		await expect(notesToggle).toHaveAttribute("aria-pressed", "true");
		await notesToggle.click();
		await expect(page.locator("#sheet")).toHaveClass(/nonotes/);
		await expect(page.locator(".notes").first()).toBeHidden();
		await expect(page.locator("#script .prose p").first()).toBeVisible();
		await expectNoHorizontalOverflow(page);
		await notesToggle.click();
		await expect(page.locator("#sheet")).not.toHaveClass(/nonotes/);
		await expect(page.locator(".notes").first()).toBeVisible();
	});

	test("手机 375px 单手可用，桌面 1440px 正文居中、批注在页边、停靠栏常驻", async ({
		page,
	}) => {
		const stamp = Date.now();
		const storyId = `e2e-v4-layout-${stamp}`;
		await createStory(page, storyId, `排版 ${stamp}`);
		seedFirstFloor(storyId);
		// 这个用例检查批注的排版，先把批注打开（默认关）。
		await page.addInitScript(() =>
			localStorage.setItem("dramaticer.notes", "on"),
		);

		// 桌面：正文一栏居中，批注在正文右边，停靠栏在书页右侧且不用滚动就能看到。
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/stories/${storyId}/play`);
		const prose = page.locator("#script .prose").first();
		await expect(prose).toBeVisible();
		const proseBox = await prose.boundingBox();
		const noteBox = await page.locator(".notes").first().boundingBox();
		const sheetBox = await page.locator("#sheet").boundingBox();
		const dockBox = await page.locator("#dock").boundingBox();
		expect(noteBox?.x ?? 0).toBeGreaterThan(
			(proseBox?.x ?? 0) + (proseBox?.width ?? 0),
		);
		expect(dockBox?.x ?? 0).toBeGreaterThan(
			(sheetBox?.x ?? 0) + (sheetBox?.width ?? 0),
		);
		expect(dockBox?.y ?? 900).toBeLessThan(900);
		await expect(page.locator(".dockbtn")).toBeHidden();
		await expect(page.locator(".notes .note").first()).toBeVisible();
		const fontSize = await page
			.locator("#script .prose p")
			.first()
			.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
		const perLine = (proseBox?.width ?? 0) / fontSize;
		expect(perLine).toBeGreaterThanOrEqual(30);
		expect(perLine).toBeLessThanOrEqual(46);

		// 手机：批注折叠成楼末的小标记，点开才展开。
		await page.setViewportSize({ width: 375, height: 667 });
		await page.goto(`/stories/${storyId}/play`);
		await expectNoHorizontalOverflow(page);
		const note = page.locator(".notes .note").first();
		const mark = page.locator(".nmark").first();
		await expect(note).toBeHidden();
		await mark.click();
		await expect(mark).toHaveAttribute("aria-expanded", "true");
		await expect(note).toBeVisible();

		// 输入台在屏幕里、在底部导航之上，主要按钮都够大。
		const cmpBox = await page.locator(".cmp").boundingBox();
		const railBox = await page.locator(".rail").boundingBox();
		expect((cmpBox?.y ?? 0) + (cmpBox?.height ?? 0)).toBeLessThanOrEqual(
			railBox?.y ?? 0,
		);
		// 空着时主按钮是继续生成，有字时变成发送。
		const pushBox = await page
			.getByRole("button", { name: /^继续生成/ })
			.boundingBox();
		expect(pushBox?.height ?? 0).toBeGreaterThanOrEqual(44);
		await page.locator(".say textarea").fill("看看门外");
		const sendBox = await page
			.getByRole("button", { name: "发送" })
			.boundingBox();
		expect(sendBox?.height ?? 0).toBeGreaterThanOrEqual(44);
		await page.locator(".say textarea").fill("");

		// 打字时收起底部导航，输入台贴到底部。
		await page.locator(".say textarea").focus();
		await expect(page.locator(".rail")).toBeHidden();
		const typingBox = await page.locator(".cmp").boundingBox();
		expect((typingBox?.y ?? 0) + (typingBox?.height ?? 0)).toBeLessThanOrEqual(
			667,
		);
		await page.locator(".say textarea").blur();

		// 每楼「上下文」直接打开「本轮上下文全文」弹窗；停靠栏是底部抽屉，从顶上按钮打开，拉手或 Esc 收起。
		const drawer = page.locator(".dockwrap");
		await expect(page.locator("#dock")).toBeHidden();
		const moreBtn = page.locator(".flr-more-btn").first();
		if (await moreBtn.isVisible()) {
			await moreBtn.click();
		}
		await page
			.getByRole("button", { name: "上下文", exact: true })
			.first()
			.click();
		const contextModal = page.getByRole("dialog", { name: "本轮上下文全文" });
		await expect(contextModal).toBeVisible();
		await contextModal.getByRole("button", { name: "关闭" }).click();
		await expect(contextModal).toHaveCount(0);

		await page.locator(".dockbtn").click();
		await expect(drawer).toHaveClass(/open/);
		await expect(page.locator("#dock")).toBeVisible();
		await page.locator("#dock").getByRole("tab", { name: "上下文" }).click();
		await expect(
			page.locator("#dock").getByRole("tab", { name: "上下文" }),
		).toHaveAttribute("aria-selected", "true");
		await page.getByRole("button", { name: "收起停靠栏" }).click();
		await expect(page.locator("#dock")).toBeHidden();
		await page.locator(".dockbtn").click();
		await expect(page.locator("#dock")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.locator("#dock")).toBeHidden();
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
		await page.getByRole("button", { name: "本轮选项" }).click();
		const once = page.locator(".once");
		const tools = once.getByRole("button", { name: "工具查阅" });
		await expect(tools).toHaveAttribute("aria-pressed", "true");
		await tools.click();
		await expect(tools).toHaveAttribute("aria-pressed", "false");
		await expect(once.locator(".once-title")).toHaveText(
			"本轮开关 · 改了 1 项",
		);

		const push = page.getByRole("button", { name: /^继续生成/ });
		const committed = page
			.locator(".notes .fno")
			.filter({ hasText: /^第 \d+ 楼$/ });
		await push.click();
		await expect(committed).toHaveCount(2, { timeout: 60_000 });
		expect(bodies.at(-1)?.features).toEqual({ tools: false });
		await expect(once.locator(".once-title")).toHaveText("本轮开关");

		await push.click();
		await expect(committed).toHaveCount(3, { timeout: 60_000 });
		expect(bodies.at(-1)?.features).toBeUndefined();
	});

	test("新建故事后开局校准横幅：从弹窗跳过立即隐藏且刷新后不再出现", async ({
		page,
	}) => {
		await page.goto("/");
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		const dialog = page.getByRole("dialog", { name: "新建故事" });
		await expect(dialog).toBeVisible();
		await dialog.getByLabel("角色卡文件").setInputFiles({
			name: "sz-card.json",
			mimeType: "application/json",
			buffer: Buffer.from(
				JSON.stringify({
					spec: "chara_card_v2",
					spec_version: "2.0",
					data: {
						name: "林雪",
						description: "旧宅守夜人。",
						first_mes: "门厅里亮着一盏灯。",
					},
				}),
				"utf8",
			),
		});
		await dialog.getByLabel("标题").fill(`开局校准跳过-${Date.now()}`);
		await dialog.getByRole("button", { name: "开始" }).click();
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);

		const banner = page.locator(".sz-banner");
		await expect(banner).toBeVisible();
		await banner.getByRole("button", { name: "30 秒开局校准" }).click();
		const szDialog = page.getByRole("dialog", { name: "30 秒开局校准" });
		await expect(szDialog).toBeVisible();
		await szDialog.getByRole("button", { name: "跳过直接开演" }).click();

		await expect(szDialog).toHaveCount(0);
		await expect(banner).toHaveCount(0);

		await page.reload();
		await expect(page.locator('[data-view="play"]')).toBeVisible();
		await expect(page.locator(".sz-banner")).toHaveCount(0);
	});
});
