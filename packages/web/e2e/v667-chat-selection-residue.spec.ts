import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const HEADER = {
	user_name: "合成用户",
	character_name: "残留下标角色",
	chat_metadata: {},
};

const BASE_MESSAGE = {
	name: "合成用户",
	is_user: true,
	is_system: false,
	mes: "基础用户消息_MARK",
	send_date: "2026-01-01T00:00:00.000Z",
	variables: [{ stat_data: { base: "B0" } }],
};

const SWIPE_TEXTS = [
	"残留候选甲_MARK",
	"残留候选乙_MARK",
	"残留候选丙_MARK",
] as const;

const VARIABLES = [
	{ stat_data: { base: "B0", lane: "A" } },
	{ stat_data: { base: "B0", lane: "B" } },
	{ stat_data: { base: "B0", lane: "C" } },
];

function residueMessage(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		name: "残留下标角色",
		is_user: false,
		is_system: false,
		mes: SWIPE_TEXTS[1],
		swipe_id: 3,
		swipes: [...SWIPE_TEXTS],
		variables: VARIABLES,
		send_date: "2026-01-01T00:00:01.000Z",
		...overrides,
	};
}

function jsonl(records: readonly Record<string, unknown>[]): string {
	return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

async function listStoryCount(page: Page): Promise<number> {
	const res = await page.request.get("/api/stories?archived=all");
	expect(res.ok()).toBe(true);
	const stories = (await res.json()) as readonly unknown[];
	return stories.length;
}

test.beforeEach(async ({ page }) => {
	await login(page);
	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
});

test("书架导入越界候选下标按正文恢复 B 并提示，故事内容与变量一致", async ({
	page,
}, testInfo) => {
	const importResponse = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/stories/from-chat") &&
			response.request().method() === "POST",
	);
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: `selection-residue-recover-${testInfo.project.name}.jsonl`,
		mimeType: "application/x-ndjson",
		buffer: Buffer.from(
			jsonl([HEADER, BASE_MESSAGE, residueMessage()]),
			"utf8",
		),
	});
	const response = await importResponse;
	expect(response.status()).toBe(201);
	const body = (await response.json()) as {
		readonly story: { readonly id: string; readonly title: string };
		readonly warnings?: readonly {
			readonly code?: string;
			readonly title?: string;
		}[];
	};
	expect(
		body.warnings?.some(
			(warning) => warning.code === "st-chat-selection-restored",
		),
	).toBe(true);

	await page.waitForURL(/\/stories\/[^/]+\/play/);
	const storyId = decodeURIComponent(
		/\/stories\/([^/]+)\/play/.exec(page.url())?.[1] ?? "",
	);
	expect(storyId.length).toBeGreaterThan(0);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const notice = page
		.getByRole("status")
		.filter({ hasText: "已按正文恢复候选位置" })
		.first();
	await expect(notice).toBeVisible();
	const noticeText = (await notice.innerText()).trim();
	const floorList = page.getByTestId(NEXT_TESTIDS.floorList);
	await expect(floorList).toContainText(SWIPE_TEXTS[1]);

	const pathRes = await page.request.get(
		`/api/stories/${storyId}/path?limit=20`,
	);
	expect(pathRes.ok()).toBe(true);
	const path = (await pathRes.json()) as {
		readonly nodes: readonly {
			readonly id: string;
			readonly raw: string;
			readonly role: string;
		}[];
	};
	expect(path.nodes).toHaveLength(2);
	const head = path.nodes[1];
	expect(head?.raw).toBe(SWIPE_TEXTS[1]);
	if (head === undefined) throw new Error("恢复故事缺少助手楼层");
	const ledgerRes = await page.request.get(`/api/nodes/${head.id}/ledger`);
	expect(ledgerRes.ok()).toBe(true);
	const ledger = (await ledgerRes.json()) as {
		readonly state?: {
			readonly mvu?: { readonly stat_data?: unknown };
		};
	};
	expect(ledger.state?.mvu?.stat_data).toEqual({ base: "B0", lane: "B" });
	console.log(
		"OBSERVED_SELECTION",
		JSON.stringify({
			project: testInfo.project.name,
			notice: noticeText,
			floorText: head.raw,
			ledgerState: ledger.state?.mvu?.stat_data,
		}),
	);
	await expectNoHorizontalOverflow(page);
});

test("书架导入无法唯一确定、带多余状态或损坏文件时拒绝且不建故事", async ({
	page,
}, testInfo) => {
	const scenarios = [
		{
			name: "多处同文",
			content: jsonl([
				HEADER,
				BASE_MESSAGE,
				residueMessage({
					mes: SWIPE_TEXTS[0],
					swipes: [SWIPE_TEXTS[0], SWIPE_TEXTS[1], SWIPE_TEXTS[0]],
				}),
			]),
		},
		{
			name: "末尾多余变量状态",
			content: jsonl([
				HEADER,
				BASE_MESSAGE,
				residueMessage({
					variables: [
						...VARIABLES,
						{ stat_data: { base: "B0", lane: "TAIL" } },
					],
				}),
			]),
		},
		{
			name: "损坏文件",
			content: `${jsonl([HEADER, BASE_MESSAGE, residueMessage()])}{bad-json\n`,
		},
	] as const;

	for (const scenario of scenarios) {
		const beforeCount = await listStoryCount(page);
		const importResponse = page.waitForResponse(
			(response) =>
				response.url().endsWith("/api/stories/from-chat") &&
				response.request().method() === "POST",
		);
		await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
			name: `selection-residue-reject-${testInfo.project.name}-${scenario.name}.jsonl`,
			mimeType: "application/x-ndjson",
			buffer: Buffer.from(scenario.content, "utf8"),
		});
		const response = await importResponse;
		expect(response.status(), scenario.name).toBe(400);
		const errorBody = (await response.json()) as {
			readonly error?: { readonly message?: string };
		};
		const errorMessage = errorBody.error?.message ?? "";
		expect(errorMessage.length, scenario.name).toBeGreaterThan(0);
		const alert = page.getByRole("alert").first();
		await expect(alert, scenario.name).toBeVisible();
		const alertText = (await alert.innerText()).trim();
		expect(alertText).toContain(errorMessage);
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
		expect(await listStoryCount(page), scenario.name).toBe(beforeCount);
		console.log(
			"OBSERVED_REJECTION",
			JSON.stringify({
				project: testInfo.project.name,
				scenario: scenario.name,
				status: response.status(),
				alert: alertText.slice(0, 120),
				storyCount: beforeCount,
			}),
		);
	}
	await expectNoHorizontalOverflow(page);
});
