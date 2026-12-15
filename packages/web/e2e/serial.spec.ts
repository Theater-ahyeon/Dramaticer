import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const STORY_ID = "e2e-serial";

interface SerialBody {
	readonly nodeId: string;
	readonly recap: {
		readonly stale: boolean;
		readonly scenes: readonly { readonly summary: string }[];
	};
	readonly chapters: readonly { readonly ordinal: number }[];
	readonly cast: readonly {
		readonly who: string;
		readonly status: string | null;
		readonly notes: readonly { readonly text: string }[];
	}[];
	readonly timeline: readonly {
		readonly storyTime: string | null;
		readonly place: string | null;
	}[];
}

async function readSerial(
	page: Parameters<typeof login>[0],
): Promise<SerialBody> {
	const response = await page.request.get(`/api/stories/${STORY_ID}/serial`);
	expect(response.ok()).toBeTruthy();
	return (await response.json()) as SerialBody;
}

async function readCharacterStatus(
	page: Parameters<typeof login>[0],
	nodeId: string,
	who: string,
): Promise<string | null> {
	const response = await page.request.get(`/api/nodes/${nodeId}/ledger`);
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		state: { character?: Record<string, { status?: string }> };
	};
	return body.state.character?.[who]?.status ?? null;
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

const EXPORT_MENU_ITEMS: readonly (readonly [string, string, RegExp])[] = [
	["Markdown 正文", "shelfStoryExportBookPrefix", /\.md$/],
	["纯文本", "shelfStoryExportTxtPrefix", /\.txt$/],
	["Obsidian 百科", "shelfStoryExportWikiZipPrefix", /\.zip$/],
	["电子书", "shelfStoryExportEpubPrefix", /\.epub$/],
	["图文归档", "shelfStoryExportMdZipPrefix", /\.zip$/],
	["Dramaticer 故事包", "shelfStoryExportZipPrefix", /\.dramaticer\.zip$/],
	["聊天记录", "shelfStoryExportChatPrefix", /\.jsonl$/],
	["角色卡图", "shelfStoryExportPngPrefix", /\.png$/],
	["角色卡包", "shelfStoryExportCharxPrefix", /\.charx$/],
] as const;

test("书架卡的导出菜单提供 v4 的九种导出并各自触发下载", async ({ page }) => {
	await page.goto("/");
	const card = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryCardPrefix}${STORY_ID}`,
	);
	await expect(card).toBeVisible();
	const exportBtn = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${STORY_ID}`,
	);
	const menu = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryExportMenuPrefix}${STORY_ID}`,
	);

	for (const [label, testIdKey, suffix] of EXPORT_MENU_ITEMS) {
		await exportBtn.click();
		await expect(menu).toBeVisible();
		await expect(
			menu.getByRole("menuitem", { name: label, exact: true }),
		).toBeVisible();
		const itemTestId = NEXT_TESTIDS[testIdKey as keyof typeof NEXT_TESTIDS];
		const download = page.waitForEvent("download");
		await page.getByTestId(`${itemTestId}${STORY_ID}`).click();
		expect((await download).suggestedFilename()).toMatch(suffix);
		await expect(menu).toHaveCount(0);
	}
});

// 旧「连载」面板拆除后（ui-v2/05），四块派生数据只剩接口；成书导出走书架卡导出菜单。
test("连载的四块派生数据读同一份响应，成书导出不含私有路径", async ({
	page,
}) => {
	const serial = await readSerial(page);
	expect(serial.recap.stale).toBe(true);
	expect(serial.chapters[0]?.ordinal).toBe(1);
	expect(serial.recap.scenes.length).toBeGreaterThan(0);
	const lin = serial.cast.find((character) => character.who === "林雪");
	expect(lin).toBeDefined();
	expect(lin?.status ?? null).toBe(
		await readCharacterStatus(page, serial.nodeId, "林雪"),
	);
	const timeline = serial.timeline.find((entry) => entry.place === "天台");
	expect(timeline?.storyTime).toBe("第二天清晨");

	// 成书导出走书架卡导出菜单，下载内容与 `GET /serial/export` 一致。
	await page.goto("/");
	const exportBtn = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${STORY_ID}`,
	);
	await exportBtn.click();
	const download = page.waitForEvent("download");
	await page
		.getByTestId(`${NEXT_TESTIDS.shelfStoryExportMenuPrefix}${STORY_ID}`)
		.getByRole("menuitem", { name: "Markdown 正文" })
		.click();
	const file = await download;
	expect(file.suggestedFilename()).toBe("连载视图.md");
	const path = await file.path();
	expect(path).not.toBeNull();
	const markdown = await readFile(path as string, "utf8");
	expect(markdown).toContain("# 连载视图");
	expect(markdown).toContain("## 第 1 章");
	expect(markdown).toContain("门厅里只剩一盏灯。");
	expect(markdown).toContain("林雪在门厅试探你，阿宁在旁边翻信。");
	for (const secret of ["E:\\", "/api/", ".devloop", "apiKey", "e2e.db"]) {
		expect(markdown).not.toContain(secret);
	}

	// 故事页能正常打开，且页面本身不泄露私有路径。
	await page.goto(`/stories/${STORY_ID}/play`);
	await expect(page.locator("body")).not.toContainText("/api/");
	await expect(page.locator("body")).not.toContainText(".devloop");
	await expectNoHorizontalOverflow(page);
});
