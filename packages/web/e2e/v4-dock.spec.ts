import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { DB_PATH, expectNoHorizontalOverflow, login } from "./helpers";
import { openWorkbenchTab } from "./workbench-helpers";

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
			],
		},
	},
} as const;

/** 手机上停靠栏是底部抽屉，先等播放页挂载并从书页顶上的按钮打开；桌面上它一直在。 */
async function openDock(page: Page): Promise<void> {
	await page.locator('[data-view="play"]').waitFor();
	const isMobile = (page.viewportSize()?.width ?? 1440) <= 900;
	const opener = page.locator(".dockbtn");
	if (isMobile) {
		await expect(opener).toBeVisible();
		await opener.click();
		await expect(page.locator(".dockwrap")).toHaveClass(/open/);
		return;
	}
	if (await opener.isVisible()) {
		await opener.click();
		await expect(page.locator(".dockwrap")).toHaveClass(/open/);
	}
}

async function createDockStory(page: Page, title: string): Promise<string> {
	const id = `e2e-dock-${randomUUID()}`;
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
	readonly entries: readonly { readonly id: string; readonly name: string }[];
}

/** 第一楼：场次、状态、两条剧情线与一条伏笔、一次导演安排、一份上下文记录。 */
function seedDockStory(storyId: string, loreId: string): string {
	const nodeId = `${storyId}-head`;
	const createdAt = new Date().toISOString();
	const statusPath = JSON.stringify(["character", "老周", "status"]);
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
		).run(
			nodeId,
			storyId,
			"门厅里只剩一盏灯。林雪把那封信推回桌面，说先别看。",
			createdAt,
		);
		db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
			nodeId,
			storyId,
		);
		db.prepare(
			`INSERT INTO scene_logs (node_id, story_id, beat, present, scene_ends, bits, conditions, states, quote_submitted, quote_verified, repairs, created_at, scene_card)
			 VALUES (?, ?, '试探', ?, 0, '[]', '[]', '[]', 0, 0, '[]', ?, ?)`,
		).run(
			nodeId,
			storyId,
			JSON.stringify(["林雪"]),
			createdAt,
			JSON.stringify({
				present: [{ who: "林雪", want: "确认门外是谁" }],
				change: "雨声停了",
			}),
		);
		db.prepare(
			`INSERT OR IGNORE INTO background_jobs (story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at)
			 VALUES (?, ?, 'scene_log', 'done', 1, NULL, ?, ?, ?)`,
		).run(storyId, nodeId, createdAt, createdAt, createdAt);
		db.prepare(
			`INSERT INTO state_diffs (story_id, node_id, ordinal, path, op, value, reason, source, created_at)
			 VALUES (?, ?, 0, ?, 'set', ?, '听到门后的脚步', 'settler', ?)`,
		).run(storyId, nodeId, statusPath, JSON.stringify("警觉"), createdAt);
		db.prepare(
			`INSERT INTO entities (id, story_id, kind, name, normalized_name, description, source, created_at)
			 VALUES (?, ?, 'character', ?, ?, ?, 'card', ?)`,
		).run(
			`${storyId}-laozhou`,
			storyId,
			"老周",
			"老周",
			"守夜的老邻居。",
			createdAt,
		);
		db.prepare(
			"INSERT INTO director_lines (node_id, story_id, diffs, created_at) VALUES (?, ?, ?, ?)",
		).run(
			nodeId,
			storyId,
			JSON.stringify([
				{
					action: "set",
					line: {
						id: "l1",
						kind: "main",
						who: "林雪",
						want: "找到那封信的寄件人",
						obstacle: "门外的脚步一直在等",
						countdown: 4,
						preparations: ["去码头问一次"],
					},
				},
				{
					action: "set",
					line: {
						id: "l2",
						kind: "opposition",
						who: "贺九",
						want: "把灯塔里的灯搬空",
						obstacle: "林雪整夜守着门厅",
						countdown: null,
						preparations: [],
					},
				},
				{
					action: "set",
					line: {
						id: "l3",
						kind: "promise",
						who: "阿蘅",
						want: "值更簿缺的那一页",
						obstacle: "被整整齐齐裁掉了",
						countdown: null,
						preparations: [],
					},
				},
			]),
			createdAt,
		);
		db.prepare(
			`INSERT INTO director_decisions (node_id, story_id, directive, mechanisms, signals, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		).run(
			nodeId,
			storyId,
			"把信推到桌下，等门外的人先开口",
			JSON.stringify([
				{
					name: "advance",
					triggered: true,
					reason: "这一场要确认门外的脚步",
				},
			]),
			JSON.stringify({ action: "catch", lineId: "l1" }),
			createdAt,
		);
		db.prepare(
			"INSERT INTO traces (node_id, story_id, trace, created_at) VALUES (?, ?, ?, ?)",
		).run(
			nodeId,
			storyId,
			JSON.stringify({
				storyId,
				nodeId,
				parentNodeId: null,
				templateId: "test",
				turnMode: "fast",
				profile: "native",
				createdAt,
				context: {
					budgetTokens: 4096,
					totalTokens: 260,
					entries: [
						{
							segmentId: "s-history",
							kind: "slot",
							slot: "history",
							source: "history",
							priority: 0,
							tokens: 120,
							status: "included",
							items: [
								{
									label: "第 1 楼原文",
									tokens: 120,
									source: { kind: "floor", nodeId, floorNo: 1 },
								},
							],
						},
						{
							segmentId: "s-state",
							kind: "slot",
							slot: "state",
							source: "state",
							priority: 0,
							tokens: 20,
							status: "included",
							items: [
								{
									label: "老周 · 状态",
									tokens: 20,
									source: {
										kind: "state",
										target: statusPath,
										label: "状态",
									},
								},
							],
						},
						{
							segmentId: "s-profile",
							kind: "slot",
							slot: "profile",
							source: "profile",
							priority: 0,
							tokens: 30,
							status: "included",
							items: [
								{
									label: "老周",
									tokens: 30,
									source: {
										kind: "wiki",
										id: `${storyId}-laozhou`,
										name: "老周",
									},
								},
							],
						},
						{
							segmentId: "s-lore",
							kind: "slot",
							slot: "lore",
							source: "lore",
							priority: 0,
							tokens: 90,
							status: "included",
							items: [
								{
									label: "门厅",
									tokens: 90,
									source: { kind: "lore", id: loreId, name: "门厅" },
								},
							],
						},
					],
				},
				llm: {
					model: "fake-model",
					channel: "fake-channel",
					stopReason: "stop",
					finishReason: "stop",
					truncations: [],
					usage: {
						promptTokens: 260,
						completionTokens: 40,
						totalTokens: 300,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					attempts: 1,
					rounds: 1,
					cached: false,
				},
				tools: {
					transport: "native",
					rounds: 0,
					maxRounds: 3,
					capped: false,
					calls: [],
					rejected: [],
				},
				structured: {
					mode: "text-tags",
					acceptedStateUpdates: 0,
					acceptedNotes: 0,
					issues: [],
				},
				timing: { firstTokenMs: 100, durationMs: 500 },
				deep: null,
				run: null,
			}),
			createdAt,
		);
	} finally {
		db.close();
	}
	return nodeId;
}

async function loreEntryId(page: Page, storyId: string): Promise<string> {
	const response = await page.request.get(`/api/stories/${storyId}/lore-copy`);
	expect(response.ok()).toBeTruthy();
	const view = (await response.json()) as LoreCopyView;
	const entry = view.entries[0];
	if (entry === undefined) throw new Error("导入的卡没有设定条目");
	return entry.id;
}

test.describe("故事页工作台：导演、记忆与设定", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	// v4 的 #dock 有两签「剧情走向 / 上下文」，上下文档里有按来源分组的
	// 「设定 N% / 百科 N% / 此刻局面 N% / 原文 N%」按钮，每条带「去修改 ›」链接。
	// NextShell 没有上下文面板，也没有 .dirrow 就地改 h3。
	// 现行等价物：工作台「导演」签（剧情线与伏笔 + 锁定/移除/收束）、
	// 「记忆与状态」签（台账 + 认知矩阵）、「设定与写作」签（设定副本编辑与常驻切换）。
	// 上下文逐条跳转在现行壳没有等价物，记入缺口。
	test("导演签读出两栏并能锁定与收束，记忆签与设定签各自可写", async ({
		page,
	}, testInfo) => {
		const storyId = await createDockStory(
			page,
			`停靠栏 ${testInfo.project.name} ${Date.now()}`,
		);
		const loreId = await loreEntryId(page, storyId);
		seedDockStory(storyId, loreId);
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// 导演签：两栏内容都在，剧情线与伏笔来自种子。
		await openWorkbenchTab(page, "director");
		const director = page.getByTestId(
			`${NEXT_TESTIDS.workbenchPanelPrefix}director`,
		);
		await expect(director).toBeVisible();
		await expect(director).toContainText("剧情走向（");
		await expect(director).toContainText("开放伏笔与因果线（");

		const view = (await (
			await page.request.get(`/api/stories/${storyId}/direction`)
		).json()) as {
			wants: readonly { id: string; text: string; locked: boolean }[];
			opens: readonly { id: string; text: string; locked: boolean }[];
		};
		expect(view.opens.map((o) => o.id)).toContain("line:l2");
		expect(view.opens.map((o) => o.id)).toContain("line:l3");

		// 「想发生的」栏里的主线剧情线带锁定按钮：种子里 l1 是 main 且未锁。
		const mainWant = view.wants.find((w) => w.id === "line:l1");
		expect(mainWant?.locked).toBe(false);
		const lockBtn = page.getByTestId(
			`${NEXT_TESTIDS.wbDirectorLockWantPrefix}line:l1`,
		);
		await expect(lockBtn).toBeVisible();
		await expect(lockBtn).toHaveText("锁定");
		await lockBtn.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/direction`,
					);
					const body = (await res.json()) as {
						wants: readonly { id: string; locked: boolean }[];
					};
					return body.wants.find((w) => w.id === "line:l1")?.locked;
				},
				{ timeout: 20_000 },
			)
			.toBe(true);
		await expect(lockBtn).toHaveText("解锁");

		// 收束另一条伏笔：从 opens 里消失。
		await page
			.getByTestId(`${NEXT_TESTIDS.wbDirectorCloseOpenPrefix}line:l2`)
			.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/direction`,
					);
					const body = (await res.json()) as {
						opens: readonly { id: string }[];
					};
					return body.opens.some((o) => o.id === "line:l2") ? 1 : 0;
				},
				{ timeout: 20_000 },
			)
			.toBe(0);

		// 记忆签：台账读出种子里的角色状态，认知矩阵列出秘密。
		await openWorkbenchTab(page, "memory");
		const ledger = page.getByTestId(NEXT_TESTIDS.ledgerPanel);
		await expect(ledger).toBeVisible();
		await expect(ledger).toContainText("状态与事实（");
		await expect(ledger).toContainText("老周");
		const matrix = page.getByTestId(NEXT_TESTIDS.epistemicMatrix);
		await expect(matrix).toBeVisible();
		await expect(matrix).toContainText("秘密知情边界矩阵（");

		// 设定签：种子里的设定副本读得到，能改正文并保存。
		await openWorkbenchTab(page, "lore");
		const lore = page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`);
		await expect(lore).toBeVisible();
		await expect(lore).toContainText("本故事写法");
		const editBtn = page.getByTestId(
			`${NEXT_TESTIDS.wbLoreEditBtnPrefix}${loreId}`,
		);
		await expect(editBtn).toBeVisible();
		await editBtn.click();
		const input = page.getByTestId(
			`${NEXT_TESTIDS.wbLoreEditInputPrefix}${loreId}`,
		);
		await expect(input).toBeVisible();
		await input.fill("门厅的灯总是亮着，直到有人敲门。改过的一句。");
		await page
			.getByTestId(`${NEXT_TESTIDS.wbLoreEditSavePrefix}${loreId}`)
			.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/lore-copy`,
					);
					const body = (await res.json()) as {
						entries: readonly { id: string; content: string }[];
					};
					return body.entries
						.find((e) => e.id === loreId)
						?.content.includes("改过的一句");
				},
				{ timeout: 20_000 },
			)
			.toBe(true);

		// 设定常驻开关能切换：种子条目是常驻，点一次变按需触发。
		const constToggle = page.getByTestId(
			`${NEXT_TESTIDS.wbLoreToggleConstPrefix}${loreId}`,
		);
		await expect(constToggle).toBeVisible();
		await expect(constToggle).toHaveText("设为常驻");
		const beforeConst = (await (
			await page.request.get(`/api/stories/${storyId}/lore-copy`)
		).json()) as { entries: readonly { id: string; constant: boolean }[] };
		expect(beforeConst.entries.find((e) => e.id === loreId)?.constant).toBe(
			false,
		);
		await constToggle.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/lore-copy`,
					);
					const body = (await res.json()) as {
						entries: readonly { id: string; constant: boolean }[];
					};
					return body.entries.find((e) => e.id === loreId)?.constant;
				},
				{ timeout: 20_000 },
			)
			.toBe(true);

		await expectNoHorizontalOverflow(page);
	});
});
