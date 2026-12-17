import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	DB_PATH,
	clickTopbarMoreAction,
	login,
	openLastFloorMore,
	openStoryCardManagement,
	openTopbarMore,
	pathNodeCount,
} from "./helpers";

test.describe("Wave 1 产品化全链路验收（M1–M4）", () => {
	test("W1-M1/M2/M3: 顶栏胶囊、快捷指令、助手抽屉、5签工作台、Cordis三层诊断热切换、可写台账锁+HUD+Codex悬浮卡+Prompt检视补注", async ({
		page,
	}, testInfo) => {
		test.skip(
			testInfo.project.name === "mobile",
			"桌面端全量覆盖 Wave 1 驾驶舱、三大原生王牌与诊断热切换",
		);
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on("console", (msg) => {
			if (msg.type() === "error") consoleErrors.push(msg.text());
		});
		page.on("pageerror", (err) => pageErrors.push(err.message));

		await login(page);

		// 准备人设与快捷指令集（真实 HTTP 接口落库）
		const personaRes = await page.request.post("/api/personas", {
			data: {
				name: "W1测试人设",
				description: "携铜怀表与密函前来的白鸥港巡演编剧。",
			},
		});
		expect(personaRes.ok()).toBeTruthy();
		const persona = (await personaRes.json()) as { id: string; name: string };

		const qrRes = await page.request.post("/api/assets/quick-replies", {
			data: {
				name: "W1全局指令",
				scope: "global",
				enabled: true,
				items: [
					{
						label: "细查铜锁",
						title: "填入写作台",
						message: "我俯身细看总控室门上的黄铜锁芯。",
						preventAutoExecute: true,
						order: 0,
					},
				],
			},
		});
		expect(qrRes.ok()).toBeTruthy();

		// 1. 进入示例故事《雾钟戏院 · 失窃的铜钥匙》
		await page.goto("/");
		await page.getByTestId(NEXT_TESTIDS.shelfDemoBtn).click();
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		const demoStoryId = decodeURIComponent(
			page.url().match(/\/stories\/([^/]+)\/play/)?.[1] ?? "",
		);
		expect(demoStoryId).not.toBe("");
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// 2. W1-M3 Ace 1b：native.stage-panel 零 iframe HUD 渲染与展开
		const hud = page.getByTestId(NEXT_TESTIDS.stagePanelHud);
		await expect(hud).toBeVisible({ timeout: 15_000 });
		await expect(hud.locator("iframe")).toHaveCount(0);
		await page.getByTestId(NEXT_TESTIDS.stagePanelHudToggle).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.stagePanelHudBody),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.stagePanelHudBody),
		).toContainText("雾钟戏院");
		await page.getByTestId(NEXT_TESTIDS.stagePanelHudToggle).click();

		// 3. W1-M1 顶栏聚合胶囊（模型 / 采样 / 人设切换并持久化）
		const capsuleBtn = page.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn);
		await expect(capsuleBtn).toBeVisible();
		await expect(capsuleBtn).toContainText("模型与预设");
		await expect(capsuleBtn).toHaveAttribute("title", /温度 .*人设/);
		await capsuleBtn.click();
		const capsulePopover = page.getByTestId(NEXT_TESTIDS.topbarCapsulePopover);
		await expect(capsulePopover).toBeVisible();
		await page
			.getByTestId(NEXT_TESTIDS.capsuleModelSelect)
			.selectOption("writer-model");
		await page.getByTestId(NEXT_TESTIDS.capsuleTempInput).fill("0.65");
		await page.getByTestId(NEXT_TESTIDS.capsuleMaxTokensInput).fill("2048");
		await page.getByTestId(NEXT_TESTIDS.capsuleSamplingSaveBtn).click();
		await page
			.getByTestId(NEXT_TESTIDS.capsulePersonaSelect)
			.selectOption(persona.id);
		await page.keyboard.press("Escape");
		await expect(capsulePopover).toHaveCount(0);

		const settingsRes = await page.request.get(
			`/api/stories/${demoStoryId}/settings`,
		);
		expect(settingsRes.ok()).toBeTruthy();
		const savedSettings = (await settingsRes.json()) as {
			model: string | null;
			temperature: number;
			maxTokens: number;
			persona: string | null;
		};
		expect(savedSettings.model).toBe("writer-model");
		expect(savedSettings.temperature).toBe(0.65);
		expect(savedSettings.maxTokens).toBe(2048);
		expect(savedSettings.persona).toContain("白鸥港巡演编剧");

		// 4. W1-M1 快捷指令条：点击填入写作台
		const qrBar = page.getByTestId(NEXT_TESTIDS.quickReplyBar);
		await expect(qrBar).toBeVisible();
		await qrBar.getByRole("button", { name: "细查铜锁", exact: true }).click();
		await expect(page.getByTestId(NEXT_TESTIDS.composerTextarea)).toHaveValue(
			"我俯身细看总控室门上的黄铜锁芯。",
		);
		await page.getByTestId(NEXT_TESTIDS.composerTextarea).fill("");

		// 5. W1-M1 AssistantDrawer：顶栏入口打开与关闭
		await page.getByTestId(NEXT_TESTIDS.topbarAssistantBtn).click();
		const assistantDialog = page.getByRole("dialog", { name: "应用内助手" });
		await expect(assistantDialog).toBeVisible();
		await assistantDialog.getByRole("button", { name: "关闭助手" }).click();
		await expect(assistantDialog).toBeHidden();

		// 6. W1-M3 Ace 2：开启实体下划线后悬停触发 Codex 认知悬浮卡（档案、关系网、秘密、错误认知）
		await clickTopbarMoreAction(page, NEXT_TESTIDS.typographyBtn);
		await expect(
			page.getByTestId(NEXT_TESTIDS.typographyPopover),
		).toBeVisible();
		await page.getByTestId(NEXT_TESTIDS.entityUnderlineToggle).click();
		await page.keyboard.press("Escape");

		const entityMark = page
			.locator(".next-entity-mark", { hasText: "沈砚" })
			.first();
		await expect(entityMark).toBeVisible();
		await entityMark.hover();
		const quickCard = page.getByTestId(NEXT_TESTIDS.entityQuickCard);
		await expect(quickCard).toBeVisible({ timeout: 10_000 });
		await expect(
			page.getByTestId(NEXT_TESTIDS.entityQuickCardProfile),
		).toContainText("舞台监督");
		await expect(
			page.getByTestId(NEXT_TESTIDS.entityQuickCardRelations),
		).toContainText("周明灯");
		await expect(
			page.getByTestId(NEXT_TESTIDS.entityQuickCardSecrets),
		).toContainText("地下暗道图纸");
		await expect(
			page.getByTestId(NEXT_TESTIDS.entityQuickCardFalseBeliefs),
		).toContainText("外来的剧作家");
		await page.getByTestId(NEXT_TESTIDS.entityQuickCardClose).click();
		await expect(quickCard).toHaveCount(0);

		// 7. W1-M3 Ace 3a：顶栏缓存微徽标直达工作台「检视器」+ 5 签严格巡检
		const moreForCache = await openTopbarMore(page);
		const cacheSlot = moreForCache.getByTestId(NEXT_TESTIDS.topbarCacheSlot);
		await expect(cacheSlot).toContainText("缓存");
		await clickTopbarMoreAction(page, NEXT_TESTIDS.topbarCacheOpenBtn);

		const workbench = page.getByTestId(NEXT_TESTIDS.workbench);
		await expect(workbench).toBeVisible();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}assistant`),
		).toHaveCount(0);
		await expect(
			page.getByTestId(NEXT_TESTIDS.workbenchOpenAssistantBtn),
		).toBeVisible();
		for (const tabId of [
			"memory",
			"director",
			"timeline",
			"lore",
			"inspector",
		] as const) {
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}${tabId}`),
			).toBeVisible();
		}

		// 8. W1-M2：Cordis 三层诊断卡 + 无需重导热切换运行档位 + 算力档位
		await expect(
			page.getByTestId(NEXT_TESTIDS.workbenchDiagnosticsCard),
		).toBeVisible();
		const tierBadge = page.getByTestId(NEXT_TESTIDS.diagnosticsTierBadge);
		await expect(tierBadge).toBeVisible();
		const initialRevText = (await tierBadge.textContent()) ?? "";
		await page
			.getByTestId(`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}st-full-compat`)
			.click();
		await expect(
			page.getByTestId(
				`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}st-full-compat`,
			),
		).toHaveAttribute("aria-pressed", "true");
		const nextRevText = (await tierBadge.textContent()) ?? "";
		expect(nextRevText).not.toBe(initialRevText);
		await page
			.getByTestId(`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}next-gen-native`)
			.click();
		await page
			.getByTestId(`${NEXT_TESTIDS.diagnosticsComputeProfilePrefix}rich`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.diagnosticsComputeProfilePrefix}rich`),
		).toHaveAttribute("aria-pressed", "true");

		// 9. W1-M3 Ace 1a：可写台账锁（新增锁定、修改、解锁、CAS 409 冲突刷新）
		await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`).click();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toBeVisible();
		await page
			.getByTestId(NEXT_TESTIDS.ledgerAddPathInput)
			.fill("阿蘅.location");
		await page.getByTestId(NEXT_TESTIDS.ledgerAddValueInput).fill("雾港码头");
		await page.getByTestId(NEXT_TESTIDS.ledgerAddSubmitBtn).click();
		const addedTarget = JSON.stringify(["character", "阿蘅", "location"]);
		const addedRow = page.getByTestId(
			`${NEXT_TESTIDS.ledgerRowPrefix}${addedTarget}`,
		);
		await expect(addedRow).toBeVisible();
		await expect(addedRow).toContainText("雾港码头");
		await expect(addedRow).toContainText("已锁定");

		// 制造并发写入以触发前端旧 editRevision 提交 409 CAS 冲突横幅
		const bumpRes = await page.request.post(
			`/api/stories/${demoStoryId}/memory/state`,
			{
				data: {
					path: ["character", "阿蘅", "location"],
					value: "值班室",
					locked: true,
				},
			},
		);
		expect(bumpRes.ok()).toBeTruthy();
		const msgStartIdx = consoleErrors.length;
		await page
			.getByTestId(`${NEXT_TESTIDS.ledgerLockBtnPrefix}${addedTarget}`)
			.click();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerCasAlert)).toBeVisible();
		// 移除本次刻意触发 409 CAS 冲突所产生的预期浏览器网络日志
		for (let i = consoleErrors.length - 1; i >= msgStartIdx; i -= 1) {
			if (consoleErrors[i]?.includes("409 (Conflict)")) {
				consoleErrors.splice(i, 1);
			}
		}
		await page.getByTestId(NEXT_TESTIDS.ledgerCasRefreshBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerCasAlert)).toHaveCount(0);
		await expect(addedRow).toContainText("值班室");

		// 10. W1-M3 Ace 3b：通过紧凑 budgetTokens + 中等世界书触发 dropped，在检视器查看 blocks 与执行单轮补注
		const hugeLore = "机关密档补充考据：".repeat(60);
		const loreCard = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "W1检视补注卡",
				description: "测试 Prompt 检视器与 dropped 补注：".repeat(25),
				first_mes: "值班室的灯亮着。",
				character_book: {
					name: "密档",
					entries: [
						{
							id: 1,
							keys: ["机关密档"],
							comment: "机关密档",
							content: hugeLore,
							enabled: true,
						},
					],
				},
			},
		};
		const cardRes = await page.request.post("/api/stories/from-card", {
			data: { card: { format: "json", data: JSON.stringify(loreCard) } },
		});
		expect(cardRes.ok()).toBeTruthy();
		const loreStory = (await cardRes.json()) as { story: { id: string } };
		const tightSettingsRes = await page.request.put(
			`/api/stories/${loreStory.story.id}/settings`,
			{ data: { budgetTokens: 450 } },
		);
		expect(tightSettingsRes.ok()).toBeTruthy();
		await page.goto(`/stories/${loreStory.story.id}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		await page
			.getByTestId(NEXT_TESTIDS.composerTextarea)
			.fill("我想查一下机关密档的来龙去脉。");
		await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{ timeout: 30_000 },
		);

		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page
			.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}inspector`)
			.click();
		const inspector = page.getByTestId(NEXT_TESTIDS.promptInspector);
		await expect(inspector).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.inspectorBlocksList),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.inspectorPrefixBoundary),
		).toBeVisible();
		const droppedList = page.getByTestId(NEXT_TESTIDS.inspectorDroppedList);
		await expect(droppedList).toContainText("角色卡");
		const reinjectBtn = droppedList
			.locator(`[data-testid^="${NEXT_TESTIDS.inspectorReinjectBtnPrefix}"]`)
			.first();
		await reinjectBtn.click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.inspectorQueuedList),
		).toContainText("角色卡");

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
	});

	test("W1-M4: 尾楼撤回保留 I4 原文、故事级物理清除守卫 I4 单楼禁止删改、1 页端到端加密同步 UI", async ({
		page,
	}, testInfo) => {
		test.skip(
			testInfo.project.name === "mobile",
			"桌面端覆盖 W1-M4 撤回、物理删除与端到端同步闭环",
		);
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on("console", (msg) => {
			if (msg.type() === "error") consoleErrors.push(msg.text());
		});
		page.on("pageerror", (err) => pageErrors.push(err.message));

		await login(page);

		// 1. 创建故事并产生多楼，测试尾楼撤回与 I4 原文保留
		const createRes = await page.request.post("/api/stories", {
			data: {
				title: "W1M4撤回与清理测试",
				openingText: "第一楼：雨夜的码头空无一人。",
			},
		});
		expect(createRes.ok()).toBeTruthy();
		const created = (await createRes.json()) as { id: string };
		const storyId = created.id;

		await page.goto(`/stories/${storyId}/play`);
		await page
			.getByTestId(NEXT_TESTIDS.composerTextarea)
			.fill("我走向码头尽头的灯塔。");
		await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 30_000 })
			.toBe(3);
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{ timeout: 30_000 },
		);

		const pathBeforeRes = await page.request.get(
			`/api/stories/${storyId}/path`,
		);
		const pathBefore = (await pathBeforeRes.json()) as {
			headNodeId: string;
			headRevision: number;
		};
		// API CAS 409 校验
		const staleRetractRes = await page.request.post(
			`/api/stories/${storyId}/nodes/${pathBefore.headNodeId}/retract`,
			{ data: { expectedHeadRevision: pathBefore.headRevision + 10 } },
		);
		expect(staleRetractRes.status()).toBe(409);

		// UI 点击「撤回本楼」
		await openLastFloorMore(page);
		await page.getByTestId(NEXT_TESTIDS.floorRetractBtn).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 15_000 })
			.toBe(2);
		await page.reload();
		expect(await pathNodeCount(page, storyId)).toBe(2);

		// 验证 SQLite 中被撤回楼层原文完好保留（I4）
		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			const retractedRow = db
				.prepare("SELECT id, raw FROM nodes WHERE id = ?")
				.get(pathBefore.headNodeId) as { id: string; raw: string } | undefined;
			expect(retractedRow).toBeDefined();
			expect(retractedRow?.raw.length ?? 0).toBeGreaterThan(0);
		} finally {
			db.close();
		}

		// 2. 归档并彻底物理删除该故事，并验证 I4 单楼 DELETE 保护依然有效
		await page.getByTestId(NEXT_TESTIDS.navShelf).click();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		await openStoryCardManagement(page, storyId);
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}${storyId}`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${storyId}`),
		).toHaveCount(0);

		await page.getByTestId(NEXT_TESTIDS.shelfFilterArchived).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${storyId}`),
		).toBeVisible();
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}${storyId}`)
			.click();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfPurgeModal)).toBeVisible();
		await page.getByTestId(NEXT_TESTIDS.shelfPurgeConfirmBtn).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${storyId}`),
		).toHaveCount(0);

		const allStoriesRes = await page.request.get("/api/stories?archived=all");
		const allStories = (await allStoriesRes.json()) as { id: string }[];
		expect(allStories.find((s) => s.id === storyId)).toBeUndefined();

		const dbCheck = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			const anyNode = dbCheck.prepare("SELECT id FROM nodes LIMIT 1").get() as
				| { id: string }
				| undefined;
			expect(anyNode).toBeDefined();
			expect(() => {
				dbCheck.exec(`DELETE FROM nodes WHERE id = '${anyNode?.id}'`);
			}).toThrow(/I4 violation: nodes cannot be deleted/);
		} finally {
			dbCheck.close();
		}

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
	});

	test("W1-M4b: 1 页端到端加密同步 UI 导出与导入合并", async ({
		page,
	}, testInfo) => {
		test.skip(
			testInfo.project.name === "mobile",
			"桌面端覆盖 W1-M4 端到端加密同步 1 页 UI",
		);
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on("console", (msg) => {
			if (msg.type() === "error") consoleErrors.push(msg.text());
		});
		page.on("pageerror", (err) => pageErrors.push(err.message));

		await login(page);

		// /settings 1 页端到端加密同步 UI 导出 + 导入合并闭环
		await page.getByTestId(NEXT_TESTIDS.navSettings).click();
		await expect(page.getByTestId(NEXT_TESTIDS.syncPanel)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.syncStatus)).toContainText(
			"最新序号",
		);
		await page
			.getByTestId(NEXT_TESTIDS.syncPassphraseInput)
			.fill("w1-e2e-sync-pass");

		// 兼容模式的导出与导入在同一个折叠区里，默认收起；先展开一次。
		await page
			.getByTestId(NEXT_TESTIDS.syncPanel)
			.locator("details > summary")
			.click();
		await expect(page.getByTestId(NEXT_TESTIDS.syncExportBtn)).toBeVisible();

		const downloadPromise = page.waitForEvent("download");
		await page.getByTestId(NEXT_TESTIDS.syncExportBtn).click();
		const download = await downloadPromise;
		const downloadPath = await download.path();
		expect(downloadPath).toBeTruthy();
		const exportedJson = readFileSync(downloadPath as string, "utf8");
		await expect(
			page.getByTestId(NEXT_TESTIDS.syncSummaryBanner),
		).toContainText("已导出加密增量包");

		await page.getByTestId(NEXT_TESTIDS.syncApplyJsonInput).fill(exportedJson);
		await page.getByTestId(NEXT_TESTIDS.syncApplyBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.syncSummaryBanner),
		).toContainText("已合并同步增量");

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
	});
});
