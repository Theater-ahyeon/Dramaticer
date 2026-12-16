import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const BOOK_TITLE_PREFIX = "原著切入验收";

function compiledPackage(title: string) {
	return {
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
		],
		events: ["雨夜入门", "旧剑出土", "少女现身", "渡口"].map(
			(eventTitle, index) => ({
				chapterOrdinal: index + 1,
				seq: 1,
				title: eventTitle,
				summary: `${eventTitle} 的概要。`,
				digest: `${eventTitle} 的缩写。`,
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
}

async function importCompiledBook(page: Page, title: string): Promise<string> {
	const res = await page.request.post("/api/canon/packages/import", {
		data: { package: compiledPackage(title) },
	});
	expect([200, 201]).toContain(res.status());
	const body = (await res.json()) as { readonly book: { readonly id: string } };
	return body.book.id;
}

test.describe("原著 UI 切入开局与刷新保持", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
		const enabled = await page.request.put("/api/plugins/global", {
			data: { switches: { "native.canon": true } },
		});
		expect(enabled.ok()).toBeTruthy();
	});

	test.afterEach(async ({ page }) => {
		const disabled = await page.request.put("/api/plugins/global", {
			data: { switches: { "native.canon": false } },
		});
		expect(disabled.ok()).toBeTruthy();
	});

	test("从原著章节按钮实际点击切入开局，刷新后数据、游标和输入仍一致", async ({
		page,
	}, testInfo) => {
		const title = `${BOOK_TITLE_PREFIX} ${testInfo.project.name}`;
		const bookId = await importCompiledBook(page, title);

		await page.goto("/canon");
		const canonTab = page.getByTestId(NEXT_TESTIDS.shelfTabCanon);
		await expect(canonTab).toBeVisible();
		await canonTab.click();
		await expect(page.getByTestId(NEXT_TESTIDS.canonShelfPanel)).toBeVisible();

		const bookButton = page.getByTestId(
			`${NEXT_TESTIDS.canonBookItemPrefix}${bookId}`,
		);
		await expect(bookButton).toBeVisible();
		await bookButton.click();
		const chapterList = page.getByTestId(NEXT_TESTIDS.canonChaptersList);
		await expect(chapterList).toBeVisible();
		await chapterList.getByRole("button").first().click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonChapterPreview),
		).toBeVisible();

		const startTitle = page.getByTestId(NEXT_TESTIDS.canonStartTitleInput);
		await startTitle.fill(`UI 原著开局 ${testInfo.project.name}`);
		const startPlayer = page.getByTestId(NEXT_TESTIDS.canonStartPlayerInput);
		await startPlayer.fill("山门少年");
		await expect(startPlayer).toHaveValue("山门少年");

		const startButton = page.getByTestId(NEXT_TESTIDS.canonStartFromChapterBtn);
		await expect(startButton).toBeVisible();
		await startButton.click();
		await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);
		const storyId = decodeURIComponent(
			/\/stories\/([^/]+)\/play/.exec(page.url())?.[1] ?? "",
		);
		expect(storyId.length).toBeGreaterThan(0);

		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		const cursorBar = page.getByTestId(NEXT_TESTIDS.canonCursorBar);
		await expect(cursorBar).toBeVisible();
		const cursorWindow = page.getByTestId(NEXT_TESTIDS.canonCursorWindow);
		await expect(cursorWindow).toContainText("第 1/4 章");
		await expect(cursorWindow).toContainText("雨夜入门");
		await expect(page.getByTestId(NEXT_TESTIDS.canonTrackBadge)).toHaveText(
			"原著轨",
		);
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonAntiSpoilerToggle),
		).toHaveAttribute("aria-pressed", "true");

		const readBound = async (): Promise<{
			readonly ordinal: number | null;
			readonly eventTitle: string;
			readonly identityKind: string;
		}> => {
			const res = await page.request.get(`/api/stories/${storyId}/canon`);
			expect(res.ok()).toBeTruthy();
			const body = (await res.json()) as {
				readonly bound: {
					readonly cursor: { readonly eventOrdinal: number } | null;
					readonly currentEvent: { readonly title: string } | null;
					readonly identityKind: string;
				};
			};
			return {
				ordinal: body.bound.cursor?.eventOrdinal ?? null,
				eventTitle: body.bound.currentEvent?.title ?? "",
				identityKind: body.bound.identityKind,
			};
		};
		const pathBefore = await page.request.get(`/api/stories/${storyId}/path`);
		expect(pathBefore.ok()).toBeTruthy();
		const pathBodyBefore = (await pathBefore.json()) as {
			readonly headNodeId: string;
			readonly nodes: readonly { readonly id: string }[];
		};
		expect(pathBodyBefore.nodes.length).toBeGreaterThan(0);
		const boundBefore = await readBound();
		expect(boundBefore).toEqual({
			ordinal: 1,
			eventTitle: "雨夜入门",
			identityKind: "custom",
		});

		// 刷新后：路径数据、游标与输入/开关保持。
		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.canonCursorBar)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonCursorWindow),
		).toContainText("第 1/4 章");
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonCursorWindow),
		).toContainText("雨夜入门");
		await expect(page.getByTestId(NEXT_TESTIDS.canonTrackBadge)).toHaveText(
			"原著轨",
		);
		const pathAfter = (await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json()) as {
			readonly headNodeId: string;
			readonly nodes: readonly { readonly id: string }[];
		};
		expect(pathAfter.headNodeId).toBe(pathBodyBefore.headNodeId);
		expect(pathAfter.nodes).toEqual(pathBodyBefore.nodes);
		expect(await readBound()).toEqual(boundBefore);

		await expectNoHorizontalOverflow(page);
	});
});
