import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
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
		readonly constant: boolean;
	}[];
}

async function loreCopy(page: Page, storyId: string): Promise<LoreCopyView> {
	const response = await page.request.get(`/api/stories/${storyId}/lore-copy`);
	expect(response.ok()).toBeTruthy();
	return (await response.json()) as LoreCopyView;
}

async function sandboxStorageKeys(
	page: Page,
	storyId: string,
): Promise<readonly string[]> {
	const res = await page.request.get(`/api/stories/${storyId}/sandbox/host`);
	expect(res.ok()).toBeTruthy();
	const view = (await res.json()) as {
		storageSnapshot?: {
			local?: Readonly<Record<string, string>>;
			session?: Readonly<Record<string, string>>;
		};
	};
	return [
		...Object.keys(view.storageSnapshot?.local ?? {}),
		...Object.keys(view.storageSnapshot?.session ?? {}),
	];
}

async function openLoreTab(page: Page, storyId: string): Promise<void> {
	await page.goto(`/stories/${storyId}/play`);
	await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
	await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}lore`).click();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`),
	).toBeVisible();
}

test.describe("设定签：本故事设定副本", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("从当前故事附加两份同编号设定，重复导入和刷新后各保留一条", async ({
		page,
	}) => {
		const storyId = await createLoreStory(page, "附加设定");
		await openLoreTab(page, storyId);
		const input = page.getByTestId(NEXT_TESTIDS.wbLoreImportInput);
		await expect(input).toBeAttached();
		const files = ["钟楼", "渡口"].map((name) => ({
			name: `${name}.json`,
			mimeType: "application/json",
			buffer: Buffer.from(
				JSON.stringify({
					entries: {
						"1": {
							uid: 1,
							key: [name],
							comment: name,
							content: `${name}的石板上有一把钥匙。`,
						},
					},
				}),
			),
		}));
		for (const inserted of [2, 0]) {
			const saved = page.waitForResponse(
				(r) =>
					r.url().endsWith(`/api/stories/${storyId}/import`) &&
					r.request().method() === "POST",
			);
			await input.setInputFiles(files);
			const res = await saved;
			expect(res.ok()).toBe(true);
			expect((await res.json()).imported.lore.inserted).toBe(inserted);
			await expect(page.getByText("本故事设定（4）")).toBeVisible();
		}
		await page.reload();
		await expect(page.getByText("本故事设定（4）")).toBeVisible();
		const copy = await loreCopy(page, storyId);
		expect(copy.entries.map((e) => e.name)).toEqual(
			expect.arrayContaining(["钟楼", "渡口"]),
		);
		await expectNoHorizontalOverflow(page);
	});

	test("改设定只影响这个故事，常驻切换可保存并在刷新后保持", async ({
		page,
	}) => {
		const stamp = Date.now();
		const storyId = await createLoreStory(page, `设定页 ${stamp}`);
		const otherId = await createLoreStory(page, `设定页对照 ${stamp}`);
		await openLoreTab(page, storyId);

		const panel = page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`);
		await expect(panel).toContainText("本故事设定");

		const copy = await loreCopy(page, storyId);
		const doorEntry = copy.entries.find((entry) => entry.name.includes("门厅"));
		expect(doorEntry).toBeDefined();
		if (doorEntry === undefined) throw new Error("找不到门厅设定");

		// 就地修改一条，只写进这个故事的副本。
		await page
			.getByTestId(`${NEXT_TESTIDS.wbLoreEditBtnPrefix}${doorEntry.id}`)
			.click();
		await page
			.getByTestId(`${NEXT_TESTIDS.wbLoreEditInputPrefix}${doorEntry.id}`)
			.fill(EDITED_CONTENT);
		await page
			.getByTestId(`${NEXT_TESTIDS.wbLoreEditSavePrefix}${doorEntry.id}`)
			.click();
		await expect
			.poll(async () => (await loreCopy(page, storyId)).entries[0]?.content, {
				timeout: 15_000,
			})
			.toBe(EDITED_CONTENT);

		await page.reload();
		await openLoreTab(page, storyId);
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`),
		).toContainText("本故事设定");

		const other = await loreCopy(page, otherId);
		const untouched = other.entries.find((entry) =>
			entry.name.includes("门厅"),
		);
		expect(untouched?.content).toBe(DOOR_CONTENT);

		// 常驻切换只影响这一条，刷新后保持。
		const beforeToggle = await loreCopy(page, storyId);
		const wasConstant = beforeToggle.entries[0]?.constant ?? false;
		await page
			.getByTestId(`${NEXT_TESTIDS.wbLoreToggleConstPrefix}${doorEntry.id}`)
			.click();
		await expect
			.poll(async () => (await loreCopy(page, storyId)).entries[0]?.constant, {
				timeout: 15_000,
			})
			.toBe(!wasConstant);

		await page.reload();
		const afterReload = await loreCopy(page, storyId);
		expect(afterReload.entries[0]?.constant).toBe(!wasConstant);
		await expectNoHorizontalOverflow(page);
	});

	test("世界书导入后的设定条目在世界书审计里可查", async ({ page }) => {
		const stamp = Date.now();
		const storyId = await createLoreStory(page, `设定审计 ${stamp}`);

		const audit = await page.request.get(
			`/api/stories/${storyId}/import-audit`,
		);
		expect(audit.ok()).toBeTruthy();
		const body = (await audit.json()) as {
			entries?: readonly { source?: string; kind?: string }[];
		};
		expect((body.entries ?? []).length).toBeGreaterThan(0);

		await openLoreTab(page, storyId);
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.workbenchPanelPrefix}lore`),
		).toContainText("本故事设定");
		await expectNoHorizontalOverflow(page);
	});

	test("0-LLM 世界书测试触发与卡片沙箱存储接口可用", async ({ page }) => {
		const stamp = Date.now();
		const storyId = await createLoreStory(page, `试测与存储 ${stamp}`);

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

		// 0-LLM 世界书触发测试：命中关键词与常驻条目。
		const simulated = await page.request.post(
			`/api/stories/${storyId}/lore/simulate`,
			{ data: { text: "我推开门厅的木门。" } },
		);
		expect(simulated.ok()).toBeTruthy();
		const sim = (await simulated.json()) as {
			hits?: readonly { name?: string; matchedKeys?: readonly string[] }[];
		};
		expect((sim.hits ?? []).length).toBe(2);

		// 卡片沙箱存储：快照里读到刚写入的三个键，删除其中一个后剩两个。
		const stored = await sandboxStorageKeys(page, storyId);
		expect(stored).toEqual(expect.arrayContaining(["hud_theme", "last_tab"]));
		expect(stored.length).toBe(3);

		const removed = await page.request.post(
			`/api/stories/${storyId}/sandbox/storage`,
			{ data: { op: "remove", scope: "local", key: "hud_theme" } },
		);
		expect(removed.ok()).toBeTruthy();
		const remaining = await sandboxStorageKeys(page, storyId);
		expect(remaining.length).toBe(2);
		expect(remaining).not.toContain("hud_theme");

		await openLoreTab(page, storyId);
		await expectNoHorizontalOverflow(page);
	});
});
