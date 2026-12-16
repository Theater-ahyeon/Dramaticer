import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	expectNoHorizontalOverflow,
	login,
	pathNodeCount,
} from "./helpers";
import { openWorkbenchTab } from "./workbench-helpers";

// v4 的「剧情走向」整页（[data-view="direction"]、[data-column="wants"/"opens"]、
// .dirrow 就地改 h3、.diradd、两步删除确认、.lock 按钮、.pushmenu 推进菜单、
// 本轮选项面板 .cmp 的写法分组）在 NextShell 里都不存在。
// 现行等价物：工作台「导演」签（新增/锁定/移除剧情线与收束伏笔 + 场面控制 + 活体世界）、
// 输入台的「推进方向」条、以及 /api/stories/:id/direction 的完整接口。
// 分卷 / 关键事件就地编辑、两步删除确认、本场目标锁定在现行壳没有等价物，记入缺口。

interface DirectionItem {
	readonly id: string;
	readonly text: string;
	readonly locked: boolean;
}

interface DirectionView {
	readonly wants: readonly DirectionItem[];
	readonly opens: readonly DirectionItem[];
	readonly pushDirections: readonly {
		readonly id: string;
		readonly text: string;
	}[];
}

async function readDirection(
	page: Page,
	storyId: string,
): Promise<DirectionView> {
	const response = await page.request.get(`/api/stories/${storyId}/direction`);
	expect(response.ok()).toBeTruthy();
	return (await response.json()) as DirectionView;
}

test.describe("剧情走向", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("导演签读得出两栏：前提、卷、关键事件、剧情线与伏笔", async ({
		page,
	}, testInfo) => {
		const storyId = `e2e-direction-${testInfo.project.name}`;
		await page.goto(`/stories/${storyId}/outline`);

		// /outline 直接落到工作台「导演」签。
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`),
		).toHaveAttribute("aria-selected", "true");
		const panel = page.getByTestId(
			`${NEXT_TESTIDS.workbenchPanelPrefix}director`,
		);
		await expect(panel).toBeVisible();

		// 两栏内容都从接口读得到，页面把它们画出来。
		const view = await readDirection(page, storyId);
		expect(view.wants.map((w) => w.id)).toContain("premise:question");
		expect(view.wants.map((w) => w.id)).toContain("premise:tone");
		expect(view.wants.map((w) => w.id)).toContain("premise:red-lines");
		expect(view.opens.length).toBeGreaterThan(0);
		await expect(panel).toContainText("剧情走向（");
		await expect(panel).toContainText("开放伏笔与因果线（");

		// 打开伏笔那一栏的收束按钮存在，且点击后接口读回该线被关闭。
		const openLine = view.opens[0];
		expect(openLine).toBeTruthy();
		const closeBtn = page.getByTestId(
			`${NEXT_TESTIDS.wbDirectorCloseOpenPrefix}${openLine?.id}`,
		);
		await expect(closeBtn).toBeVisible();
		await closeBtn.click();
		await expect
			.poll(async () => {
				const next = await readDirection(page, storyId);
				return next.opens.some((item) => item.id === openLine?.id) ? 1 : 0;
			})
			.toBe(0);

		await expectNoHorizontalOverflow(page);
	});

	test("故事页的导演签能新增、锁定与移除剧情线", async ({ page }, testInfo) => {
		const storyId = `e2e-direction-${testInfo.project.name}`;
		await page.goto(`/stories/${storyId}/play`);
		await openWorkbenchTab(page, "director");

		const addInput = page.getByTestId(NEXT_TESTIDS.wbDirectorAddWantInput);
		await expect(addInput).toBeVisible();
		await addInput.fill("阿蘅把第二把钥匙交给你");
		await page.getByTestId(NEXT_TESTIDS.wbDirectorAddWantBtn).click();

		await expect
			.poll(
				async () => {
					const view = await readDirection(page, storyId);
					return view.wants.find((w) => w.text.includes("第二把钥匙"))?.id;
				},
				{ timeout: 20_000 },
			)
			.toBeTruthy();
		const added = (await readDirection(page, storyId)).wants.find((w) =>
			w.text.includes("第二把钥匙"),
		);
		expect(added?.locked).toBe(true);

		const lockBtn = page.getByTestId(
			`${NEXT_TESTIDS.wbDirectorLockWantPrefix}${added?.id}`,
		);
		await expect(lockBtn).toHaveText("解锁");
		await lockBtn.click();
		await expect
			.poll(
				async () => {
					const view = await readDirection(page, storyId);
					return view.wants.find((w) => w.id === added?.id)?.locked;
				},
				{ timeout: 20_000 },
			)
			.toBe(false);

		await page
			.getByTestId(`${NEXT_TESTIDS.wbDirectorDeleteWantPrefix}${added?.id}`)
			.click();
		await expect
			.poll(
				async () => {
					const view = await readDirection(page, storyId);
					return view.wants.some((w) => w.id === added?.id) ? 1 : 0;
				},
				{ timeout: 20_000 },
			)
			.toBe(0);

		await expectNoHorizontalOverflow(page);
	});

	test("推进方向条给 2–3 个方向，点选后直接带着方向发送", async ({
		page,
	}, testInfo) => {
		const storyId = `e2e-direction-${testInfo.project.name}`;
		await page.goto(`/stories/${storyId}/play`);

		const view = await readDirection(page, storyId);
		expect(view.pushDirections.length).toBeGreaterThanOrEqual(2);
		expect(view.pushDirections.length).toBeLessThanOrEqual(3);
		const first = view.pushDirections[0];
		if (first === undefined) throw new Error("走向页没有推进方向");

		const tail = page.getByTestId(NEXT_TESTIDS.pushDirectionsTail);
		await expect(tail).toBeVisible();
		await expect(tail).toContainText("推进方向");
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.pushDirectionItemPrefix}0`),
		).toContainText(first.text);

		const before = await pathNodeCount(page, storyId);
		await page.getByTestId(`${NEXT_TESTIDS.pushDirectionItemPrefix}0`).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 30_000 })
			.toBe(before + 2);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			first.text,
		);
		await expectNoHorizontalOverflow(page);
	});

	test("写法档位收在工作台「设定与写作」签，切换后故事设置跟着变", async ({
		page,
	}, testInfo) => {
		const storyId = `e2e-direction-${testInfo.project.name}`;
		await page.goto(`/stories/${storyId}/play`);
		await openWorkbenchTab(page, "lore");

		const lorePanel = page.getByTestId(
			`${NEXT_TESTIDS.workbenchPanelPrefix}lore`,
		);
		await expect(lorePanel).toContainText("本故事写法");
		// 三档始终可见（v4 的「本轮选项」面板按插件门控，现行壳不门控）。
		for (const label of ["快速", "规划", "深度"]) {
			await expect(
				lorePanel.getByRole("button", { name: label }),
			).toBeVisible();
		}
		const modes = lorePanel;
		await expect(lorePanel.getByRole("button", { name: "快速" })).toHaveClass(
			/next-btn-primary/,
		);

		await modes.getByRole("button", { name: "深度" }).click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/settings`,
					);
					return ((await res.json()) as { turnMode: string }).turnMode;
				},
				{ timeout: 20_000 },
			)
			.toBe("deep");

		await modes.getByRole("button", { name: "快速" }).click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/settings`,
					);
					return ((await res.json()) as { turnMode: string }).turnMode;
				},
				{ timeout: 20_000 },
			)
			.toBe("fast");

		// 开启实验插件后「规划」档位可用，切换仍写进故事设置。
		const enabled = await page.request.put(`/api/stories/${storyId}/plugins`, {
			data: { switches: { "native.plan-mode": true } },
		});
		expect(enabled.ok()).toBe(true);
		await page.reload();
		await openWorkbenchTab(page, "lore");
		const modesAgain = page.getByTestId(
			`${NEXT_TESTIDS.workbenchPanelPrefix}lore`,
		);
		await expect(
			modesAgain.getByRole("button", { name: "规划" }),
		).toBeVisible();
		await modesAgain.getByRole("button", { name: "规划" }).click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/settings`,
					);
					return ((await res.json()) as { turnMode: string }).turnMode;
				},
				{ timeout: 20_000 },
			)
			.toBe("plan");
		await modesAgain.getByRole("button", { name: "快速" }).click();
	});

	test("关键事件与分卷只在接口层可改：删除后走向视图里不再出现", async ({
		page,
	}, testInfo) => {
		const storyId = `e2e-direction-${testInfo.project.name}`;
		const before = await readDirection(page, storyId);
		expect(before.wants.some((w) => w.id === "milestone:m-open")).toBe(true);

		// v4 的两步删除确认（危险样式 + 取消/Esc/失焦）在现行壳没有等价物，
		// 这里按真实存在的接口核对：删掉关键事件后走向视图不再返回它。
		const deleted = await page.request.post(
			`/api/stories/${storyId}/direction/edit`,
			{ data: { op: "delete-want", id: "milestone:m-open" } },
		);
		expect(deleted.ok()).toBe(true);
		await expect
			.poll(async () => {
				const next = await readDirection(page, storyId);
				return next.wants.some((w) => w.id === "milestone:m-open") ? 1 : 0;
			})
			.toBe(0);

		// 卷删除会连带删掉它下面的关键事件。
		const afterVolume = await page.request.post(
			`/api/stories/${storyId}/direction/edit`,
			{ data: { op: "delete-want", id: "volume:vol-1" } },
		);
		expect(afterVolume.ok()).toBe(true);
		const final = await readDirection(page, storyId);
		expect(final.wants.some((w) => w.id === "volume:vol-1")).toBe(false);
		expect(final.wants.some((w) => w.id === "milestone:m-locked")).toBe(false);
	});

	test("活体世界在导演签里：角色暗线显示角色名", async ({ page }, testInfo) => {
		const storyId = `e2e-direction-${testInfo.project.name}`;
		const entityId = `${storyId}-npc-shen`;
		const now = new Date().toISOString();
		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			db.prepare(
				`INSERT OR REPLACE INTO entities (id, story_id, kind, name, normalized_name, description, source, created_at)
				 VALUES (?, ?, 'character', '沈掌柜', '沈掌柜', '雾港茶寮掌柜', 'manual', ?)`,
			).run(entityId, storyId, now);
			db.prepare(
				`INSERT OR REPLACE INTO npc_agendas (story_id, entity_id, goal, every_chapters, importance, progress, last_advanced_node_id, clock_ticks, created_at, updated_at)
				 VALUES (?, ?, '暗中核对旧货单', 1, 0.8, '刚翻出账本', NULL, 2, ?, ?)`,
			).run(storyId, entityId, now, now);
		} finally {
			db.close();
		}

		// 活体世界是可选模块（native.living-world），开关读故事设置的 pluginOverrides。
		const enabled = await page.request.put(`/api/stories/${storyId}/settings`, {
			data: {
				pluginOverrides: {
					config: {},
					switches: { "native.living-world": true },
				},
			},
		});
		expect(enabled.ok()).toBe(true);
		await page.goto(`/stories/${storyId}/play`);
		await openWorkbenchTab(page, "director");
		const panel = page.getByTestId(
			`${NEXT_TESTIDS.workbenchPanelPrefix}director`,
		);
		await expect(panel).toContainText("活体世界与多卡群聊");
		await page.getByTestId(NEXT_TESTIDS.workbenchLivingWorldToggleBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.livingWorldPanel)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.livingWorldPanel)).toContainText(
			"沈掌柜",
		);
		await expectNoHorizontalOverflow(page);
	});
});
