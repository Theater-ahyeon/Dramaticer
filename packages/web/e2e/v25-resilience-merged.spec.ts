import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
} from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

async function readWorldsmithDraftTitle(
	page: Page,
	sessionId: string,
): Promise<string> {
	const res = await page.request.get(
		`/api/worldsmith/sessions/${encodeURIComponent(sessionId)}`,
	);
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as {
		readonly draft: { readonly title: string };
	};
	return body.draft.title;
}

test("创世工坊草案保存失败保留内容，重试成功后恢复并持久化", async ({
	page,
}, testInfo) => {
	await page.goto("/worldsmith");
	await expect(page.getByTestId(NEXT_TESTIDS.worldsmithView)).toBeVisible();
	await expect(page).toHaveURL(/\/worldsmith\/[^/]+$/);
	const createSessionResponse = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/worldsmith/sessions") &&
			response.request().method() === "POST",
	);
	await page.getByTestId(NEXT_TESTIDS.worldsmithNewBtn).click();
	const created = await createSessionResponse;
	expect(created.ok()).toBeTruthy();
	const createdBody = (await created.json()) as { readonly id: string };
	const sessionId = createdBody.id;
	expect(sessionId.length).toBeGreaterThan(0);
	await expect(page).toHaveURL(new RegExp(`/worldsmith/${sessionId}$`));

	await page.getByRole("tab", { name: "故事", exact: true }).click();
	const titleInput = page.locator(".ws-draft-body input").first();
	await expect(titleInput).toBeVisible();
	const originalServerTitle = await readWorldsmithDraftTitle(page, sessionId);
	const changedTitle = `保存失败保留标题-${testInfo.project.name}`;
	await titleInput.fill(changedTitle);

	let failNextSave = true;
	await page.route(/\/api\/worldsmith\/sessions\/[^\/]+$/, async (route) => {
		const request = route.request();
		if (request.method() !== "PATCH" || !failNextSave) {
			await route.continue();
			return;
		}
		failNextSave = false;
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({
				error: { code: "internal", message: "合成磁盘写入失败" },
			}),
		});
	});

	const saveButton = page.getByTestId(NEXT_TESTIDS.worldsmithSaveBtn);
	await expect(saveButton).toHaveText(/保存草案/);
	await saveButton.click();
	const saveAlert = page.getByRole("alert").filter({ hasText: "保存失败" });
	await expect(saveAlert).toBeVisible();
	await expect(saveAlert).toContainText("合成磁盘写入失败");
	await expect(titleInput).toHaveValue(changedTitle);
	await expect(page.getByText("草案已保存")).toHaveCount(0);
	await expect(saveButton).toHaveText(/保存草案/);
	expect(await readWorldsmithDraftTitle(page, sessionId)).toBe(
		originalServerTitle,
	);

	// 重试同一保存请求：错误消失、内容保留并成功落盘。
	await saveButton.click();
	await expect(page.getByText("草案已保存")).toBeVisible();
	await expect(saveAlert).toHaveCount(0);
	await expect(saveButton).toHaveText("已保存");
	await expect(titleInput).toHaveValue(changedTitle);

	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.worldsmithView)).toBeVisible();
	await page.getByRole("tab", { name: "故事", exact: true }).click();
	await expect(page.locator(".ws-draft-body input").first()).toHaveValue(
		changedTitle,
	);
	expect(await readWorldsmithDraftTitle(page, sessionId)).toBe(changedTitle);
	await expectNoHorizontalOverflow(page);
});

test("分支下拉加载失败显示真实错误，重试后恢复分支摘要", async ({
	page,
}, testInfo) => {
	const storyId = await createImportedStory(
		page,
		`分支加载失败验收 ${testInfo.project.name}`,
	);
	const firstAssistant = await latestAssistantNodeId(page, storyId);
	const branchText = `合成分支节点 ${testInfo.project.name}`;
	const edited = await page.request.post(`/api/nodes/${firstAssistant}/edit`, {
		data: { text: branchText },
	});
	expect(edited.ok()).toBeTruthy();

	let treeCalls = 0;
	let failFirstTree = true;
	await page.route(/\/api\/stories\/[^\/]+\/tree$/, async (route) => {
		if (route.request().method() !== "GET") {
			await route.continue();
			return;
		}
		treeCalls += 1;
		if (failFirstTree) {
			failFirstTree = false;
			await route.fulfill({
				status: 500,
				contentType: "application/json",
				body: JSON.stringify({
					error: { code: "internal", message: "合成分支接口失败" },
				}),
			});
			return;
		}
		await route.continue();
	});

	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.branchDropdownBtn).click();
	const menu = page.getByTestId(NEXT_TESTIDS.branchDropdownMenu);
	await expect(menu).toBeVisible();
	const loadAlert = menu.getByRole("alert");
	await expect(loadAlert).toBeVisible();
	await expect(loadAlert).toContainText("分支加载失败：合成分支接口失败");
	await expect(menu).not.toContainText("当前只有主线分支");
	expect(treeCalls).toBe(1);

	const retryResponse = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/tree`) &&
			response.request().method() === "GET",
	);
	await loadAlert.getByRole("button", { name: "重试" }).click();
	expect((await retryResponse).status()).toBe(200);
	await expect(menu.getByRole("alert")).toHaveCount(0);
	await expect(menu).not.toContainText("分支加载失败");
	await expect(
		menu.getByRole("menuitem").filter({ hasText: branchText }),
	).toHaveCount(1);
	expect(treeCalls).toBe(2);
	await expectNoHorizontalOverflow(page);
});
