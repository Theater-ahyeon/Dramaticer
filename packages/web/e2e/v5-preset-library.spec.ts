import type {
	PresetCompatReportView,
	StoryPluginsView,
	StorySandboxView,
	StorySettings,
	WritingPresetListResponse,
	WritingView,
} from "@dramaticer/protocol";
import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

const SAMPLE_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "沈青",
		description: "旧港口的守夜灯塔员。",
		first_mes: "雾笛响过三声，灯室里只剩煤油灯轻轻晃动。",
	},
};

const FRONTEND_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "白露前端卡",
		description: "自带状态栏与外链资源的角色卡。",
		first_mes: "窗外下着细雨。",
		extensions: {
			regex_scripts: [
				{
					id: "rx-frontend-demo",
					scriptName: "状态栏装饰",
					findRegex: "/细雨/g",
					replaceString:
						'<div class="card-ui"><img src="https://img.example.com/rain.png"><script src="https://cdn.example.com/ui.js"></script><a href="https://api.example.com/sync">sync</a></div>',
					trimStrings: [],
					placement: [2],
					disabled: false,
					markdownOnly: true,
					promptOnly: false,
					runOnEdit: false,
				},
			],
		},
	},
};

function makePresetJson(options: {
	readonly name: string;
	readonly temperature: number;
	readonly maxTokens: number;
	readonly instruction: string;
}): string {
	return JSON.stringify({
		name: options.name,
		temperature: options.temperature,
		openai_max_tokens: options.maxTokens,
		prompts: [
			{
				identifier: "main",
				name: "核心文风",
				role: "system",
				content: options.instruction,
				enabled: true,
			},
			{
				identifier: "inactive",
				name: "停用备注",
				role: "system",
				content: "不启用条目",
				enabled: false,
			},
			{
				identifier: "chatHistory",
				name: "历史占位",
				marker: true,
				content: "",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [
					{ identifier: "main", enabled: true },
					{ identifier: "inactive", enabled: false },
					{ identifier: "chatHistory", enabled: true },
				],
			},
		],
	});
}

test.describe("全局预设库与新建故事随卡导预设", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test.afterEach(async ({ page }) => {
		// 清理测试创建的全局预设，避免污染后续用例
		const listRes = await page.request.get("/api/presets");
		if (listRes.ok()) {
			const body = (await listRes.json()) as WritingPresetListResponse;
			for (const preset of body.presets) {
				await page.request.delete(
					`/api/presets/${encodeURIComponent(preset.id)}`,
				);
			}
		}
	});

	test("全局设置预设库 CRUD、设为默认后新建故事自动套用，且可显式切为不使用预设", async ({
		page,
	}) => {
		await page.goto("/settings");
		await page.getByRole("button", { name: "预设库" }).click();
		const section = page.getByTestId("preset-library-section");
		await expect(section).toBeVisible();
		await expectNoHorizontalOverflow(page);

		// 1. 导入预设 .json
		await section.getByLabel("导入预设文件").setInputFiles({
			name: "night-ferry.json",
			mimeType: "application/json",
			buffer: Buffer.from(
				makePresetJson({
					name: "夜航初版",
					temperature: 0.77,
					maxTokens: 2100,
					instruction: "来自全局预设库的专用提示指令。",
				}),
			),
		});

		const item = section.getByTestId("preset-library-item").first();
		await expect(item).toContainText("night-ferry");
		await expect(item).toContainText("2 条提示词（启用 1）");
		await expect(item).toContainText("温度 0.77");
		await expect(item).toContainText("最大输出 2100");

		// 2. 展开预览摘要
		await item.getByRole("button", { name: /^摘要预览/ }).click();
		await expect(item).toContainText("来自全局预设库的专用提示指令");

		// 3. 重命名
		await item.getByRole("button", { name: /^重命名/ }).click();
		const renameInput = item.getByRole("textbox");
		await renameInput.fill("夜航默认预设");
		await item.getByRole("button", { name: "保存" }).click();
		await expect(item).toContainText("夜航默认预设");

		// 4. 设为新建故事默认预设
		await item.getByRole("button", { name: /^设为默认/ }).click();
		await expect(item.getByText("默认", { exact: true })).toBeVisible();
		await expectNoHorizontalOverflow(page);

		// 5. 回到书架打开新建故事弹窗：验证已自动预选默认预设，且标签栏不含创世工坊
		await page.goto("/");
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		const dialog = page.getByRole("form", { name: "新建故事" });
		await expect(dialog).toBeVisible();
		await expect(dialog.locator(".new-story-modes")).not.toContainText(
			"创世工坊",
		);
		await expect(
			dialog.getByRole("button", { name: "前往创世工坊 →" }),
		).toBeVisible();

		const presetSelect = dialog.getByLabel("选择提示词预设");
		await expect(presetSelect.locator("option:checked")).toContainText(
			"夜航默认预设（默认）",
		);

		await dialog.getByLabel("角色卡文件").setInputFiles({
			name: "shenqing.json",
			mimeType: "application/json",
			buffer: Buffer.from(JSON.stringify(SAMPLE_CARD)),
		});
		await dialog.getByRole("button", { name: "开始" }).click();
		await page.waitForURL(/\/stories\/[^/]+\/play$/);

		const autoStoryId = decodeURIComponent(
			/\/stories\/([^/]+)\/play$/.exec(page.url())?.[1] ?? "",
		);
		expect(autoStoryId).not.toBe("");
		const autoSettings = (await (
			await page.request.get(
				`/api/stories/${encodeURIComponent(autoStoryId)}/settings`,
			)
		).json()) as StorySettings;
		expect(autoSettings.temperature).toBe(0.77);
		expect(autoSettings.maxTokens).toBe(2100);
		const autoWriting = (await (
			await page.request.get(
				`/api/stories/${encodeURIComponent(autoStoryId)}/writing`,
			)
		).json()) as WritingView;
		expect(autoWriting.preset?.name).toBe("夜航初版");
		expect(
			autoWriting.entries.some((entry) =>
				entry.content.includes("来自全局预设库的专用提示指令"),
			),
		).toBe(true);
		const autoReport = (await (
			await page.request.get(
				`/api/stories/${encodeURIComponent(autoStoryId)}/writing/preset/report`,
			)
		).json()) as PresetCompatReportView;
		expect(autoReport.report?.presetName).toBe("夜航初版");

		// 6. 再次新建故事，显式切换为「不使用预设」-> 不套用默认预设
		await page.goto("/");
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		const dialog2 = page.getByRole("form", { name: "新建故事" });
		await expect(
			dialog2.getByLabel("选择提示词预设").locator("option:checked"),
		).toContainText("夜航默认预设（默认）");
		await dialog2.getByLabel("选择提示词预设").selectOption("");
		await dialog2.getByLabel("角色卡文件").setInputFiles({
			name: "shenqing-nopreset.json",
			mimeType: "application/json",
			buffer: Buffer.from(JSON.stringify(SAMPLE_CARD)),
		});
		await dialog2.getByLabel("标题").fill("跳过默认预设故事");
		await dialog2.getByRole("button", { name: "开始" }).click();
		await page.waitForURL(/\/stories\/[^/]+\/play$/);

		const skippedStoryId = decodeURIComponent(
			/\/stories\/([^/]+)\/play$/.exec(page.url())?.[1] ?? "",
		);
		const skippedReport = (await (
			await page.request.get(
				`/api/stories/${encodeURIComponent(skippedStoryId)}/writing/preset/report`,
			)
		).json()) as PresetCompatReportView;
		expect(skippedReport.report).toBeNull();

		// 7. 回到预设库删除预设
		await page.goto("/settings?section=presets");
		const itemToDelete = page
			.getByTestId("preset-library-section")
			.getByTestId("preset-library-item")
			.filter({ hasText: "夜航默认预设" });
		await itemToDelete.getByRole("button", { name: /^删除/ }).click();
		await itemToDelete.getByRole("button", { name: /^确认删除/ }).click();
		await expect(
			page.getByTestId("preset-library-section").getByText("暂无已保存的预设"),
		).toBeVisible();
	});

	test("新建故事随卡直传本地预设、勾选自动放行仅限 media/cdn 且底部可跳转创世工坊", async ({
		page,
	}) => {
		await page.goto("/");
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		const dialog = page.getByRole("form", { name: "新建故事" });
		await expect(dialog).toBeVisible();

		// 卡片前端自动放行复选框默认不勾选（I18）
		const optIn = dialog.getByRole("checkbox", {
			name: /卡片含前端界面时，导入后自动启用并放行图片与公共/,
		});
		await expect(optIn).not.toBeChecked();

		await dialog.getByLabel("角色卡文件").setInputFiles({
			name: "frontend-card.json",
			mimeType: "application/json",
			buffer: Buffer.from(JSON.stringify(FRONTEND_CARD)),
		});
		await dialog.getByLabel("提示词预设文件").setInputFiles({
			name: "inline-style.json",
			mimeType: "application/json",
			buffer: Buffer.from(
				makePresetJson({
					name: "随卡直传文风",
					temperature: 0.85,
					maxTokens: 2600,
					instruction: "随卡上传的一次性写作指令。",
				}),
			),
		});
		await expect(dialog).toContainText("inline-style.json");

		await optIn.check();
		await expect(optIn).toBeChecked();
		await expectNoHorizontalOverflow(page);

		await dialog.getByRole("button", { name: "开始" }).click();
		await page.waitForURL(/\/stories\/[^/]+\/play$/);

		const storyId = decodeURIComponent(
			/\/stories\/([^/]+)\/play$/.exec(page.url())?.[1] ?? "",
		);
		expect(storyId).not.toBe("");

		// 校验随卡直传预设已生效
		const writing = (await (
			await page.request.get(
				`/api/stories/${encodeURIComponent(storyId)}/writing`,
			)
		).json()) as WritingView;
		expect(
			writing.entries.some((entry) =>
				entry.content.includes("随卡上传的一次性写作指令"),
			),
		).toBe(true);

		// 校验 compat.st-card-sandbox 已启用，且仅放行 media/cdn，不放行 api（I18）
		const plugins = (await (
			await page.request.get(
				`/api/stories/${encodeURIComponent(storyId)}/plugins`,
			)
		).json()) as StoryPluginsView;
		expect(
			plugins.plugins.find((p) => p.id === "compat.st-card-sandbox")?.enabled,
		).toBe(true);

		const sandbox = (await (
			await page.request.get(
				`/api/stories/${encodeURIComponent(storyId)}/sandbox`,
			)
		).json()) as StorySandboxView;
		expect(sandbox.allowedDomainGroups.media).toContain("img.example.com");
		expect(sandbox.allowedDomainGroups.cdn).toContain("cdn.example.com");
		expect(sandbox.allowedDomainGroups.api).not.toContain("api.example.com");
		expect(sandbox.allowedDomains).not.toContain("api.example.com");

		// 校验弹窗底部「前往创世工坊 →」引导链接可用
		await page.goto("/");
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		await page
			.getByRole("form", { name: "新建故事" })
			.getByRole("button", { name: "前往创世工坊 →" })
			.click();
		await expect(page).toHaveURL(/\/worldsmith/);
	});
});
