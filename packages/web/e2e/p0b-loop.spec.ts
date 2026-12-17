import { readFileSync } from "node:fs";
import { type Locator, type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	expectNoHorizontalOverflow,
	login,
	openStoryCardManagement,
} from "./helpers";

const AUTHOR_NOTE = "作者注释：保持雨夜茶馆的微凉节奏。";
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
					content: "青铜徽记内圈刻着历代掌柜的名讳。",
					enabled: true,
					constant: false,
				},
			],
		},
	},
};

const CHAT_JSONL = [
	{
		user_name: "旅人",
		character_name: "沈青",
		create_date: "2026-12-03T00:00:00.000Z",
		chat_metadata: { note_prompt: AUTHOR_NOTE },
	},
	{
		name: "沈青",
		is_user: false,
		is_system: false,
		mes: "雨夜的茶馆只亮着一盏灯。",
		swipes: ["雨夜的茶馆只亮着一盏灯。", "茶馆门前的石阶积满了雨水。"],
		swipe_id: 0,
		variables: [{ 旅途: { 银两: 12 } }, { 旅途: { 银两: 20 } }],
	},
	{
		name: "旅人",
		is_user: true,
		is_system: false,
		mes: "我收起湿透的斗笠，坐到柜台前。",
	},
	{
		name: "沈青",
		is_user: false,
		is_system: false,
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
]
	.map((item) => JSON.stringify(item))
	.join("\n");

const FORBIDDEN_UI_KEYS = [
	"token",
	"budget-dropped",
	"missing-slot",
	"condition-false",
	"mvu.",
	"note_prompt",
	"turnmode",
] as const;

async function assertPrimaryUiClean(locator: Locator): Promise<void> {
	const text = (await locator.innerText()).toLowerCase();
	expect(text, "一级界面不应出现 token 字样").not.toContain("token");
	for (const key of FORBIDDEN_UI_KEYS) {
		expect(text, `一级界面不应暴露英文内部键 ${key}`).not.toContain(key);
	}
}

async function assertShelfChromeClean(page: Page): Promise<void> {
	const text = (
		await page.evaluate(
			(args) => {
				const root = document.querySelector(`[data-testid="${args.viewId}"]`);
				if (root === null) return "";
				const clone = root.cloneNode(true) as HTMLElement;
				for (const el of clone.querySelectorAll(
					`[data-testid^="${args.cardPrefix}"]`,
				)) {
					el.remove();
				}
				return clone.textContent ?? "";
			},
			{
				viewId: NEXT_TESTIDS.shelfView,
				cardPrefix: NEXT_TESTIDS.shelfStoryCardPrefix,
			},
		)
	).toLowerCase();
	expect(text, "书架一级界面不应出现 token 字样").not.toContain("token");
	for (const key of FORBIDDEN_UI_KEYS) {
		expect(text, `书架一级界面不应暴露英文内部键 ${key}`).not.toContain(key);
	}
}

async function importCard(page: Page): Promise<string> {
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: "synthetic-card.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify(SYNTHETIC_CARD), "utf8"),
	});
	await page.waitForURL(/\/stories\/[^/]+\/play/);
	return decodeURIComponent(
		page.url().match(/\/stories\/([^/]+)\/play/)?.[1] ?? "",
	);
}

interface StoryTreeNodeSummary {
	readonly id: string;
	readonly parentId: string | null;
	readonly preview?: string;
}

async function storyTree(
	page: Page,
	storyId: string,
): Promise<{
	readonly headNodeId: string;
	readonly nodes: readonly StoryTreeNodeSummary[];
}> {
	const res = await page.request.get(`/api/stories/${storyId}/tree`);
	expect(res.ok()).toBe(true);
	return (await res.json()) as {
		readonly headNodeId: string;
		readonly nodes: readonly StoryTreeNodeSummary[];
	};
}

async function importChatLog(page: Page): Promise<string> {
	await page.getByTestId(NEXT_TESTIDS.navShelf).click();
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: "synthetic-chat.jsonl",
		mimeType: "application/x-ndjson",
		buffer: Buffer.from(CHAT_JSONL, "utf8"),
	});
	await page.waitForURL(/\/stories\/[^/]+\/play/);
	return decodeURIComponent(
		page.url().match(/\/stories\/([^/]+)\/play/)?.[1] ?? "",
	);
}

test.describe("全流程闭环（NextShell 真实表面）", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
		await page.goto("/");
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	});

	test("导入角色卡与对话记录 → 版本切换与切支 → 导出聊天记录 → 移出书架并恢复", async ({
		page,
	}) => {
		test.setTimeout(180_000);

		// 1. 导入角色卡 JSON，直接进入开玩页，首楼来自 first_mes。
		const cardStoryId = await importCard(page);
		expect(cardStoryId).not.toBe("");
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			"茶馆门前的石阶还留着雨水。",
		);

		// 2. 导入含 swipes / variables / note_prompt 的对话 JSONL。
		const chatStoryId = await importChatLog(page);
		expect(chatStoryId).not.toBe("");
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		const chatFloors = page.getByTestId(NEXT_TESTIDS.floorList);
		await expect(chatFloors).toContainText("雨夜的茶馆只亮着一盏灯。");
		await expect(chatFloors).toContainText("我收起湿透的斗笠，坐到柜台前。");
		const importedTree = await storyTree(page, chatStoryId);
		const importedLast = importedTree.nodes.find((node) =>
			node.preview?.includes("沈青把热茶推过来"),
		);
		expect(importedLast).toBeDefined();

		// 3. 导入的变量进入记忆面板，且一级界面不暴露内部键。
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`).click();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerPanel)).toContainText(
			"旧钥匙",
		);
		await assertPrimaryUiClean(page.getByTestId(NEXT_TESTIDS.ledgerPanel));
		await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();

		// 4. 末楼新增版本：同楼多出兄弟候选节点，head 落在新候选或保持原候选。
		const beforeTree = await storyTree(page, chatStoryId);
		const beforeIds = new Set(beforeTree.nodes.map((node) => node.id));
		const headBefore = beforeTree.headNodeId;
		const headBeforeNode = beforeTree.nodes.find(
			(node) => node.id === headBefore,
		);
		expect(headBeforeNode).toBeDefined();
		await page.getByTestId(NEXT_TESTIDS.floorAddCandidateBtn).last().click();
		let added: StoryTreeNodeSummary | undefined;
		await expect
			.poll(async () => {
				const tree = await storyTree(page, chatStoryId);
				added = tree.nodes.find((node) => !beforeIds.has(node.id));
				return added !== undefined;
			})
			.toBe(true);
		const addedNode = added as StoryTreeNodeSummary;
		expect(addedNode.parentId).toBe(
			(headBeforeNode as StoryTreeNodeSummary).parentId,
		);
		await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(
			0,
			{
				timeout: 40_000,
			},
		);
		const afterTree = await storyTree(page, chatStoryId);
		const siblingCount = afterTree.nodes.filter(
			(node) => node.parentId === addedNode.parentId,
		).length;
		const badge = page.locator(
			`[data-testid^="${NEXT_TESTIDS.floorSwipeBadgePrefix}"]:not([data-testid^="${NEXT_TESTIDS.floorSwipePrevPrefix}"]):not([data-testid^="${NEXT_TESTIDS.floorSwipeNextPrefix}"])`,
		);
		await expect(badge.last()).toHaveAttribute(
			"aria-label",
			new RegExp(`共 ${siblingCount} 个`),
		);

		// 5. 分支树切到另一候选，head 指向目标候选节点。
		const afterAddHead = afterTree.headNodeId;
		const expectTarget =
			afterAddHead === headBefore ? addedNode.id : headBefore;
		await page.getByTestId(NEXT_TESTIDS.branchDropdownBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.branchDropdownMenu),
		).toBeVisible();
		await page.getByTestId(NEXT_TESTIDS.branchDagOpenBtn).click();
		const drawer = page.getByTestId(NEXT_TESTIDS.branchDagDrawer);
		await expect(drawer).toBeVisible();
		await page
			.getByTestId(`${NEXT_TESTIDS.branchDagNodePrefix}${expectTarget}`)
			.click();
		await page.getByTestId(NEXT_TESTIDS.branchDagSwitchBtn).click();
		await expect
			.poll(async () => (await storyTree(page, chatStoryId)).headNodeId)
			.toBe(expectTarget);
		await page.keyboard.press("Escape");
		await expect(drawer).toHaveCount(0);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();

		// 6. 书架导出聊天记录 JSONL：头部保留 note_prompt，消息带候选与变量。
		await page.getByTestId(NEXT_TESTIDS.navShelf).click();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${chatStoryId}`)
			.click();
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page
				.getByTestId(`${NEXT_TESTIDS.shelfStoryExportChatPrefix}${chatStoryId}`)
				.click(),
		]);
		expect(download.suggestedFilename()).toMatch(/\.jsonl$/);
		const downloadPath = await download.path();
		expect(downloadPath).not.toBeNull();
		const lines = readFileSync(downloadPath as string, "utf8")
			.trim()
			.split(/\r?\n/)
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		expect(lines.length).toBeGreaterThanOrEqual(4);
		const header = lines[0] as { chat_metadata?: { note_prompt?: string } };
		expect(header.chat_metadata?.note_prompt).toBe(AUTHOR_NOTE);
		const messages = lines.slice(1) as readonly {
			swipes?: unknown[];
			variables?: unknown[];
		}[];
		expect(
			messages.some(
				(msg) => Array.isArray(msg.swipes) && msg.swipes.length >= 2,
			),
		).toBe(true);
		expect(
			messages.some(
				(msg) => Array.isArray(msg.variables) && msg.variables.length >= 1,
			),
		).toBe(true);

		// 7. 移出书架 → 在已归档筛选里恢复 → 重新打开后楼层完好。
		await openStoryCardManagement(page, chatStoryId);
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}${chatStoryId}`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${chatStoryId}`),
		).toHaveCount(0);
		await page.getByTestId(NEXT_TESTIDS.shelfFilterArchived).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${chatStoryId}`),
		).toBeVisible();
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryRestoreBtnPrefix}${chatStoryId}`)
			.click();
		await page.getByTestId(NEXT_TESTIDS.shelfFilterActive).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${chatStoryId}`),
		).toBeVisible();
		await expectNoHorizontalOverflow(page);

		await page.goto(`/stories/${chatStoryId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			"沈青把热茶推过来，低声问起旧钥匙。",
		);
	});

	test("一级界面（书架、开玩页、工作台各签）不暴露内部英文键", async ({
		page,
	}) => {
		// 书架上的故事卡正文来自既有故事内容（组合跑里含其它用例写入的正文），
		// 只检查书架自身的界面骨架。
		await assertShelfChromeClean(page);
		await expectNoHorizontalOverflow(page);
		await importCard(page);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await assertPrimaryUiClean(page.getByTestId(NEXT_TESTIDS.playView));
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		for (const tab of ["lore", "memory", "inspector", "director"] as const) {
			await page
				.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}${tab}`)
				.click();
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}${tab}`),
			).toBeVisible();
			await assertPrimaryUiClean(
				page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}${tab}`),
			);
		}
		await expectNoHorizontalOverflow(page);
	});
});
