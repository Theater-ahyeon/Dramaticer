import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import {
	DB_PATH,
	createImportedStory,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	login,
} from "./helpers";

const BATCH_LORE_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "雾港守灯人",
		description: "负责维系白鸥港雾钟与灯塔的守灯人。",
		first_mes: "港口起雾时，钟声总会先响一声。",
		character_book: {
			name: "雾港设定集",
			entries: [
				{
					id: 1,
					keys: ["门厅"],
					comment: "门厅灯盏",
					content: "门厅铜灯在暴雨夜绝不熄灭。",
					enabled: true,
				},
				{
					id: 2,
					keys: ["钟楼"],
					comment: "钟楼规矩",
					content: "三响开场钟之前不得擅动主灯台制动阀。",
					enabled: true,
				},
				{
					id: 3,
					keys: ["渡口"],
					comment: "雾港渡口",
					content: "封桥之后渡口只进不出，直至清晨六时。",
					enabled: true,
				},
			],
		},
	},
} as const;

interface UsageStatsSnapshot {
	readonly totalCalls: number;
	readonly totalInputTokens: number;
	readonly totalOutputTokens: number;
	readonly totalTokens: number;
	readonly totals: {
		readonly allCalls: number;
		readonly cachedTokens: number;
	};
}

interface PersonaListView {
	readonly personas: readonly { readonly id: string; readonly name: string }[];
	readonly defaultPersonaId?: string | null;
}

function attachRuntimeErrorGuard(page: Page): {
	readonly consoleErrors: string[];
	readonly pageErrors: string[];
} {
	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];
	page.on("console", (msg) => {
		if (msg.type() === "error") consoleErrors.push(msg.text());
	});
	page.on("pageerror", (error) => {
		pageErrors.push(error.message);
	});
	return { consoleErrors, pageErrors };
}

async function measureOverflowPx(page: Page): Promise<number> {
	return page.evaluate(() =>
		Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
	);
}

async function openBranchTree(page: Page): Promise<void> {
	const isCompact = (page.viewportSize()?.width ?? 1440) <= 520;
	if (!isCompact) {
		await page.getByRole("button", { name: "打开分支树" }).click();
		return;
	}
	await page.getByRole("button", { name: "故事菜单" }).click();
	await page.getByRole("menuitem", { name: "打开分支树" }).click();
}

async function openPlaySearchBar(page: Page): Promise<void> {
	const isCompact = (page.viewportSize()?.width ?? 1440) <= 520;
	if (!isCompact) {
		await page.getByRole("button", { name: "查找楼层与书签" }).click();
		return;
	}
	await page.getByRole("button", { name: "故事菜单" }).click();
	await page.getByRole("menuitem", { name: "搜索楼层 / 跳楼" }).click();
}

async function openReadingPrefs(page: Page): Promise<void> {
	const isCompact = (page.viewportSize()?.width ?? 1440) <= 520;
	if (!isCompact) {
		await page.getByRole("button", { name: "阅读排版" }).click();
		return;
	}
	await page.getByRole("button", { name: "故事菜单" }).click();
	await page.getByRole("menuitem", { name: "阅读排版" }).click();
}

async function openInspector(page: Page, isMobile: boolean): Promise<void> {
	if (!isMobile) {
		await page.getByRole("button", { name: "打开检视器" }).click();
		return;
	}
	await page.getByRole("button", { name: "工具", exact: true }).click();
	await page.getByRole("menuitem", { name: "检视器" }).click();
}

async function cleanupStory(page: Page, storyId: string | null): Promise<void> {
	if (storyId === null || storyId.length === 0) return;
	await page.request.delete(`/api/stories/${storyId}`).catch(() => {});
}

test.describe("Waves 13-15 新特性双视口端到端闭环", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("Wave 13B：一键示例故事 6 楼加载、双候选切换、3 节点关系图谱、缓存趋势 Sparkline 与用量零污染", async ({
		page,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		const { consoleErrors, pageErrors } = attachRuntimeErrorGuard(page);
		let demoStoryId: string | null = null;

		const usageBeforeRes = await page.request.get("/api/stats/usage?days=30");
		expect(usageBeforeRes.ok()).toBeTruthy();
		const usageBefore = (await usageBeforeRes.json()) as UsageStatsSnapshot;

		try {
			await page.goto("/");
			await expect(page.locator('[data-view="library"]')).toBeVisible();
			await expectNoHorizontalOverflow(page);

			// 真实点击「体验示例故事」创建《雾钟戏院 · 失窃的铜钥匙》
			const demoBtn = page
				.getByRole("button", { name: "体验示例故事" })
				.first();
			await expect(demoBtn).toBeVisible();
			await demoBtn.click();

			await page.waitForURL(/\/stories\/[^/]+\/play$/);
			const match = /\/stories\/([^/]+)\/play$/.exec(page.url());
			expect(match).not.toBeNull();
			demoStoryId = decodeURIComponent(match?.[1] ?? "");
			expect(demoStoryId.length).toBeGreaterThan(0);

			await expect(page.locator('[data-view="play"]')).toBeVisible();
			await expect(page.locator(".sheet-head h1")).toHaveText(
				"雾钟戏院 · 失窃的铜钥匙",
			);

			// 6 楼全部加载（3 用户 + 3 助手）
			const floors = page.locator('#script [id^="floor-"]');
			await expect(floors).toHaveCount(6);
			await expect(page.locator("#script")).toContainText(
				"从夹层里抽出一角泛黄的炭笔图纸",
			);

			// 第 6 楼双候选 < 1 / 2 > 真实切换
			const swipeNav = page.locator(".swipe-nav").last();
			const countBtn = swipeNav.getByRole("button", {
				name: "查看全部 2 个候选",
			});
			await expect(countBtn).toContainText("1 / 2");
			await swipeNav.getByRole("button", { name: "下一个候选" }).click();
			await expect(countBtn).toContainText("2 / 2");
			await expect(page.locator("#script")).toContainText(
				"钥匙没丢，是我顺手藏进了总控室暗格",
			);
			await swipeNav.getByRole("button", { name: "上一个候选" }).click();
			await expect(countBtn).toContainText("1 / 2");
			await expect(page.locator("#script")).toContainText(
				"从夹层里抽出一角泛黄的炭笔图纸",
			);

			// 打开检视器验证上下文区域缓存趋势 SVG Sparkline
			await openInspector(page, isMobile);
			const inspector = page.getByRole("dialog", { name: "检视器" });
			await expect(inspector).toBeVisible();
			const cacheHistory = inspector.getByTestId("inspector-cache-history");
			await expect(cacheHistory).toBeVisible();
			await expect(cacheHistory).toContainText("本故事近");
			await expect(cacheHistory).toContainText("累计省");
			const sparkline = inspector.getByTestId("inspector-cache-sparkline");
			const sparkSvg = sparkline.locator("svg");
			await expect(sparkSvg).toBeVisible();
			await expect(sparkSvg.locator("polyline")).toHaveCount(1);
			expect(await sparkSvg.locator("circle").count()).toBeGreaterThanOrEqual(
				3,
			);
			const svgMarkup = await sparkSvg.innerHTML();
			expect(svgMarkup).not.toContain("NaN");
			await inspector.getByRole("button", { name: "关闭检视器" }).click();
			await expect(inspector).toHaveCount(0);

			// 真实点击导航进入记忆页 → 关系图谱，验证 3 个实体节点
			await page
				.locator("nav.rail")
				.getByRole("link", { name: "记忆" })
				.first()
				.click();
			await expect(page.locator('[data-view="memory"]')).toBeVisible();
			await page.getByRole("tab", { name: "关系图谱" }).click();
			const graphSvg = page.locator(".mem-graph-svg");
			await expect(graphSvg).toBeVisible();
			await expect(graphSvg.locator(".mem-graph-node")).toHaveCount(3);
			await expect(graphSvg).toContainText("沈砚");
			await expect(graphSvg).toContainText("周明灯");
			await expect(graphSvg).toContainText("顾清岚");
			await expectNoHorizontalOverflow(page);

			// 验证 GET /api/stats/usage?days=30 不被示例故事污染
			const usageAfterRes = await page.request.get("/api/stats/usage?days=30");
			expect(usageAfterRes.ok()).toBeTruthy();
			const usageAfter = (await usageAfterRes.json()) as UsageStatsSnapshot;
			expect(usageAfter.totalCalls).toBe(usageBefore.totalCalls);
			expect(usageAfter.totalInputTokens).toBe(usageBefore.totalInputTokens);
			expect(usageAfter.totalOutputTokens).toBe(usageBefore.totalOutputTokens);
			expect(usageAfter.totalTokens).toBe(usageBefore.totalTokens);
			expect(usageAfter.totals.allCalls).toBe(usageBefore.totals.allCalls);
			expect(usageAfter.totals.cachedTokens).toBe(
				usageBefore.totals.cachedTokens,
			);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, demoStoryId);
		}
	});

	test("Wave 13C + 14A：分支树固定顶栏、SVG 轨线、390px 隐藏 .rail 与双分支对比弹窗 Escape 关闭", async ({
		page,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		const { consoleErrors, pageErrors } = attachRuntimeErrorGuard(page);
		const storyId = await createImportedStory(page, `双分支对比-${Date.now()}`);

		try {
			const rootId = await latestAssistantNodeId(page, storyId);
			const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
			const base = Date.now() + 1_000;
			const ts = (offset: number) =>
				new Date(base + offset * 1000).toISOString();
			try {
				const insertNode = db.prepare(
					"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
				);
				const insertDiff = db.prepare(
					`INSERT INTO state_diffs
						(story_id, node_id, ordinal, path, op, value, reason, source, created_at)
					 VALUES (?, ?, ?, ?, 'set', ?, '分支对比测试', 'settler', ?)`,
				);

				// 构造足够多楼层使分支树列表可滚动，同时在共同起点分叉出左/右双分支及台账分歧
				let prev = rootId;
				for (let i = 1; i <= 10; i += 1) {
					const nid = `${storyId}-pre-${i}`;
					insertNode.run(
						nid,
						storyId,
						prev,
						i % 2 === 1 ? "user" : "assistant",
						`前序剧情铺垫楼层-${i}：走廊里的铜灯在雨声中微微晃动。`,
						ts(i),
					);
					prev = nid;
				}
				const lcaId = `${storyId}-lca`;
				insertNode.run(
					lcaId,
					storyId,
					prev,
					"user",
					"共同起点岔路：我站在楼梯与地窖之间。",
					ts(20),
				);
				const left1 = `${storyId}-left-1`;
				const left2 = `${storyId}-left-2`;
				insertNode.run(
					left1,
					storyId,
					lcaId,
					"assistant",
					"左分支首段：我沿木梯登上钟楼顶层检查制动阀。",
					ts(21),
				);
				insertNode.run(
					left2,
					storyId,
					left1,
					"user",
					"左分支末端：我把铜钥匙插进钟楼锁孔。",
					ts(22),
				);
				insertDiff.run(
					storyId,
					left1,
					0,
					JSON.stringify(["character", "林雪", "location"]),
					JSON.stringify("钟楼顶层"),
					ts(21),
				);
				insertDiff.run(
					storyId,
					left2,
					0,
					JSON.stringify(["item", "铜钥匙", "status"]),
					JSON.stringify("已插入钟楼锁孔"),
					ts(22),
				);

				const right1 = `${storyId}-right-1`;
				insertNode.run(
					right1,
					storyId,
					lcaId,
					"assistant",
					"右分支末端：我推开潮湿地窖铁门发现暗室图纸。",
					ts(23),
				);
				insertDiff.run(
					storyId,
					right1,
					0,
					JSON.stringify(["character", "林雪", "location"]),
					JSON.stringify("潮湿地窖"),
					ts(23),
				);
				insertDiff.run(
					storyId,
					right1,
					1,
					JSON.stringify(["clue", "暗室密道", "status"]),
					JSON.stringify("open"),
					ts(23),
				);

				db.prepare(
					"UPDATE stories SET head_node_id = ?, head_revision = head_revision + 14 WHERE id = ?",
				).run(left2, storyId);
			} finally {
				db.close();
			}

			await page.goto(`/stories/${storyId}/play`);
			await expect(page.locator('[data-view="play"]')).toBeVisible();

			await openBranchTree(page);
			const drawer = page.getByRole("dialog", { name: "分支树" });
			await expect(drawer).toBeVisible();

			// 390px 移动端打开分支树时隐藏底部 .rail
			if (isMobile) {
				await expect(page.locator("nav.rail")).toBeHidden();
			}

			// 验证 SVG 轨线渲染（含分叉拐角 path.rail-line）
			await expect(
				drawer.locator(".branchtree-rail-svg").first(),
			).toBeVisible();
			expect(
				await drawer.locator(".branchtree-rail-svg path.rail-line").count(),
			).toBeGreaterThanOrEqual(1);

			// 滚动分支列表后，验证固定顶栏与关闭按钮仍留在视口内
			const list = drawer.locator(".branchtree-list");
			await list.evaluate((el) => {
				el.scrollTop = el.scrollHeight;
			});
			const viewport = page.viewportSize();
			expect(viewport).not.toBeNull();
			const headerBox = await drawer.locator("> header").boundingBox();
			const closeBox = await drawer
				.getByRole("button", { name: "关闭" })
				.boundingBox();
			expect(headerBox).not.toBeNull();
			expect(closeBox).not.toBeNull();
			expect(headerBox?.y ?? -1).toBeGreaterThanOrEqual(0);
			expect(
				(headerBox?.y ?? 0) + (headerBox?.height ?? 0),
			).toBeLessThanOrEqual(viewport?.height ?? 0);
			expect(closeBox?.y ?? -1).toBeGreaterThanOrEqual(0);
			expect((closeBox?.x ?? 0) + (closeBox?.width ?? 0)).toBeLessThanOrEqual(
				(viewport?.width ?? 0) + 1,
			);

			// 进入「对比分支」并点选左右两条分支末端，自动弹出 BranchCompareModal
			const compareBtn = drawer.getByRole("button", { name: "对比分支" });
			await compareBtn.click();
			await expect(
				drawer.getByRole("button", { name: "退出对比" }),
			).toHaveAttribute("aria-pressed", "true");

			await drawer
				.locator(".branchtree-node", { hasText: "左分支末端" })
				.click();
			await drawer
				.locator(".branchtree-node", { hasText: "右分支末端" })
				.click();

			const compareModal = page.locator("dialog.brcmp-dialog");
			await expect(compareModal).toBeVisible();
			await expect(compareModal).toHaveAttribute("open", "");
			await expect(
				compareModal.getByRole("heading", { name: "分支差异对比" }),
			).toBeVisible();

			// 验证共同起点与台账差异表
			const lcaCard = compareModal.getByRole("region", { name: "共同起点" });
			await expect(lcaCard).toContainText("共同起点：第");
			await expect(lcaCard).toContainText("共同起点岔路");

			const diffCard = compareModal.getByRole("region", {
				name: "台账状态分歧",
			});
			const diffTable = diffCard.locator("table.brcmp-table");
			await expect(diffTable).toBeVisible();
			await expect(diffTable).toContainText("钟楼顶层");
			await expect(diffTable).toContainText("潮湿地窖");
			await expectNoHorizontalOverflow(page);

			// Escape 关闭 BranchCompareModal，再关闭分支树抽屉
			await page.keyboard.press("Escape");
			await expect(compareModal).toHaveCount(0);
			await expect(drawer).toBeVisible();
			await drawer.getByRole("button", { name: "关闭" }).click();
			await expect(drawer).toHaveCount(0);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, storyId);
		}
	});

	test("Wave 14B：全局人设库新建/设默认/预览导入 ST personas.json + 游玩页顶栏菜单快切主角人设", async ({
		page,
	}) => {
		const { consoleErrors, pageErrors } = attachRuntimeErrorGuard(page);
		const stamp = Date.now();
		const createdName = `e2e药师-${stamp}`;
		const importedName = `e2e侦探-${stamp}`;
		let storyId: string | null = null;

		const beforeListRes = await page.request.get("/api/personas");
		expect(beforeListRes.ok()).toBeTruthy();
		const beforeList = (await beforeListRes.json()) as PersonaListView;
		const previousDefaultId = beforeList.defaultPersonaId ?? null;

		try {
			await page.goto("/settings?section=personas");
			const section = page.getByTestId("persona-library-section");
			await expect(section).toBeVisible();

			// 1. 真实点击新建人设
			await section.getByRole("button", { name: "新建人设" }).click();
			const form = section.getByTestId("persona-editor-form");
			await expect(form).toBeVisible();
			await form.getByLabel("人设名称").fill(createdName);
			await form.getByLabel("角色定位").fill("主角");
			await form
				.getByLabel("人设设定内容")
				.fill("随身携带草药箱的雾港药师，善于辨别松香与火漆气味。");
			await form.getByRole("button", { name: "保存人设" }).click();

			const createdCard = section
				.getByTestId("persona-library-item")
				.filter({ hasText: createdName });
			await expect(createdCard).toBeVisible();

			// 2. 真实点击设为默认人设
			await createdCard
				.getByRole("button", { name: `设为默认人设：${createdName}` })
				.click();
			await expect(createdCard).toHaveAttribute("data-default", "true");
			await expect(createdCard.locator(".preset-badge")).toHaveText("默认");

			// 3. 预览并导入 ST personas.json
			const stPersonasJson = JSON.stringify(
				{
					personas: { "rain_detective.png": importedName },
					persona_descriptions: {
						"rain_detective.png": {
							description: "身穿深色长风衣的雨夜调查员，惯用黄铜怀表计时。",
							title: "调查员",
							position: 0,
							depth: 2,
							role: 0,
						},
					},
					default_persona: "",
				},
				null,
				2,
			);
			await section.getByLabel("导入 ST 人设文件").setInputFiles({
				name: "personas.json",
				mimeType: "application/json",
				buffer: Buffer.from(stPersonasJson, "utf8"),
			});
			const previewCard = section.getByTestId("persona-import-preview");
			await expect(previewCard).toBeVisible();
			await expect(previewCard).toContainText("导入预览 · personas.json");
			await expect(previewCard).toContainText("解析到 1 条人设");
			await expect(previewCard).toContainText(importedName);
			await expect(previewCard).toContainText("新增");

			await previewCard.getByRole("button", { name: "确认导入" }).click();
			await expect(previewCard).toHaveCount(0);
			const importedCard = section
				.getByTestId("persona-library-item")
				.filter({ hasText: importedName });
			await expect(importedCard).toBeVisible();
			await expectNoHorizontalOverflow(page);

			// 4. 在游玩页顶栏菜单快捷切换主角人设
			storyId = await createImportedStory(page, `人设快切-${stamp}`);
			await page.goto(`/stories/${storyId}/play`);
			await expect(page.locator('[data-view="play"]')).toBeVisible();

			await page.getByRole("button", { name: "故事菜单" }).click();
			const switcher = page.getByTestId("play-persona-switcher");
			await expect(switcher).toBeVisible();
			await switcher.getByRole("menuitem", { name: /切换主角人设/ }).click();

			await expect(
				switcher.getByRole("menuitemradio", {
					name: new RegExp(`${createdName}（默认）`),
				}),
			).toBeVisible();
			const targetOption = switcher.getByRole("menuitemradio", {
				name: new RegExp(importedName),
			});
			await expect(targetOption).toBeVisible();
			await targetOption.click();

			await expect(page.locator(".toast")).toContainText(
				`主角人设已切换为「${importedName}」`,
			);

			// 再次打开故事菜单确认当前人设已高亮生效
			await page.getByRole("button", { name: "故事菜单" }).click();
			const switcherAgain = page.getByTestId("play-persona-switcher");
			await expect(switcherAgain).toContainText(importedName);
			await switcherAgain
				.getByRole("menuitem", { name: /切换主角人设/ })
				.click();
			await expect(
				switcherAgain.getByRole("menuitemradio", {
					name: new RegExp(importedName),
				}),
			).toHaveAttribute("aria-checked", "true");
			await page.keyboard.press("Escape");
			await expectNoHorizontalOverflow(page);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, storyId);
			const listRes = await page.request.get("/api/personas").catch(() => null);
			if (listRes?.ok()) {
				const list = (await listRes.json()) as PersonaListView;
				for (const item of list.personas) {
					if (item.name === createdName || item.name === importedName) {
						await page.request
							.delete(`/api/personas/${encodeURIComponent(item.id)}`)
							.catch(() => {});
					}
				}
			}
			if (previousDefaultId !== null) {
				await page.request
					.post(
						`/api/personas/${encodeURIComponent(previousDefaultId)}/default`,
						{ data: { isDefault: true } },
					)
					.catch(() => {});
			}
		}
	});

	test("Wave 14C：游玩页搜楼条「目录」页签快跳 + 阅读偏好「暖纸」护眼底色跨刷新持久化", async ({
		page,
	}) => {
		const { consoleErrors, pageErrors } = attachRuntimeErrorGuard(page);
		const storyId = `e2e-toc-paper-${Date.now()}-${randomUUID().slice(0, 8)}`;
		const created = await page.request.post("/api/stories", {
			data: { id: storyId, title: `目录与暖纸-${Date.now()}` },
		});
		expect(created.ok()).toBeTruthy();

		const n1 = `${storyId}-n1`;
		const n2 = `${storyId}-n2`;
		const n3 = `${storyId}-n3`;
		const n4 = `${storyId}-n4`;
		const now = Date.now();
		const ts = (offset: number) => new Date(now + offset * 1000).toISOString();

		try {
			const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
			try {
				const insertNode = db.prepare(
					"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
				);
				insertNode.run(
					n1,
					storyId,
					null,
					"assistant",
					"第一幕起点：海雾漫过雾港石堤，钟声初响。",
					ts(1),
				);
				insertNode.run(
					n2,
					storyId,
					n1,
					"user",
					"我接过封蜡信封，走向后台侧门。",
					ts(2),
				);
				insertNode.run(
					n3,
					storyId,
					n2,
					"assistant",
					"第二幕起点：总控室配电箱发出低沉电流声。",
					ts(3),
				);
				insertNode.run(
					n4,
					storyId,
					n3,
					"user",
					"我举灯照向配重井深处。",
					ts(4),
				);
				db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
					n4,
					storyId,
				);

				const insertArchive = db.prepare(
					`INSERT INTO scene_archives
						(end_node_id, story_id, start_node_id, floor_count, boundary, summary,
						 present, state_changes, clues_opened, clues_closed, created_at)
					 VALUES (?, ?, ?, 2, 'scene-ends', ?, ?, '[]', '[]', '[]', ?)`,
				);
				insertArchive.run(
					n2,
					storyId,
					n1,
					"第一幕：石堤初会并接过封蜡信封。",
					JSON.stringify(["林雪"]),
					ts(2),
				);
				insertArchive.run(
					n4,
					storyId,
					n3,
					"第二幕：探查总控室配电箱与配重井。",
					JSON.stringify(["林雪"]),
					ts(4),
				);
			} finally {
				db.close();
			}

			await page.goto(`/stories/${storyId}/play`);
			await expect(page.locator(`#floor-${n4}`)).toBeVisible();

			// 1. 打开搜楼条，切到「目录」页签并点击第一幕快跳到第 1 楼
			await openPlaySearchBar(page);
			const searchBar = page.locator(".play-searchbar");
			await expect(searchBar).toBeVisible();
			const tocTab = searchBar.getByRole("tab", { name: /目录/ });
			await tocTab.click();
			await expect(tocTab).toHaveAttribute("aria-selected", "true");

			const tocList = searchBar.locator(".toc-list");
			await expect(tocList).toBeVisible();
			await expect(tocList).toContainText("第一幕：石堤初会并接过封蜡信封。");
			await expect(tocList).toContainText("第二幕：探查总控室配电箱与配重井。");
			await tocList.locator(".toc-btn").first().click();
			await expect(page.locator(`#floor-${n1}`)).toHaveClass(/is-jumped/);

			await searchBar.getByRole("button", { name: "关闭检索栏" }).click();
			await expect(searchBar).toHaveCount(0);

			// 2. 在阅读偏好切换「暖纸」并 reload 验证 data-warm-paper="1" 持久化
			await openReadingPrefs(page);
			const pop = page.getByRole("region", { name: "阅读排版设置" });
			await expect(pop).toBeVisible();
			const warmPaperBtn = pop
				.getByRole("group", { name: "界面外观" })
				.getByRole("button", { name: "暖纸", exact: true });
			await warmPaperBtn.click();
			await expect(warmPaperBtn).toHaveAttribute("aria-pressed", "true");
			await expect
				.poll(() =>
					page.evaluate(() => ({
						warmPaper: document.documentElement.dataset.warmPaper ?? null,
						theme: document.documentElement.dataset.theme ?? null,
					})),
				)
				.toEqual({ warmPaper: "1", theme: "light" });

			await page.reload();
			await expect(page.locator('[data-view="play"]')).toBeVisible();
			await expect
				.poll(() =>
					page.evaluate(() => ({
						warmPaper: document.documentElement.dataset.warmPaper ?? null,
						theme: document.documentElement.dataset.theme ?? null,
					})),
				)
				.toEqual({ warmPaper: "1", theme: "light" });
			await expectNoHorizontalOverflow(page);

			// 真实点击复原默认外观
			await openReadingPrefs(page);
			const popAfter = page.getByRole("region", { name: "阅读排版设置" });
			await expect(popAfter).toBeVisible();
			await popAfter.getByRole("button", { name: "恢复默认" }).click();
			await expect
				.poll(() =>
					page.evaluate(
						() => document.documentElement.dataset.warmPaper ?? null,
					),
				)
				.toBeNull();
			await page.keyboard.press("Escape");

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await page
				.evaluate(() => {
					localStorage.removeItem("dramaticer.warmPaper");
					localStorage.removeItem("dramaticer.oled");
					localStorage.removeItem("dramaticer.theme");
				})
				.catch(() => {});
			await cleanupStory(page, storyId);
		}
	});

	test("Wave 13C + 15C：/lore 390px 标签零叠压 + 世界书多选原子批量停用与启用", async ({
		page,
	}) => {
		const { consoleErrors, pageErrors } = attachRuntimeErrorGuard(page);
		const storyId = `e2e-lore-batch-${Date.now()}-${randomUUID().slice(0, 8)}`;
		const created = await page.request.post("/api/stories", {
			data: { id: storyId, title: `世界书批量-${Date.now()}` },
		});
		expect(created.ok()).toBeTruthy();

		try {
			const imported = await page.request.post(
				`/api/stories/${storyId}/import`,
				{
					data: {
						card: { format: "json", data: JSON.stringify(BATCH_LORE_CARD) },
					},
				},
			);
			expect(imported.ok()).toBeTruthy();
			// 开启沙箱开关使 3 个顶部分页标签（设定条目 / 世界图谱 / 脚本与权限）全部显示
			const pluginRes = await page.request.put(
				`/api/stories/${storyId}/plugins`,
				{
					data: { switches: { "compat.st-card-sandbox": true } },
				},
			);
			expect(pluginRes.ok()).toBeTruthy();

			await page.goto(`/stories/${storyId}/lore`);
			const lore = page.locator('[data-view="lore"]');
			await expect(lore).toBeVisible();

			// 1. 验证 .subtabs button 零叠压（含 390px 移动端）
			const subtabBtns = lore.locator(".subtabs button");
			await expect(subtabBtns).toHaveCount(3);
			const rects = await subtabBtns.evaluateAll((elements) =>
				elements.map((el) => {
					const r = el.getBoundingClientRect();
					return {
						text: el.textContent?.trim() ?? "",
						left: r.left,
						right: r.right,
						top: r.top,
						bottom: r.bottom,
						width: r.width,
						height: r.height,
					};
				}),
			);
			for (const rect of rects) {
				expect(rect.width).toBeGreaterThan(24);
				expect(rect.height).toBeGreaterThan(24);
			}
			for (let i = 0; i < rects.length; i += 1) {
				for (let j = i + 1; j < rects.length; j += 1) {
					const a = rects[i];
					const b = rects[j];
					if (a === undefined || b === undefined) continue;
					const separated =
						a.right <= b.left + 1 ||
						b.right <= a.left + 1 ||
						a.bottom <= b.top + 1 ||
						b.bottom <= a.top + 1;
					expect(separated, `标签「${a.text}」与「${b.text}」发生叠压`).toBe(
						true,
					);
				}
			}
			await expectNoHorizontalOverflow(page);

			// 2. 多选 2 条世界书并点击「批量停用」验证即时生效
			const batchBar = lore.getByTestId("lore-batch-bar");
			await expect(batchBar).toBeVisible();
			await lore.getByRole("checkbox", { name: "选择 门厅灯盏" }).click();
			await lore.getByRole("checkbox", { name: "选择 钟楼规矩" }).click();
			await expect(batchBar).toContainText("已选 2 条");

			await batchBar.getByRole("button", { name: "批量停用" }).click();
			await expect(page.locator(".toast")).toContainText("已停用 2 条设定");
			await expect(
				lore.getByRole("switch", { name: "启用 门厅灯盏" }),
			).toHaveAttribute("aria-checked", "false");
			await expect(
				lore.getByRole("switch", { name: "启用 钟楼规矩" }),
			).toHaveAttribute("aria-checked", "false");
			await expect(
				lore.getByRole("switch", { name: "启用 雾港渡口" }),
			).toHaveAttribute("aria-checked", "true");

			// 刷新后验证停用态持久，再批量启用恢复
			await page.reload();
			await expect(
				lore.getByRole("switch", { name: "启用 门厅灯盏" }),
			).toHaveAttribute("aria-checked", "false");
			await expect(
				lore.getByRole("switch", { name: "启用 钟楼规矩" }),
			).toHaveAttribute("aria-checked", "false");

			await lore.getByRole("checkbox", { name: "选择 门厅灯盏" }).click();
			await lore.getByRole("checkbox", { name: "选择 钟楼规矩" }).click();
			await batchBar.getByRole("button", { name: "批量启用" }).click();
			await expect(page.locator(".toast")).toContainText("已启用 2 条设定");
			await expect(
				lore.getByRole("switch", { name: "启用 门厅灯盏" }),
			).toHaveAttribute("aria-checked", "true");
			await expect(
				lore.getByRole("switch", { name: "启用 钟楼规矩" }),
			).toHaveAttribute("aria-checked", "true");
			await expectNoHorizontalOverflow(page);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, storyId);
		}
	});

	test("Wave 15A：MVU 结构化变量树懒加载面板渲染、路径过滤、类型化编辑与单字段/子树锁与解锁", async ({
		page,
	}) => {
		const { consoleErrors, pageErrors } = attachRuntimeErrorGuard(page);
		const storyId = await createImportedStory(page, `MVU变量树-${Date.now()}`);

		try {
			const headNodeId = await latestAssistantNodeId(page, storyId);
			const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
			const createdAt = new Date().toISOString();
			try {
				const insertDiff = db.prepare(
					`INSERT INTO state_diffs
						(story_id, node_id, ordinal, path, op, value, reason, source, created_at)
					 VALUES (?, ?, ?, ?, 'set', ?, 'MVU E2E 预置', 'settler', ?)`,
				);
				insertDiff.run(
					storyId,
					headNodeId,
					0,
					JSON.stringify(["mvu", "角色", "林雪", "好感度"]),
					JSON.stringify(60),
					createdAt,
				);
				insertDiff.run(
					storyId,
					headNodeId,
					1,
					JSON.stringify(["mvu", "角色", "林雪", "信任"]),
					JSON.stringify(false),
					createdAt,
				);
				insertDiff.run(
					storyId,
					headNodeId,
					2,
					JSON.stringify(["mvu", "角色", "林雪", "备注"]),
					JSON.stringify("初次会面"),
					createdAt,
				);
				insertDiff.run(
					storyId,
					headNodeId,
					3,
					JSON.stringify(["mvu", "背包", "钥匙数量"]),
					JSON.stringify(2),
					createdAt,
				);
			} finally {
				db.close();
			}

			await page.goto(`/stories/${storyId}/memory`);
			const memory = page.locator('[data-view="memory"]');
			await expect(memory).toBeVisible();
			await memory
				.locator(".subtabs")
				.getByRole("tab", { name: "此刻局面" })
				.click();

			// 1. 懒加载 MvuTreePanel 渲染
			const panel = memory.getByTestId("mvu-tree-panel");
			await expect(panel).toBeVisible();
			await expect(panel).toContainText("MVU 变量树");
			await expect(panel).toContainText("共 4 项");

			// 展开「林雪」子树以便直接交互其下叶子（顶层「角色」「背包」默认已展开）
			await panel.getByRole("button", { name: "全部展开" }).click();
			const affinityInput = panel.getByLabel("编辑 mvu.角色.林雪.好感度");
			await expect(affinityInput).toBeVisible();
			await expect(affinityInput).toHaveValue("60");

			// 2. 路径搜索过滤与清空
			const searchBox = panel.getByRole("searchbox", { name: "搜索 MVU 变量" });
			await searchBox.fill("背包");
			await expect(panel).toContainText("1 / 4 项");
			await expect(panel.getByLabel("编辑 mvu.背包.钥匙数量")).toBeVisible();
			await expect(affinityInput).toHaveCount(0);
			await panel.getByRole("button", { name: "清空" }).click();
			await expect(panel).toContainText("4 项");
			await expect(affinityInput).toBeVisible();

			// 3. 类型化编辑：数值校验拦截 + 合法数值保存并自动锁定 + 布尔开关切换
			const affinityNode = panel.locator(
				'li[data-mvu-path="mvu.角色.林雪.好感度"]',
			);
			await affinityInput.fill("不是数字");
			await affinityNode.getByRole("button", { name: "保存" }).click();
			await expect(affinityNode.getByRole("alert")).toBeVisible();

			await affinityInput.fill("85");
			await affinityNode.getByRole("button", { name: "保存" }).click();
			await expect(
				page.locator(".toast").filter({ hasText: "已保存并锁定" }).first(),
			).toBeVisible();
			await expect(affinityInput).toHaveValue("85");
			await expect(
				panel.getByRole("button", { name: "解锁 mvu.角色.林雪.好感度" }),
			).toHaveAttribute("aria-pressed", "true");

			const trustSwitch = panel.getByRole("switch", {
				name: "切换 mvu.角色.林雪.信任",
			});
			await expect(trustSwitch).toHaveAttribute("aria-checked", "false");
			await trustSwitch.click();
			await expect(trustSwitch).toHaveAttribute("aria-checked", "true");

			// 4. 单字段解锁与重新锁定（经真实按钮点击）
			await panel
				.getByRole("button", { name: "解锁 mvu.角色.林雪.好感度" })
				.click();
			await expect(
				page.locator(".toast").filter({ hasText: "已解锁" }).first(),
			).toBeVisible();
			await expect(
				panel.getByRole("button", { name: "锁定 mvu.角色.林雪.好感度" }),
			).toHaveAttribute("aria-pressed", "false");

			await panel
				.getByRole("button", { name: "锁定 mvu.角色.林雪.好感度" })
				.click();
			await expect(
				panel.getByRole("button", { name: "解锁 mvu.角色.林雪.好感度" }),
			).toHaveAttribute("aria-pressed", "true");

			// 5. 子树级一键锁定与一键解锁（「林雪」下共 3 项：好感度/信任已锁，备注未锁 → 锁满 3/3 → 全部解锁）
			const linxueSubtreeBtn = panel.locator(
				'button[title*="（mvu.角色.林雪 ·"]',
			);
			await expect(linxueSubtreeBtn).toHaveText("锁定此子树");
			await linxueSubtreeBtn.click();
			await expect(linxueSubtreeBtn).toHaveText("解锁此子树");
			await expect(panel).toContainText("3/3 已锁");

			await linxueSubtreeBtn.click();
			await expect(linxueSubtreeBtn).toHaveText("锁定此子树");
			await expect(
				panel.getByRole("button", { name: "锁定 mvu.角色.林雪.好感度" }),
			).toHaveAttribute("aria-pressed", "false");
			await expect(
				panel.getByRole("button", { name: "锁定 mvu.角色.林雪.信任" }),
			).toHaveAttribute("aria-pressed", "false");
			await expect(
				panel.getByRole("button", { name: "锁定 mvu.角色.林雪.备注" }),
			).toHaveAttribute("aria-pressed", "false");

			// 刷新后核对编辑值与解锁态均已落库持久化
			await page.reload();
			const panelAfter = page
				.locator('[data-view="memory"]')
				.getByTestId("mvu-tree-panel");
			await expect(panelAfter).toBeVisible();
			await panelAfter.getByRole("button", { name: "全部展开" }).click();
			await expect(
				panelAfter.getByLabel("编辑 mvu.角色.林雪.好感度"),
			).toHaveValue("85");
			await expect(
				panelAfter.getByRole("switch", { name: "切换 mvu.角色.林雪.信任" }),
			).toHaveAttribute("aria-checked", "true");
			await expect(
				panelAfter.getByRole("button", { name: "锁定 mvu.角色.林雪.好感度" }),
			).toHaveAttribute("aria-pressed", "false");
			await expectNoHorizontalOverflow(page);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, storyId);
		}
	});

	test("Wave 13C：命令面板 .pal-close 触控关闭与全核心路由 0 溢出、0 控制台错误守卫", async ({
		page,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		const { consoleErrors, pageErrors } = attachRuntimeErrorGuard(page);
		const storyId = await createImportedStory(page, `零溢出守卫-${Date.now()}`);

		try {
			const routes: readonly {
				readonly path: string;
				readonly ready: string;
			}[] = [
				{ path: "/", ready: '[data-view="library"]' },
				{ path: `/stories/${storyId}/play`, ready: '[data-view="play"]' },
				{ path: `/stories/${storyId}/memory`, ready: '[data-view="memory"]' },
				{
					path: `/stories/${storyId}/outline`,
					ready: '[data-view="direction"]',
				},
				{ path: `/stories/${storyId}/lore`, ready: '[data-view="lore"]' },
				{ path: `/stories/${storyId}/prefs`, ready: '[data-view="prefs"]' },
				{ path: "/settings", ready: '[data-view="settings"]' },
				{
					path: "/settings?section=personas",
					ready: '[data-testid="persona-library-section"]',
				},
				{ path: "/worldsmith", ready: '[data-view="worldsmith"]' },
				{ path: "/canon", ready: '[data-view="canon"]' },
			];

			for (const route of routes) {
				await page.goto(route.path);
				await expect(page.locator(route.ready)).toBeVisible();
				const overflowPx = await measureOverflowPx(page);
				expect(overflowPx, `路由 ${route.path} 出现水平溢出`).toBe(0);
			}

			// 打开命令面板并验证 .pal-close 触控关闭按钮（390px 移动端保证达标触控尺寸）
			await page.goto(`/stories/${storyId}/play`);
			await expect(page.locator('[data-view="play"]')).toBeVisible();
			if (!isMobile) {
				await page.getByRole("button", { name: "打开命令面板" }).click();
			} else {
				await page.keyboard.press("Control+K");
			}
			const palette = page.getByRole("dialog", { name: "命令面板" });
			await expect(palette).toBeVisible();
			expect(await measureOverflowPx(page)).toBe(0);

			const closeBtn = palette.locator("button.pal-close");
			await expect(closeBtn).toBeVisible();
			const closeBox = await closeBtn.boundingBox();
			expect(closeBox).not.toBeNull();
			const viewport = page.viewportSize();
			expect((closeBox?.x ?? 0) + (closeBox?.width ?? 0)).toBeLessThanOrEqual(
				(viewport?.width ?? 0) + 1,
			);
			if (isMobile) {
				expect(closeBox?.width ?? 0).toBeGreaterThanOrEqual(40);
				expect(closeBox?.height ?? 0).toBeGreaterThanOrEqual(36);
			}

			await closeBtn.click();
			await expect(palette).toHaveCount(0);
			expect(await measureOverflowPx(page)).toBe(0);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, storyId);
		}
	});
});
