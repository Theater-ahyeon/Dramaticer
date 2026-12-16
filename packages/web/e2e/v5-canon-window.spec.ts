import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const BOOK_TITLE = "窗口 e2e 原著";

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

/**
 * 原著推进发生在场记任务里：它判断「这一楼是否演完当前原著事件」。
 * 场记默认关闭（`sceneLogEnabled: false`），所以推进类用例要先打开它。
 */
async function enableCanonForStory(page: Page, storyId: string): Promise<void> {
	const scope = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "native.canon": true } },
	});
	expect(scope.status()).toBe(200);
	const settings = await page.request.put(`/api/stories/${storyId}/settings`, {
		data: { sceneLogEnabled: true, turnMode: "deep" },
	});
	expect(settings.status()).toBe(200);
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

test.describe("原著窗口", () => {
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

	test("每轮可见当前原著事件；推进 2 件与从这里开始改变窗口", async ({
		page,
	}) => {
		const storyId = await startCanonStory(page);
		await enableCanonForStory(page, storyId);
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expectNoHorizontalOverflow(page);

		// 首屏：游标条显示当前事件（第 1 章「雨夜入门」）。
		await expect(page.getByTestId(NEXT_TESTIDS.canonCursorBar)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonCursorWindow),
		).toContainText("雨夜入门");
		await expect(page.getByTestId(NEXT_TESTIDS.canonTrackBadge)).toHaveText(
			"原著轨",
		);

		const cursorOf = async (): Promise<{
			ordinal: number;
			title: string;
			pending: number;
		}> => {
			const view = (await (
				await page.request.get(`/api/stories/${storyId}/canon`)
			).json()) as {
				bound: {
					pendingAdvance: number;
					currentEvent: { title: string } | null;
					cursor: { eventOrdinal: number } | null;
				};
			};
			return {
				ordinal: view.bound.cursor?.eventOrdinal ?? 0,
				title: view.bound.currentEvent?.title ?? "",
				pending: view.bound.pendingAdvance,
			};
		};

		// 假渠道按「正文里写到当前原著事件」判这一楼演完了，所以正文要带上事件名。
		await sendFloor(page, "我站在雨里，想着雨夜入门。");
		const before = await cursorOf();
		expect(before.ordinal).toBeGreaterThan(1);
		expect(before.pending).toBe(0);

		// 推进 2 件：设定值先写入绑定，随后每一轮演完消费。
		const advanced = await page.request.post(
			`/api/stories/${storyId}/canon/advance`,
			{ data: { count: 2 } },
		);
		expect(advanced.status()).toBe(200);
		const advancedBody = (await advanced.json()) as {
			bound: { pendingAdvance: number };
		};
		expect(advancedBody.bound.pendingAdvance).toBe(2);

		await sendFloor(page, "我沿着石阶往下走，路过旧剑出土的地方。");
		const after = await cursorOf();
		// 两件被这一轮消费掉，待推进数归零，游标前移且不越过末尾。
		expect(after.pending).toBe(0);
		expect(after.ordinal).toBeGreaterThan(before.ordinal);
		expect(after.ordinal).toBeLessThanOrEqual(4);
		expect(after.title).not.toBe(before.title);

		// 已到末尾时停在最后一件，再演一轮也不再前移。
		await sendFloor(page, "我抬头看山门，渡口就在前面。");
		const tail = await cursorOf();
		expect(tail.ordinal).toBe(4);
		expect(tail.title).toBe("渡口");

		// 从这里开始：跳到第三件，下一轮的当前事件跟着换。
		const pageView = (await (
			await page.request.get(`/api/stories/${storyId}/canon/page`)
		).json()) as {
			bound: { events: readonly { id: number; title: string }[] };
		};
		const target = pageView.bound.events.find((ev) => ev.title === "少女现身");
		expect(target).toBeDefined();
		const jumped = await page.request.post(
			`/api/stories/${storyId}/canon/cursor`,
			{ data: { eventId: target?.id } },
		);
		expect(jumped.status()).toBe(200);

		// 这一轮不写事件名，假渠道判「还没演完」，游标钉在跳转后的那一件。
		await sendFloor(page, "我抬头看山门。");
		const final = (await (
			await page.request.get(`/api/stories/${storyId}/canon`)
		).json()) as {
			bound: {
				currentEvent: { title: string } | null;
				cursor: { eventOrdinal: number; fromHere: boolean } | null;
			};
		};
		// 「从这里开始」之后当前事件就是跳转的那一件。
		expect(final.bound.currentEvent?.title).toBe("少女现身");
		expect(final.bound.cursor?.eventOrdinal).toBe(3);
		// 游标条读的是章节位置；刷新后跟着新游标（第 3 章）。
		await page.reload();
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonCursorWindow),
		).toContainText("第 3/4 章");
		await expectNoHorizontalOverflow(page);
	});

	test("设置里切换防剧透与窗口内容", async ({ page }) => {
		const storyId = await startCanonStory(page);
		await enableCanonForStory(page, storyId);

		// 设置页与原著页都没有界面入口，全部走接口；游标条上的开关验证界面读得到。
		await page.goto(`/stories/${storyId}/play`);
		const toggle = page.getByTestId(NEXT_TESTIDS.canonAntiSpoilerToggle);
		await expect(toggle).toBeVisible();
		// `aria-pressed` 表示「防剧透开着」，也就是 `allowFullBookSpoilers` 的反面。
		await expect(toggle).toHaveAttribute("aria-pressed", "true");
		await expect(toggle).toContainText("防剧透：开启");

		// 允许全书视野：开关随之关闭。
		const enabled = await page.request.patch(
			`/api/stories/${storyId}/canon/settings`,
			{ data: { allowFullBookSpoilers: true, windowMode: "full_text" } },
		);
		expect(enabled.status()).toBe(200);
		const body = (await enabled.json()) as {
			bound: { allowFullBookSpoilers: boolean; windowMode: string };
		};
		expect(body.bound.allowFullBookSpoilers).toBe(true);
		expect(body.bound.windowMode).toBe("full_text");

		await page.reload();
		await expect(toggle).toHaveAttribute("aria-pressed", "false");
		await expect(toggle).toContainText("防剧透：关闭");

		// 界面上点一次，重新打开防剧透，接口状态跟着变。
		await toggle.click();
		await expect
			.poll(async () => {
				const v = (await (
					await page.request.get(`/api/stories/${storyId}/canon`)
				).json()) as { bound: { allowFullBookSpoilers: boolean } };
				return v.bound.allowFullBookSpoilers;
			})
			.toBe(false);
		await expect(toggle).toHaveAttribute("aria-pressed", "true");
		await expectNoHorizontalOverflow(page);
	});
});
