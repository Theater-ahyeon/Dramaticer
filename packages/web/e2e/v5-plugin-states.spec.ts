import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers";
import { login, sendTurn } from "./helpers";

const CARD_WITH_LORE = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "星灯守望者",
		description: "旧港灯塔的守望者。",
		first_mes: "<stat>气力：5</stat>\n海雾漫过石阶。",
		character_book: {
			name: "旧港设定",
			entries: [
				{
					id: 1,
					keys: ["灯塔"],
					comment: "旧港灯塔规则",
					content: "子夜之后灯塔顶部铜钟禁止敲响。",
					constant: true,
					enabled: true,
				},
			],
		},
		extensions: {
			regex_scripts: [
				{
					id: "stat-ui",
					scriptName: "简易状态",
					findRegex: "/<stat>([\\s\\S]*?)<\\/stat>/g",
					replaceString: '<div class="stat-pill">$1</div>',
					trimStrings: [],
					placement: [2],
					disabled: false,
					markdownOnly: false,
					promptOnly: false,
					runOnEdit: false,
				},
			],
			tavern_helper: {
				scripts: [
					{
						id: "host-plugin-states",
						name: "三态测试脚本",
						content: 'console.log("ok");',
						enabled: true,
						type: "script",
						info: "",
						button: {},
						data: {},
					},
				],
			},
		},
	},
};

test.describe("Cordis 三态热切换、互斥冲突横幅、mid-story retain 与 lore 迁移", () => {
	test("next-gen-native -> native-brain-card-ui -> 409 互斥 -> full-st-verbatim -> retain -> migrate-lore", async ({
		page,
	}) => {
		await login(page);
		const storyId = `e2e-plugins-${randomUUID()}`;
		const created = await page.request.post("/api/stories", {
			data: { id: storyId, title: "插件三态热切换" },
		});
		expect(created.ok()).toBeTruthy();
		const imported = await page.request.post(`/api/stories/${storyId}/import`, {
			data: { card: { format: "json", data: JSON.stringify(CARD_WITH_LORE) } },
		});
		expect(imported.ok()).toBeTruthy();

		// 1) 默认状态：next-gen-native，兼容扩展关闭
		await page.goto(`/stories/${storyId}/prefs?tab=feat`);
		const consoleRegion = page.getByRole("region", { name: "能力组合与扩展" });
		await expect(consoleRegion).toBeVisible();
		await expect(
			consoleRegion.locator('[data-profile-id="next-gen-native"]'),
		).toHaveAttribute("aria-pressed", "true");
		await consoleRegion.locator(".plugin-advanced > summary").click();
		await expect(
			consoleRegion.getByRole("switch", { name: "原卡前端渲染沙箱" }),
		).toHaveAttribute("aria-checked", "false");
		await expect(
			consoleRegion.getByRole("switch", { name: "原样设定书触发" }),
		).toHaveAttribute("aria-checked", "false");

		// 2) 热切换到 native-brain-card-ui：保留原生世界图谱并叠加原卡前端沙箱
		await consoleRegion
			.locator('[data-profile-id="native-brain-card-ui"]')
			.click();
		await expect(
			consoleRegion.locator('[data-profile-id="native-brain-card-ui"]'),
		).toHaveAttribute("aria-pressed", "true");
		await expect(
			consoleRegion.getByRole("switch", { name: "原生世界图谱" }),
		).toHaveAttribute("aria-checked", "true");
		await expect(
			consoleRegion.getByRole("switch", { name: "原卡前端渲染沙箱" }),
		).toHaveAttribute("aria-checked", "true");

		// 3) 在 native.world-codex 开启下尝试打开 compat.st-worldbook -> 触发 409 互斥冲突横幅
		const worldbookSwitch = consoleRegion.getByRole("switch", {
			name: "原样设定书触发",
		});
		const conflictRespPromise = page.waitForResponse(
			(resp) =>
				resp.url().includes(`/api/stories/${storyId}/plugins`) &&
				resp.request().method() === "PUT" &&
				resp.status() === 409,
		);
		await worldbookSwitch.click();
		const conflictResp = await conflictRespPromise;
		expect(conflictResp.status()).toBe(409);

		const banner = page.getByTestId("plugin-conflict-banner");
		await expect(banner).toBeVisible();
		await expect(banner).toContainText("世界知识");
		await expect(banner.getByRole("button").first()).toBeVisible();
		await banner.getByRole("button", { name: "知道了" }).click();
		await expect(banner).toHaveCount(0);

		// 4) 切换到 full-st-verbatim 并在中途继续发一轮（原样兼容开关全开）
		await consoleRegion.locator('[data-profile-id="full-st-verbatim"]').click();
		await expect(
			consoleRegion.locator('[data-profile-id="full-st-verbatim"]'),
		).toHaveAttribute("aria-pressed", "true");
		await expect(worldbookSwitch).toHaveAttribute("aria-checked", "true");
		await expect(
			consoleRegion.getByRole("switch", { name: "原样提示词预设" }),
		).toHaveAttribute("aria-checked", "true");
		await expect(
			consoleRegion.getByRole("switch", { name: "兼容变量扩展" }),
		).toHaveAttribute("aria-checked", "true");

		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "我查看塔顶的铜钟。");
		const countAtCompat = await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json();
		expect(countAtCompat.nodes.length).toBeGreaterThanOrEqual(3);

		// 在酒馆兼容态下新增一条尚未迁入原生世界图的设定，供切回原生后通过横幅迁移
		const grantLoreResp = await page.request.post(
			`/api/stories/${storyId}/sandbox/capabilities`,
			{ data: { capability: "writeLore", granted: true } },
		);
		expect(grantLoreResp.ok()).toBeTruthy();
		const addLoreResp = await page.request.post(
			`/api/stories/${storyId}/sandbox/lore`,
			{
				data: {
					renderer: "st-helper-host",
					entries: [
						{
							name: "灯塔密室",
							content: "灯塔底层石门后藏有旧航海日志。",
							constant: true,
							keywords: ["密室"],
						},
					],
				},
			},
		);
		expect(addLoreResp.ok()).toBeTruthy();

		// 5) 中途切回 next-gen-native：既有楼层/设定保留（retain 策略），且可一键迁入原生世界库
		await page.goto(`/stories/${storyId}/prefs?tab=feat`);
		await consoleRegion.locator('[data-profile-id="next-gen-native"]').click();
		await expect(
			consoleRegion.locator('[data-profile-id="next-gen-native"]'),
		).toHaveAttribute("aria-pressed", "true");
		await consoleRegion.locator(".plugin-advanced > summary").click();
		await expect(
			consoleRegion.getByRole("switch", { name: "原卡前端渲染沙箱" }),
		).toHaveAttribute("aria-checked", "false");

		// 旧楼层数据仍然保留（retain）
		const pathAfterRetain = await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json();
		expect(pathAfterRetain.nodes.length).toBe(countAtCompat.nodes.length);

		const migrationBanner = page.getByTestId("lore-migration-banner");
		await expect(migrationBanner).toBeVisible();
		await migrationBanner
			.getByRole("button", { name: "将既有设定迁入原生世界库" })
			.click();
		await expect(migrationBanner).toHaveCount(0);

		// 刷新确认迁移持久化且界面无横向溢出
		await page.reload();
		await expect(
			page.getByRole("region", { name: "能力组合与扩展" }),
		).toBeVisible();
		await expect(page.getByTestId("lore-migration-banner")).toHaveCount(0);
		await expectNoHorizontalOverflow(page);
	});
});
