import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
	openLastFloorMore,
	pathNodeCount,
} from "./helpers";

interface TurnBody {
	readonly text?: string;
	readonly push?: string;
}

/** 一楼固定正文；后面的楼层由假渠道的真实回合写出。 */
function seedFirstFloor(storyId: string): void {
	const nodeId = `${storyId}-head`;
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
		).run(
			nodeId,
			storyId,
			"门厅里只剩一盏灯。林雪把那封信推回桌面，说先别看。",
			new Date().toISOString(),
		);
		db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
			nodeId,
			storyId,
		);
	} finally {
		db.close();
	}
}

const floorList = (page: Page) => page.getByTestId(NEXT_TESTIDS.floorList);
const floors = (page: Page) => floorList(page).locator("article");
const userFloors = (page: Page) =>
	floors(page).and(page.locator('[data-role="user"]'));
const assistantFloors = (page: Page) =>
	floors(page).and(page.locator('[data-role="assistant"]'));

test.describe("故事页输入台与楼层操作（ui-v2/02）", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("发送、推进、选项直发、改这句、分支切换、撤回", async ({
		page,
	}, testInfo) => {
		const stamp = Date.now();
		const storyId = `e2e-v5-composer-${stamp}`;
		const created = await page.request.post("/api/stories", {
			data: { id: storyId, title: `输入台 ${stamp}` },
		});
		expect(created.ok()).toBeTruthy();
		seedFirstFloor(storyId);

		const turns: TurnBody[] = [];
		const retracts: string[] = [];
		page.on("request", (request) => {
			if (request.method() !== "POST") return;
			const path = new URL(request.url()).pathname;
			if (path === `/api/stories/${storyId}/turns`) {
				turns.push(request.postDataJSON() as TurnBody);
			} else if (path.endsWith("/retract")) {
				retracts.push(path);
			}
		});

		await page.goto(`/stories/${storyId}/play`);
		// 种子只有一楼助手正文。
		await expect(assistantFloors(page)).toHaveCount(1);
		await expect(userFloors(page)).toHaveCount(0);

		// 空着时发送按钮禁用；「继续生成 ▾」始终可点。
		const say = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		const continueBtn = page.getByTestId(NEXT_TESTIDS.composerContinueBtn);
		const sendBtn = page.getByTestId(NEXT_TESTIDS.composerSendBtn);
		await expect(continueBtn).toHaveText("继续生成 ▾");
		await expect(sendBtn).toBeDisabled();

		if (testInfo.project.name === "mobile") {
			const viewport = page.viewportSize();
			const cmp = await page.getByTestId(NEXT_TESTIDS.composer).boundingBox();
			expect(cmp?.height ?? 999).toBeLessThanOrEqual(
				(viewport?.height ?? 0) * 0.3,
			);
		}
		await expectNoHorizontalOverflow(page);

		// 有字时发送按钮可用，点它发出真实回合（用户楼 + 助手楼各一）。
		await say.fill("我走到门边听了听");
		await expect(sendBtn).toBeEnabled();
		await sendBtn.click();
		await expect(userFloors(page)).toHaveCount(1, { timeout: 60_000 });
		await expect(assistantFloors(page)).toHaveCount(2, { timeout: 60_000 });
		expect(turns.at(-1)).toMatchObject({ text: "我走到门边听了听" });
		expect(turns.at(-1)?.push).toBeUndefined();

		// 选项点一下就发出去。
		await say.fill("");
		const option = floorList(page).locator(".option-line").first();
		await expect(option).toBeVisible();
		const optionText = ((await option.textContent()) ?? "").trim();
		expect(optionText.length).toBeGreaterThan(0);
		await option.click();
		await expect(userFloors(page)).toHaveCount(2, { timeout: 60_000 });
		expect(turns.at(-1)).toMatchObject({ text: optionText });

		// 继续生成：「继续生成 ▾」打开步长菜单，点菜单项即刻按该步长发送
		// （`NextPlayComposer.tsx:533` 的 `onPush(kind)` 直接发回合，没有「先选档位再点主按钮」这一步）。
		// 推送回合不带用户楼层（请求体 `text: ""`），只追加助手楼层。
		const turnsBeforePush = turns.length;
		const assistantBeforePush = await assistantFloors(page).count();
		await continueBtn.click();
		const quickPush = page.getByText("本场", { exact: true }).first();
		await expect(quickPush).toBeVisible();
		await quickPush.click();
		await expect(assistantFloors(page)).toHaveCount(assistantBeforePush + 1, {
			timeout: 60_000,
		});
		expect(turns.length).toBe(turnsBeforePush + 1);
		expect(turns.at(-1)).toMatchObject({ push: "quick" });

		// 划选改写（桌面）：末楼操作条里的「划选改写」打开内联改写条。
		if (testInfo.project.name !== "mobile") {
			const more = await openLastFloorMore(page);
			await page
				.getByTestId(NEXT_TESTIDS.floorLastActionLine)
				.getByRole("button", { name: "划选改写" })
				.click();
			await expect(more).not.toHaveAttribute("open", "");
			const replaceBar = page.getByTestId(NEXT_TESTIDS.replaceInlineBar);
			await expect(replaceBar).toBeVisible();
			// 没划选时取末楼正文末尾一段作为待改原文（`NextFloorList.tsx:238-242`）。
			await expect(
				page.getByTestId(NEXT_TESTIDS.replaceDiffOld),
			).not.toBeEmpty();
			// 快速指令芯片是「去套话 / 更克制 / 加动作」（`NextFloorList.tsx:38`）。
			await page.getByTestId(`${NEXT_TESTIDS.replaceChipPrefix}更克制`).click();
			// 「重来」直接采纳改写结果：新建同楼兄弟版本，原文留在分支历史。
			await page.getByTestId(NEXT_TESTIDS.replaceRedoBtn).click();
			await expect
				.poll(
					async () =>
						(await floorList(page).getByText("改过的这一段。").count()) > 0,
					{ timeout: 60_000 },
				)
				.toBe(true);
			await expect(
				floorList(page).getByRole("button", {
					name: /切换版本，当前第 2 个，共 2 个/,
				}),
			).toBeVisible();
		}

		// 分支切换：末楼「新增版本」造出第二条支线，再打开分支下拉确认它列出这条支线。
		const longPath = await pathNodeCount(page, storyId);
		const candidatesBefore = await page
			.getByTestId(NEXT_TESTIDS.floorAddCandidateBtn)
			.count();
		expect(candidatesBefore).toBeGreaterThan(0);
		const previousVersion = await latestAssistantNodeId(page, storyId);
		await page.getByTestId(NEXT_TESTIDS.floorAddCandidateBtn).click();
		// 同楼新版本不改变路径长度。等新末楼落库并显示再读取支线，避免把新增版本当成下一次重写的结果。
		await expect
			.poll(() => latestAssistantNodeId(page, storyId), { timeout: 60_000 })
			.not.toBe(previousVersion);
		const addedVersion = await latestAssistantNodeId(page, storyId);
		await expect(
			page
				.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${addedVersion}`)
				.getByTestId(NEXT_TESTIDS.floorRerollBtn),
		).toBeEnabled();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
			.toBe(longPath);

		await page.getByTestId(NEXT_TESTIDS.branchDropdownBtn).click();
		const branchMenu = page.getByTestId(NEXT_TESTIDS.branchDropdownMenu);
		await expect(branchMenu).toBeVisible();
		// 分支下拉的条目来自叶子摘要（`NextPlayMenus.tsx:35-64`），至少当前支线一条。
		await expect
			.poll(() => branchMenu.locator('[role="menuitem"]').count(), {
				timeout: 20_000,
			})
			.toBeGreaterThanOrEqual(1);
		await page.keyboard.press("Escape");
		await expect(branchMenu).toHaveCount(0);
		expect(await pathNodeCount(page, storyId)).toBe(longPath);

		// 重写原因菜单：末楼「重写 ▾」暴露六个原因，选「别推这条线」后重写请求带 `reason`。
		const rerollNode = await latestAssistantNodeId(page, storyId);
		expect(rerollNode).toBe(addedVersion);
		await page.getByTestId(NEXT_TESTIDS.floorRerollBtn).click();
		const rerollMenu = page.getByTestId(NEXT_TESTIDS.floorRerollMenu);
		await expect(rerollMenu).toBeVisible();
		for (const reason of [
			"not-progressed",
			"ignored-instruction",
			"format",
			"off-character",
			"too-short",
			"avoid-line",
		]) {
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.floorRerollOptionPrefix}${reason}`),
			).toBeVisible();
		}
		const rerollRequest = page.waitForRequest(
			(request) =>
				/\/api\/nodes\/[^/]+\/regenerate$/.test(request.url()) &&
				request.method() === "POST",
		);
		await page
			.getByTestId(`${NEXT_TESTIDS.floorRerollOptionPrefix}avoid-line`)
			.click();
		const body = (await (await rerollRequest).postDataJSON()) as {
			readonly reason?: string;
		};
		expect(body.reason).toBe("avoid-line");
		await expect(rerollMenu).toHaveCount(0);
		await expect
			.poll(() => latestAssistantNodeId(page, storyId), { timeout: 60_000 })
			.not.toBe(rerollNode);

		// 撤回：末楼的「撤回本楼」把它从路径上摘掉（原文仍留在分支历史）。
		const lastNode = await latestAssistantNodeId(page, storyId);
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${lastNode}`),
		).toBeVisible();
		await expect(
			page
				.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${lastNode}`)
				.getByTestId(NEXT_TESTIDS.floorRerollBtn),
		).toBeEnabled();
		await openLastFloorMore(page);
		await page.getByTestId(NEXT_TESTIDS.floorRetractBtn).click();
		await expect
			.poll(() => retracts.length, { timeout: 30_000 })
			.toBeGreaterThan(0);
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${lastNode}`),
		).toHaveCount(0, { timeout: 60_000 });
	});
});
