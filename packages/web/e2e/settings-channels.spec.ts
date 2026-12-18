import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
	readChannelsSnapshot,
	restoreChannels,
} from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

async function openPrefs(page: Page, storyId: string): Promise<void> {
	await page.goto(`/stories/${storyId}/prefs?tab=adv`);
	await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsView)).toBeVisible();
	await expect(
		page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput),
	).toBeVisible();
}

test("故事设置保存后刷新仍在，且两个故事的设置互不串味", async ({ page }) => {
	const storyA = await createImportedStory(page, "设置端到端 A");
	const storyB = await createImportedStory(page, "设置端到端 B");
	await openPrefs(page, storyA);

	await page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput).fill("9000");
	await page
		.getByTestId(NEXT_TESTIDS.storyPrefsAdvanced)
		.locator("summary")
		.click();
	const deepCalls = page.getByTestId(NEXT_TESTIDS.storyPrefsDeepCallsInput);
	await deepCalls.fill("500");
	await page.getByTestId(NEXT_TESTIDS.storyPrefsSaveBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsErrors)).toContainText(
		"深度工具调用上限",
	);
	await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsErrors)).toContainText(
		"1 到 200",
	);
	await deepCalls.fill("30");
	await page.getByTestId(NEXT_TESTIDS.storyPrefsSaveBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsSaved)).toHaveText(
		"已保存",
	);

	await page.reload();
	await expect(
		page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput),
	).toHaveValue("9000");
	await page
		.getByTestId(NEXT_TESTIDS.storyPrefsAdvanced)
		.locator("summary")
		.click();
	await expect(
		page.getByTestId(NEXT_TESTIDS.storyPrefsDeepCallsInput),
	).toHaveValue("30");
	await expectNoHorizontalOverflow(page);

	// 故事 B 是自己的值，不受故事 A 影响。
	await openPrefs(page, storyB);
	await expect(
		page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput),
	).toHaveValue("12000");
	await page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput).fill("7000");
	await page
		.getByTestId(NEXT_TESTIDS.storyPrefsAdvanced)
		.locator("summary")
		.click();
	await page.getByTestId(NEXT_TESTIDS.storyPrefsDeepCallsInput).fill("20");
	await page.getByTestId(NEXT_TESTIDS.storyPrefsSaveBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsSaved)).toHaveText(
		"已保存",
	);

	// 切回故事 A，A 的值仍在。
	await openPrefs(page, storyA);
	await expect(
		page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput),
	).toHaveValue("9000");
	await page
		.getByTestId(NEXT_TESTIDS.storyPrefsAdvanced)
		.locator("summary")
		.click();
	await expect(
		page.getByTestId(NEXT_TESTIDS.storyPrefsDeepCallsInput),
	).toHaveValue("30");
});

test("故事设置保存失败时不显示已保存，并保留校验提示", async ({ page }) => {
	const storyId = await createImportedStory(page, "设置失败");
	await page.route(`**/api/stories/${storyId}/settings`, async (route) => {
		if (route.request().method() !== "PUT") {
			await route.continue();
			return;
		}
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({
				error: { code: "internal", message: "写入故事设置失败" },
			}),
		});
	});
	await openPrefs(page, storyId);
	await page.getByTestId(NEXT_TESTIDS.storyPrefsBudgetInput).fill("8000");
	await page.getByTestId(NEXT_TESTIDS.storyPrefsSaveBtn).click();
	await expect(page.getByRole("alert").first()).toContainText(
		"写入故事设置失败",
	);
	await expect(page.getByTestId(NEXT_TESTIDS.storyPrefsSaved)).toHaveCount(0);
	await expect(page.getByText("已保存", { exact: true })).toHaveCount(0);
});

test("渠道读取完成前不展示可编辑的重排序配置", async ({ page }) => {
	const gate = Promise.withResolvers<void>();
	await page.route("**/api/channels", async (route) => {
		await gate.promise;
		await route.continue();
	});
	const form = page.getByTestId(NEXT_TESTIDS.rerankerForm);
	try {
		await page.goto("/settings");
		await expect(page.getByTestId(NEXT_TESTIDS.channelsAdvanced)).toContainText(
			"正在读取模型渠道配置",
		);
		await expect(form).toHaveCount(0);
	} finally {
		gate.resolve();
	}
	await expect(
		form.getByRole("button", { name: "保存重排序配置" }),
	).toBeEnabled();
});

test("重排序配置可保存、刷新读回并测通，且不回显密钥", async ({ page }) => {
	const snapshot = await readChannelsSnapshot(page);
	try {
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
		const form = page.getByTestId(NEXT_TESTIDS.rerankerForm);
		await expect(
			form.getByRole("heading", { name: "bge-reranker 重排序" }),
		).toBeVisible();
		await form.getByLabel("模型 id").fill("BAAI/bge-reranker-v2-m3");
		await form.getByRole("button", { name: "保存重排序配置" }).click();
		await expect(form.locator("output")).toHaveText("重排序配置已保存");
		await expect(page.locator("body")).not.toContainText("e2e-key");

		await page.reload();
		const reloaded = page.getByTestId(NEXT_TESTIDS.rerankerForm);
		await expect(reloaded.getByLabel("模型 id")).toHaveValue(
			"BAAI/bge-reranker-v2-m3",
		);
		await expect(page.locator("body")).not.toContainText("e2e-key");
		await reloaded.getByRole("button", { name: "测通重排序服务" }).click();
		await expect(reloaded.locator("output")).toContainText("测通成功");
		await expectNoHorizontalOverflow(page);
	} finally {
		await restoreChannels(page, snapshot);
	}
});

test("重排序配置保存失败时不显示成功提示", async ({ page }) => {
	await page.route("**/api/channels", async (route) => {
		if (route.request().method() !== "PUT") {
			await route.continue();
			return;
		}
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({
				error: { code: "internal", message: "写入渠道配置失败" },
			}),
		});
	});
	await page.goto("/settings");
	const form = page.getByTestId(NEXT_TESTIDS.rerankerForm);
	await form.getByLabel("模型 id").fill("BAAI/bge-reranker-v2-m3");
	await form.getByRole("button", { name: "保存重排序配置" }).click();
	await expect(form.getByRole("alert")).toContainText("写入渠道配置失败");
	await expect(form.locator("output")).toHaveCount(0);
});

test("渠道面板修改保存后刷新仍在，且不显示密钥值", async ({ page }) => {
	const snapshot = await readChannelsSnapshot(page);
	try {
		await page.goto("/settings");
		await expect(page.getByTestId(NEXT_TESTIDS.channelsAdvanced)).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "渠道与模型岗位" }),
		).toBeVisible();

		// 修改主模型上限、频率与截断续写，后台岗位的上限与路由需原样保留。
		const before = (await (await page.request.get("/api/channels")).json()) as {
			readonly models: readonly {
				readonly alias: string;
				readonly maxTokens: number;
				readonly channels: readonly string[];
			}[];
			readonly roles: Readonly<Record<string, string | null>>;
			readonly configuredRoles: Readonly<Record<string, string>>;
			readonly embeddings: readonly unknown[];
		};
		const writerChannel = page.getByTestId(
			`${NEXT_TESTIDS.channelCardPrefix}writer`,
		);
		await writerChannel.getByLabel("每分钟请求数").fill("12");
		await page.getByLabel("写作主模型输出上限（token）").fill("65535");
		await writerChannel.getByLabel("截断自动续写").check();
		await page.getByRole("button", { name: "保存渠道配置" }).click();
		await expect(page.getByTestId(NEXT_TESTIDS.channelsSaved)).toHaveText(
			"已保存",
		);

		const after = (await (
			await page.request.get("/api/channels")
		).json()) as typeof before;
		// 卡片面板不拥有写手模型的回落列表（它按已启用渠道重算），但后台岗位模型
		// 的渠道偏好界面不暴露，必须原样保留，否则开局候选生成会打到写手端点。
		const writerAlias = before.configuredRoles.writer ?? "writer-model";
		expect(
			after.models.find((item) => item.alias === writerAlias)?.maxTokens,
		).toBe(65535);
		for (const model of before.models) {
			if (model.alias === writerAlias) continue;
			const same = after.models.find((item) => item.alias === model.alias);
			expect(same?.maxTokens).toBe(model.maxTokens);
			expect({ alias: model.alias, channels: same?.channels }).toEqual({
				alias: model.alias,
				channels: model.channels,
			});
		}
		expect(after.roles).toEqual(before.roles);
		expect(after.configuredRoles).toEqual(before.configuredRoles);
		expect(after.embeddings.length).toBe(before.embeddings.length);

		// 关闭并重开：退出登录再重新登录，值仍在。
		const logout = await page.request.post("/api/logout");
		expect(logout.ok()).toBeTruthy();
		await login(page);
		await page.goto("/settings");
		await expect(page.getByTestId(NEXT_TESTIDS.channelsAdvanced)).toBeVisible();
		const reloadedWriter = page.getByTestId(
			`${NEXT_TESTIDS.channelCardPrefix}writer`,
		);
		await expect(reloadedWriter.getByLabel("每分钟请求数")).toHaveValue("12");
		await expect(page.getByLabel("写作主模型输出上限（token）")).toHaveValue(
			"65535",
		);
		await expect(reloadedWriter.getByLabel("截断自动续写")).toBeChecked();
		await expect(page.locator("body")).not.toContainText("e2e-key");
		await expectNoHorizontalOverflow(page);
	} finally {
		// 卡片用例把写手渠道改成 12 次/分钟并打开截断续写；不写回会让同一轮后续
		// spec 的共创流被 router 匀速限流（rpm=12 → 每次请求间隔 5 秒）。
		await restoreChannels(page, snapshot);
	}
});

test("渠道保存失败时不显示已保存", async ({ page }) => {
	await page.route("**/api/channels", async (route) => {
		if (route.request().method() !== "PUT") {
			await route.continue();
			return;
		}
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({
				error: { code: "internal", message: "写入渠道配置失败" },
			}),
		});
	});
	await page.goto("/settings");
	const writerChannel = page.getByTestId(
		`${NEXT_TESTIDS.channelCardPrefix}writer`,
	);
	await writerChannel.getByLabel("每分钟请求数").fill("9");
	await page.getByRole("button", { name: "保存渠道配置" }).click();
	await expect(page.getByRole("alert").first()).toContainText(
		"写入渠道配置失败",
	);
	await expect(page.getByTestId(NEXT_TESTIDS.channelsSaved)).toHaveCount(0);
});
