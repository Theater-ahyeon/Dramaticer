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
