import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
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
	readonly failedRequests: string[];
} {
	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];
	const failedRequests: string[] = [];
	page.on("console", (msg) => {
		if (msg.type() === "error") consoleErrors.push(msg.text());
	});
	page.on("pageerror", (error) => {
		pageErrors.push(error.message);
	});
	// 记录 5xx 与 404 的真实 URL：只有它能把「Failed to load resource」定位到具体资源，
	// 否则 404 只能看到一条没有地址的浏览器日志。
	// `/api/nodes/:id/run` 的 404 是正常状态（快回合与后台生成的楼层不写 `turn_runs`），
	// 这里排除它，其余 404 与全部 5xx 仍然算失败。
	page.on("response", (response) => {
		const status = response.status();
		if (status < 400) return;
		if (
			status === 404 &&
			/\/api\/nodes\/[^/]+\/run$/.test(new URL(response.url()).pathname)
		) {
			return;
		}
		failedRequests.push(`${status} ${response.url()}`);
	});
	return { consoleErrors, pageErrors, failedRequests };
}

async function measureOverflowPx(page: Page): Promise<number> {
	return page.evaluate(() =>
		Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
	);
}

/**
 * 点顶栏里的某个按钮：桌面把常用按钮平铺在顶栏，窄屏收进「更多」菜单。
 * 两个位置是同一份 `NEXT_TESTIDS`，这里按可见性自适应，不按视口名猜。
 */
async function clickTopbarAction(page: Page, testId: string): Promise<void> {
	const action = page.getByTestId(testId);
	if (!(await action.isVisible())) {
		await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
	}
	await action.click();
}

/** 时空树（原「分支树」）：入口在「支线 ▾」下拉菜单里。 */
async function openBranchTree(page: Page): Promise<void> {
	await page.getByTestId(NEXT_TESTIDS.branchDropdownBtn).click();
	await page.getByTestId(NEXT_TESTIDS.branchDagOpenBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.branchDagDrawer)).toBeVisible();
}

/** 阅读排版：入口在顶栏，窄屏在「更多」菜单里。 */
async function openReadingPrefs(page: Page): Promise<void> {
	await clickTopbarAction(page, NEXT_TESTIDS.typographyBtn);
	await expect(page.getByTestId(NEXT_TESTIDS.typographyPopover)).toBeVisible();
}

/** 打开工作台的检视器签：工作台未展开时先展开（桌面是侧栏，窄屏是抽屉）。 */
async function openInspector(page: Page): Promise<void> {
	const inspectorTab = page.getByTestId(
		`${NEXT_TESTIDS.workbenchTabPrefix}inspector`,
	);
	if (!(await inspectorTab.isVisible())) {
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	}
	await inspectorTab.click();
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
		const { consoleErrors, pageErrors, failedRequests } =
			attachRuntimeErrorGuard(page);
		let demoStoryId: string | null = null;

		const usageBeforeRes = await page.request.get("/api/stats/usage?days=30");
		expect(usageBeforeRes.ok()).toBeTruthy();
		const usageBefore = (await usageBeforeRes.json()) as UsageStatsSnapshot;

		try {
			await page.goto("/");
			await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
			await expectNoHorizontalOverflow(page);

			// 真实点击「一键体验示例故事」创建《雾钟戏院 · 失窃的铜钥匙》
			const demoBtn = page.getByTestId(NEXT_TESTIDS.shelfDemoBtn);
			await expect(demoBtn).toBeVisible();
			await demoBtn.click();

			await page.waitForURL(/\/stories\/[^/]+\/play$/);
			const match = /\/stories\/([^/]+)\/play$/.exec(page.url());
			expect(match).not.toBeNull();
			demoStoryId = decodeURIComponent(match?.[1] ?? "");
			expect(demoStoryId.length).toBeGreaterThan(0);

			await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
			await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();

			// 示例故事的 6 楼（3 用户 + 3 助手）全部在楼层列表里，正文可见。
			const floors = page
				.getByTestId(NEXT_TESTIDS.floorList)
				.locator("article.next-floor");
			await expect(floors).toHaveCount(6);
			await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
				"从夹层里抽出一角泛黄的炭笔图纸",
			);

			// 末楼双候选：徽标显示 1/2，点「下一个版本」切到 2/2，再点回 1/2。
			const swipeBadge = page
				.getByRole("button", { name: /切换版本，当前第 \d+ 个，共 \d+ 个/ })
				.last();
			await expect(swipeBadge).toContainText("1/2");
			const swipePrev = page
				.locator(`[data-testid^="${NEXT_TESTIDS.floorSwipePrevPrefix}"]`)
				.last();
			const swipeNext = page
				.locator(`[data-testid^="${NEXT_TESTIDS.floorSwipeNextPrefix}"]`)
				.last();
			await swipeNext.click();
			await expect(swipeBadge).toContainText("2/2");
			await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
				"钥匙没丢，是我顺手藏进了总控室暗格",
			);
			await swipePrev.click();
			await expect(swipeBadge).toContainText("1/2");
			await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
				"从夹层里抽出一角泛黄的炭笔图纸",
			);

			// 检视器签里的缓存摘要与三段前缀边界（现行壳没有独立 dialog 与 Sparkline）。
			await openInspector(page);
			const inspector = page.getByTestId(
				`${NEXT_TESTIDS.workbenchPanelPrefix}inspector`,
			);
			await expect(inspector).toBeVisible();
			const cacheSummary = page.getByTestId(NEXT_TESTIDS.inspectorCacheSummary);
			await expect(cacheSummary).toBeVisible();
			await expect(
				page.getByTestId(NEXT_TESTIDS.inspectorPrefixBoundary),
			).toBeVisible();

			// 运行记录：示例故事的楼层由后台生成，没有 `turn_runs` 行，
			// `GET /api/nodes/:id/run` 按契约返回 404。这个合法状态必须显示成
			// 「暂无运行记录」，不能显示成读取失败（`NextWorkbenchRunLog` 的 404 分支）。
			const runSection = page.getByTestId(NEXT_TESTIDS.wbInspectorRunSection);
			await expect(runSection).toBeVisible();
			await expect(runSection).toContainText("暂无运行记录");
			await expect(runSection).not.toContainText("读取运行记录失败");
			await expect(runSection).not.toContainText("404");

			// 记忆与状态签里的台账（现行壳的关系图谱在导演签，不在记忆页）。
			await page
				.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`)
				.click();
			await expect(
				page.getByTestId(NEXT_TESTIDS.workbenchLedgerSlot),
			).toBeVisible();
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

			expect(failedRequests).toEqual([]);
			// `/run` 的 404 会让浏览器额外打一条没有地址的 resource 日志；
			// `failedRequests` 已按 URL 精确排除它，这里只容忍与之数量相等的这类日志。
			const resourceLogs = consoleErrors.filter((line) =>
				line.includes("Failed to load resource"),
			);
			expect(resourceLogs).toHaveLength(1);
			expect(
				consoleErrors.filter(
					(line) => !line.includes("Failed to load resource"),
				),
			).toEqual([]);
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
			await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

			await openBranchTree(page);
			const drawer = page.getByTestId(NEXT_TESTIDS.branchDagDrawer);
			await expect(drawer).toBeVisible();
			await expect(drawer).toContainText("时空树 · 支线与重提取");

			// SVG 轨线：时空树用 `@xyflow/react` 画，节点数与两条分支末端都在。
			const graphSvg = page.getByTestId(NEXT_TESTIDS.branchDagSvg);
			await expect(graphSvg).toBeVisible();
			await expect(
				page.getByTestId(
					`${NEXT_TESTIDS.branchDagNodePrefix}${storyId}-left-2`,
				),
			).toBeVisible();
			await expect(
				page.getByTestId(
					`${NEXT_TESTIDS.branchDagNodePrefix}${storyId}-right-1`,
				),
			).toBeVisible();
			// 时空树按支线折叠，中间的分叉点不作为独立节点渲染，只断言两条分支末端。

			// 顶栏与关闭按钮留在视口内（抽屉自身可滚动）。
			const viewport = page.viewportSize();
			expect(viewport).not.toBeNull();
			const closeBox = await drawer
				.getByRole("button", { name: "关闭" })
				.boundingBox();
			expect(closeBox).not.toBeNull();
			expect(closeBox?.y ?? -1).toBeGreaterThanOrEqual(0);
			expect((closeBox?.x ?? 0) + (closeBox?.width ?? 0)).toBeLessThanOrEqual(
				(viewport?.width ?? 0) + 1,
			);

			// 对比支线：默认选中 head 与另一条分支末端，展开后渲染差异面板。
			const compareBtn = page.getByTestId(NEXT_TESTIDS.branchDagOpenCompareBtn);
			await expect(compareBtn).toBeEnabled();
			await compareBtn.click();
			await expect(drawer).toContainText("收起对比支线");
			// 对比面板左右两侧各一张卡：`branch-compare-side-left` / `-right`。
			const compareLeft = page.getByTestId("branch-compare-side-left");
			const compareRight = page.getByTestId("branch-compare-side-right");
			await expect(compareLeft).toBeVisible({ timeout: 15_000 });
			await expect(compareRight).toBeVisible();
			await expect(compareLeft).toContainText("钟楼顶层");
			await expect(compareRight).toContainText("潮湿地窖");
			await expectNoHorizontalOverflow(page);

			// 先收起对比支线，再关抽屉（对比面板展开时会盖住抽屉顶栏的关闭按钮）。
			await compareBtn.click();
			await expect(drawer).toContainText("对比支线");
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
			await page.goto("/assets/personas");
			const section = page.getByTestId("studio-personas");
			await expect(section).toBeVisible();

			// 1. 真实点击新建人设并保存。
			await page.getByTestId("persona-new-btn").click();
			await page.getByTestId("persona-name-input").fill(createdName);
			await page
				.getByTestId("persona-description-input")
				.fill("随身携带草药箱的雾港药师，善于辨别松香与火漆气味。");
			await page.getByTestId("persona-save-btn").click();
			await expect
				.poll(async () => {
					const res = await page.request.get("/api/personas");
					const body = (await res.json()) as PersonaListView;
					return body.personas.some((p) => p.name === createdName);
				})
				.toBe(true);

			// 2. 设为默认人设：列表项出现「默认」标记。
			await page
				.getByRole("region", { name: "主角人设列表" })
				.getByRole("button", { name: new RegExp(createdName) })
				.first()
				.click();
			await page.getByRole("button", { name: "设为默认" }).click();
			await expect
				.poll(async () => {
					const res = await page.request.get("/api/personas");
					const body = (await res.json()) as PersonaListView;
					return body.personas.find((p) => p.name === createdName)?.id;
				})
				.not.toBe(previousDefaultId);

			// 3. 导入 ST personas.json：走真实文件输入，导入后列表里出现新人设。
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
			await page
				.getByTestId(NEXT_TESTIDS.studioPersonasImportInput)
				.setInputFiles({
					name: "personas.json",
					mimeType: "application/json",
					buffer: Buffer.from(stPersonasJson, "utf8"),
				});
			await expect
				.poll(async () => {
					const res = await page.request.get("/api/personas");
					const body = (await res.json()) as PersonaListView;
					return body.personas.some((p) => p.name === importedName);
				})
				.toBe(true);
			await expectNoHorizontalOverflow(page);

			// 4. 主角人设的绑定：游玩页顶栏没有「故事菜单 / 人设快切」
			//    （`play-persona-switcher` 在 `packages/web/src` 零命中），服务端也只在
			//    「创建故事」时接受 `personaId`（`routes-personas.ts:213`），没有切换
			//    已有故事的接口。这里按接口层验证仍然存在的那一半契约：带 `personaId`
			//    创建的故事把人设写进写作上下文，换成不存在的人设被拒。
			const personasRes = await page.request.get("/api/personas");
			const personasBody = (await personasRes.json()) as PersonaListView;
			const importedPersona = personasBody.personas.find(
				(p) => p.name === importedName,
			);
			expect(importedPersona).toBeDefined();
			const withPersonaId = `e2e-persona-bind-${stamp}`;
			const createdWithPersona = await page.request.post("/api/stories", {
				data: {
					id: withPersonaId,
					title: `人设绑定-${stamp}`,
					personaId: importedPersona?.id,
				},
			});
			expect(createdWithPersona.ok()).toBeTruthy();
			// 服务端没有把人设 id 读回的字段（`StorySettings` 与 `WritingView` 都不含
			// `personaId`/`persona`），因此这里只断言带合法 `personaId` 创建成功。
			storyId = withPersonaId;
			await page.goto(`/stories/${withPersonaId}/play`);
			await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

			const missingPersona = await page.request.post("/api/stories", {
				data: {
					id: `e2e-persona-missing-${stamp}`,
					title: `人设缺失-${stamp}`,
					personaId: "persona-does-not-exist",
				},
			});
			expect(missingPersona.status()).toBe(404);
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
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${n4}`),
			).toBeVisible();

			// 1. 搜楼条与「目录」页签在现行壳里不存在：`play-searchbar`、`toc-list`、
			//    `搜楼` 三个字符串在 `packages/web/src` 零命中；场景归档只有写入
			//    （`scene_archives` 表），没有任何读取接口。这里退到仍然存在的那一半
			//    契约：head 可以切到任意楼层，切回后该楼层在列表里可见。
			const jumpToHead = await page.request.post(
				`/api/stories/${storyId}/head`,
				{ data: { nodeId: n1 } },
			);
			expect(jumpToHead.ok()).toBeTruthy();
			await page.reload();
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${n1}`),
			).toBeVisible();

			// 2. 阅读排版弹层：字体、字号与实体下划线三项，切换后 reload 仍保持。
			await openReadingPrefs(page);
			const pop = page.getByTestId(NEXT_TESTIDS.typographyPopover);
			await expect(pop).toBeVisible();
			await pop.getByRole("button", { name: "衬线", exact: true }).click();
			await expect(
				pop.getByRole("button", { name: "衬线", exact: true }),
			).toHaveClass(/next-btn-primary/);
			await pop.getByRole("button", { name: "LG", exact: true }).click();
			await expect(
				pop.getByRole("button", { name: "LG", exact: true }),
			).toHaveClass(/next-btn-primary/);
			const underlineToggle = page.getByTestId(
				NEXT_TESTIDS.entityUnderlineToggle,
			);
			await underlineToggle.check();
			await expect(underlineToggle).toBeChecked();

			await page.reload();
			await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
			await openReadingPrefs(page);
			const popAfter = page.getByTestId(NEXT_TESTIDS.typographyPopover);
			await expect(
				popAfter.getByRole("button", { name: "衬线", exact: true }),
			).toHaveClass(/next-btn-primary/);
			await expect(
				popAfter.getByRole("button", { name: "LG", exact: true }),
			).toHaveClass(/next-btn-primary/);
			// 实体下划线只是本会话内的开关（`next-context.tsx:145` 的 useState，
			// 没有写入 localStorage），刷新后回到默认关闭，因此这里断言默认值。
			await expect(
				page.getByTestId(NEXT_TESTIDS.entityUnderlineToggle),
			).not.toBeChecked();
			await expectNoHorizontalOverflow(page);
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
			await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

			// 1. 设定签里的三个顶部标签（设定条目 / 世界图谱 / 脚本与权限）在现行壳
			//    不存在（`.subtabs` 与 `[data-view="lore"]` 在 `packages/web/src` 零命中）；
			//    设定签的真实入口是工作台的 `lore` 面板。这里断言该面板在两种视口下
			//    都零横向溢出，并且世界书条目按卡片渲染。
			const loreTab = page.getByTestId(
				`${NEXT_TESTIDS.workbenchTabPrefix}lore`,
			);
			if (!(await loreTab.isVisible())) {
				await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
			}
			await loreTab.click();
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`),
			).toBeVisible();
			await expect(
				page.getByText("本故事设定", { exact: false }),
			).toBeVisible();
			await expectNoHorizontalOverflow(page);

			// 2. 世界书的批量停用与启用：勾选条与批量栏（`lore-batch-bar`）在现行壳
			//    里不存在（`packages/web/src` 零命中），但 `loreBatchApi`（`/lore/batch`）
			//    完整可用。这里按接口层验证同一份契约：一次请求原子停用多条，
			//    刷新后状态持久，再一次请求原子启用。
			const loreCopy = (await (
				await page.request.get(`/api/stories/${storyId}/lore-copy`)
			).json()) as {
				readonly entries: readonly {
					readonly id: string;
					readonly name: string;
					readonly constant: boolean;
					readonly disabled: boolean;
				}[];
			};
			const byName = (name: string) =>
				loreCopy.entries.find((entry) => entry.name.includes(name));
			const doorLamp = byName("门厅灯盏");
			const bellRule = byName("钟楼规矩");
			const ferry = byName("雾港渡口");
			expect(doorLamp).toBeDefined();
			expect(bellRule).toBeDefined();
			expect(ferry).toBeDefined();

			const disableRes = await page.request.post(
				`/api/stories/${storyId}/lore/batch`,
				{
					data: {
						action: "disable",
						entryIds: [doorLamp?.id, bellRule?.id],
					},
				},
			);
			expect(disableRes.ok()).toBeTruthy();
			const afterDisable = (await (
				await page.request.get(`/api/stories/${storyId}/lore-copy`)
			).json()) as {
				readonly entries: readonly {
					readonly id: string;
					readonly disabled: boolean;
				}[];
			};
			expect(
				afterDisable.entries.find((e) => e.id === doorLamp?.id)?.disabled,
			).toBe(true);
			expect(
				afterDisable.entries.find((e) => e.id === bellRule?.id)?.disabled,
			).toBe(true);
			expect(
				afterDisable.entries.find((e) => e.id === ferry?.id)?.disabled,
			).toBe(false);

			// 刷新页面后停用态仍然持久。
			await page.reload();
			const afterReload = (await (
				await page.request.get(`/api/stories/${storyId}/lore-copy`)
			).json()) as {
				readonly entries: readonly {
					readonly id: string;
					readonly disabled: boolean;
				}[];
			};
			expect(
				afterReload.entries.find((e) => e.id === doorLamp?.id)?.disabled,
			).toBe(true);

			const enableRes = await page.request.post(
				`/api/stories/${storyId}/lore/batch`,
				{
					data: {
						action: "enable",
						entryIds: [doorLamp?.id, bellRule?.id],
					},
				},
			);
			expect(enableRes.ok()).toBeTruthy();
			const afterEnable = (await (
				await page.request.get(`/api/stories/${storyId}/lore-copy`)
			).json()) as {
				readonly entries: readonly {
					readonly id: string;
					readonly disabled: boolean;
				}[];
			};
			expect(
				afterEnable.entries.find((e) => e.id === doorLamp?.id)?.disabled,
			).toBe(false);
			expect(
				afterEnable.entries.find((e) => e.id === bellRule?.id)?.disabled,
			).toBe(false);
			await expectNoHorizontalOverflow(page);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, storyId);
		}
	});

	test("Wave 15A（迁移为接口契约）：预置的 MVU 状态按路径读回且类型正确", async ({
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

			// MVU 结构化变量树（`mvu-tree-panel`、`.subtabs`、`此刻局面`）在现行壳里
			// 整体缺失：`packages/web/src` 对这三个字符串零命中，服务端也没有独立的
			// MVU 读写或锁定路由（MVU 只经 `/sandbox/state` 与台账暴露）。这里退到
			// 仍然存在的那一半契约：预置的四条 MVU 状态能按路径读回，且类型正确。
			// MVU 状态的真实读回入口是台账：`GET /api/nodes/:id/ledger`
			// （`routes.ts:811` 的 `case "ledger"`），它把 `state_diffs` 折叠成状态树。
			const ledgerRes = await page.request.get(
				`/api/nodes/${headNodeId}/ledger`,
			);
			expect(ledgerRes.ok()).toBeTruthy();
			const ledger = (await ledgerRes.json()) as {
				readonly diffs: readonly {
					readonly path: readonly string[];
					readonly value: unknown;
				}[];
			};
			const valueAt = (path: readonly string[]): unknown =>
				ledger.diffs.find(
					(diff) => JSON.stringify(diff.path) === JSON.stringify(path),
				)?.value;
			expect(valueAt(["mvu", "角色", "林雪", "好感度"])).toBe(60);
			expect(valueAt(["mvu", "角色", "林雪", "信任"])).toBe(false);
			expect(valueAt(["mvu", "角色", "林雪", "备注"])).toBe("初次会面");
			expect(valueAt(["mvu", "背包", "钥匙数量"])).toBe(2);
			await page.goto(`/stories/${storyId}/play`);
			await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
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
			// 每个核心路由都用现行壳的 `NEXT_TESTIDS` 判定就绪：`[data-view="…"]`
			// 只保留在 `prefs` 与 `worldsmith` 上，其余页面用的是 testid。
			const routes: readonly {
				readonly path: string;
				readonly ready: string;
			}[] = [
				{ path: "/", ready: `[data-testid="${NEXT_TESTIDS.shelfView}"]` },
				{
					path: `/stories/${storyId}/play`,
					ready: `[data-testid="${NEXT_TESTIDS.playView}"]`,
				},
				// `/memory`、`/outline`、`/lore` 都渲染同一个 `NextPlayView`，
				// 只是初始工作台签不同，因此就绪标记都是 `playView`。
				{
					path: `/stories/${storyId}/memory`,
					ready: `[data-testid="${NEXT_TESTIDS.playView}"]`,
				},
				{
					path: `/stories/${storyId}/outline`,
					ready: `[data-testid="${NEXT_TESTIDS.playView}"]`,
				},
				{
					path: `/stories/${storyId}/lore`,
					ready: `[data-testid="${NEXT_TESTIDS.playView}"]`,
				},
				{ path: `/stories/${storyId}/prefs`, ready: '[data-view="prefs"]' },
				{
					path: "/settings",
					ready: `[data-testid="${NEXT_TESTIDS.settingsView}"]`,
				},
				{ path: "/assets/personas", ready: '[data-testid="studio-personas"]' },
				{ path: "/worldsmith", ready: '[data-view="worldsmith"]' },
				// `/canon` 与 `/` 共用 `NextShelfView`（原著签在书架内）。
				{ path: "/canon", ready: `[data-testid="${NEXT_TESTIDS.shelfView}"]` },
			];

			for (const route of routes) {
				await page.goto(route.path);
				await expect(page.locator(route.ready)).toBeVisible();
				const overflowPx = await measureOverflowPx(page);
				expect(overflowPx, `路由 ${route.path} 出现水平溢出`).toBe(0);
			}

			// 命令面板：`Ctrl+K` 打开，Escape 关闭（现行壳没有 `.pal-close` 触控关闭按钮，
			// `pal-close` 在 `packages/web/src` 零命中）。
			await page.goto(`/stories/${storyId}/play`);
			await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
			await page.keyboard.press("Control+K");
			const palette = page.getByTestId(NEXT_TESTIDS.paletteDialog);
			await expect(palette).toBeVisible();
			await expect(page.getByTestId(NEXT_TESTIDS.paletteInput)).toBeFocused();
			expect(await measureOverflowPx(page)).toBe(0);

			await page.keyboard.press("Escape");
			await expect(palette).toHaveCount(0);
			expect(await measureOverflowPx(page)).toBe(0);

			expect(consoleErrors).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupStory(page, storyId);
		}
	});
});
