import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("大预设能就地浏览、查找、编辑和撤销移除，手机不横向溢出", async ({
	page,
}) => {
	const prompts = Array.from({ length: 172 }, (_, i) => ({
		identifier: `guidance-${i}-long-identifier-for-narrow-screens`,
		name: `章节 ${i + 1} · 旁白与气氛${"记录".repeat(9)}`,
		role: "system",
		enabled: true,
		content: `第 ${i + 1} 个场景`,
	}));
	const response = await page.request.post("/api/presets", {
		data: {
			name: "航路编排练习",
			rawJson: JSON.stringify({
				prompts,
				temperature: 0.7,
				openai_max_tokens: 32768,
				prompt_order: [
					{
						character_id: 100001,
						order: prompts.map(({ identifier }) => ({
							identifier,
							enabled: true,
						})),
					},
				],
			}),
		},
	});
	expect(response.ok()).toBe(true);
	const { id } = await response.json();
	try {
		await page.goto("/assets/presets");
		await page.getByRole("button", { name: /航路编排练习/ }).click();
		const editor = page.getByRole("textbox", {
			name: "提示词内容",
			exact: true,
		});
		await expect(editor).toHaveValue("第 1 个场景");
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - window.innerWidth,
			),
		).toBe(0);
		expect(
			await editor.evaluate((el) => el.getBoundingClientRect().top),
		).toBeLessThan(1350);
		const search = page.getByRole("searchbox", { name: "查找提示词" });
		await search.fill("章节 171");
		await search.press("Enter");
		await expect(editor).toBeFocused();
		await expect(editor).toHaveValue("第 171 个场景");
		await editor.fill("窗前的潮声");
		await search.fill("");
		await search.press("Tab");
		await page.keyboard.press("ArrowDown");
		await expect(editor).toHaveValue("第 172 个场景");
		await page.keyboard.press("ArrowUp");
		await expect(editor).toHaveValue("窗前的潮声");
		await page.getByRole("button", { name: "移除条目" }).click();
		await expect(editor).toHaveValue("第 172 个场景");
		await page.getByRole("button", { name: "撤销移除" }).click();
		await expect(editor).toHaveValue("窗前的潮声");
		await page.getByRole("button", { name: "上移条目" }).click();
		await page.getByText("采样与输出", { exact: true }).click();
		await page.getByLabel(/最大输出 Token/).fill("65535");
		await page.getByRole("button", { name: "保存预设" }).click();
		await expect(page.getByText(/已保存预设/)).toBeVisible();
		const saved = await (await page.request.get(`/api/presets/${id}`)).json();
		const raw = JSON.parse(saved.rawJson);
		expect(raw.openai_max_tokens).toBe(65535);
		expect(raw.prompts).toHaveLength(172);
		expect(
			raw.prompts.find(
				(p: { identifier: string }) => p.identifier === prompts[170].identifier,
			).content,
		).toBe("窗前的潮声");
		expect(raw.prompt_order[0].order[169].identifier).toBe(
			prompts[170].identifier,
		);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - window.innerWidth,
			),
		).toBe(0);
	} finally {
		await page.request.delete(`/api/presets/${id}`);
	}
});

test("各资产页的 JSON 导入都能用键盘打开文件选择器", async ({ page }) => {
	for (const tab of [
		"presets",
		"profiles",
		"personas",
		"quick-replies",
		"transforms",
		"lore",
	]) {
		await page.goto(`/assets/${tab}`);
		const button = page.getByRole("button", { name: "导入 JSON", exact: true });
		await expect(button).toBeVisible({ timeout: 5000 });
		await button.focus();
		const chooser = page.waitForEvent("filechooser", { timeout: 5000 });
		await page.keyboard.press("Enter");
		await (await chooser).setFiles([]);
		await expect(button).toBeEnabled();
	}
});
