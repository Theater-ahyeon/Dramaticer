import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

// 旧「剧情走向」整页（data-view="direction"、[data-column="wants"]、.dirrow、隐藏 AI 写的）
// 在 NextShell 里不存在：走向页路由 /stories/:id/outline 现在直接打开工作台「导演」签。
// 该签提供新增 / 锁定 / 移除剧情线与收束伏笔，等价断言按真实地标重写；
// 分卷、关键事件、剧透隐藏与「隐藏 AI 写的」在现行壳没有等价物，记入缺口。
test.describe("剧情走向", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("导演签能新增、锁定与移除剧情线，能收束伏笔", async ({
		page,
	}, testInfo) => {
		const storyId = await createImportedStory(
			page,
			`走向迁移 ${testInfo.project.name} ${Date.now()}`,
		);
		await expect
			.poll(
				async () => {
					const res = await page.request.get(`/api/stories/${storyId}/tree`);
					const body = (await res.json()) as { nodes: readonly unknown[] };
					return body.nodes.length;
				},
				{ timeout: 30_000 },
			)
			.toBeGreaterThan(0);

		// 走向接口本身仍然完整：两栏、推进方向与可新增标记都在。
		const direction = await page.request.get(
			`/api/stories/${storyId}/direction`,
		);
		expect(direction.ok()).toBeTruthy();
		const view = (await direction.json()) as {
			wants: readonly unknown[];
			opens: readonly unknown[];
			pushDirections: readonly unknown[];
			canAdd: boolean;
		};
		expect(Array.isArray(view.wants)).toBe(true);
		expect(Array.isArray(view.opens)).toBe(true);
		expect(Array.isArray(view.pushDirections)).toBe(true);
		expect(view.canAdd).toBe(true);

		// 路由 /outline 直接落到工作台「导演」签。
		await page.goto(`/stories/${storyId}/outline`);
		const workbench = page.getByTestId(NEXT_TESTIDS.workbench);
		await expect(workbench).toBeVisible();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}director`),
		).toHaveAttribute("aria-selected", "true");

		// 新增一条剧情线，随后锁定、再移除。
		const addInput = page.getByTestId(NEXT_TESTIDS.wbDirectorAddWantInput);
		await expect(addInput).toBeVisible();
		await addInput.fill("在七号码头截下贺九的第一箱货");
		await page.getByTestId(NEXT_TESTIDS.wbDirectorAddWantBtn).click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/direction`,
					);
					const body = (await res.json()) as {
						wants: readonly { id: string; text: string }[];
					};
					return body.wants.some((w) => w.text.includes("七号码头")) ? 1 : 0;
				},
				{ timeout: 20_000 },
			)
			.toBe(1);

		// 玩家自己写的剧情线按既有设计默认锁定（addWant 写 locked=true），按钮显示「解锁」。
		const wantsAfter = (await (
			await page.request.get(`/api/stories/${storyId}/direction`)
		).json()) as {
			wants: readonly { id: string; text: string; locked: boolean }[];
		};
		const added = wantsAfter.wants.find((w) => w.text.includes("七号码头"));
		expect(added?.id).toBeTruthy();
		expect(added?.locked).toBe(true);
		const wantId = added?.id as string;
		const lockBtn = page.getByTestId(
			`${NEXT_TESTIDS.wbDirectorLockWantPrefix}${wantId}`,
		);
		await expect(lockBtn).toBeVisible();
		await expect(lockBtn).toHaveText("解锁");

		// 解除锁定后接口读回为未锁定，按钮回到「锁定」。
		await lockBtn.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/direction`,
					);
					const body = (await res.json()) as {
						wants: readonly { id: string; locked: boolean }[];
					};
					return body.wants.find((w) => w.id === wantId)?.locked === false
						? 1
						: 0;
				},
				{ timeout: 20_000 },
			)
			.toBe(1);
		await expect(lockBtn).toHaveText("锁定");

		const delBtn = page.getByTestId(
			`${NEXT_TESTIDS.wbDirectorDeleteWantPrefix}${wantId}`,
		);
		await expect(delBtn).toBeVisible();
		await delBtn.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/direction`,
					);
					const body = (await res.json()) as {
						wants: readonly { id: string }[];
					};
					return body.wants.some((w) => w.id === wantId) ? 0 : 1;
				},
				{ timeout: 20_000 },
			)
			.toBe(1);

		// 删掉后两条栏都回到真实空状态：没有剧情线，只有三条默认前提。
		await expect(workbench).not.toContainText("七号码头");
		await expect(workbench).toContainText("暂无未收伏笔");
		await expect(workbench).toContainText("剧情走向（");

		// 场面控制四件套在导演签里。
		await expect(
			page.getByTestId(NEXT_TESTIDS.wbSceneControlEndBtn),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.wbSceneControlPaceBtn),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.wbSceneControlJumpInput),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.wbSceneControlJumpBtn),
		).toBeVisible();

		await expectNoHorizontalOverflow(page);
	});
});
