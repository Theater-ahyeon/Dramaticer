import { DatabaseSync } from "node:sqlite";
import { crc32, deflateSync } from "node:zlib";
import { type Locator, type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { DB_PATH, expectNoHorizontalOverflow, login } from "./helpers";

const PNG_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description: "旧宅的守夜人。",
		first_mes: "门外的雨下了一整夜。",
		assets: [{ type: "icon", uri: "ccdefault:", name: "林雪.png", ext: "png" }],
	},
};

const JSON_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "雾行者",
		description: "在雾里辨路的向导。",
		first_mes: "雾又起来了。",
	},
};

function pngChunk(name: string, data: Uint8Array): Buffer {
	const type = Buffer.from(name, "ascii");
	const body = Buffer.from(data);
	const out = Buffer.alloc(12 + body.length);
	out.writeUInt32BE(body.length, 0);
	type.copy(out, 4);
	body.copy(out, 8);
	out.writeUInt32BE(crc32(Buffer.concat([type, body])) >>> 0, 8 + body.length);
	return out;
}

/** 1x1 PNG，带 chara 文本块；字节本身用作封面原图。 */
function buildPngCard(card: unknown): Buffer {
	const signature = Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(1, 0);
	ihdr.writeUInt32BE(1, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const text = Buffer.concat([
		Buffer.from("chara", "latin1"),
		Buffer.from([0]),
		Buffer.from(
			Buffer.from(JSON.stringify(card), "utf8").toString("base64"),
			"latin1",
		),
	]);
	return Buffer.concat([
		signature,
		pngChunk("IHDR", ihdr),
		pngChunk("IDAT", deflateSync(Buffer.from([0, 0, 0, 0, 255]))),
		pngChunk("tEXt", text),
		pngChunk("IEND", new Uint8Array(0)),
	]);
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

/** 两个项目共用一个数据库；取比现有楼层都晚的时间，书架排序才可预期。 */
function nextHeadTime(): string {
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		const row = db
			.prepare("SELECT MAX(created_at) AS latest FROM nodes")
			.get() as { latest: string | null } | undefined;
		const base =
			row?.latest === null || row?.latest === undefined
				? Date.now()
				: Math.max(Date.now(), Date.parse(row.latest));
		return new Date(base + 3_600_000).toISOString();
	} finally {
		db.close();
	}
}

/** 把 head 换成一楼已知的时间与正文，书架排序和「上回说到」都可预期。 */
function seedHead(storyId: string, raw: string, createdAt: string): string {
	const nodeId = `${storyId}-head`;
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
		).run(nodeId, storyId, raw, createdAt);
		db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
			nodeId,
			storyId,
		);
	} finally {
		db.close();
	}
	return nodeId;
}

async function expectImageLoaded(locator: Locator): Promise<void> {
	// 封面是 `loading="lazy"`：先滚进视口，懒加载才会真的发请求。
	await locator.scrollIntoViewIfNeeded();
	await expect(locator).toBeVisible();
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

async function htmlBackground(page: Page): Promise<string> {
	return page.evaluate(
		() => getComputedStyle(document.documentElement).backgroundColor,
	);
}

function brightness(color: string): number {
	const parts = color.match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
	const [red = 0, green = 0, blue = 0] = parts;
	return (red + green + blue) / 3;
}

test.describe("新界面外壳与书架", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("书架显示卡面图与占位图，继续上次给出上回说到与进度", async ({
		page,
	}) => {
		const stamp = Date.now();
		const placeholderTitle = `雾港纪事 ${stamp}`;
		const placeholderId = `e2e-v4-placeholder-${stamp}`;
		await createStory(page, placeholderId, placeholderTitle);
		const imported = await page.request.post(
			`/api/stories/${placeholderId}/import`,
			{ data: { card: { format: "json", data: JSON.stringify(JSON_CARD) } } },
		);
		expect(imported.ok()).toBeTruthy();

		const coverTitle = `旧宅的灯 ${stamp}`;
		const coverId = `e2e-v4-cover-${stamp}`;
		const png = buildPngCard(PNG_CARD);
		await createStory(page, coverId, coverTitle);
		const coverImport = await page.request.post(
			`/api/stories/${coverId}/import`,
			{ data: { card: { format: "png", data: png.toString("base64") } } },
		);
		expect(coverImport.ok()).toBeTruthy();

		const recap = "门厅的灯亮着。林雪把那封信推回桌面，说先别看。";
		const coverTime = nextHeadTime();
		seedHead(coverId, recap, coverTime);
		seedHead(
			placeholderId,
			"雾里有人在等。",
			new Date(Date.parse(coverTime) - 3_600_000).toISOString(),
		);

		await page.goto("/");
		const library = page.getByTestId(NEXT_TESTIDS.shelfView);
		await expect(library).toBeVisible();

		// 书架卡按楼层时间倒序，最新写入的 coverId 排在最前。
		const coverCard = page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCardPrefix}${coverId}`,
		);
		await expect(coverCard).toBeVisible();
		await expect(coverCard).toContainText(coverTitle);
		await expect(coverCard).toContainText(recap.slice(0, 88));
		await expect(coverCard).toContainText("1 楼");
		await expectImageLoaded(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCoverPrefix}${coverId}`),
		);

		const realCover = await page.request.get(
			`/api/stories/${coverId}/media/cover`,
		);
		expect(realCover.ok()).toBeTruthy();
		expect(realCover.headers()["content-type"]).toBe("image/png");
		expect(Buffer.from(await realCover.body())).toEqual(png);

		const placeholderCover = page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCoverPrefix}${placeholderId}`,
		);
		await expectImageLoaded(placeholderCover);
		await expect
			.poll(() => placeholderCover.evaluate((element) => element.naturalWidth))
			.toBe(600);

		const placeholderMedia = await page.request.get(
			`/api/stories/${placeholderId}/media/cover`,
		);
		expect(placeholderMedia.ok()).toBeTruthy();
		expect(placeholderMedia.headers()["content-type"]).toContain(
			"image/svg+xml",
		);
		expect(await placeholderMedia.text()).toContain('width="600" height="900"');

		await expectNoHorizontalOverflow(page);
	});

	test("桌面左侧、手机底部的外壳在明暗两套颜色下都不横向滚动", async ({
		page,
	}) => {
		const stamp = Date.now();
		const longTitle = `漫长雨夜里无人知晓的旧宅门厅与迟来的信 ${stamp}`;
		const storyId = `e2e-v4-shell-${stamp}`;
		await createStory(page, storyId, longTitle);
		const imported = await page.request.post(`/api/stories/${storyId}/import`, {
			data: { card: { format: "json", data: JSON.stringify(JSON_CARD) } },
		});
		expect(imported.ok()).toBeTruthy();
		seedHead(
			storyId,
			"门厅的灯亮着。林雪把那封信推回桌面，说先别看。雨一直下，楼梯上传来脚步声。",
			nextHeadTime(),
		);

		const viewport = page.viewportSize();
		expect(viewport).not.toBeNull();
		const width = viewport?.width ?? 0;
		const height = viewport?.height ?? 0;

		// 每次 goto 都会重跑 addInitScript，因此只在第一次写入主题。
		await page.addInitScript(() => {
			if (localStorage.getItem("dramaticer.theme") !== null) return;
			localStorage.setItem("dramaticer.theme", "light");
		});
		const backgrounds: string[] = [];
		for (const theme of ["light", "dark"] as const) {
			await page.goto("/");
			if (theme === "dark") {
				await page.getByTestId(NEXT_TESTIDS.navSettings).click();
				await expect(page.getByTestId(NEXT_TESTIDS.settingsView)).toBeVisible();
				await page.getByRole("button", { name: "OLED 纯黑" }).click();
				await page.getByTestId(NEXT_TESTIDS.navShelf).click();
			}
			await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
			await expect(
				page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${storyId}`),
			).toContainText(longTitle);

			const color = await htmlBackground(page);
			expect(color).not.toBe("rgba(0, 0, 0, 0)");
			backgrounds.push(color);
			await expectNoHorizontalOverflow(page);

			const nav = page.getByTestId(NEXT_TESTIDS.navBar);
			await expect(nav).toBeVisible();
			const box = await nav.boundingBox();
			expect(box).not.toBeNull();
			if (width <= 760) {
				// 手机：导航贴在底部，整条都在视口里。
				expect(box?.x ?? 0).toBeGreaterThanOrEqual(0);
				expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
				expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height);
				expect(box?.y ?? 0).toBeGreaterThan(height - 120);
			} else {
				// 桌面：导航在左侧，竖向占满。
				expect(box?.x ?? 0).toBeLessThan(60);
				expect(box?.height ?? 0).toBeGreaterThan(height * 0.5);
			}

			// 3+1 主导航：书架、故事、资产、设置。
			for (const id of [
				NEXT_TESTIDS.navShelf,
				NEXT_TESTIDS.navStory,
				NEXT_TESTIDS.navAssets,
				NEXT_TESTIDS.navSettings,
			]) {
				const item = page.getByTestId(id);
				await expect(item).toBeVisible();
				const itemBox = await item.boundingBox();
				expect(itemBox).not.toBeNull();
				expect(itemBox?.x ?? 0).toBeGreaterThanOrEqual(0);
				expect((itemBox?.x ?? 0) + (itemBox?.width ?? 0)).toBeLessThanOrEqual(
					width,
				);
			}
		}

		const [light, dark] = backgrounds;
		expect(light).not.toBe(dark);
		expect(brightness(dark ?? "")).toBeLessThan(brightness(light ?? ""));

		if (width > 760) {
			// 桌面：设置页的「纸与墨默认外观」切到亮色，整页底色随之变化。
			const before = await htmlBackground(page);
			await page.goto("/settings");
			await expect(page.getByTestId(NEXT_TESTIDS.settingsView)).toBeVisible();
			await page.getByRole("button", { name: "亮色", exact: true }).click();
			await expect.poll(() => htmlBackground(page)).not.toBe(before);
			await expectNoHorizontalOverflow(page);
		}
	});
});
