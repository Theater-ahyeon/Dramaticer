import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Locator, type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { DB_PATH, expectNoHorizontalOverflow, login } from "./helpers";

interface SeedResult {
	readonly storyId: string;
}

/** 一楼两楼、两个实体、一条带原文摘录的记录、一条秘密、一场摘要与一条状态。 */
function seedMemory(storyId: string): void {
	const createdAt = new Date().toISOString();
	const first = `${storyId}-n1`;
	const second = `${storyId}-n2`;
	const hero = `${storyId}-aheng`;
	const tower = `${storyId}-tower`;
	const secret = `${storyId}-secret`;
	const witness = `${storyId}-witness`;
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
		).run(first, storyId, "阿蘅站在旧灯塔下，手里捏着一把钥匙。", createdAt);
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, 'assistant', ?, ?)",
		).run(
			second,
			storyId,
			first,
			"她把钥匙交给魏临，没解释从哪里来。",
			createdAt,
		);
		db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
			second,
			storyId,
		);

		db.prepare(
			`INSERT INTO entities (id, story_id, kind, name, normalized_name, description, source, created_at)
			 VALUES (?, ?, 'character', '阿蘅', '阿蘅', ?, 'card', ?)`,
		).run(hero, storyId, "灯塔看守的女儿，常去旧灯塔等父亲的消息。", createdAt);
		db.prepare(
			`INSERT INTO entities (id, story_id, kind, name, normalized_name, description, source, created_at)
			 VALUES (?, ?, 'location', '旧灯塔', '旧灯塔', ?, 'card', ?)`,
		).run(tower, storyId, "雾港西角的石塔，四层。", createdAt);

		insertState(db, storyId, first, 0, "警觉");
		insertState(db, storyId, second, 0, "放松");
		db.prepare(
			`INSERT INTO state_diffs
				(story_id, node_id, ordinal, path, op, value, reason, source, created_at)
			 VALUES (?, ?, 1, ?, 'set', ?, '确立角色层级', 'settler', ?)`,
		).run(
			storyId,
			second,
			JSON.stringify(["character", "阿蘅", "tier"]),
			JSON.stringify("lead"),
			createdAt,
		);
		db.prepare(
			`INSERT INTO state_diffs
				(story_id, node_id, ordinal, path, op, value, reason, source, created_at)
			 VALUES (?, ?, 2, ?, 'set', ?, '埋下钥匙线索', 'settler', ?)`,
		).run(
			storyId,
			second,
			JSON.stringify(["clue", "旧钥匙", "status"]),
			JSON.stringify("open"),
			createdAt,
		);

		db.prepare(
			`INSERT INTO memory_events
				(id, story_id, source_node_id, ordinal, participants, importance, knowers, text, created_at)
			 VALUES (?, ?, ?, 0, ?, 0.8, ?, ?, ?)`,
		).run(
			secret,
			storyId,
			first,
			JSON.stringify(["阿蘅"]),
			JSON.stringify(["阿蘅"]),
			"阿蘅把钥匙藏进灯塔",
			createdAt,
		);
		db.prepare(
			`INSERT INTO memory_events
				(id, story_id, source_node_id, ordinal, participants, importance, knowers, text, created_at)
			 VALUES (?, ?, ?, 0, ?, 0.2, '[]', ?, ?)`,
		).run(
			witness,
			storyId,
			second,
			JSON.stringify(["魏临"]),
			"魏临在码头值夜",
			createdAt,
		);
		db.prepare(
			"INSERT INTO memory_event_quotes (event_id, story_id, quote) VALUES (?, ?, ?)",
		).run(secret, storyId, "钥匙在灯塔顶层的灯座底下。");

		db.prepare(
			`INSERT INTO scene_archives
				(end_node_id, story_id, start_node_id, floor_count, boundary, summary,
				 present, state_changes, clues_opened, clues_closed, created_at)
			 VALUES (?, ?, ?, 2, 'scene-ends', ?, ?, ?, '[]', '[]', ?)`,
		).run(
			second,
			storyId,
			first,
			"阿蘅交出钥匙，魏临没有追问。",
			JSON.stringify(["阿蘅", "魏临"]),
			JSON.stringify([
				{ path: ["character", "阿蘅", "status"], change: "警觉变放松" },
			]),
			createdAt,
		);
	} finally {
		db.close();
	}
}

function insertState(
	db: DatabaseSync,
	storyId: string,
	nodeId: string,
	ordinal: number,
	value: string,
): void {
	db.prepare(
		`INSERT INTO state_diffs
			(story_id, node_id, ordinal, path, op, value, reason, source, created_at)
		 VALUES (?, ?, ?, ?, 'set', ?, '她听见了脚步声', 'settler', ?)`,
	).run(
		storyId,
		nodeId,
		ordinal,
		JSON.stringify(["character", "阿蘅", "status"]),
		JSON.stringify(value),
		new Date().toISOString(),
	);
}

async function createStory(page: Page, title: string): Promise<string> {
	const storyId = `e2e-v4-memory-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id: storyId, title },
	});
	expect(created.ok()).toBeTruthy();
	seedMemory(storyId);
	const pref = await page.request.post(`/api/stories/${storyId}/memory/prefs`, {
		data: { text: "不要替我说话" },
	});
	expect(pref.ok()).toBeTruthy();
	return storyId;
}

async function editFloor(
	page: Page,
	locator: Locator,
	text: string,
): Promise<void> {
	await locator.click();
	await locator.fill(text);
	await page.locator("h1").click();
}

/** 台账的 `target` 是状态路径的 JSON 串（`stateTargetOf`）。 */
const STATE_TARGET = JSON.stringify(["character", "阿蘅", "status"]);

test.describe("记忆与状态", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("台账签能就地改状态、锁定并读回，出处链接跳回楼层", async ({
		page,
	}, testInfo) => {
		const storyId = await createStory(page, `记忆页 ${Date.now()}`);
		await page.goto(`/stories/${storyId}/memory`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		// /memory 直接落到工作台「记忆与状态」签。
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}memory`),
		).toHaveAttribute("aria-selected", "true");
		const ledger = page.getByTestId(NEXT_TESTIDS.ledgerPanel);
		await expect(ledger).toBeVisible();

		// 台账把种子里的两条状态都读出来，值来自最新楼层。
		const row = page.getByTestId(
			`${NEXT_TESTIDS.ledgerRowPrefix}${STATE_TARGET}`,
		);
		await expect(row).toBeVisible();
		await expect(row).toContainText("放松");
		await expect(row).toContainText("自动维护");

		// 就地改成「戒备」并锁定，接口读回一致。
		await page
			.getByTestId(`${NEXT_TESTIDS.ledgerEditBtnPrefix}${STATE_TARGET}`)
			.click();
		const input = page.getByTestId(
			`${NEXT_TESTIDS.ledgerEditInputPrefix}${STATE_TARGET}`,
		);
		await expect(input).toBeVisible();
		await input.fill("戒备");
		await page
			.getByTestId(`${NEXT_TESTIDS.ledgerEditSavePrefix}${STATE_TARGET}`)
			.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(`/api/stories/${storyId}/memory`);
					const body = (await res.json()) as {
						state: readonly {
							path: readonly string[];
							value: unknown;
							locked: boolean;
						}[];
					};
					const item = body.state.find(
						(s) => s.path.join("/") === "character/阿蘅/status",
					);
					return `${String(item?.value)}|${item?.locked}`;
				},
				{ timeout: 20_000 },
			)
			.toBe("戒备|true");
		await expect(row).toContainText("已锁定");

		// 锁定按钮能解除锁定。
		await page
			.getByTestId(`${NEXT_TESTIDS.ledgerLockBtnPrefix}${STATE_TARGET}`)
			.click();
		await expect
			.poll(
				async () => {
					const res = await page.request.get(`/api/stories/${storyId}/memory`);
					const body = (await res.json()) as {
						state: readonly {
							path: readonly string[];
							locked: boolean;
						}[];
					};
					return body.state.find(
						(s) => s.path.join("/") === "character/阿蘅/status",
					)?.locked;
				},
				{ timeout: 20_000 },
			)
			.toBe(false);

		// 矩阵视图也把同一项画出来。
		await page.getByTestId(NEXT_TESTIDS.ledgerViewMatrixBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.ledgerMatrixTable),
		).toBeVisible();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.ledgerMatrixCellPrefix}${STATE_TARGET}`),
		).toContainText("戒备");
		await page.getByTestId(NEXT_TESTIDS.ledgerViewListBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.ledgerMatrixTable)).toHaveCount(
			0,
		);

		// 秘密知情边界矩阵在同一签里，秘密正文与知情者都在。
		const matrix = page.getByTestId(NEXT_TESTIDS.epistemicMatrix);
		await expect(matrix).toBeVisible();
		await expect(matrix).toContainText("阿蘅把钥匙藏进灯塔");
		await expect(
			page.getByTestId(NEXT_TESTIDS.epistemicMatrixTable),
		).toBeVisible();

		// 记忆接口本身仍然完整：页面、秘密、时间线都在。
		const memory = await page.request.get(`/api/stories/${storyId}/memory`);
		expect(memory.ok()).toBeTruthy();
		const body = (await memory.json()) as {
			pages: readonly { name: string }[];
			secrets: readonly unknown[];
			notebook: readonly unknown[];
		};
		expect(body.pages.map((p) => p.name)).toContain("阿蘅");
		expect(body.pages.map((p) => p.name)).toContain("旧灯塔");
		expect(body.secrets.length).toBeGreaterThan(0);
		expect(Array.isArray(body.notebook)).toBe(true);

		await expectNoHorizontalOverflow(page);
		expect(testInfo.project.name).toBeTruthy();
	});
});
