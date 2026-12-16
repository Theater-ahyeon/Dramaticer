import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "文风卡",
		description: "文风守则：禁止出现括号旁白。",
		first_mes: "卡的开场白不应该替换原著开局。",
	},
};

/** 用固定原著包建一本已汇编的书，并返回书名与书 id。 */
async function prepareCompiledBook(page: Page, title: string): Promise<string> {
	const pkg = {
		format: "dramaticer-canon-package",
		version: 1,
		exportedAt: "2026-11-27T00:00:00.000Z",
		book: {
			title,
			filename: null,
			encoding: "utf-8",
			charCount: 400,
			chapterCount: 4,
			hasText: true,
		},
		chapters: [1, 2, 3, 4].map((ordinal) => ({
			ordinal,
			volumeTitle: null,
			title: `第${ordinal}章`,
			kind: "chapter" as const,
			charCount: 100,
			paragraphCount: 1,
			paragraphs: [`第${ordinal}章 的原文。`],
		})),
		entities: [
			{
				name: "少年",
				aliases: [],
				kind: "人物",
				lead: "山门里的少年弟子。",
				base: "第1章 少年是山门弟子。",
				baseEntries: [{ chapterOrdinal: 1, text: "少年是山门弟子。" }],
				firstChapterOrdinal: 1,
				lastChapterOrdinal: 1,
			},
			{
				name: "守门人",
				aliases: [],
				kind: "人物",
				lead: "守着山门的人。",
				base: "第1章 守门人守着山门。",
				baseEntries: [{ chapterOrdinal: 1, text: "守门人守着山门。" }],
				firstChapterOrdinal: 1,
				lastChapterOrdinal: 1,
			},
		],
		events: ["雨夜入门", "旧剑出土", "少女现身", "渡口"].map(
			(title, index) => ({
				chapterOrdinal: index + 1,
				seq: 1,
				title,
				summary: `${title} 的概要。`,
				digest: `${title} 的缩写。`,
				participants: ["少年"],
				location: "山门",
				timeText: null,
				paragraphStart: 1,
				paragraphEnd: 1,
				isInterlude: false,
				timelineOrder: index + 1,
				isTurningPoint: index === 0,
			}),
		),
		voices: [
			{
				chapterOrdinal: 1,
				ordinal: 1,
				character: "少年",
				kind: "speech",
				text: "我回来了。",
			},
		],
		facts: [],
	};
	const res = await page.request.post("/api/canon/packages/import", {
		data: { package: pkg },
	});
	expect([200, 201]).toContain(res.status());
	const body = (await res.json()) as { book: { id: string } };
	return body.book.id;
}

async function startCanonStory(
	page: Page,
	bookId: string,
	options: {
		identityKind: "custom" | "canon";
		playerName: string;
		persona?: string;
		card?: unknown;
	},
): Promise<string> {
	const res = await page.request.post("/api/canon/start-story", {
		data: { bookId, ...options },
	});
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as { story: { id: string } };
	return body.story.id;
}

test.describe("从原著开局", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
		const enabled = await page.request.put("/api/plugins/global", {
			data: { switches: { "native.canon": true } },
		});
		expect(enabled.ok()).toBeTruthy();
	});
	test.afterEach(async ({ page }) => {
		const res = await page.request.put("/api/plugins/global", {
			data: { switches: { "native.canon": false } },
		});
		expect(res.ok()).toBeTruthy();
	});

	test("扮演原著人物：人物不进 NPC 名册", async ({ page }, testInfo) => {
		const bookTitle = `原著开局人物 ${testInfo.project.name}`;
		const bookId = await prepareCompiledBook(page, bookTitle);

		// 书架原著面板：选章节后可直接从这一章切入。
		await page.goto("/canon");
		await page.getByTestId(NEXT_TESTIDS.shelfTabCanon).click();
		await expect(page.getByTestId(NEXT_TESTIDS.canonShelfPanel)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonChaptersList),
		).toContainText("第 1 章");
		await page
			.getByTestId(NEXT_TESTIDS.canonChaptersList)
			.locator("button")
			.first()
			.click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonChapterPreview),
		).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonStartFromChapterBtn),
		).toBeVisible();
		await expectNoHorizontalOverflow(page);

		// 扮演原著人物：`identityKind: "canon"` 时该人物是玩家，不进 NPC 名册。
		const storyId = await startCanonStory(page, bookId, {
			identityKind: "canon",
			playerName: "少年",
		});
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.canonTrackBadge)).toBeVisible();
		await expectNoHorizontalOverflow(page);

		const canon = (await (
			await page.request.get(`/api/stories/${storyId}/canon`)
		).json()) as {
			bound: {
				identityKind: string;
				playerEntityName: string;
				playerPage: unknown;
			};
		};
		expect(canon.bound.identityKind).toBe("canon");
		expect(canon.bound.playerEntityName).toBe("少年");
		expect(canon.bound.playerPage).not.toBeNull();

		// 实体名册里仍有「守门人」，玩家自己不再作为 NPC 出场。
		const entities = (await (
			await page.request.get(`/api/stories/${storyId}/entities`)
		).json()) as { entities: readonly { name: string }[] };
		const names = entities.entities.map((item) => item.name);
		expect(names).toContain("守门人");
	});

	test("自创人物加叠加角色卡：卡文风与原著人物同时生效", async ({
		page,
	}, testInfo) => {
		const bookTitle = `原著开局自创 ${testInfo.project.name}`;
		const bookId = await prepareCompiledBook(page, bookTitle);

		const storyId = await startCanonStory(page, bookId, {
			identityKind: "custom",
			playerName: "旅人",
			persona: "从山下来的旅人。",
			card: { format: "json", data: JSON.stringify(CARD) },
		});
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.canonTrackBadge)).toBeVisible();
		// 卡的开场白不替换原著开局。
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).not.toContainText(
			"卡的开场白不应该替换原著开局",
		);

		// 人设落到故事设置。
		const settings = (await (
			await page.request.get(`/api/stories/${storyId}/settings`)
		).json()) as { persona: string | null };
		expect(settings.persona ?? "").toContain("从山下来的旅人。");

		// 叠加的角色卡：卡名与人设进故事设置（卡没有设定书时不产生 lore 条目）。
		const fullSettings = (await (
			await page.request.get(`/api/stories/${storyId}/settings`)
		).json()) as { cardName: string | null; characterPrompt: string | null };
		expect(fullSettings.cardName).toBe("文风卡");
		expect(fullSettings.characterPrompt ?? "").toContain("禁止出现括号旁白");

		// 原著人物仍在实体名册里。
		const entities = (await (
			await page.request.get(`/api/stories/${storyId}/entities`)
		).json()) as { entities: readonly { name: string }[] };
		const names = entities.entities.map((item) => item.name);
		expect(names).toContain("少年");
		expect(names).toContain("守门人");
		await expectNoHorizontalOverflow(page);
	});
});
