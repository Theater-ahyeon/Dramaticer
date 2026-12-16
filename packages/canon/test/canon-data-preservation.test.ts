import type {
	LlmClient,
	LlmRequest,
	LlmResult,
	StoryStore,
} from "@dramaticer/core";
import type { CanonPackage } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	CanonExtractionWorker,
	canonStore,
	extractCanonChapter,
	importCanonPackage,
	runCanonBookExtraction,
} from "../src/index.js";
import { handleCanonExtractBookRoute } from "../src/routes-extract.js";
import { openTempStore } from "./temp-store.js";

function result(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-background",
		channel: "fake",
		usage: {
			promptTokens: 10,
			completionTokens: 5,
			totalTokens: 15,
			reasoningTokens: null,
			cachedTokens: null,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
}

function emptyClient(): LlmClient {
	return {
		async complete(_request: LlmRequest): Promise<LlmResult> {
			return result(JSON.stringify({ events: [], voices: [], facts: [] }));
		},
	};
}

function noTextPackage(): CanonPackage {
	return {
		format: "dramaticer-canon-package",
		version: 1,
		exportedAt: "2026-12-16T00:00:00.000Z",
		book: {
			title: "无原文包",
			filename: "pack.json",
			encoding: "utf-8",
			charCount: 20,
			chapterCount: 2,
			hasText: false,
		},
		chapters: [
			{
				ordinal: 1,
				volumeTitle: null,
				title: "第一章",
				kind: "chapter",
				charCount: 12,
				paragraphCount: 3,
			},
			{
				ordinal: 2,
				volumeTitle: null,
				title: "第二章",
				kind: "chapter",
				charCount: 8,
				paragraphCount: 2,
			},
		],
		entities: [],
		events: [
			{
				chapterOrdinal: 2,
				seq: 1,
				title: "包事件",
				summary: "摘要",
				digest: "第一句。第二句。第三句。",
				participants: ["甲"],
				location: null,
				timeText: null,
				paragraphStart: 1,
				paragraphEnd: 2,
				isInterlude: false,
				timelineOrder: 2,
				isTurningPoint: false,
			},
		],
		voices: [
			{
				chapterOrdinal: 2,
				ordinal: 1,
				character: "甲",
				kind: "speech",
				text: "包话术",
			},
		],
		facts: [
			{
				chapterOrdinal: 2,
				entityName: "甲",
				aliases: [],
				entityKind: "人物",
				fact: "包事实",
			},
		],
	};
}

function snapshotBook(store: StoryStore, bookId: string): unknown {
	const db = store.extensionDb;
	const all = (sql: string) => db.prepare(sql).all(bookId);
	return {
		events: all(
			"SELECT id, book_id, chapter_id, chapter_ordinal, seq, title, paragraph_start, paragraph_end FROM canon_events WHERE book_id = ? ORDER BY id",
		),
		voices: all(
			"SELECT id, book_id, chapter_id, chapter_ordinal, ordinal, character, text FROM canon_voices WHERE book_id = ? ORDER BY id",
		),
		facts: all(
			"SELECT id, book_id, chapter_id, chapter_ordinal, entity_name, fact FROM canon_facts WHERE book_id = ? ORDER BY id",
		),
		chapterExtractions: all(
			"SELECT chapter_id, book_id, chapter_ordinal, status, chunks, last_error, tokens FROM canon_chapter_extractions WHERE book_id = ? ORDER BY chapter_id",
		),
		chapters: all(
			"SELECT id, ordinal, title, paragraphs, paragraph_count, char_count FROM canon_chapters WHERE book_id = ? ORDER BY ordinal",
		),
	};
}

function fakeResponse(): {
	readonly res: import("node:http").ServerResponse;
	readonly state: { status: number; body: string };
} {
	const state = { status: 0, body: "" };
	const res = {
		writeHead(status: number) {
			state.status = status;
		},
		end(chunk?: string | Buffer) {
			if (chunk !== undefined) state.body += String(chunk);
		},
	};
	return {
		res: res as unknown as import("node:http").ServerResponse,
		state,
	};
}

function bindStoryToEvent(
	store: StoryStore,
	input: {
		readonly bookId: string;
		readonly eventId: number;
		readonly chapterOrdinal: number;
	},
): { readonly storyId: string; readonly nodeId: string } {
	const story = store.createStory({ title: "续抽绑定故事" });
	const node = store.appendNode({
		storyId: story.id,
		parentId: null,
		role: "assistant",
		raw: "开局楼层",
	});
	store.setHead(story.id, node.id);
	const canon = canonStore(store);
	canon.saveStoryCanonBinding({
		storyId: story.id,
		bookId: input.bookId,
		startEventId: input.eventId,
		startChapterOrdinal: input.chapterOrdinal,
		identityKind: "custom",
		playerEntityName: "旅人",
		playerPage: null,
	});
	canon.saveCanonCursor({
		storyId: story.id,
		nodeId: node.id,
		eventId: input.eventId,
		eventOrdinal: 1,
		chapterOrdinal: input.chapterOrdinal,
	});
	return { storyId: story.id, nodeId: node.id };
}

function makeTextBook(
	store: StoryStore,
	chapters: readonly (readonly string[])[],
): { bookId: string; chapterIds: readonly string[] } {
	const canon = canonStore(store);
	const created = canon.createCanonBook({
		title: "有原文书",
		encoding: "utf-8",
		chapters: chapters.map((paragraphs, index) => ({
			volumeTitle: null,
			title: `第 ${index + 1} 章`,
			kind: "chapter" as const,
			paragraphs,
		})),
	});
	return {
		bookId: created.book.id,
		chapterIds: created.chapters.map((chapter) => chapter.id),
	};
}

function markStaleExtraction(
	store: StoryStore,
	bookId: string,
	chapterId: string,
	chapterOrdinal: number,
	chunks = "[]",
): void {
	store.extensionDb
		.prepare(
			`INSERT INTO canon_chapter_extractions
			(chapter_id, book_id, chapter_ordinal, status, chunks, last_error, tokens, updated_at)
			VALUES (?, ?, ?, 'done', ?, NULL, 0, '2026-01-01T00:00:00.000Z')`,
		)
		.run(chapterId, bookId, chapterOrdinal, chunks);
}

function insertChapterEvent(
	store: StoryStore,
	input: {
		readonly bookId: string;
		readonly chapterId: string;
		readonly chapterOrdinal: number;
		readonly title: string;
		readonly paragraphStart: number;
		readonly paragraphEnd: number;
	},
): void {
	store.extensionDb
		.prepare(
			`INSERT INTO canon_events
			(book_id, chapter_id, chapter_ordinal, seq, title, summary, digest,
			 paragraph_start, paragraph_end, created_at)
			VALUES (?, ?, ?, 1, ?, '摘要', '第一句。', ?, ?, '2026-01-01T00:00:00.000Z')`,
		)
		.run(
			input.bookId,
			input.chapterId,
			input.chapterOrdinal,
			input.title,
			input.paragraphStart,
			input.paragraphEnd,
		);
}

function chunkRangeFromRequest(request: LlmRequest): {
	readonly start: number;
	readonly end: number;
} {
	const user =
		request.messages.find((message) => message.role === "user")?.content ?? "";
	const block = /<块 段落="(\d+)-(\d+)">/.exec(user);
	if (block === null) throw new Error("提示词里没有块范围");
	return { start: Number(block[1]), end: Number(block[2]) };
}

function chapterOrdinalFromRequest(request: LlmRequest): number {
	const user =
		request.messages.find((message) => message.role === "user")?.content ?? "";
	const chapter = /<本章 序号="(\d+)" 标题="[^"]*">/.exec(user);
	return Number(chapter?.[1] ?? "0");
}

function extractionTextFor(request: LlmRequest): string {
	const range = chunkRangeFromRequest(request);
	return JSON.stringify({
		events: [
			{
				title: `事件 ${range.start}`,
				summary: "摘要",
				digest: "第一句。第二句。",
				participants: ["少年"],
				location: null,
				time: null,
				paragraphStart: range.start,
				paragraphEnd: range.end,
				isInterlude: false,
			},
		],
		voices: [
			{
				character: "少年",
				kind: "thought",
				text: `少年心声 ${range.start}`,
			},
		],
		facts: [
			{
				name: "少年",
				aliases: [],
				kind: "人物",
				fact: `少年事实 ${range.start}`,
			},
		],
	});
}

describe("原著数据保留复验", () => {
	it("无原文导入包拒绝整书抽取与单章 resume，已有结果与进度原样保留", async () => {
		const { store } = openTempStore();
		const canon = canonStore(store);
		const imported = canon.importCanonPackage(noTextPackage());
		const chapter2 = imported.chapters[1];
		expect(chapter2).toBeDefined();
		const before = snapshotBook(store, imported.book.id);

		await expect(
			runCanonBookExtraction({
				store,
				client: emptyClient(),
				model: "fake-background",
				bookId: imported.book.id,
			}),
		).rejects.toThrow(/不含原文/);
		expect(snapshotBook(store, imported.book.id)).toEqual(before);

		await expect(
			extractCanonChapter({
				store,
				client: emptyClient(),
				model: "fake-background",
				bookId: imported.book.id,
				chapterId: chapter2?.id ?? "",
				mode: "resume",
			}),
		).rejects.toThrow(/不含原文/);
		expect(snapshotBook(store, imported.book.id)).toEqual(before);
	});

	it("无原文导入包合并使用可信段落/字数计数并顺延下一章事件偏移", () => {
		const { store } = openTempStore();
		const canon = canonStore(store);
		const imported = canon.importCanonPackage(noTextPackage());
		const chapter1 = imported.chapters[0];
		expect(chapter1).toBeDefined();
		const merged = canon.mergeCanonChapterWithNext(
			imported.book.id,
			chapter1?.id ?? "",
		);
		expect(merged?.paragraphCount).toBe(5);
		expect(merged?.charCount).toBe(20);
		const events = canon.listCanonEvents(imported.book.id);
		expect(events).toHaveLength(1);
		expect(events[0]?.paragraphStart).toBe(4);
		expect(events[0]?.paragraphEnd).toBe(5);
		expect(events[0]?.chapterOrdinal).toBe(1);
		expect(canon.listCanonVoices(imported.book.id)).toHaveLength(1);
		expect(canon.listCanonFacts(imported.book.id)).toHaveLength(1);
	});

	it("整书抽取入队前不清空过期章结果，二次预检失败也保持原结果与进度", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["a1", "a2", "a3"],
			["b1", "b2"],
		]);
		const chapterA = chapterIds[0] ?? "";
		markStaleExtraction(store, bookId, chapterA, 1);
		insertChapterEvent(store, {
			bookId,
			chapterId: chapterA,
			chapterOrdinal: 1,
			title: "过期章事件",
			paragraphStart: 1,
			paragraphEnd: 2,
		});
		const before = snapshotBook(store, bookId);
		let started = 0;
		const worker = new CanonExtractionWorker({
			store,
			runtime: {
				get: async () => ({ client: emptyClient(), model: "fake-background" }),
			},
			log: () => {
				started += 1;
			},
		});
		await worker.pause();
		const io = fakeResponse();
		await handleCanonExtractBookRoute(
			io.res,
			new URL(`http://localhost/api/canon/books/${bookId}/extract/start`),
			"POST",
			{ store, maxJsonBodyBytes: 1024 * 1024, worker },
			bookId,
			["canon", "books", bookId, "extract", "start"],
		);
		expect(io.state.status).toBe(202);
		expect(snapshotBook(store, bookId)).toEqual(before);
		await worker.close();
		expect(started).toBe(0);
	});

	it("抽取挂起时拆分当前章，迟到的模型结果不写入越界段落", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["p1", "p2", "p3", "p4"],
		]);
		const chapterId = chapterIds[0] ?? "";
		markStaleExtraction(store, bookId, chapterId, 1);
		const gate = Promise.withResolvers<string>();
		const requestStarted = Promise.withResolvers<void>();
		const client: LlmClient = {
			async complete(): Promise<LlmResult> {
				requestStarted.resolve();
				return result(await gate.promise);
			},
		};
		canonStore(store).ensureCanonExtraction(bookId);
		canonStore(store).markCanonExtractionRunning(bookId, "fake-background");
		const pending = extractCanonChapter({
			store,
			client,
			model: "fake-background",
			bookId,
			chapterId,
			mode: "resume",
		});
		await requestStarted.promise;
		canonStore(store).splitCanonChapter(bookId, chapterId, 2);
		gate.resolve(
			JSON.stringify({
				events: [
					{
						title: "迟到的后半事件",
						summary: "摘要",
						digest: "第一句。",
						participants: [],
						location: null,
						time: null,
						paragraphStart: 3,
						paragraphEnd: 4,
						isInterlude: false,
					},
				],
				voices: [],
				facts: [],
			}),
		);
		await pending;

		const canon = canonStore(store);
		const chapters = canon.listCanonChapterRecords(bookId);
		expect(chapters).toHaveLength(2);
		for (const chapter of chapters) {
			for (const event of canon.listCanonEvents(bookId, {
				chapterId: chapter.id,
			})) {
				expect(event.paragraphStart).toBeGreaterThanOrEqual(1);
				expect(event.paragraphEnd).toBeLessThanOrEqual(
					chapter.paragraphs.length,
				);
				expect(event.chapterOrdinal).toBe(chapter.ordinal);
			}
		}
		expect(canon.listCanonEvents(bookId)).toHaveLength(0);
	});

	it("失败对照：首章成功次章失败保留旧结果与可见进度，重试不重复发布", async () => {
		const { store } = openTempStore();
		const { bookId } = makeTextBook(store, [
			["少年推门。", "少年抬头。"],
			["少年坐下。", "少年离开。"],
		]);
		let firstCalls = 0;
		const firstClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				firstCalls += 1;
				if (chapterOrdinalFromRequest(request) === 2) {
					throw new Error("次章模型故意失败");
				}
				return result(extractionTextFor(request));
			},
		};
		const first = await runCanonBookExtraction({
			store,
			client: firstClient,
			model: "fake-background",
			bookId,
		});
		expect(firstCalls).toBe(2);
		expect(first.status).toBe("failed");
		expect(first.doneChapters).toBe(1);
		expect(first.failedChapters).toBe(1);
		const canon = canonStore(store);
		const chapters = canon.listCanonChapterRecords(bookId);
		const firstChapterId = chapters[0]?.id ?? "";
		const secondChapterId = chapters[1]?.id ?? "";
		const firstChapterEvents = canon.listCanonEvents(bookId, {
			chapterId: firstChapterId,
		});
		expect(firstChapterEvents).toHaveLength(1);
		const keptEventId = firstChapterEvents[0]?.id;
		expect(
			canon.listCanonVoices(bookId, { chapterId: firstChapterId }),
		).toHaveLength(1);
		expect(
			canon.listCanonFacts(bookId, { chapterId: firstChapterId }),
		).toHaveLength(1);
		expect(canon.getCanonChapterExtraction(firstChapterId)?.status).toBe(
			"done",
		);
		const failedExtraction = canon.getCanonChapterExtraction(secondChapterId);
		expect(failedExtraction?.status).toBe("failed");
		expect(failedExtraction?.lastError).toContain("次章模型故意失败");

		let retryCalls = 0;
		const retryClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				retryCalls += 1;
				return result(extractionTextFor(request));
			},
		};
		const retried = await runCanonBookExtraction({
			store,
			client: retryClient,
			model: "fake-background",
			bookId,
		});
		expect(retryCalls).toBe(1);
		expect(retried.status).toBe("done");
		expect(retried.doneChapters).toBe(2);
		expect(
			canon.listCanonEvents(bookId, { chapterId: firstChapterId }),
		).toHaveLength(1);
		expect(
			canon.listCanonEvents(bookId, { chapterId: firstChapterId })[0]?.id,
		).toBe(keptEventId);
		expect(
			canon.listCanonEvents(bookId, { chapterId: secondChapterId }),
		).toHaveLength(1);
		expect(canon.listCanonEvents(bookId)).toHaveLength(2);
		expect(canon.listCanonVoices(bookId)).toHaveLength(2);
		expect(canon.listCanonFacts(bookId)).toHaveLength(2);
	});

	it("成功对照：同一输入完整成功且重跑不重复发布", async () => {
		const { store } = openTempStore();
		const { bookId } = makeTextBook(store, [
			["少年推门。", "少年抬头。"],
			["少年坐下。", "少年离开。"],
		]);
		let calls = 0;
		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				calls += 1;
				return result(extractionTextFor(request));
			},
		};
		const first = await runCanonBookExtraction({
			store,
			client,
			model: "fake-background",
			bookId,
		});
		expect(calls).toBe(2);
		expect(first.status).toBe("done");
		expect(first.doneChapters).toBe(2);
		expect(first.failedChapters).toBe(0);
		const canon = canonStore(store);
		expect(canon.listCanonEvents(bookId)).toHaveLength(2);
		expect(canon.listCanonVoices(bookId)).toHaveLength(2);
		expect(canon.listCanonFacts(bookId)).toHaveLength(2);
		const eventIds = canon.listCanonEvents(bookId).map((event) => event.id);

		let rerunCalls = 0;
		const second = await runCanonBookExtraction({
			store,
			client: {
				async complete(): Promise<LlmResult> {
					rerunCalls += 1;
					throw new Error("已完成的章节不应再次调用模型");
				},
			},
			model: "fake-background",
			bookId,
		});
		expect(rerunCalls).toBe(0);
		expect(second.status).toBe("done");
		expect(canon.listCanonEvents(bookId).map((event) => event.id)).toEqual(
			eventIds,
		);
		expect(canon.listCanonEvents(bookId)).toHaveLength(2);
		expect(canon.listCanonVoices(bookId)).toHaveLength(2);
		expect(canon.listCanonFacts(bookId)).toHaveLength(2);
	});

	it("裁定：拆分后完整成功覆盖的新范围各保留进度行且结果为空的块也保留", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["p1", "p2", "p3", "p4"],
		]);
		const chapterId = chapterIds[0] ?? "";
		const canon = canonStore(store);
		canon.ensureCanonExtraction(bookId);
		canon.markCanonExtractionRunning(bookId, "fake-background");
		await extractCanonChapter({
			store,
			client: emptyClient(),
			model: "fake-background",
			bookId,
			chapterId,
			mode: "resume",
		});
		canon.splitCanonChapter(bookId, chapterId, 2);
		const chapters = canon.listCanonChapterRecords(bookId);
		expect(chapters).toHaveLength(2);
		for (const chapter of chapters) {
			const extraction = canon.getCanonChapterExtraction(chapter.id);
			expect(
				extraction,
				`第 ${chapter.ordinal} 章应有与拆分后段落对应的抽取进度行`,
			).not.toBeNull();
			if (extraction === null) continue;
			expect(extraction.status).toBe("done");
			expect(extraction.chunks).toHaveLength(1);
			expect(extraction.chunks[0]).toMatchObject({
				startParagraph: 1,
				endParagraph: chapter.paragraphCount,
				status: "done",
			});
		}
	});

	it("裁定：拆分后完整覆盖的绑定章 resume 零调用且事件与游标不变", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["p1", "p2", "p3", "p4"],
		]);
		const chapterId = chapterIds[0] ?? "";
		const canon = canonStore(store);
		canon.ensureCanonExtraction(bookId);
		canon.markCanonExtractionRunning(bookId, "fake-background");
		let calls = 0;
		await extractCanonChapter({
			store,
			client: {
				async complete(request: LlmRequest): Promise<LlmResult> {
					calls += 1;
					const range = chunkRangeFromRequest(request);
					return result(
						JSON.stringify({
							events: [
								{
									title: "后半绑定事件",
									summary: "摘要",
									digest: "第一句。",
									participants: [],
									location: null,
									time: null,
									paragraphStart: range.end - 1,
									paragraphEnd: range.end,
									isInterlude: false,
								},
							],
							voices: [],
							facts: [],
						}),
					);
				},
			},
			model: "fake-background",
			bookId,
			chapterId,
			mode: "resume",
		});
		expect(calls).toBe(1);
		const originalEvent = canon.listCanonEvents(bookId)[0];
		expect(originalEvent).toBeDefined();
		if (originalEvent === undefined) return;
		const { storyId, nodeId } = bindStoryToEvent(store, {
			bookId,
			eventId: originalEvent.id,
			chapterOrdinal: 1,
		});
		const split = canon.splitCanonChapter(bookId, chapterId, 2);
		const second = split?.second;
		expect(second).toBeDefined();
		if (second === undefined) return;
		const eventInSecond = canon.listCanonEvents(bookId, {
			chapterId: second.id,
		});
		expect(eventInSecond).toHaveLength(1);
		const boundEventId = eventInSecond[0]?.id;
		expect(boundEventId).toBe(originalEvent.id);

		let resumeCalls = 0;
		await expect(
			extractCanonChapter({
				store,
				client: {
					async complete(): Promise<LlmResult> {
						resumeCalls += 1;
						throw new Error("完整覆盖不应再调用模型");
					},
				},
				model: "fake-background",
				bookId,
				chapterId: second.id,
				mode: "resume",
			}),
		).resolves.toBeDefined();
		expect(resumeCalls).toBe(0);
		expect(
			canon.listCanonEvents(bookId, { chapterId: second.id }),
		).toHaveLength(1);
		expect(canon.getStoryCanonBinding(storyId)?.startEventId).toBe(
			boundEventId,
		);
		expect(canon.getCanonCursor(storyId, nodeId)?.eventId).toBe(boundEventId);
	});

	it("裁定：拆分后整书抽取零调用，事件、绑定与游标全部保留", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["少年一", "少年二", "少年三", "少年四"],
		]);
		const chapterId = chapterIds[0] ?? "";
		const canon = canonStore(store);
		canon.ensureCanonExtraction(bookId);
		canon.markCanonExtractionRunning(bookId, "fake-background");
		await extractCanonChapter({
			store,
			client: {
				async complete(request: LlmRequest): Promise<LlmResult> {
					const range = chunkRangeFromRequest(request);
					return result(
						JSON.stringify({
							events: [
								{
									title: "后半绑定事件",
									summary: "摘要",
									digest: "第一句。",
									participants: [],
									location: null,
									time: null,
									paragraphStart: range.end - 1,
									paragraphEnd: range.end,
									isInterlude: false,
								},
							],
							voices: [],
							facts: [],
						}),
					);
				},
			},
			model: "fake-background",
			bookId,
			chapterId,
			mode: "resume",
		});
		const originalEvent = canon.listCanonEvents(bookId)[0];
		expect(originalEvent).toBeDefined();
		if (originalEvent === undefined) return;
		const { storyId, nodeId } = bindStoryToEvent(store, {
			bookId,
			eventId: originalEvent.id,
			chapterOrdinal: 1,
		});
		const split = canon.splitCanonChapter(bookId, chapterId, 2);
		const second = split?.second;
		expect(second).toBeDefined();
		if (second === undefined) return;

		let calls = 0;
		const retryClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				calls += 1;
				return result(extractionTextFor(request));
			},
		};
		const ran = await runCanonBookExtraction({
			store,
			client: retryClient,
			model: "fake-background",
			bookId,
		});
		expect(calls).toBe(0);
		expect(ran.doneChapters).toBe(2);
		expect(ran.status).toBe("done");
		const firstEvents = canon.listCanonEvents(bookId, {
			chapterId: chapterId,
		});
		expect(firstEvents).toHaveLength(0);
		const secondEvents = canon.listCanonEvents(bookId, {
			chapterId: second.id,
		});
		expect(secondEvents).toHaveLength(1);
		expect(secondEvents[0]?.id).toBe(originalEvent.id);
		expect(secondEvents[0]?.title).toBe("后半绑定事件");
		expect(canon.listCanonVoices(bookId)).toHaveLength(0);
		expect(canon.listCanonFacts(bookId)).toHaveLength(0);
		expect(canon.getStoryCanonBinding(storyId)?.startEventId).toBe(
			originalEvent.id,
		);
		expect(canon.getCanonCursor(storyId, nodeId)?.eventId).toBe(
			originalEvent.id,
		);
	});

	it("裁定：合并后重试请求只含原失败段，完整成功后再 resume 零调用", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["少年推门。"],
			["少年坐下。"],
		]);
		const firstChapterId = chapterIds[0] ?? "";
		const canon = canonStore(store);
		let firstCalls = 0;
		const first = await runCanonBookExtraction({
			store,
			client: {
				async complete(request: LlmRequest): Promise<LlmResult> {
					firstCalls += 1;
					if (chapterOrdinalFromRequest(request) === 2) {
						throw new Error("第二块模型故意失败");
					}
					return result(extractionTextFor(request));
				},
			},
			model: "fake-background",
			bookId,
		});
		expect(firstCalls).toBe(2);
		expect(first.status).toBe("failed");
		const firstChapterEvents = canon.listCanonEvents(bookId, {
			chapterId: firstChapterId,
		});
		expect(firstChapterEvents).toHaveLength(1);
		const keptEventId = firstChapterEvents[0]?.id;
		expect(keptEventId).toBeDefined();
		if (keptEventId === undefined) return;
		const { storyId } = bindStoryToEvent(store, {
			bookId,
			eventId: keptEventId,
			chapterOrdinal: 1,
		});
		const merged = canon.mergeCanonChapterWithNext(bookId, firstChapterId);
		expect(merged?.paragraphCount).toBe(2);

		let retryCalls = 0;
		const retryRanges: { readonly start: number; readonly end: number }[] = [];
		const retryPrompts: string[] = [];
		const retried = await runCanonBookExtraction({
			store,
			client: {
				async complete(request: LlmRequest): Promise<LlmResult> {
					retryCalls += 1;
					retryRanges.push(chunkRangeFromRequest(request));
					retryPrompts.push(
						request.messages.find((message) => message.role === "user")
							?.content ?? "",
					);
					return result(extractionTextFor(request));
				},
			},
			model: "fake-background",
			bookId,
		});
		expect(retried.status).toBe("done");
		expect(retryCalls).toBe(1);
		expect(retryRanges).toEqual([{ start: 2, end: 2 }]);
		expect(retryPrompts[0]).not.toContain("少年推门。");
		const eventsAfter = canon.listCanonEvents(bookId, {
			chapterId: firstChapterId,
		});
		expect(eventsAfter.some((event) => event.id === keptEventId)).toBe(true);
		expect(eventsAfter.length).toBeGreaterThanOrEqual(2);
		expect(canon.getStoryCanonBinding(storyId)?.startEventId).toBe(keptEventId);

		let repeatCalls = 0;
		const repeated = await runCanonBookExtraction({
			store,
			client: {
				async complete(): Promise<LlmResult> {
					repeatCalls += 1;
					throw new Error("完整成功后的第二次 resume 不应发请求");
				},
			},
			model: "fake-background",
			bookId,
		});
		expect(repeatCalls).toBe(0);
		expect(repeated.status).toBe("done");
		expect(
			canon.listCanonEvents(bookId, { chapterId: firstChapterId }),
		).toHaveLength(eventsAfter.length);
	});

	it("裁定：拆分缺口章每个未完成范围精确一次调用，请求只含该范围，重复 resume 零调用", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["少年一", "少年二", "少年三", "少年四"],
		]);
		const chapterId = chapterIds[0] ?? "";
		const canon = canonStore(store);
		canon.ensureCanonExtraction(bookId);
		canon.markCanonExtractionRunning(bookId, "fake-background");
		canon.ensureCanonChapterExtraction(bookId, chapterId, {
			chapterOrdinal: 1,
			chunks: [
				{
					index: 0,
					startParagraph: 1,
					endParagraph: 2,
					charCount: 6,
				},
				{
					index: 1,
					startParagraph: 3,
					endParagraph: 4,
					charCount: 6,
				},
			],
		});
		canon.setCanonChapterExtraction(bookId, chapterId, {
			status: "failed",
			chunks: [
				{
					index: 0,
					startParagraph: 1,
					endParagraph: 2,
					charCount: 6,
					status: "done",
					error: null,
					tokens: 15,
				},
				{
					index: 1,
					startParagraph: 3,
					endParagraph: 4,
					charCount: 6,
					status: "failed",
					error: "上次失败",
					tokens: 0,
				},
			],
			lastError: "上次失败",
			tokens: 15,
		});
		const split = canon.splitCanonChapter(bookId, chapterId, 2);
		const second = split?.second;
		expect(second).toBeDefined();
		if (second === undefined) return;

		let calls = 0;
		const ranges: { readonly start: number; readonly end: number }[] = [];
		const prompts: string[] = [];
		const ran = await runCanonBookExtraction({
			store,
			client: {
				async complete(request: LlmRequest): Promise<LlmResult> {
					calls += 1;
					ranges.push(chunkRangeFromRequest(request));
					prompts.push(
						request.messages.find((message) => message.role === "user")
							?.content ?? "",
					);
					return result(extractionTextFor(request));
				},
			},
			model: "fake-background",
			bookId,
		});
		expect(calls).toBe(1);
		expect(ranges).toEqual([{ start: 1, end: 2 }]);
		expect(prompts[0]).toContain("少年三");
		expect(prompts[0]).not.toContain("少年一");
		expect(ran.doneChapters).toBe(2);
		expect(ran.status).toBe("done");
		expect(canon.listCanonEvents(bookId, { chapterId })).toHaveLength(0);
		const secondEvents = canon.listCanonEvents(bookId, {
			chapterId: second.id,
		});
		expect(secondEvents).toHaveLength(1);
		expect(secondEvents[0]).toMatchObject({
			paragraphStart: 1,
			paragraphEnd: 2,
		});
		expect(canon.listCanonVoices(bookId)).toHaveLength(1);
		expect(canon.listCanonFacts(bookId)).toHaveLength(1);

		const eventsBeforeRepeat = canon.listCanonEvents(bookId);
		const voicesBeforeRepeat = canon.listCanonVoices(bookId);
		const factsBeforeRepeat = canon.listCanonFacts(bookId);
		let repeatCalls = 0;
		const repeated = await runCanonBookExtraction({
			store,
			client: {
				async complete(): Promise<LlmResult> {
					repeatCalls += 1;
					throw new Error("重复 resume 不应发请求");
				},
			},
			model: "fake-background",
			bookId,
		});
		expect(repeatCalls).toBe(0);
		expect(repeated.status).toBe("done");
		expect(canon.listCanonEvents(bookId)).toEqual(eventsBeforeRepeat);
		expect(canon.listCanonVoices(bookId)).toEqual(voicesBeforeRepeat);
		expect(canon.listCanonFacts(bookId)).toEqual(factsBeforeRepeat);
	});

	it("裁定：同一范围保留事件与新内容事件并存，保留事件身份与绑定不变", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [["少年一", "少年二"]]);
		const chapterId = chapterIds[0] ?? "";
		const canon = canonStore(store);
		canon.ensureCanonExtraction(bookId);
		canon.markCanonExtractionRunning(bookId, "fake-background");
		await extractCanonChapter({
			store,
			client: {
				async complete(): Promise<LlmResult> {
					return result(
						JSON.stringify({
							events: [
								{
									title: "保留事件",
									summary: "摘要",
									digest: "第一句。",
									participants: [],
									location: null,
									time: null,
									paragraphStart: 1,
									paragraphEnd: 2,
									isInterlude: false,
								},
							],
							voices: [],
							facts: [],
						}),
					);
				},
			},
			model: "fake-background",
			bookId,
			chapterId,
			mode: "resume",
		});
		const kept = canon.listCanonEvents(bookId)[0];
		expect(kept).toBeDefined();
		if (kept === undefined) return;
		const { storyId, nodeId } = bindStoryToEvent(store, {
			bookId,
			eventId: kept.id,
			chapterOrdinal: 1,
		});
		canon.setCanonChapterExtraction(bookId, chapterId, {
			status: "running",
			chunks: [
				{
					index: 0,
					startParagraph: 1,
					endParagraph: 2,
					charCount: 6,
					status: "pending",
					error: null,
					tokens: 0,
				},
			],
			lastError: null,
			tokens: 0,
		});

		let calls = 0;
		const ranges: { readonly start: number; readonly end: number }[] = [];
		await extractCanonChapter({
			store,
			client: {
				async complete(request: LlmRequest): Promise<LlmResult> {
					calls += 1;
					ranges.push(chunkRangeFromRequest(request));
					return result(extractionTextFor(request));
				},
			},
			model: "fake-background",
			bookId,
			chapterId,
			mode: "resume",
		});
		expect(calls).toBe(1);
		expect(ranges).toEqual([{ start: 1, end: 2 }]);
		const events = canon.listCanonEvents(bookId);
		expect(events).toHaveLength(2);
		const preserved = events.find((event) => event.id === kept.id);
		expect(preserved).toMatchObject({
			id: kept.id,
			title: "保留事件",
			digest: "第一句。",
			participants: [],
			paragraphStart: 1,
			paragraphEnd: 2,
		});
		const added = events.find((event) => event.id !== kept.id);
		expect(added).toMatchObject({
			title: "事件 1",
			digest: "第一句。第二句。",
			participants: ["少年"],
			paragraphStart: 1,
			paragraphEnd: 2,
		});
		expect(canon.listCanonVoices(bookId)).toHaveLength(1);
		expect(canon.listCanonFacts(bookId)).toHaveLength(1);
		expect(canon.getStoryCanonBinding(storyId)?.startEventId).toBe(kept.id);
		expect(canon.getCanonCursor(storyId, nodeId)?.eventId).toBe(kept.id);

		const eventsBeforeRepeat = canon.listCanonEvents(bookId);
		let repeatCalls = 0;
		await extractCanonChapter({
			store,
			client: {
				async complete(): Promise<LlmResult> {
					repeatCalls += 1;
					throw new Error("完整成功后的重复 resume 不应发请求");
				},
			},
			model: "fake-background",
			bookId,
			chapterId,
			mode: "resume",
		});
		expect(repeatCalls).toBe(0);
		expect(canon.listCanonEvents(bookId)).toEqual(eventsBeforeRepeat);
		expect(canon.listCanonVoices(bookId)).toHaveLength(1);
		expect(canon.listCanonFacts(bookId)).toHaveLength(1);
	});

	it("抽取挂起时拆分更前章，迟到结果不写入过期章号", async () => {
		const { store } = openTempStore();
		const { bookId, chapterIds } = makeTextBook(store, [
			["a1", "a2"],
			["b1", "b2", "b3"],
		]);
		const chapterA = chapterIds[0] ?? "";
		const chapterB = chapterIds[1] ?? "";
		markStaleExtraction(store, bookId, chapterB, 2);
		const gate = Promise.withResolvers<string>();
		const requestStarted = Promise.withResolvers<void>();
		const client: LlmClient = {
			async complete(): Promise<LlmResult> {
				requestStarted.resolve();
				return result(await gate.promise);
			},
		};
		canonStore(store).ensureCanonExtraction(bookId);
		canonStore(store).markCanonExtractionRunning(bookId, "fake-background");
		const pending = extractCanonChapter({
			store,
			client,
			model: "fake-background",
			bookId,
			chapterId: chapterB,
			mode: "resume",
		});
		await requestStarted.promise;
		canonStore(store).splitCanonChapter(bookId, chapterA, 1);
		gate.resolve(
			JSON.stringify({
				events: [
					{
						title: "跨章迟到事件",
						summary: "摘要",
						digest: "第一句。",
						participants: [],
						location: null,
						time: null,
						paragraphStart: 1,
						paragraphEnd: 1,
						isInterlude: false,
					},
				],
				voices: [],
				facts: [],
			}),
		);
		await pending;

		const canon = canonStore(store);
		const chapters = canon.listCanonChapterRecords(bookId);
		const currentB = chapters.find((chapter) => chapter.id === chapterB);
		expect(currentB?.ordinal).toBe(3);
		const events = canon.listCanonEvents(bookId);
		expect(events).toHaveLength(0);
		for (const event of events) {
			expect(event.chapterOrdinal).toBe(currentB?.ordinal);
		}
	});
});
