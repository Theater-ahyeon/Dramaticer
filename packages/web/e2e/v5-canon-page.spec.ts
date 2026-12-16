import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const BOOK_TITLE = "原著页 e2e";
const ORIGINAL_SUMMARY = "雨夜入门 的概要。";

function packageView() {
	return {
		format: "dramaticer-canon-package",
		version: 1,
		exportedAt: "2026-11-27T00:00:00.000Z",
		book: {
			title: BOOK_TITLE,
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
}

async function enableCanonModule(page: Page): Promise<void> {
	const res = await page.request.put("/api/plugins/global", {
		data: { switches: { "native.canon": true } },
	});
	expect(res.ok()).toBeTruthy();
}

async function startCanonStory(page: Page): Promise<string> {
	const imported = await page.request.post("/api/canon/packages/import", {
		data: { package: packageView() },
	});
	expect(imported.ok()).toBeTruthy();
	const importedBody = (await imported.json()) as {
		readonly book: { readonly id: string };
	};
	const started = await page.request.post("/api/canon/start-story", {
		data: {
			bookId: importedBody.book.id,
			identityKind: "custom",
			playerName: "旅人",
			persona: "从山下来的旅人。",
		},
	});
	expect(started.ok()).toBeTruthy();
	const startedBody = (await started.json()) as {
		readonly story: { readonly id: string };
	};
	return startedBody.story.id;
}

async function sendFloor(page: Page, text: string): Promise<void> {
	const floors = page.getByTestId(NEXT_TESTIDS.floorList).locator("article");
	const before = await floors.count();
	await page.getByTestId(NEXT_TESTIDS.composerTextarea).fill(text);
	await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
	await expect(floors).toHaveCount(before + 2, { timeout: 60_000 });
	await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(0, {
		timeout: 30_000,
	});
}

test.describe("原著页", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
		await enableCanonModule(page);
	});
	test.afterEach(async ({ page }) => {
		const res = await page.request.put("/api/plugins/global", {
			data: { switches: { "native.canon": false } },
		});
		expect(res.ok()).toBeTruthy();
	});

	test("就地改概要、话术并保存后，窗口用改过的内容", async ({ page }) => {
		const storyId = await startCanonStory(page);

		// 原著页（事件、轨道、版本）在现行壳里没有界面，全部走接口。
		const initial = (await (
			await page.request.get(`/api/stories/${storyId}/canon/page`)
		).json()) as {
			bound: {
				events: readonly {
					id: number;
					title: string;
					summary: string;
					state: string;
					voices: readonly { character: string; text: string }[];
					editedFields: readonly string[];
				}[];
			};
		};
		expect(initial.bound.events.length).toBe(4);
		const first = initial.bound.events[0];
		expect(first?.state).toBe("current");
		expect(first?.summary).toBe(ORIGINAL_SUMMARY);

		// 改标题。
		const retitled = await page.request.post(
			`/api/stories/${storyId}/canon/events/${first?.id}/edit`,
			{ data: { field: "title", value: "雨夜入门·改" } },
		);
		expect(retitled.status()).toBe(200);
		const retitledBody = (await retitled.json()) as {
			bound: {
				events: readonly {
					id: number;
					title: string;
					editedFields: readonly string[];
				}[];
			};
		};
		const afterTitle = retitledBody.bound.events.find(
			(ev) => ev.id === first?.id,
		);
		expect(afterTitle?.title).toBe("雨夜入门·改");
		expect(afterTitle?.editedFields).toContain("title");

		// 改概要。
		const resummarized = await page.request.post(
			`/api/stories/${storyId}/canon/events/${first?.id}/edit`,
			{ data: { field: "summary", value: "守门人多问了一句。" } },
		);
		expect(resummarized.status()).toBe(200);

		// 加一条话术。
		const voiced = await page.request.post(
			`/api/stories/${storyId}/canon/events/${first?.id}/edit`,
			{
				data: {
					field: "voices",
					value: [{ character: "少年", kind: "speech", text: "雨太大了。" }],
				},
			},
		);
		expect(voiced.status()).toBe(200);
		const voicedBody = (await voiced.json()) as {
			bound: {
				events: readonly {
					id: number;
					summary: string;
					voices: readonly { text: string }[];
					versions: readonly { id: number; field: string }[];
				}[];
			};
		};
		const edited = voicedBody.bound.events.find((ev) => ev.id === first?.id);
		expect(edited?.summary).toBe("守门人多问了一句。");
		expect(edited?.voices.some((v) => v.text === "雨太大了。")).toBe(true);
		expect(edited?.versions.some((v) => v.field === "title")).toBe(true);

		// 刷新后仍是改过的内容（落库，不是内存态）。
		const reread = (await (
			await page.request.get(`/api/stories/${storyId}/canon/page`)
		).json()) as {
			bound: { events: readonly { id: number; title: string }[] };
		};
		expect(reread.bound.events.find((ev) => ev.id === first?.id)?.title).toBe(
			"雨夜入门·改",
		);

		// 改过的事件进入故事页的原著窗口：游标条与轨道徽标。
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.canonCursorBar)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonCursorWindow),
		).toContainText("第 1/4 章");
		await expect(page.getByTestId(NEXT_TESTIDS.canonTrackBadge)).toHaveText(
			"原著轨",
		);
		await sendFloor(page, "我站在雨里，没有出声。");
		await expect(page.getByTestId(NEXT_TESTIDS.canonTrackBadge)).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});

	test("撤销回到上一版，刷新后仍是旧内容", async ({ page }) => {
		const storyId = await startCanonStory(page);
		const initial = (await (
			await page.request.get(`/api/stories/${storyId}/canon/page`)
		).json()) as {
			bound: { events: readonly { id: number; summary: string }[] };
		};
		const first = initial.bound.events[0];
		expect(first?.summary).toBe(ORIGINAL_SUMMARY);

		const edited = await page.request.post(
			`/api/stories/${storyId}/canon/events/${first?.id}/edit`,
			{ data: { field: "summary", value: "临时改过的概要。" } },
		);
		expect(edited.status()).toBe(200);
		const editedBody = (await edited.json()) as {
			bound: {
				events: readonly {
					id: number;
					summary: string;
					editedFields: string[];
				}[];
			};
		};
		expect(
			editedBody.bound.events.find((ev) => ev.id === first?.id)?.summary,
		).toBe("临时改过的概要。");

		const rolledBack = await page.request.post(
			`/api/stories/${storyId}/canon/events/${first?.id}/rollback`,
			{ data: { field: "summary" } },
		);
		expect(rolledBack.status()).toBe(200);
		const rolledBackBody = (await rolledBack.json()) as {
			bound: { events: readonly { id: number; summary: string }[] };
		};
		expect(
			rolledBackBody.bound.events.find((ev) => ev.id === first?.id)?.summary,
		).toBe(ORIGINAL_SUMMARY);

		// 刷新后仍是旧内容。
		const reread = (await (
			await page.request.get(`/api/stories/${storyId}/canon/page`)
		).json()) as {
			bound: { events: readonly { id: number; summary: string }[] };
		};
		const after = reread.bound.events.find((ev) => ev.id === first?.id);
		expect(after?.summary).toBe(ORIGINAL_SUMMARY);
		expect(after?.summary).not.toBe("临时改过的概要。");
	});

	test("从未来事件从这里开始后，游标与窗口一起切过去", async ({ page }) => {
		const storyId = await startCanonStory(page);
		const initial = (await (
			await page.request.get(`/api/stories/${storyId}/canon/page`)
		).json()) as {
			bound: {
				events: readonly {
					id: number;
					title: string;
					state: string;
				}[];
			};
		};
		const future = initial.bound.events.find((ev) => ev.title === "旧剑出土");
		expect(future?.state).toBe("future");

		const jumped = await page.request.post(
			`/api/stories/${storyId}/canon/cursor`,
			{ data: { eventId: future?.id } },
		);
		expect(jumped.status()).toBe(200);

		const after = (await (
			await page.request.get(`/api/stories/${storyId}/canon/page`)
		).json()) as {
			bound: {
				currentEventId: number;
				events: readonly { id: number; title: string; state: string }[];
			};
		};
		expect(after.bound.currentEventId).toBe(future?.id);
		expect(after.bound.events.find((ev) => ev.id === future?.id)?.state).toBe(
			"current",
		);

		// 故事页的游标条跟着换。
		await page.goto(`/stories/${storyId}/play`);
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonCursorWindow),
		).toContainText("旧剑出土");
		await sendFloor(page, "我伸手去摸石缝。");
		const bound = (await (
			await page.request.get(`/api/stories/${storyId}/canon`)
		).json()) as {
			bound: { currentEvent: { title: string } | null };
		};
		expect(bound.bound.currentEvent?.title).toBe("旧剑出土");
		await expectNoHorizontalOverflow(page);
	});
});
