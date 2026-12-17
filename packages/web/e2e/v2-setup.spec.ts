import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChannelsUpdateRequest, ChannelsView } from "@dramaticer/protocol";
import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	expectNoHorizontalOverflow,
	login,
	openNewStoryPreview,
} from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "沈渡",
		description: "渡口的摆渡人。",
		first_mes: "雾很大，船还是开了。",
	},
};

function toUpdate(view: ChannelsView): ChannelsUpdateRequest {
	return {
		channels: Object.fromEntries(
			view.channels.map((channel) => [
				channel.id,
				{
					api: channel.api,
					baseUrl: channel.baseUrl,
					apiKeyEnv: channel.apiKeyEnv ?? "",
					requestsPerMinute: channel.requestsPerMinute,
					maxRetries: channel.maxRetries,
					retryBaseDelayMs: channel.retryBaseDelayMs,
					timeoutMs: channel.timeoutMs,
					...(channel.idleTimeoutMs === undefined
						? {}
						: { idleTimeoutMs: channel.idleTimeoutMs }),
					cacheRetention: channel.cacheRetention,
					autoContinueOnTruncation: channel.autoContinueOnTruncation === true,
				},
			]),
		),
		models: Object.fromEntries(
			view.models.map((model) => [
				model.alias,
				{
					id: model.id,
					contextWindow: model.contextWindow,
					maxTokens: model.maxTokens,
					reasoning: model.reasoning,
					enabled: model.enabled,
					channels: model.channels,
				},
			]),
		),
		embeddings: {},
		reranker:
			view.reranker === null
				? null
				: {
						api: view.reranker.api,
						enabled: view.reranker.enabled,
						baseUrl: view.reranker.baseUrl,
						apiKeyEnv: view.reranker.apiKeyEnv ?? "",
						model: view.reranker.model,
						batchSize: view.reranker.batchSize,
						requestsPerMinute: view.reranker.requestsPerMinute,
						maxRetries: view.reranker.maxRetries,
						retryBaseDelayMs: view.reranker.retryBaseDelayMs,
						timeoutMs: view.reranker.timeoutMs,
						maxDocumentChars: view.reranker.maxDocumentChars,
					},
		roles: view.configuredRoles,
	};
}

test("全局设置的连接向导：填地址与密钥、获取模型、保存并测试；密钥不出现在页面", async ({
	page,
}) => {
	const before = (await (
		await page.request.get("/api/channels")
	).json()) as ChannelsView;
	const writer = before.channels.find((channel) => channel.id === "writer");
	if (writer === undefined) throw new Error("e2e 渠道里缺少 writer");
	await page.goto("/settings");
	await expect(page.getByTestId(NEXT_TESTIDS.settingsView)).toBeVisible();
	await expect(
		page.getByTestId(NEXT_TESTIDS.settingsGroupModels),
	).toContainText("模型连接");
	await expect(page.getByTestId(NEXT_TESTIDS.channelsSection)).toBeVisible();
	// 「打开快速配置向导」打开的是首次运行向导，用向导自己的输入框。
	await page.getByTestId(NEXT_TESTIDS.channelsOpenWizardBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.wizardDialog)).toBeVisible();
	// 向导第一步是选供应商，第二步才是地址与密钥。
	await page.getByTestId(`${NEXT_TESTIDS.wizardProviderPrefix}custom`).click();
	await page.getByRole("button", { name: "下一步" }).click();
	await expect(page.getByTestId(NEXT_TESTIDS.wizardBaseUrlInput)).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.wizardBaseUrlInput).fill(writer.baseUrl);
	await page.getByTestId(NEXT_TESTIDS.wizardKeyInput).fill("wizard-secret-key");
	await page.getByTestId(NEXT_TESTIDS.wizardSaveKeyBtn).click();
	await page.getByTestId(NEXT_TESTIDS.wizardFetchModelsBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.wizardModelSelect)).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.wizardModelInput).fill("fake-writer");
	// 「保存并测试」把渠道与模型写进配置；角色绑定沿用既有 writer-model。
	await page.getByTestId(NEXT_TESTIDS.wizardNextBtn).click();
	await expect
		.poll(async () => {
			const view = (await (
				await page.request.get("/api/channels")
			).json()) as ChannelsView;
			return view.models.some((model) => model.id === "fake-writer");
		})
		.toBe(true);
	await expect(page.locator("body")).not.toContainText("wizard-secret-key");
	const after = (await (
		await page.request.get("/api/channels")
	).json()) as ChannelsView;
	expect(after.models.some((model) => model.id === "fake-writer")).toBe(true);
	const envText = readFileSync(
		join(
			import.meta.dirname,
			"..",
			"..",
			"..",
			".devloop",
			"scratch",
			"e2e",
			"work",
			".env",
		),
		"utf8",
	);
	expect(envText).toContain("wizard-secret-key");
	await expectNoHorizontalOverflow(page);

	// 在用例体内恢复渠道配置：测试超时后 server 已关闭，finally 里的请求会挂住。
	const restored = await page.request.put("/api/channels", {
		data: toUpdate(before),
		timeout: 30_000,
	});
	expect(restored.ok()).toBeTruthy();
});

test("书架新建故事：导入角色卡后直接进故事页，标题取卡名", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: "shendu.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify(CARD)),
	});
	// 角色卡导入后直接进故事页，标题取卡名。
	await page.waitForURL(/\/stories\/[^/]+\/play$/);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const stories = (await (await page.request.get("/api/stories")).json()) as {
		id: string;
		title: string;
	}[];
	const imported = stories.find((story) => story.title === "沈渡");
	expect(imported).toBeDefined();
	await expect(page.getByTestId(`${NEXT_TESTIDS.playView}`)).toContainText(
		"沈渡",
	);
	await expectNoHorizontalOverflow(page);
});

test("书架新建故事：空白开局直接进故事页", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await openNewStoryPreview(page);
	await page.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle).fill("空白试写");
	await page.getByTestId(NEXT_TESTIDS.shelfNewStorySubmit).click();
	await page.waitForURL(/\/stories\/[^/]+\/play$/);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
});
