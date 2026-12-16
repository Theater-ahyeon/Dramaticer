import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const FIXTURES = join(
	import.meta.dirname,
	"..",
	"..",
	"canon",
	"test",
	"fixtures",
);

function fixture(name: string): Buffer {
	return readFileSync(join(FIXTURES, name));
}

/** 原著模块是按需模块（`native.canon`），默认关闭；在服务端全局插件作用域打开。 */
async function enableCanonModule(page: Page): Promise<void> {
	const res = await page.request.put("/api/plugins/global", {
		data: { switches: { "native.canon": true } },
	});
	expect(res.ok()).toBeTruthy();
}

async function openCanonShelf(page: Page): Promise<void> {
	await page.goto("/canon");
	const tab = page.getByTestId(NEXT_TESTIDS.shelfTabCanon);
	await expect(tab).toBeVisible();
	await tab.click();
	await expect(page.getByTestId(NEXT_TESTIDS.canonShelfPanel)).toBeVisible();
}

/** 通过界面导入原著，返回列表首项的书 id。 */
async function importBookViaUi(
	page: Page,
	name: string,
	buffer: Buffer,
): Promise<string> {
	const before = (await (
		await page.request.get("/api/canon/books")
	).json()) as { books: readonly { id: string }[] };
	await page
		.getByTestId(NEXT_TESTIDS.canonImportInput)
		.setInputFiles({ name, mimeType: "text/plain", buffer });
	await expect(page.getByTestId(NEXT_TESTIDS.canonChaptersList)).toBeVisible();
	const after = (await (await page.request.get("/api/canon/books")).json()) as {
		books: readonly { id: string }[];
	};
	const known = new Set(before.books.map((b) => b.id));
	const added = after.books.find((b) => !known.has(b.id));
	if (added === undefined) throw new Error(`没有找到刚导入的《${name}》`);
	return added.id;
}

/**
 * 通过接口导入并指定书名，返回书 id。
 * 书名必须每个用例唯一：假渠道按「书名 + 章号 + 段落区间」判定「旧信第一次抽取故意失败」，
 * 同名书在同一进程里第二次抽取就不再失败。
 */
async function importBookWithTitle(
	page: Page,
	title: string,
	name: string,
	buffer: Buffer,
): Promise<string> {
	const res = await page.request.post("/api/canon/books", {
		data: { title, filename: name, dataBase64: buffer.toString("base64") },
	});
	expect(res.status()).toBe(201);
	const body = (await res.json()) as { book: { id: string } };
	return body.book.id;
}

function chapterButtons(page: Page) {
	return page.getByTestId(NEXT_TESTIDS.canonChaptersList).locator("button");
}

async function selectChapter(page: Page, pattern: RegExp): Promise<void> {
	const hit = chapterButtons(page).filter({ hasText: pattern });
	await expect(hit).toHaveCount(1);
	await hit.click();
	await expect(
		page.getByTestId(NEXT_TESTIDS.canonChapterPreview),
	).toBeVisible();
}

test.describe("原著导入与分章", () => {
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

	test("导入 UTF-8 小说后能改标题、合并、拆分并刷新保留", async ({ page }) => {
		await openCanonShelf(page);
		const bookId = await importBookViaUi(
			page,
			"canon-sample.txt",
			fixture("canon-sample.txt"),
		);

		await expect(chapterButtons(page)).toHaveCount(8);
		await expectNoHorizontalOverflow(page);

		// 第二篇带三个段落；正文里的「第三天」没有被切成一章。
		await selectChapter(page, /第一章 山门的清晨/);
		const paras = page
			.getByTestId(NEXT_TESTIDS.canonChapterPreview)
			.locator(".canon-preview-para");
		await expect(paras).toHaveCount(3);
		await expect(paras.nth(1)).toContainText("第三天，雨停了。");

		// 章节编辑：在预览区改标题与类型，刷新后读回。
		const detail = (await (
			await page.request.get(`/api/canon/books/${bookId}`)
		).json()) as {
			chapters: readonly { id: string; ordinal: number; title: string }[];
		};
		const second = detail.chapters.find((c) => c.ordinal === 2);
		expect(second).toBeDefined();
		await page
			.getByTestId(NEXT_TESTIDS.canonChapterTitleInput)
			.fill("第一章 e2e 改名");
		await page
			.getByTestId(NEXT_TESTIDS.canonChapterKindSelect)
			.selectOption("extra");
		await page.getByTestId(NEXT_TESTIDS.canonChapterSaveBtn).click();
		await expect(
			chapterButtons(page).filter({ hasText: /第一章 e2e 改名/ }),
		).not.toHaveCount(0);
		await page.reload();
		await expect(chapterButtons(page)).toHaveCount(8);
		await selectChapter(page, /第一章 e2e 改名/);
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonChapterTitleInput),
		).toHaveValue("第一章 e2e 改名");
		await expect(
			page.getByTestId(NEXT_TESTIDS.canonChapterKindSelect),
		).toHaveValue("extra");

		// 界面合并下一章：后果说明可见，章数减一，下一章内容并入。
		await expect(
			page.getByText("合并会删除下一章并把它的内容并入当前章，且不可撤销。"),
		).toBeVisible();
		await page.getByTestId(NEXT_TESTIDS.canonChapterMergeBtn).click();
		await expect(chapterButtons(page)).toHaveCount(7);
		await expect(
			chapterButtons(page).filter({ hasText: /第二章 旧信/ }),
		).toHaveCount(0);

		// 界面在第 2 段后拆分：出现「（续）」章且刷新后仍在。
		await expect(
			page.getByText("拆分会生成「（续）」章，且不可撤销。"),
		).toBeVisible();
		await page.getByTestId(NEXT_TESTIDS.canonChapterSplitIndexInput).fill("2");
		await page.getByTestId(NEXT_TESTIDS.canonChapterSplitBtn).click();
		await expect(chapterButtons(page)).toHaveCount(8);
		await expect(
			chapterButtons(page).filter({ hasText: /第一章 e2e 改名（续）/ }),
		).not.toHaveCount(0);
		await selectChapter(page, /第一章 e2e 改名（续）/);
		const splitParas = page
			.getByTestId(NEXT_TESTIDS.canonChapterPreview)
			.locator(".canon-preview-para");
		await expect(splitParas).toHaveCount(2);
		await page.reload();
		await expect(chapterButtons(page)).toHaveCount(8);
		await expect(
			chapterButtons(page).filter({ hasText: /第一章 e2e 改名（续）/ }),
		).not.toHaveCount(0);

		// 既有接口层回归：合并下一章后章数减一，拆分后出现「（续）」。
		const merged = await page.request.post(
			`/api/canon/books/${bookId}/chapters/${second?.id}/merge-next`,
		);
		expect(merged.status()).toBe(200);
		const mergedBody = (await merged.json()) as {
			chapters: readonly { ordinal: number; title: string }[];
		};
		expect(mergedBody.chapters).toHaveLength(7);

		const split = await page.request.post(
			`/api/canon/books/${bookId}/chapters/${second?.id}/split`,
			{ data: { paragraphIndex: 1 } },
		);
		expect(split.status()).toBe(200);
		const splitBody = (await split.json()) as {
			chapters: readonly { title: string }[];
		};
		expect(splitBody.chapters).toHaveLength(8);
		expect(
			splitBody.chapters.some((c) => c.title.includes("第一章 e2e 改名（续）")),
		).toBe(true);

		// 刷新后章数与改过的标题仍在。
		await page.reload();
		await expect(chapterButtons(page)).toHaveCount(8);
		await expect(
			chapterButtons(page).filter({ hasText: /第一章 e2e 改名/ }),
		).not.toHaveCount(0);
		await expectNoHorizontalOverflow(page);
	});

	test("导入 GB18030 小说没有乱码", async ({ page }) => {
		await openCanonShelf(page);
		const bookId = await importBookViaUi(
			page,
			"canon-sample-gb18030.txt",
			fixture("canon-sample-gb18030.txt"),
		);
		await expect(chapterButtons(page)).toHaveCount(8);

		const detail = (await (
			await page.request.get(`/api/canon/books/${bookId}`)
		).json()) as { book: { encoding: string } };
		expect(detail.book.encoding.toLowerCase()).toBe("gb18030");

		await selectChapter(page, /序章 雨夜/);
		const paras = page
			.getByTestId(NEXT_TESTIDS.canonChapterPreview)
			.locator(".canon-preview-para");
		await expect(paras).toHaveCount(1);
		await expect(paras.first()).toContainText("山门外的雨下了整夜");
		await expectNoHorizontalOverflow(page);
	});

	test("预估、抽取进度、失败章重跑与结果查看", async ({ page }, testInfo) => {
		await openCanonShelf(page);
		// 书名带视口名：假渠道按书名记「旧信第一次故意失败」，两视口同名会互相抵消。
		const bookId = await importBookWithTitle(
			page,
			`原著抽取 e2e ${testInfo.project.name}`,
			"canon-sample.txt",
			fixture("canon-sample.txt"),
		);

		// 预估：章数、块数与费率都在接口里。
		const estimate = (await (
			await page.request.get(`/api/canon/books/${bookId}/estimate`)
		).json()) as {
			chapterCount: number;
			chunkCount: number;
			pricing: { note?: string };
		};
		expect(estimate.chapterCount).toBe(8);
		expect(estimate.chunkCount).toBeGreaterThan(0);

		// 开始抽取：旧信这一章第一次故意失败。
		const started = await page.request.post(
			`/api/canon/books/${bookId}/extract/start`,
		);
		expect([200, 202]).toContain(started.status());
		await expect
			.poll(
				async () => {
					const view = (await (
						await page.request.get(`/api/canon/books/${bookId}/extract`)
					).json()) as {
						extraction: { status: string; failedChapters: number };
					};
					return `${view.extraction.status}:${view.extraction.failedChapters}`;
				},
				{ timeout: 60_000 },
			)
			.toBe("failed:1");

		// 失败章重跑后补齐。
		const detail = (await (
			await page.request.get(`/api/canon/books/${bookId}`)
		).json()) as { chapters: readonly { id: string; ordinal: number }[] };
		const second = detail.chapters.find((c) => c.ordinal === 3);
		const retried = await page.request.post(
			`/api/canon/books/${bookId}/chapters/${second?.id}/extract`,
			{ data: { mode: "resume" } },
		);
		expect([200, 202]).toContain(retried.status());
		await expect
			.poll(
				async () => {
					const view = (await (
						await page.request.get(`/api/canon/books/${bookId}/extract`)
					).json()) as {
						extraction: { status: string; doneChapters: number };
					};
					return `${view.extraction.status}:${view.extraction.doneChapters}`;
				},
				{ timeout: 60_000 },
			)
			.toBe("done:8");

		// 结果视图：事件、话术与番外标为插叙。
		const view = (await (
			await page.request.get(`/api/canon/books/${bookId}/extract`)
		).json()) as {
			events: readonly {
				id: number;
				title: string;
				chapterId: string;
				paragraphStart: number;
				isInterlude: boolean;
			}[];
			voices: readonly { text: string }[];
		};
		expect(view.events.length).toBeGreaterThan(0);
		expect(view.events.some((ev) => ev.isInterlude)).toBe(true);
		expect(view.voices.length).toBeGreaterThan(0);

		// 从原著开局要求全书汇编已完成；先完成合成汇编，再绑定故事以触达拆分冲突。
		const compileStarted = await page.request.post(
			`/api/canon/books/${bookId}/compile`,
		);
		expect([200, 202]).toContain(compileStarted.status());
		await expect
			.poll(
				async () => {
					const v = (await (
						await page.request.get(`/api/canon/books/${bookId}/compiled`)
					).json()) as { compilation: { status: string } };
					return v.compilation.status;
				},
				{ timeout: 90_000 },
			)
			.toBe("done");
		const compiledView = (await (
			await page.request.get(`/api/canon/books/${bookId}/compiled`)
		).json()) as {
			events: readonly {
				id: number;
				title: string;
				chapterId: string;
				paragraphStart: number;
				isInterlude: boolean;
			}[];
		};
		expect(compiledView.events.length).toBeGreaterThan(0);

		// 被 409 拒绝的拆分路径：先让故事绑定该章前半事件，再点拆分。
		const chapterDetail = (await (
			await page.request.get(`/api/canon/books/${bookId}`)
		).json()) as {
			chapters: readonly {
				id: string;
				ordinal: number;
				title: string;
				paragraphCount: number;
			}[];
		};
		const boundChapter = chapterDetail.chapters.find((c) => c.ordinal === 2);
		expect(boundChapter).toBeDefined();
		const boundEvent = compiledView.events.find(
			(ev) => ev.chapterId === boundChapter?.id && ev.paragraphStart <= 1,
		);
		expect(boundEvent).toBeDefined();
		const boundStory = await page.request.post("/api/canon/start-story", {
			data: {
				title: `绑定拦截 e2e ${testInfo.project.name}`,
				bookId,
				startEventId: boundEvent?.id,
				identityKind: "custom",
				playerName: "旅人",
			},
		});
		expect(boundStory.status()).toBe(201);
		const boundStoryBody = (await boundStory.json()) as {
			story: { id: string };
		};
		await page.reload();
		await openCanonShelf(page);
		await expect(chapterButtons(page)).toHaveCount(8);
		await selectChapter(page, /第一章 山门的清晨/);
		await page.getByTestId(NEXT_TESTIDS.canonChapterSplitIndexInput).fill("1");
		await page.getByTestId(NEXT_TESTIDS.canonChapterSplitBtn).click();
		const inUseAlert = page.getByTestId(NEXT_TESTIDS.canonChapterInUseAlert);
		await expect(inUseAlert).toBeVisible();
		await expect(inUseAlert).toContainText("第一章 山门的清晨");
		await expect(inUseAlert).toContainText(boundStoryBody.story.id);
		await expect(chapterButtons(page)).toHaveCount(8);
		await expect(
			chapterButtons(page).filter({ hasText: /第一章 山门的清晨（续）/ }),
		).toHaveCount(0);
		await expect(page.getByText(/已在第 1 段后拆分章节/)).toHaveCount(0);
		await expect(
			page
				.getByTestId(NEXT_TESTIDS.canonChapterPreview)
				.locator(".canon-preview-para"),
		).toHaveCount(3);

		// 章节预览仍可打开。
		await selectChapter(page, /番外 师父的茶/);
		await expectNoHorizontalOverflow(page);
	});

	test("全书汇编、实体与世界索引、时间线、导出与导入不重抽", async ({
		page,
	}, testInfo) => {
		await openCanonShelf(page);
		const bookId = await importBookWithTitle(
			page,
			`原著汇编 e2e ${testInfo.project.name}`,
			"canon-sample.txt",
			fixture("canon-sample.txt"),
		);

		await page.request.post(`/api/canon/books/${bookId}/extract/start`);
		await expect
			.poll(
				async () => {
					const v = (await (
						await page.request.get(`/api/canon/books/${bookId}/extract`)
					).json()) as {
						extraction: { status: string; failedChapters: number };
					};
					return `${v.extraction.status}:${v.extraction.failedChapters}`;
				},
				{ timeout: 60_000 },
			)
			.toBe("failed:1");
		const detail = (await (
			await page.request.get(`/api/canon/books/${bookId}`)
		).json()) as { chapters: readonly { id: string; ordinal: number }[] };
		const second = detail.chapters.find((c) => c.ordinal === 3);
		await page.request.post(
			`/api/canon/books/${bookId}/chapters/${second?.id}/extract`,
			{ data: { mode: "resume" } },
		);
		await expect
			.poll(
				async () => {
					const v = (await (
						await page.request.get(`/api/canon/books/${bookId}/extract`)
					).json()) as { extraction: { status: string } };
					return v.extraction.status;
				},
				{ timeout: 60_000 },
			)
			.toBe("done");

		// 全书汇编：实体页、事件轨道与世界索引。
		const compiled = await page.request.post(
			`/api/canon/books/${bookId}/compile`,
		);
		expect([200, 202]).toContain(compiled.status());
		await expect
			.poll(
				async () => {
					const v = (await (
						await page.request.get(`/api/canon/books/${bookId}/compiled`)
					).json()) as { compilation: { status: string } };
					return v.compilation.status;
				},
				{ timeout: 90_000 },
			)
			.toBe("done");

		const full = (await (
			await page.request.get(`/api/canon/books/${bookId}/compiled`)
		).json()) as {
			entities: readonly { name: string }[];
			events: readonly { title: string; isTurningPoint: boolean }[];
		};
		expect(full.entities.length).toBeGreaterThan(0);
		expect(full.events.some((ev) => ev.isTurningPoint)).toBe(true);

		// 按章节游标切片：世界索引只在这一步生成，早期不含后期出场的实体。
		const early = (await (
			await page.request.get(
				`/api/canon/books/${bookId}/compiled?upToChapter=1`,
			)
		).json()) as { worldIndex: { lines: readonly { name: string }[] } | null };
		expect(early.worldIndex).not.toBeNull();
		expect(early.worldIndex?.lines.length ?? 0).toBeGreaterThan(0);

		// 导出：默认不含原文。
		const exported = await page.request.get(
			`/api/canon/books/${bookId}/export?includeText=0`,
		);
		expect(exported.status()).toBe(200);
		const pkg = (await exported.json()) as {
			book: { hasText: boolean };
			chapters: readonly { paragraphs?: readonly string[] }[];
			entities: readonly { name: string }[];
		};
		// `book.hasText` 是这本书自己有没有原文，与本次导出是否带原文无关；
		// 是否带原文只看章节里有没有 `paragraphs`。
		expect(pkg.chapters.every((c) => c.paragraphs === undefined)).toBe(true);
		expect(pkg.entities.length).toBeGreaterThan(0);

		// 导入他人原著包：直接是已汇编状态，不再重抽。
		const reimported = await page.request.post("/api/canon/packages/import", {
			data: { package: pkg },
		});
		expect([200, 201]).toContain(reimported.status());
		const reimportedBody = (await reimported.json()) as {
			book: { id: string; status: string };
		};
		expect(reimportedBody.book.status).toBe("extracted");
		const recompiled = (await (
			await page.request.get(
				`/api/canon/books/${reimportedBody.book.id}/compiled`,
			)
		).json()) as {
			compilation: { status: string };
			entities: readonly { name: string }[];
		};
		expect(recompiled.entities.length).toBeGreaterThan(0);

		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.canonShelfPanel)).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});
});
