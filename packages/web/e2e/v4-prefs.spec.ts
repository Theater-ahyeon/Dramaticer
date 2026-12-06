import { type Page, expect, test } from "@playwright/test";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
} from "./helpers";

/** 底部「开了 N 项」；token 估算挪到了检视器，这里只数开关。 */
async function enabledCount(page: Page): Promise<number> {
	const text = await page.locator(".total .num").textContent();
	return Number((text ?? "").replace(/[^\d]/g, ""));
}

test.describe("新界面设置页", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("档位一键切换一组开关，底部合计随开关变化，写作选项能改", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `设置页 ${Date.now()}`);
		await page.goto(`/stories/${storyId}/prefs`);

		const prefs = page.locator('[data-view="prefs"]');
		await expect(prefs).toBeVisible();
		await expect(prefs.locator("h1")).toHaveText("设置");

		// 写作选项就在第一页，改一项后落定。
		const dials = page.locator("#dials");
		await expect(dials).toBeVisible();
		const person = dials.getByRole("group", { name: "人称", exact: true });
		await person.getByRole("button", { name: "我" }).click();
		await expect(person.getByRole("button", { name: "我" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await page.reload();
		await expect(
			page
				.locator("#dials")
				.getByRole("group", { name: "人称", exact: true })
				.getByRole("button", { name: "我" }),
		).toHaveAttribute("aria-pressed", "true");

		// Ticket 04 新增写作拨盘：主角人称、角色人称（收在「更多称呼设置」）、输入处理、保持立场、减少套话。
		const reloadedDialsBefore = page.locator("#dials");
		await reloadedDialsBefore.locator(".dial-more > summary").click();
		const protagonistPerson = reloadedDialsBefore.getByRole("group", {
			name: "主角人称",
			exact: true,
		});
		await protagonistPerson.getByRole("button", { name: "他" }).click();
		await expect(
			protagonistPerson.getByRole("button", { name: "他" }),
		).toHaveAttribute("aria-pressed", "true");

		const characterPerson = reloadedDialsBefore.getByRole("group", {
			name: "角色人称",
			exact: true,
		});
		await characterPerson
			.getByRole("button", { name: "多视角第一人称" })
			.click();
		await expect(
			characterPerson.getByRole("button", { name: "多视角第一人称" }),
		).toHaveAttribute("aria-pressed", "true");

		const inputHandling = reloadedDialsBefore.getByRole("group", {
			name: "输入处理",
			exact: true,
		});
		await inputHandling
			.getByRole("button", { name: "顺势推进少量动作" })
			.click();
		await expect(
			reloadedDialsBefore.getByRole("switch", {
				name: "替我行动",
				exact: true,
			}),
		).toHaveAttribute("aria-checked", "true");
		await inputHandling.getByRole("button", { name: "严格防抢话" }).click();
		await expect(
			inputHandling.getByRole("button", { name: "严格防抢话" }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(
			reloadedDialsBefore.getByRole("switch", {
				name: "替我行动",
				exact: true,
			}),
		).toHaveAttribute("aria-checked", "false");

		const antiSycophancy = reloadedDialsBefore.getByRole("switch", {
			name: "保持立场",
			exact: true,
		});
		await antiSycophancy.click();
		await expect(antiSycophancy).toHaveAttribute("aria-checked", "true");

		const antiGrease = reloadedDialsBefore.getByRole("switch", {
			name: "减少套话",
			exact: true,
		});
		await antiGrease.click();
		await expect(antiGrease).toHaveAttribute("aria-checked", "true");

		await page.reload();
		const reloadedDials = page.locator("#dials");
		await reloadedDials.locator(".dial-more > summary").click();
		await expect(
			reloadedDials
				.getByRole("group", { name: "主角人称", exact: true })
				.getByRole("button", { name: "他" }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(
			reloadedDials
				.getByRole("group", { name: "角色人称", exact: true })
				.getByRole("button", { name: "多视角第一人称" }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(
			reloadedDials
				.getByRole("group", { name: "输入处理", exact: true })
				.getByRole("button", { name: "严格防抢话" }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(
			reloadedDials.getByRole("switch", { name: "替我行动", exact: true }),
		).toHaveAttribute("aria-checked", "false");
		await expect(
			reloadedDials.getByRole("switch", { name: "保持立场", exact: true }),
		).toHaveAttribute("aria-checked", "true");
		await expect(
			reloadedDials.getByRole("switch", { name: "减少套话", exact: true }),
		).toHaveAttribute("aria-checked", "true");

		// P1-10：全局外观不在单故事 prefs 出现；在全局设置页固定暗色并持久化，改回跟随系统去掉固定。
		await expect(page.getByRole("group", { name: "外观" })).toHaveCount(0);

		// 功能页：默认标准档，且不再有「模型」分页，Cordis 插件控制台纯中文无英文 schema 键。
		await expect(
			page.locator(".subtabs").getByRole("tab", { name: "模型" }),
		).toHaveCount(0);
		await page.locator(".subtabs").getByRole("tab", { name: "功能" }).click();
		const pluginConsole = page.getByRole("region", { name: "能力组合与扩展" });
		await expect(pluginConsole).toBeVisible();
		await expect(
			pluginConsole.getByRole("button", { name: /原生模式/ }),
		).toHaveAttribute("aria-pressed", "true");
		const consoleText = (await pluginConsole.innerText()).toLowerCase();
		expect(consoleText).not.toContain("native.");
		expect(consoleText).not.toContain("compat.");
		expect(consoleText).not.toContain("capabilitygroup");
		// 展开按模块微调，验证互斥拦截 + 一键切换建议
		await pluginConsole.locator(".plugin-advanced > summary").click();
		await pluginConsole.getByRole("switch", { name: "原样设定书触发" }).click();
		const conflictBanner = page.getByTestId("plugin-conflict-banner");
		await expect(conflictBanner).toBeVisible();
		await expect(conflictBanner).toContainText("世界知识");
		await conflictBanner
			.getByRole("button", { name: /只保留「原样设定书触发」/ })
			.click();
		await expect(conflictBanner).toHaveCount(0);
		await expect(
			pluginConsole.getByRole("switch", { name: "原样设定书触发" }),
		).toHaveAttribute("aria-checked", "true");
		await pluginConsole.getByRole("button", { name: /原生模式/ }).click();
		await expect(
			pluginConsole.getByRole("switch", { name: "原生世界图谱" }),
		).toHaveAttribute("aria-checked", "true");

		const groups = page.locator("#groups");
		await expect(groups).toBeVisible();
		// 北极星指标（每百楼带原因重写率）在检视器里，不在设置页。
		await expect(page.locator("#groups #rerolls")).toHaveCount(0);
		await page.keyboard.press("Control+.");
		const rerolls = page
			.getByRole("dialog", { name: "检视器" })
			.locator("#rerolls");
		await expect(rerolls).toContainText("重写率");
		await expect(rerolls.locator("tbody tr")).toHaveCount(7);
		await expect(rerolls).toContainText("未选原因");
		await page.keyboard.press("Escape");
		const tier = page.locator(".feat-tier-bar .seg");
		await expect(tier.getByRole("button", { name: "标准" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		const scribe = page.getByRole("switch", { name: "自动记录" });
		await expect(scribe).toHaveAttribute("aria-checked", "true");
		const standardSum = await enabledCount(page);
		expect(standardSum).toBeGreaterThan(0);

		// 完整：一批开关被打开，合计变大。
		await tier.getByRole("button", { name: "完整" }).click();
		await expect(scribe).toHaveAttribute("aria-checked", "true");
		const prepare = page.getByRole("switch", { name: "提前备好" });
		await expect(prepare).toHaveAttribute("aria-checked", "true");
		const immersiveSum = await enabledCount(page);
		expect(immersiveSum).toBeGreaterThan(standardSum);

		// 轻量：同一批开关被关掉，合计变小。
		await tier.getByRole("button", { name: "轻量" }).click();
		await expect(scribe).toHaveAttribute("aria-checked", "false");
		await expect(prepare).toHaveAttribute("aria-checked", "false");
		const liteSum = await enabledCount(page);
		expect(liteSum).toBeLessThan(standardSum);

		const total = page.locator(".total");
		await expect(total).toContainText("开了");
		await expect(total).not.toContainText("token");

		// 逐项开关：关掉场记后少一项，刷新后保持。
		await tier.getByRole("button", { name: "标准" }).click();
		await expect(scribe).toHaveAttribute("aria-checked", "true");
		const beforeToggle = await enabledCount(page);
		await scribe.click();
		await expect(scribe).toHaveAttribute("aria-checked", "false");
		await expect.poll(() => enabledCount(page)).toBe(beforeToggle - 1);
		await page.reload();
		await page.locator(".subtabs").getByRole("tab", { name: "功能" }).click();
		await expect(
			page.getByRole("switch", { name: "自动记录" }),
		).toHaveAttribute("aria-checked", "false");
		expect(await enabledCount(page)).toBe(beforeToggle - 1);

		// 合计贴在页面底部，窄屏也不横向溢出。
		const box = await page.locator(".total").boundingBox();
		expect(box).not.toBeNull();
		const viewport = page.viewportSize();
		expect(box?.x ?? 0).toBeGreaterThanOrEqual(0);
		expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
			viewport?.width ?? 0,
		);
		await expectNoHorizontalOverflow(page);

		// 全局设置页的外观固定成暗色后刷新仍然生效，改回跟随系统就去掉固定。
		await page.goto("/settings");
		await page.getByRole("button", { name: "外观与备份" }).click();
		const looks = page.getByRole("group", { name: "外观" });
		await looks.getByRole("button", { name: "暗" }).click();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await page.reload();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await expect(
			page
				.getByRole("group", { name: "外观" })
				.getByRole("button", { name: "暗" }),
		).toHaveAttribute("aria-pressed", "true");
		await page
			.getByRole("group", { name: "外观" })
			.getByRole("button", { name: "跟随系统" })
			.click();
		await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
	});
});
