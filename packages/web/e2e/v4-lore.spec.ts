import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description: "旧宅的守夜人，习惯在门厅点一盏灯。",
		first_mes: "门外的雨下了一整夜。",
		character_book: {
			name: "旧宅",
			entries: [
				{
					id: 1,
					keys: ["门厅"],
					comment: "人物 · 门厅",
					content: "门厅的灯总是亮着，直到有人敲门。",
					enabled: true,
				},
				{
					id: 2,
					keys: [],
					comment: "规则 · 门禁",
					content: "每次推门要消耗 1 点体力。",
					enabled: true,
					constant: true,
				},
			],
		},
	},
} as const;

const DOOR_CONTENT = "门厅的灯总是亮着，直到有人敲门。";
const EDITED_CONTENT = "门厅的灯被她熄了。";

async function createLoreStory(page: Page, title: string): Promise<string> {
	const id = `e2e-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: { card: { format: "json", data: JSON.stringify(CARD) } },
	});
	expect(imported.ok()).toBeTruthy();
	return id;
}

interface LoreCopyView {
	readonly entries: readonly {
		readonly id: string;
		readonly name: string;
		readonly content: string;
		readonly disabled: boolean;
	}[];
}

async function loreCopy(page: Page, storyId: string): Promise<LoreCopyView> {
	const response = await page.request.get(`/api/stories/${storyId}/lore-copy`);
	expect(response.ok()).toBeTruthy();
	return (await response.json()) as LoreCopyView;
}

test.describe("新界面设定页", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("改设定只影响这个故事，能停用、恢复原卡，也能在优化与原样之间切换", async ({
		page,
	}) => {
		const stamp = Date.now();
		const storyId = await createLoreStory(page, `设定页 ${stamp}`);
		const otherId = await createLoreStory(page, `设定页对照 ${stamp}`);
		await page.goto(`/stories/${storyId}/lore`);

		const lore = page.locator('[data-view="lore"]');
		await expect(lore).toBeVisible();
		await expect(lore.locator("h1")).toContainText("设定");

		// 类型分布与「每轮固定带入」的前后对比。
		await expect(lore.locator(".bar i")).toHaveCount(2);
		await expect(lore.locator(".cost")).toContainText("每轮固定带入");

		// 按类型筛选：人物地点只剩门厅，全部恢复两条。
		await lore.getByRole("button", { name: /人物地点/ }).click();
		await expect(lore.locator("#entries .entry")).toHaveCount(1);
		await expect(lore.locator("#entries .entry")).toContainText("门厅");
		await lore.getByRole("button", { name: /全部/ }).click();
		await expect(lore.locator("#entries .entry")).toHaveCount(2);

		// 就地修改一条，只写进这个故事的副本。
		const door = lore.locator(".entry").filter({ hasText: "门厅" });
		await door.locator(".head").click();
		await door.locator("textarea").fill(EDITED_CONTENT);
		await door.getByRole("button", { name: "保存" }).click();
		await expect(page.locator(".toast")).toContainText("已保存");
		await expect(door.getByText("你改的")).toBeVisible();
		await page.reload();

		const edited = lore.locator(".entry").filter({ hasText: "门厅" });
		await edited.locator(".head").click();
		await expect(edited.locator("textarea")).toHaveValue(EDITED_CONTENT);
		await expect(edited.getByText("你改的")).toBeVisible();

		const other = await loreCopy(page, otherId);
		const untouched = other.entries.find((entry) =>
			entry.name.includes("门厅"),
		);
		expect(untouched?.content).toBe(DOOR_CONTENT);

		// 停用只影响这一条，刷新后保持。
		const doorSwitch = edited.getByRole("switch", { name: /启用/ });
		await doorSwitch.click();
		await expect(page.locator(".toast")).toContainText("已停用");
		await expect(doorSwitch).toHaveAttribute("aria-checked", "false");
		await page.reload();
		const disabled = lore.locator(".entry").filter({ hasText: "门厅" });
		await expect(
			disabled.getByRole("switch", { name: /启用/ }),
		).toHaveAttribute("aria-checked", "false");

		// 恢复原卡：内容回到卡里的样子，修改与停用都撤销，历史仍可查。
		const before = await loreCopy(page, storyId);
		const doorEntry = before.entries.find((entry) =>
			entry.name.includes("门厅"),
		);
		expect(doorEntry).toBeDefined();
		await lore.getByRole("button", { name: "恢复原卡" }).click();
		await lore.getByRole("button", { name: "确认恢复" }).click();
		await expect(page.locator(".toast")).toContainText("恢复成卡的原样");
		await page.reload();

		const restored = lore.locator(".entry").filter({ hasText: "门厅" });
		await restored.locator(".head").click();
		await expect(restored.locator("textarea")).toHaveValue(DOOR_CONTENT);
		await expect(restored.getByText("你改的")).toHaveCount(0);
		await expect(
			restored.getByRole("switch", { name: /启用/ }),
		).toHaveAttribute("aria-checked", "true");

		const historyResponse = await page.request.get(
			`/api/stories/${storyId}/memory/history?kind=lore&target=${encodeURIComponent(doorEntry?.id ?? "")}`,
		);
		expect(historyResponse.ok()).toBeTruthy();
		const history = (await historyResponse.json()) as {
			edits: readonly { source: string }[];
		};
		expect(history.edits.some((edit) => edit.source === "restore")).toBe(true);

		// 优化与原样切换，刷新后保持。
		const mode = lore.getByRole("group", { name: "导入方式" });
		await mode.getByRole("button", { name: "原样" }).click();
		await expect(mode.getByRole("button", { name: "原样" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await page.reload();
		const modeAfterReload = lore.getByRole("group", { name: "导入方式" });
		await expect(
			modeAfterReload.getByRole("button", { name: "原样" }),
		).toHaveAttribute("aria-pressed", "true");
		await modeAfterReload.getByRole("button", { name: "优化" }).click();
		await expect(
			modeAfterReload.getByRole("button", { name: "优化" }),
		).toHaveAttribute("aria-pressed", "true");

		await expectNoHorizontalOverflow(page);
	});

	test("原生世界图谱五个分页完整可用并支持将既有设定迁入图谱", async ({
		page,
	}) => {
		const stamp = Date.now();
		const id = `e2e-codex-${randomUUID()}`;
		const created = await page.request.post("/api/stories", {
			data: { id, title: `世界图谱 ${stamp}` },
		});
		expect(created.ok()).toBeTruthy();

		await page.goto(`/stories/${id}/lore`);
		const lore = page.locator('[data-view="lore"]');
		const codex = lore.locator(".codex-console");
		await expect(codex).toBeVisible();
		await expect(
			codex.getByRole("heading", { name: "世界图谱" }),
		).toBeVisible();

		// 原生空故事不展示 ST 世界书审计与卡片脚本杂项
		await expect(lore.locator(".audit")).toHaveCount(0);
		await expect(lore.locator(".sandbox-perms")).toHaveCount(0);

		// 1. 世界法则
		await codex.getByLabel("法则标题").fill("禁夜令");
		await codex.getByLabel("法则内容").fill("子夜钟响后门厅不可点灯。");
		await codex.getByRole("button", { name: "添加法则" }).click();
		await expect(codex.getByText("禁夜令")).toBeVisible();

		// 2. 角色花名册
		await codex.getByRole("tab", { name: "角色花名册" }).click();
		await codex.getByLabel("条目名称").fill("林雪");
		await codex.getByLabel("故事定位").selectOption("protagonist");
		await codex.getByLabel("新建一句话简介").fill("旧宅守夜人");
		await codex.getByLabel("新建公开设定").fill("习惯提着防风煤油灯。");
		await codex.getByRole("button", { name: "新建条目" }).click();
		await expect(codex.getByText("林雪")).toBeVisible();

		await codex.getByLabel("条目名称").fill("阿宁");
		await codex.getByLabel("故事定位").selectOption("main");
		await codex.getByLabel("新建一句话简介").fill("雨夜邮差");
		await codex.getByRole("button", { name: "新建条目" }).click();
		await expect(codex.getByText("阿宁")).toBeVisible();

		// 3. 关系
		await codex.getByRole("tab", { name: "关系" }).click();
		await codex.getByLabel("关系类型").fill("搭档");
		await codex.getByLabel("关系说明").fill("雨夜共守旧宅");
		await codex.getByRole("button", { name: "添加关系" }).click();
		await expect(codex.getByText("搭档")).toBeVisible();

		// 4. 私密与误解（无负向列）
		await codex.getByRole("tab", { name: "私密与误解" }).click();
		await expect(codex.locator("thead")).not.toContainText("不知道");
		await codex.getByLabel("秘密事实").fill("门厅暗格藏着铜钥匙");
		await codex.getByLabel("知情者").fill("林雪");
		await codex.getByLabel("局部认知或误解").fill("阿宁：以为钥匙早丢在河底");
		await codex.getByRole("button", { name: "添加秘密" }).click();
		await expect(codex.getByText("门厅暗格藏着铜钥匙")).toBeVisible();

		// 5. 开放伏笔
		await codex.getByRole("tab", { name: "开放伏笔" }).click();
		await codex.getByLabel("伏笔标题").fill("阁楼木门后的敲击声");
		await codex.getByRole("button", { name: "添加伏笔" }).click();
		await expect(codex.getByText("阁楼木门后的敲击声")).toBeVisible();

		await page.reload();
		await expect(codex.getByText("禁夜令")).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});

	test("0-LLM 世界书测试触发与卡片沙箱存储管理面板可用", async ({ page }) => {
		const stamp = Date.now();
		const storyId = await createLoreStory(page, `试测与存储 ${stamp}`);

		// 切到原样模式使常驻与关键词直接对应，同时开启卡片沙箱并预置 local/session/IDB 键
		expect(
			(
				await page.request.put(`/api/stories/${storyId}/settings`, {
					data: { importMode: "raw" },
				})
			).ok(),
		).toBeTruthy();
		expect(
			(
				await page.request.put(`/api/stories/${storyId}/plugins`, {
					data: { switches: { "compat.st-card-sandbox": true } },
				})
			).ok(),
		).toBeTruthy();
		for (const item of [
			{ scope: "local", key: "hud_theme", value: "dark" },
			{
				scope: "local",
				key: "__st_idb_v1__:store:card_db:saves",
				value: '{"slot":1}',
			},
			{ scope: "session", key: "last_tab", value: "inventory" },
		]) {
			const res = await page.request.post(
				`/api/stories/${storyId}/sandbox/storage`,
				{
					data: { op: "set", ...item },
				},
			);
			expect(res.ok()).toBeTruthy();
		}

		await page.goto(`/stories/${storyId}/lore`);
		const lore = page.locator('[data-view="lore"]');
		await expect(lore).toBeVisible();

		// 1. 0-LLM 世界书测试触发模拟器
		const sim = lore.getByTestId("lore-simulate-panel");
		await expect(sim).toBeVisible();
		await sim.getByRole("button", { name: "测试触发" }).click();
		await sim.getByLabel("测试文本").fill("我推开门厅的木门。");
		await sim.getByRole("button", { name: "运行测试" }).click();
		await expect(sim.getByText("命中 2 条")).toBeVisible();
		await expect(sim.getByText("人物 · 门厅")).toBeVisible();
		await expect(sim.getByText("规则 · 门禁")).toBeVisible();
		await expect(sim.locator("code.ok", { hasText: "门厅" })).toBeVisible();

		// 点击「定位条目」展开对应条目
		await sim
			.locator("li")
			.filter({ hasText: "人物 · 门厅" })
			.getByRole("button", { name: "定位条目" })
			.click();
		await expect(
			lore.locator(".entry").filter({ hasText: "门厅" }).locator("textarea"),
		).toHaveValue(DOOR_CONTENT);

		// 2. 卡片沙箱存储配额与键值管理面板
		await lore.getByRole("tab", { name: "脚本与权限" }).click();
		const storage = lore.getByTestId("sandbox-storage-panel");
		await expect(storage).toBeVisible();
		await expect(storage.getByText("共 3 项")).toBeVisible();
		await storage.getByRole("button", { name: "管理存储空间" }).click();
		await expect(storage.getByText("普通键值（localStorage）")).toBeVisible();
		await expect(storage.getByText("IndexedDB 数据（代理存储）")).toBeVisible();
		await expect(storage.getByText("hud_theme")).toBeVisible();
		await expect(storage.getByText("card_db / saves")).toBeVisible();

		// 单条删除 hud_theme（带内联二次确认）
		const hudThemeRow = storage.locator("li").filter({ hasText: "hud_theme" });
		await hudThemeRow.getByRole("button", { name: "删除" }).click();
		await hudThemeRow.getByRole("button", { name: "确认删除" }).click();
		await expect(
			page.locator(".toast").filter({ hasText: "已删除该存储条目" }).last(),
		).toBeVisible();
		await expect(storage.getByText("hud_theme")).toHaveCount(0);

		// 切到 session 查看
		await storage
			.getByRole("button", { name: /会话存储（session · 1）/ })
			.click();
		await expect(storage.getByText("last_tab")).toBeVisible();

		// 二次确认一键清空全部存储
		await storage.getByRole("button", { name: "一键清空" }).click();
		await storage.getByRole("button", { name: "确认全部清空" }).click();
		await expect(
			page
				.locator(".toast")
				.filter({ hasText: "已清空当前故事的全部卡片存储" })
				.last(),
		).toBeVisible();
		await expect(storage.getByText("共 0 项")).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});
});
