import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, latestAssistantNodeId, login } from "./helpers";

const WB_TOGGLE = `[data-testid="${NEXT_TESTIDS.workbenchToggleBtn}"]`;
const WB_DIRECTOR_TAB = `[data-testid="${NEXT_TESTIDS.workbenchTabPrefix}director"]`;
const WB_INSPECTOR_TAB = `[data-testid="${NEXT_TESTIDS.workbenchTabPrefix}inspector"]`;

test.describe("Wave 2A：场面控制与运行记录入口", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("1. 工作台「导演」签可发起场面控制，请求体符合 sceneControl 契约", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `场面控制 ${Date.now()}`);
		const headId = await latestAssistantNodeId(page, storyId);
		await page.goto(`/stories/${storyId}/play`);

		await page.locator(WB_TOGGLE).click();
		await page.locator(WB_DIRECTOR_TAB).click();

		const captured: { url: string; body: unknown }[] = [];
		page.on("request", (req) => {
			const path = new URL(req.url()).pathname;
			if (path.endsWith("/scene-control") && req.method() === "POST") {
				captured.push({
					url: path,
					body: req.postDataJSON() as unknown,
				});
			}
		});

		// 结束这一场：请求体 { kind: "end-scene" }，返回 201 并显示场次状态
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.wbSceneControlEndBtn}"]`)
			.click();
		await expect
			.poll(() => captured.length, { timeout: 10_000 })
			.toBeGreaterThan(0);
		expect(captured[0]?.url).toBe(`/api/nodes/${headId}/scene-control`);
		expect(captured[0]?.body).toEqual({ kind: "end-scene" });
		await expect(
			page.locator(`[data-testid="${NEXT_TESTIDS.wbSceneControlStatus}"]`),
		).toContainText("结束这一场");

		// 调整节奏：请求体 { kind: "pace", pace: "fast" }
		captured.length = 0;
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.wbSceneControlPaceBtn}"]`)
			.click();
		await expect
			.poll(() => captured.length, { timeout: 10_000 })
			.toBeGreaterThan(0);
		expect(captured[0]?.body).toEqual({ kind: "pace", pace: "fast" });

		// 跳到某个时间：请求体 { kind: "jump-time", time: "三天后" }
		captured.length = 0;
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.wbSceneControlJumpInput}"]`)
			.fill("三天后");
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.wbSceneControlJumpBtn}"]`)
			.click();
		await expect
			.poll(() => captured.length, { timeout: 10_000 })
			.toBeGreaterThan(0);
		expect(captured[0]?.body).toEqual({ kind: "jump-time", time: "三天后" });
	});

	test("2. 工作台「检视器」签显示运行记录，含模型请求与草稿提交", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `运行记录 ${Date.now()}`);
		await page.goto(`/stories/${storyId}/play`);

		// turn_runs 只记录深回合（turn-lifecycle.ts:281-282），快回合不写运行行。
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.composerModeSelect}"]`)
			.selectOption("deep");
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.composerTextarea}"]`)
			.fill("推门进屋。");
		const floorsBefore = await page
			.locator(`[data-testid^="${NEXT_TESTIDS.floorItemPrefix}"]`)
			.count();
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.composerSendBtn}"]`)
			.click();
		// 一次真实回合追加用户与助手两层。
		await expect
			.poll(
				() =>
					page
						.locator(`[data-testid^="${NEXT_TESTIDS.floorItemPrefix}"]`)
						.count(),
				{ timeout: 60_000 },
			)
			.toBe(floorsBefore + 2);

		await page.locator(WB_TOGGLE).click();
		await page.locator(WB_INSPECTOR_TAB).click();

		const runSection = page.locator(
			`[data-testid="${NEXT_TESTIDS.wbInspectorRunSection}"]`,
		);
		await expect(runSection).toBeVisible();
		await expect(
			page.locator(`[data-testid="${NEXT_TESTIDS.wbInspectorRunStatus}"]`),
		).toContainText("completed");

		const kinds = await runSection
			.locator(`[data-testid^="${NEXT_TESTIDS.wbInspectorRunEventPrefix}"]`)
			.evaluateAll((nodes) =>
				nodes.map((node) => node.getAttribute("data-event-kind") ?? ""),
			);
		expect(kinds).toContain("model.request");
		expect(kinds).toContain("draft.commit");
	});
});
