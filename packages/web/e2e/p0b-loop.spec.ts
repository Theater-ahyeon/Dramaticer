import { readFileSync } from "node:fs";
import { type Locator, type Page, expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

async function openBranchTree(page: Page): Promise<void> {
	const isCompact = (page.viewportSize()?.width ?? 1440) <= 520;
	if (!isCompact) {
		await page.getByRole("button", { name: "打开分支树" }).click();
		return;
	}
	await page.getByRole("button", { name: "故事菜单" }).click();
	await page.getByRole("menuitem", { name: "打开分支树" }).click();
}

const AUTHOR_NOTE = "作者注释：保持雨夜茶馆的微凉节奏。";
const DROPPED_LORE_LEAD =
	"关于旧茶馆门外守夜人巡夜规矩的补充记载与交接细则详情如下，请勿外传于不相干的过路人。";
const DROPPED_LORE_MARKER = "癸卯零九密档：石井暗门须三声叩击方启";
const DROPPED_LORE_CONTENT = `${DROPPED_LORE_LEAD}${DROPPED_LORE_MARKER}。${"铜锈记录着历任守夜人的巡夜路线与暗语。".repeat(18)}`;
const MILESTONE_TEXT = "在茶馆核对青铜徽记的编号";

const SYNTHETIC_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "沈青",
		description: "旧茶馆的掌柜，习惯在柜台后擦拭茶盏。",
		first_mes: "茶馆门前的石阶还留着雨水。",
		character_book: {
			name: "雨夜茶馆",
			entries: [
				{
					id: 1,
					keys: [],
					comment: "茶馆规矩",
					content: "雨夜茶馆过子时不迎新客，只留一盏小灯。",
					enabled: true,
					constant: true,
				},
				{
					id: 2,
					keys: ["青铜徽记"],
					comment: "青铜徽记详情",
					content: DROPPED_LORE_CONTENT,
					enabled: true,
					constant: false,
				},
			],
		},
		extensions: {
			dramaticer: {
				blueprint: [
					{
						id: "premise",
						kind: "premise",
						source: "player",
						locked: false,
						coreQuestion: "茶馆里的旧账究竟指向谁？",
						tone: "微凉、克制",
						endings: [],
						redLines: [],
						tension: "loose",
					},
					{
						id: "vol-1",
						kind: "volume",
						source: "player",
						locked: false,
						title: "卷一 · 雨夜茶馆",
						coreQuestion: "青铜徽记从何而来",
						startState: "旅人踏入茶馆",
						endState: "查清旧钥匙的归属",
					},
					{
						id: "m-loop",
						kind: "milestone",
						source: "player",
						locked: false,
						volumeId: "vol-1",
						want: MILESTONE_TEXT,
						prerequisites: [],
						after: [],
						hardness: "soft",
					},
				],
			},
		},
	},
} as const;

function buildSyntheticChatJsonl(): string {
	const header = {
		user_name: "旅人",
		character_name: "沈青",
		create_date: "2026-12-03T00:00:00.000Z",
		chat_metadata: {
			note_prompt: AUTHOR_NOTE,
			note_interval: 1,
			note_position: 1,
			note_depth: 0,
			note_role: 0,
		},
	};
	const messages = [
		{
			name: "沈青",
			is_user: false,
			is_system: false,
			send_date: "2026-12-03T00:01:00.000Z",
			mes: "雨夜的茶馆只亮着一盏灯。",
			swipes: ["雨夜的茶馆只亮着一盏灯。", "茶馆门前的石阶积满了雨水。"],
			swipe_id: 0,
			variables: [{ 旅途: { 银两: 12 } }, { 旅途: { 银两: 20 } }],
		},
		{
			name: "旅人",
			is_user: true,
			is_system: false,
			send_date: "2026-12-03T00:02:00.000Z",
			mes: "我收起湿透的斗笠，坐到柜台前。",
		},
		{
			name: "沈青",
			is_user: false,
			is_system: false,
			send_date: "2026-12-03T00:03:00.000Z",
			mes: "沈青把热茶推过来，低声问起旧钥匙。",
			swipes: [
				"沈青把热茶推过来，低声问起旧钥匙。",
				"沈青擦着茶盏，没有立刻抬头。",
			],
			swipe_id: 0,
			variables: [
				{ 旅途: { 银两: 12, 线索: "旧钥匙" } },
				{ 旅途: { 银两: 12, 线索: "茶盏" } },
			],
		},
	];
	return [header, ...messages].map((item) => JSON.stringify(item)).join("\n");
}

async function assertPrimaryUiClean(locator: Locator): Promise<void> {
	const raw = await locator.innerText();
	const text = raw.toLowerCase();
	expect(text, "一级界面不应出现 token 字样").not.toContain("token");
	for (const key of [
		"budget-dropped",
		"missing-slot",
		"condition-false",
		"mvu.",
		"note_prompt",
		"turnmode",
	]) {
		expect(text, `一级界面不应暴露英文内部键 ${key}`).not.toContain(key);
	}
}

async function openDock(page: Page): Promise<void> {
	const opener = page.locator(".dockbtn");
	if (await opener.isVisible()) {
		await opener.click();
		await expect(page.locator(".dockwrap")).toHaveClass(/open/);
	}
	await expect(page.locator("#dock")).toBeVisible();
}

async function closeDockIfMobile(page: Page): Promise<void> {
	const closer = page.locator(".dockclose");
	if (await closer.isVisible()) {
		await closer.click();
		await expect(page.locator(".dockwrap")).not.toHaveClass(/open/);
	}
}

async function sendTurnViaUi(page: Page, text: string): Promise<void> {
	const assistantFloors = page.locator('#script article.flr[id^="floor-"]');
	const beforeCount = await assistantFloors.count();
	const input = page.locator(".say textarea");
	await input.fill(text);
	await page.getByRole("button", { name: "发送" }).click();
	await expect(assistantFloors).toHaveCount(beforeCount + 1, {
		timeout: 60_000,
	});
	await expect(page.getByRole("button", { name: "停下" })).toHaveCount(0, {
		timeout: 60_000,
	});
	await input.blur();
}

async function goViaRail(page: Page, label: string): Promise<void> {
	const input = page.locator(".say textarea");
	if ((await input.count()) > 0) {
		await input.blur();
	}
	const direct = page
		.locator("nav.rail")
		.getByRole("link", { name: new RegExp(label) })
		.first();
	if ((await direct.count()) > 0 && (await direct.isVisible())) {
		await direct.click();
		return;
	}
	await page.locator("nav.rail .toolsbtn").click();
	await page
		.locator(".toolmenu")
		.getByRole("menuitem", { name: new RegExp(label) })
		.first()
		.click();
}

test.describe("G7 零命令行全闭环端到端验收", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("导入 → 重写与 Swipe 对比与分支树恢复 → 全上下文与再注入 → 导出与归档恢复 → P0-1 & P0-2", async ({
		page,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		test.setTimeout(180_000);
		const stamp = Date.now();
		const cardTitle = `角色卡开局-${stamp}`;
		const chatTitle = `全闭环故事-${stamp}`;
		const cardBuffer = Buffer.from(JSON.stringify(SYNTHETIC_CARD), "utf8");
		const chatBuffer = Buffer.from(buildSyntheticChatJsonl(), "utf8");

		// ── 步骤 1：零命令行从 NewStoryDialog 导入合成 ST 角色卡与含 note_prompt/swipes/variables 的 .jsonl ──
		const libraryView = page.locator('[data-view="library"]');
		await expect(libraryView).toBeVisible();
		await assertPrimaryUiClean(libraryView);
		await expectNoHorizontalOverflow(page);

		// 1a. 验证角色卡导入开局
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		const cardDialog = page.getByRole("dialog", { name: "新建故事" });
		await expect(cardDialog).toBeVisible();
		await cardDialog.getByLabel("角色卡文件").setInputFiles({
			name: "synthetic-card.json",
			mimeType: "application/json",
			buffer: cardBuffer,
		});
		await cardDialog.getByLabel("标题").fill(cardTitle);
		await cardDialog.getByRole("button", { name: "开始" }).click();
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);
		await expect(page.locator("#script")).toContainText(
			"茶馆门前的石阶还留着雨水。",
		);
		await goViaRail(page, "书架");
		await expect(libraryView).toBeVisible();
		await expect(libraryView).toContainText(cardTitle);

		// 1b. 验证聊天记录 JSONL 导入（带 note_prompt、swipes、variables -> mvu 与叠加角色卡）
		await page.getByRole("button", { name: "＋ 新建故事" }).click();
		const chatDialog = page.getByRole("dialog", { name: "新建故事" });
		await expect(chatDialog).toBeVisible();
		await chatDialog.getByRole("button", { name: "导入聊天记录" }).click();
		await chatDialog.getByLabel("聊天记录文件").setInputFiles({
			name: "synthetic-chat.jsonl",
			mimeType: "application/x-ndjson",
			buffer: chatBuffer,
		});
		await chatDialog.getByLabel("聊天叠加角色卡文件").setInputFiles({
			name: "synthetic-card.json",
			mimeType: "application/json",
			buffer: cardBuffer,
		});
		await chatDialog.getByLabel("标题").fill(chatTitle);
		await chatDialog.getByRole("button", { name: "开始" }).click();
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);
		await expect(page.locator('[data-view="play"]')).toBeVisible();
		await expect(page.locator(".sheet-head h1")).toHaveText(chatTitle);

		await expect(page.locator("#script")).toContainText(
			"雨夜的茶馆只亮着一盏灯。",
		);
		await expect(page.locator("#script")).toContainText(
			"我收起湿透的斗笠，坐到柜台前。",
		);
		await expect(page.locator("#script")).toContainText(
			"沈青把热茶推过来，低声问起旧钥匙。",
		);
		await expectNoHorizontalOverflow(page);

		// 验证导入的 MVU 状态已落入记忆「此刻局面」的 MVU 变量树面板
		await goViaRail(page, "记忆");
		await expect(page.locator('[data-view="memory"]')).toBeVisible();
		await page.getByRole("tab", { name: "此刻局面" }).click();
		const mvuPanel = page.getByTestId("mvu-tree-panel");
		await expect(mvuPanel).toBeVisible();
		await expect(mvuPanel.getByLabel("编辑 mvu.旅途.线索")).toHaveValue(
			"旧钥匙",
		);
		await goViaRail(page, "故事");
		await expect(page.locator('[data-view="play"]')).toBeVisible();
		await expect(page.locator("#script")).toContainText(
			"沈青把热茶推过来，低声问起旧钥匙。",
		);

		// ── 步骤 2：重写、Swipe 候选切换/新增与分支树非叶中段恢复 ──
		const lastFloorActs = page.locator(".flr-acts").last();
		await expect(
			lastFloorActs.getByRole("button", { name: "查看全部 2 个候选" }),
		).toContainText("1 / 2");

		// 2a. 触发「重写」生成第 3 个候选
		await page.getByRole("button", { name: "重写", exact: true }).click();
		await expect(page.locator(".why")).toBeVisible();
		await page.locator(".why .chip", { hasText: "直接重写" }).click();
		await expect(
			lastFloorActs.getByRole("button", { name: "查看全部 3 个候选" }),
		).toContainText("3 / 3", { timeout: 60_000 });
		await expect(page.getByRole("button", { name: "停下" })).toHaveCount(0, {
			timeout: 60_000,
		});

		// 2b. 用 FloorSwipeControl 切换候选，并打开候选列表 & 通过界面新增第 4 个候选（swipeNode）
		await lastFloorActs.getByRole("button", { name: "上一个候选" }).click();
		await expect(
			lastFloorActs.getByRole("button", { name: "查看全部 3 个候选" }),
		).toContainText("2 / 3");
		await expect(page.locator("#script")).toContainText(
			"沈青擦着茶盏，没有立刻抬头。",
		);

		await lastFloorActs
			.getByRole("button", { name: "查看全部 3 个候选" })
			.click();
		const candidateListDialog = page.getByRole("dialog", {
			name: "同楼候选列表",
		});
		await expect(candidateListDialog).toBeVisible();
		await expect(candidateListDialog.locator("h2")).toContainText("共 3 项");
		await candidateListDialog.getByRole("button", { name: "新增候选" }).click();

		const createCandidateDialog = page.getByRole("dialog", {
			name: "新增候选",
		});
		await expect(createCandidateDialog).toBeVisible();
		const branchAMidText = "手写候选分支A：沈青推开木窗，看见巷口灯火。";
		await createCandidateDialog.getByLabel("新候选正文").fill(branchAMidText);
		await createCandidateDialog
			.getByRole("button", { name: "保存为新候选" })
			.click();
		await expect(createCandidateDialog).toHaveCount(0);
		await expect(page.locator("#script")).toContainText(branchAMidText);
		await expect(
			lastFloorActs.getByRole("button", { name: "查看全部 4 个候选" }),
		).toContainText("4 / 4");

		// 2c. 在分支A上推进一轮，使 branchAMidText 成为非叶中段节点；切去另一分支后再从 BranchTreeDrawer 恢复到该中段节点
		const branchAChildPrompt = "我顺着她的目光望向巷口。";
		await sendTurnViaUi(page, branchAChildPrompt);
		await expect(page.locator("#script")).toContainText(branchAChildPrompt);

		await openBranchTree(page);
		const treeDrawer = page.getByRole("dialog", { name: "分支树" });
		await expect(treeDrawer).toBeVisible();

		// 切往另一条分支（390px 移动端切换后自动关闭抽屉，桌面端保持打开）
		await treeDrawer
			.locator(".branchtree-node", {
				hasText: "沈青擦着茶盏，没有立刻抬头。",
			})
			.click();
		if (isMobile) {
			await expect(treeDrawer).toHaveCount(0);
		}
		await expect(page.locator("#script")).toContainText(
			"沈青擦着茶盏，没有立刻抬头。",
		);
		await expect(page.locator("#script")).not.toContainText(branchAMidText);

		// 从分支树恢复回非叶中段节点 branchAMidText
		if (isMobile) {
			await openBranchTree(page);
			await expect(treeDrawer).toBeVisible();
		}
		await treeDrawer
			.locator(".branchtree-node", { hasText: branchAMidText })
			.click();
		if (isMobile) {
			await expect(treeDrawer).toHaveCount(0);
			await openBranchTree(page);
			await expect(treeDrawer).toBeVisible();
		}
		await expect(treeDrawer.locator(".branchtree-meta")).toContainText(
			"当前停在中段",
		);
		await expect(
			treeDrawer.locator('.branchtree-node[aria-current="location"]'),
		).toContainText("当前 · 中段");
		await expect(page.locator("#script")).toContainText(branchAMidText);
		await expect(page.locator("#script")).not.toContainText(branchAChildPrompt);

		// 切回分支一末端继续主流程，并关闭分支树
		await treeDrawer
			.locator(".branchtree-node", { hasText: branchAChildPrompt })
			.first()
			.click();
		await expect(page.locator("#script")).toContainText(branchAChildPrompt);
		if (isMobile) {
			await expect(treeDrawer).toHaveCount(0);
		} else {
			await treeDrawer.getByRole("button", { name: "关闭" }).click();
			await expect(treeDrawer).toHaveCount(0);
		}
		await expectNoHorizontalOverflow(page);

		// ── 步骤 3：启用原样设定书触发并收紧预算制造 dropped → 从楼层与 Dock 打开「本轮上下文全文」→ 校验洁净度与 note_prompt → 一键下轮带入 ──
		await goViaRail(page, "设置");
		await page.locator(".subtabs").getByRole("tab", { name: "功能" }).click();
		await page.locator(".plugin-advanced > summary").click();
		await page.getByRole("switch", { name: "原生世界图谱" }).click();
		await page.getByRole("switch", { name: "原样设定书触发" }).click();
		await expect(
			page.getByRole("switch", { name: "原样设定书触发" }),
		).toHaveAttribute("aria-checked", "true");
		await page.locator(".subtabs").getByRole("tab", { name: "高级" }).click();
		const budgetInput = page.getByLabel("上下文预算（字量）");
		await expect(budgetInput).toBeVisible();
		await budgetInput.fill("450");
		await page.getByRole("button", { name: "保存故事设置" }).click();
		await expect(
			page.locator(".ledger-tag", { hasText: "已保存" }),
		).toBeVisible();

		await goViaRail(page, "故事");
		await expect(page.locator('[data-view="play"]')).toBeVisible();
		await expect(page.locator("#script")).toContainText(branchAChildPrompt);

		// 发一轮带触发词「青铜徽记」的输入；因预算收紧，较长设定条目「青铜徽记详情」将被预算裁掉
		await sendTurnViaUi(page, "我拿出青铜徽记仔细端详，询问它的来历。");

		// 3a. 从本楼「上下文」按钮打开「本轮上下文全文」
		const lastMoreBtn = lastFloorActs.locator(".flr-more-btn");
		if (await lastMoreBtn.isVisible()) {
			await lastMoreBtn.click();
		}
		await lastFloorActs
			.getByRole("menuitem", { name: "上下文", exact: true })
			.click();
		const ctxModal = page.getByRole("dialog", { name: "本轮上下文全文" });
		await expect(ctxModal).toBeVisible();
		await expect(ctxModal).toContainText("冷前缀");
		await expect(ctxModal).toContainText("对话历史");
		// 确认步骤 1 导入的 note_prompt 已在上下文中生效，且因预算裁掉的触发设定尚未进入正文上下文
		await expect(ctxModal).toContainText(AUTHOR_NOTE);
		await expect(
			ctxModal.locator(".ctxmodal-block", { hasText: "触发设定" }),
		).toHaveCount(0);
		await expect(ctxModal).not.toContainText(DROPPED_LORE_MARKER);
		await assertPrimaryUiClean(ctxModal);

		// 切到「因预算未带入」，检查 dropped 项并点击「下轮带入」
		await ctxModal.getByRole("tab", { name: /因预算未带入/ }).click();
		await expect(ctxModal).toContainText("超出预算");
		await ctxModal.locator(".ctxmodal-preview summary").first().click();
		await expect(ctxModal).toContainText(DROPPED_LORE_MARKER);
		await assertPrimaryUiClean(ctxModal);

		await ctxModal.getByRole("button", { name: "下轮带入" }).first().click();
		await expect(ctxModal.getByLabel("已安排下轮带入")).toBeVisible();
		await ctxModal.getByRole("button", { name: "关闭" }).click();
		await expect(ctxModal).toHaveCount(0);

		await assertPrimaryUiClean(page.locator('[data-view="play"]'));

		// 3b. 发下一轮并从 Dock「上下文」tab 打开「本轮上下文全文」验证已带入
		await sendTurnViaUi(page, "请说明青铜徽记上的刻字含义。");

		await openDock(page);
		const dock = page.locator("#dock");
		await dock.getByRole("tab", { name: "上下文" }).click();
		await assertPrimaryUiClean(dock);
		await dock.getByRole("button", { name: "查看上下文全文" }).click();

		await expect(ctxModal).toBeVisible();
		await expect(ctxModal.getByLabel("已安排下轮带入")).toHaveCount(0);
		await expect(ctxModal).toContainText("热后缀");
		await expect(
			ctxModal.locator(".ctxmodal-block", { hasText: "触发设定" }),
		).toContainText(DROPPED_LORE_MARKER);
		await assertPrimaryUiClean(ctxModal);
		await ctxModal.getByRole("button", { name: "关闭" }).click();
		await expect(ctxModal).toHaveCount(0);
		await closeDockIfMobile(page);
		await expectNoHorizontalOverflow(page);

		// ── 步骤 4：故事菜单导出 JSONL → 移出书架 → 展开已移出书架 → 恢复并核对楼层与分支完好 ──
		await page.getByRole("button", { name: "故事菜单" }).click();
		await page.getByRole("menuitem", { name: "导出故事" }).click();
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.getByRole("menuitem", { name: "导出聊天记录" }).click(),
		]);
		expect(download.suggestedFilename()).toMatch(/\.jsonl$/);
		const downloadPath = await download.path();
		expect(downloadPath).not.toBeNull();
		const exportedLines = readFileSync(downloadPath as string, "utf8")
			.trim()
			.split(/\r?\n/)
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		expect(exportedLines.length).toBeGreaterThanOrEqual(4);
		const exportedHeader = exportedLines[0] as {
			chat_metadata?: { note_prompt?: string };
		};
		expect(exportedHeader.chat_metadata?.note_prompt).toBe(AUTHOR_NOTE);
		const exportedMessages = exportedLines.slice(1) as {
			swipes?: unknown[];
			variables?: unknown[];
		}[];
		expect(
			exportedMessages.some(
				(msg) => Array.isArray(msg.swipes) && msg.swipes.length >= 2,
			),
		).toBe(true);
		expect(
			exportedMessages.some(
				(msg) => Array.isArray(msg.variables) && msg.variables.length >= 1,
			),
		).toBe(true);

		// 移出书架（软归档）
		await page.getByRole("button", { name: "故事菜单" }).click();
		await page.getByRole("menuitem", { name: "移出书架" }).click();
		await page.getByRole("menuitem", { name: "确认移出" }).click();
		await expect(page).toHaveURL(/\/$/);
		await expect(libraryView).toBeVisible();
		await assertPrimaryUiClean(libraryView);

		if ((await libraryView.locator(".hero").count()) > 0) {
			await expect(libraryView.locator(".hero")).not.toContainText(chatTitle);
		}
		await expect(libraryView.locator(".shelf")).not.toContainText(chatTitle);

		// 展开「已移出书架」并恢复到书架
		await page.getByRole("button", { name: "已移出书架" }).click();
		const archivedShelf = page.getByRole("region", { name: "已移出书架" });
		await expect(archivedShelf).toBeVisible();
		const archivedItem = archivedShelf
			.locator(".archived-item")
			.filter({ hasText: chatTitle });
		await expect(archivedItem).toBeVisible();
		await archivedItem.getByRole("button", { name: "恢复到书架" }).click();
		await expect(archivedItem).toHaveCount(0);

		// 重新进入恢复的故事，确认楼层与分支树完好（等待恢复项在 Hero 或书架列表中出现）
		const restoredEntry = libraryView
			.locator(".hero, .shelf .book")
			.filter({ hasText: chatTitle })
			.first();
		await expect(restoredEntry).toBeVisible({ timeout: 15_000 });
		const continueLink = restoredEntry.getByRole("link", { name: /继续/ });
		if ((await continueLink.count()) > 0) {
			await continueLink.click();
		} else {
			await restoredEntry.click();
		}
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);
		await expect(page.locator("#script")).toContainText(
			"雨夜的茶馆只亮着一盏灯。",
		);
		await expect(page.locator("#script")).toContainText(
			"请说明青铜徽记上的刻字含义。",
		);
		await openBranchTree(page);
		await expect(page.getByRole("dialog", { name: "分支树" })).toContainText(
			branchAMidText,
		);
		await page
			.getByRole("dialog", { name: "分支树" })
			.getByRole("button", { name: "关闭" })
			.click();
		await expectNoHorizontalOverflow(page);

		// ── 步骤 5：P0-1 写法切换与持久化 + P0-2 关键事件删除两步确认 + 布局溢出检查 ──
		const modes = page.locator(".cmp").getByRole("group", { name: "写法" });
		if (!(await modes.isVisible())) {
			await page.getByRole("button", { name: "本轮选项" }).click();
		}
		await expect(modes.getByRole("button")).toHaveText([
			"快速",
			"深度（实验）",
		]);
		await expect(modes.getByRole("button", { name: "快速" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);

		const storyIdMatch = /\/stories\/([^/]+)\/play/.exec(page.url());
		expect(storyIdMatch).not.toBeNull();
		const loopStoryId = (storyIdMatch as RegExpExecArray)[1];
		const enablePlanRes = await page.request.put(
			`/api/stories/${loopStoryId}/plugins`,
			{ data: { switches: { "native.plan-mode": true } } },
		);
		expect(enablePlanRes.ok()).toBe(true);
		await page.reload();
		if (!(await modes.isVisible())) {
			await page.getByRole("button", { name: "本轮选项" }).click();
		}
		await expect(modes.getByRole("button")).toHaveText([
			"快速",
			"规划（实验）",
			"深度（实验）",
		]);

		const savePlanPromise = page.waitForResponse(
			(res) =>
				res.request().method() === "PUT" && res.url().endsWith("/settings"),
		);
		await modes.getByRole("button", { name: "规划（实验）" }).click();
		expect((await savePlanPromise).ok()).toBe(true);
		await expect(
			modes.getByRole("button", { name: "规划（实验）" }),
		).toHaveAttribute("aria-pressed", "true");

		await page.reload();
		if (!(await modes.isVisible())) {
			await page.getByRole("button", { name: "本轮选项" }).click();
		}
		await expect(
			modes.getByRole("button", { name: "规划（实验）" }),
		).toHaveAttribute("aria-pressed", "true");

		const saveDeepPromise = page.waitForResponse(
			(res) =>
				res.request().method() === "PUT" && res.url().endsWith("/settings"),
		);
		await modes.getByRole("button", { name: "深度（实验）" }).click();
		expect((await saveDeepPromise).ok()).toBe(true);
		await expect(
			modes.getByRole("button", { name: "深度（实验）" }),
		).toHaveAttribute("aria-pressed", "true");

		await page.reload();
		if (!(await modes.isVisible())) {
			await page.getByRole("button", { name: "本轮选项" }).click();
		}
		await expect(
			modes.getByRole("button", { name: "深度（实验）" }),
		).toHaveAttribute("aria-pressed", "true");
		await expectNoHorizontalOverflow(page);

		// P0-2：在 Dock「导演」删除关键事件，验证首次点击不删、取消保留、二次确认才删
		await openDock(page);
		await dock.getByRole("tab", { name: "导演" }).click();
		await assertPrimaryUiClean(dock);
		const milestoneRow = dock.locator('.dirrow[data-id="milestone:m-loop"]');
		await expect(milestoneRow).toBeVisible();
		await expect(milestoneRow).toContainText(MILESTONE_TEXT);

		await milestoneRow.getByRole("button", { name: "删除" }).click();
		await expect(
			milestoneRow.getByRole("button", { name: "确认删除" }),
		).toBeVisible();
		await expect(milestoneRow).toBeVisible();

		await milestoneRow.getByRole("button", { name: "取消" }).click();
		await expect(
			milestoneRow.getByRole("button", { name: "删除" }),
		).toBeVisible();
		await expect(milestoneRow).toBeVisible();

		await milestoneRow.getByRole("button", { name: "删除" }).click();
		await milestoneRow.getByRole("button", { name: "确认删除" }).click();
		await expect(milestoneRow).toHaveCount(0);
		await closeDockIfMobile(page);
		await expectNoHorizontalOverflow(page);
	});
});
