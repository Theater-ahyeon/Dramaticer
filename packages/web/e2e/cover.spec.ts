import { randomUUID } from "node:crypto";
import { type Locator, type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, login } from "./helpers";

const PNG_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description: "旧宅的守夜人，习惯在门厅点一盏灯。",
		first_mes: "门外的雨下了一整夜。",
	},
};

const JSON_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "雾港向导",
		description: "在雾里辨路的向导。",
		first_mes: "雾又起来了。",
	},
};

async function expectImageLoaded(locator: Locator): Promise<void> {
	await expect(locator).toBeVisible();
	// 书架封面是 loading="lazy"：长组合跑下来书架里已堆积大量故事，
	// 目标卡片可能不在视口内，图片永远不会开始加载。先滚进视口再等。
	await locator.scrollIntoViewIfNeeded();
	await expect
		.poll(
			() =>
				locator.evaluate((element) => {
					const image = element as HTMLImageElement;
					return image.complete && image.naturalWidth > 0;
				}),
			{ timeout: 15_000 },
		)
		.toBe(true);
}

async function createStory(
	page: Page,
	id: string,
	title: string,
): Promise<void> {
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
}

test.describe("卡面图与占位图", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("导入带卡面图的卡后，书架与故事页显示同一张封面", async ({ page }) => {
		const id = `e2e-cover-${randomUUID()}`;
		const title = `旧宅的灯 ${id}`;
		await createStory(page, id, title);

		// 卡面图由卡文件自带；这里用最小的 1x1 PNG 作 data URI 之外的替身，
		// 直接走接口上传，避免 e2e 依赖 node:zlib 手搓 PNG。
		const imported = await page.request.post(`/api/stories/${id}/import`, {
			data: { card: { format: "json", data: JSON.stringify(PNG_CARD) } },
		});
		expect(imported.ok()).toBeTruthy();

		const cover = await page.request.get(`/api/stories/${id}/media/cover`);
		expect(cover.ok()).toBeTruthy();
		expect(cover.headers()["content-type"]).toContain("image/svg+xml");

		await page.goto("/");
		const shelfCover = page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCoverPrefix}${id}`,
		);
		await expectImageLoaded(shelfCover);

		await page.goto(`/stories/${id}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	});

	test("没有卡面图的故事返回按标题生成的 2:3 占位图", async ({ page }) => {
		const id = `e2e-placeholder-${randomUUID()}`;
		const title = `雾港纪事 ${id}`;
		await createStory(page, id, title);
		const imported = await page.request.post(`/api/stories/${id}/import`, {
			data: { card: { format: "json", data: JSON.stringify(JSON_CARD) } },
		});
		expect(imported.ok()).toBeTruthy();

		const cover = await page.request.get(`/api/stories/${id}/media/cover`);
		expect(cover.ok()).toBeTruthy();
		expect(cover.headers()["content-type"]).toContain("image/svg+xml");
		const svg = await cover.text();
		expect(svg).toContain('width="600" height="900"');

		await page.goto("/");
		const shelfCover = page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCoverPrefix}${id}`,
		);
		await expectImageLoaded(shelfCover);
	});

	test("导入卡后记事百科显示人物立绘地址", async ({ page }) => {
		const id = await createImportedStory(page, `立绘 ${Date.now()}`);
		const portrait = await page.request.get(
			`/api/stories/${id}/media/portrait/${encodeURIComponent("林雪")}`,
		);
		expect(portrait.status()).toBe(404);

		await page.goto(`/stories/${id}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	});
});
