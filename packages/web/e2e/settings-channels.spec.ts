import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("故事设置保存后刷新仍在", async ({ page }) => {
	const storyId = await createImportedStory(page, "设置端到端");
	await page.goto(`/stories/${storyId}/prefs?tab=adv`);
	await expect(page.getByLabel("上下文预算（字量）")).toBeVisible();

	await page.getByLabel("上下文预算（字量）").fill("9000");
	await page.locator(".advanced-more > summary").click();
	const deepCalls = page.getByLabel("深度工具调用上限");
	await deepCalls.fill("500");
	await page.getByRole("button", { name: "保存故事设置" }).click();
	await expect(page.locator(".settings-errors")).toContainText(
		"深度工具调用上限",
	);
	await expect(page.locator(".settings-errors")).toContainText("1 到 200");
	await deepCalls.fill("30");
	await page.getByRole("button", { name: "保存故事设置" }).click();
	await page.getByText("已保存", { exact: true }).waitFor();
	await page.reload();
	await expect(page.getByLabel("上下文预算（字量）")).toHaveValue("9000");
	await page.locator(".advanced-more > summary").click();
	await expect(page.getByLabel("深度工具调用上限")).toHaveValue("30");
	await expectNoHorizontalOverflow(page);
});

test("重排序配置可保存、刷新读回并测通", async ({ page }) => {
	await page.route("**/api/channels/probe", async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				target: "reranker",
				model: "BAAI/bge-reranker-v2-m3",
				scores: [
					{ index: 0, score: 0.2 },
					{ index: 1, score: 0.8 },
				],
			}),
		});
	});
	await page.goto("/settings");
	const form = page.locator("form.w0-reranker-form");
	await expect(
		form.getByRole("heading", { name: "bge-reranker 重排序" }),
	).toBeVisible();
	await form.getByLabel("模型 id").fill("BAAI/bge-reranker-v2-m3");
	await form.getByRole("button", { name: "保存重排序配置" }).click();
	await expect(form.locator("output")).toHaveText("重排序配置已保存");
	await page.reload();
	const reloaded = page.locator("form.w0-reranker-form");
	await expect(reloaded.getByLabel("模型 id")).toHaveValue(
		"BAAI/bge-reranker-v2-m3",
	);
	await reloaded.getByRole("button", { name: "测通重排序服务" }).click();
	await expect(reloaded.locator("output")).toContainText("测通成功");
	await expectNoHorizontalOverflow(page);
});

test("渠道面板修改保存后刷新仍在，且不显示密钥值", async ({ page }) => {
	await page.goto("/settings");
	await page.getByText("高级配置", { exact: false }).click();
	await expect(
		page.getByRole("heading", { name: "渠道与模型岗位" }),
	).toBeVisible();

	const writerChannel = page
		.locator('section[aria-label="渠道"] .channel-card')
		.filter({
			has: page.getByRole("heading", { name: "writer", exact: true }),
		});
	await writerChannel.getByLabel("每分钟请求数").fill("12");
	await writerChannel.getByLabel("截断自动续写").check();
	await page.getByRole("button", { name: "保存渠道配置" }).click();
	await page.getByText("已保存", { exact: true }).waitFor();
	await page.reload();
	await page.getByText("高级配置", { exact: false }).click();
	const reloadedWriter = page
		.locator('section[aria-label="渠道"] .channel-card')
		.filter({
			has: page.getByRole("heading", { name: "writer", exact: true }),
		});
	await expect(reloadedWriter.getByLabel("每分钟请求数")).toHaveValue("12");
	await expect(reloadedWriter.getByLabel("截断自动续写")).toBeChecked();
	await expect(page.locator("body")).not.toContainText("e2e-key");
	await expectNoHorizontalOverflow(page);
});
