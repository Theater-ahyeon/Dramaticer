import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	LlmClient,
	LlmRequest,
	LlmResult,
	StoryStore,
} from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import {
	CanonChapterInUseError,
	beginCanonExtraction,
	canonStore,
	extractCanonChapter,
} from "../src/index.js";
import {
	handleCanonBookItem,
	handleCanonChapterMutation,
} from "../src/routes-books.js";
import {
	handleCanonChapterExtractRoute,
	handleCanonExtractBookRoute,
} from "../src/routes-extract.js";
import { openTempStore } from "./temp-store.js";

function seedBookWithTwoChapters(store: StoryStore): void {
	const db = store.extensionDb;
	db.prepare(
		"INSERT INTO canon_books (id, title, encoding, char_count, chapter_count, created_at) VALUES ('b1','书','utf-8',4,2,'2026-01-01T00:00:00.000Z')",
	).run();
	db.prepare(
		"INSERT INTO canon_chapters (id, book_id, ordinal, title, kind, paragraphs, paragraph_count, char_count, created_at) VALUES ('c1','b1',1,'第一章','chapter','[\"a\",\"b\"]',2,2,'2026-01-01T00:00:00.000Z')",
	).run();
	db.prepare(
		"INSERT INTO canon_chapters (id, book_id, ordinal, title, kind, paragraphs, paragraph_count, char_count, created_at) VALUES ('c2','b1',2,'第二章','chapter','[\"c\",\"d\"]',2,2,'2026-01-01T00:00:00.000Z')",
	).run();
}

function seedBookWithOneLongChapter(store: StoryStore): void {
	const db = store.extensionDb;
	db.prepare(
		"INSERT INTO canon_books (id, title, encoding, char_count, chapter_count, created_at) VALUES ('b2','书','utf-8',8,1,'2026-01-01T00:00:00.000Z')",
	).run();
	db.prepare(
		"INSERT INTO canon_chapters (id, book_id, ordinal, title, kind, paragraphs, paragraph_count, char_count, created_at) VALUES ('k1','b2',1,'长章','chapter','[\"p1\",\"p2\",\"p3\",\"p4\"]',4,8,'2026-01-01T00:00:00.000Z')",
	).run();
}

function insertEvent(
	store: StoryStore,
	input: {
		readonly bookId: string;
		readonly chapterId: string;
		readonly chapterOrdinal: number;
		readonly seq: number;
		readonly title: string;
		readonly paragraphStart: number;
		readonly paragraphEnd: number;
	},
): number {
	const result = store.extensionDb
		.prepare(
			"INSERT INTO canon_events (book_id, chapter_id, chapter_ordinal, seq, title, summary, digest, paragraph_start, paragraph_end, created_at) VALUES (?, ?, ?, ?, ?, 's', 'd', ?, ?, '2026-01-01T00:00:00.000Z')",
		)
		.run(
			input.bookId,
			input.chapterId,
			input.chapterOrdinal,
			input.seq,
			input.title,
			input.paragraphStart,
			input.paragraphEnd,
		);
	return Number(result.lastInsertRowid);
}

function insertEventEdit(
	store: StoryStore,
	input: {
		readonly storyId: string;
		readonly nodeId: string;
		readonly eventId: number;
	},
): void {
	store.extensionDb
		.prepare(
			`INSERT INTO canon_event_edits
			(story_id, event_id, node_id, field, value, source, note, created_at)
			VALUES (?, ?, ?, 'title', '"事件改名"', 'player', NULL, '2026-01-01T00:00:00.000Z')`,
		)
		.run(input.storyId, input.eventId, input.nodeId);
}

function markChapterExtractionStale(
	store: StoryStore,
	input: {
		readonly bookId: string;
		readonly chapterId: string;
		readonly chapterOrdinal: number;
	},
): void {
	store.extensionDb
		.prepare(
			`INSERT INTO canon_chapter_extractions
			(chapter_id, book_id, chapter_ordinal, status, chunks,
			 last_error, tokens, updated_at)
			VALUES (?, ?, ?, 'done', '[]', NULL, 0, '2026-01-01T00:00:00.000Z')`,
		)
		.run(input.chapterId, input.bookId, input.chapterOrdinal);
}

function fakeRequest(body: unknown): IncomingMessage {
	const payload = Buffer.from(JSON.stringify(body));
	const req = {
		async *[Symbol.asyncIterator]() {
			yield payload;
		},
	};
	return req as unknown as IncomingMessage;
}

function fakeResponse(): {
	readonly res: ServerResponse;
	readonly state: {
		status: number;
		headers: Record<string, string>;
		body: string;
	};
} {
	const state = { status: 0, headers: {} as Record<string, string>, body: "" };
	const res = {
		writeHead(status: number, headers?: Record<string, string>) {
			state.status = status;
			state.headers = headers ?? {};
		},
		end(chunk?: string | Buffer) {
			if (chunk !== undefined) state.body += String(chunk);
		},
	};
	return { res: res as unknown as ServerResponse, state };
}

function emptyExtractionClient(): LlmClient {
	return {
		async complete(_request: LlmRequest): Promise<LlmResult> {
			return {
				text: JSON.stringify({ events: [], voices: [], facts: [] }),
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-background",
				channel: "fake",
				usage: {
					promptTokens: 100,
					completionTokens: 50,
					totalTokens: 150,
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
		},
	};
}

function seedStoryBoundToEvent(
	store: StoryStore,
	input: {
		readonly bookId: string;
		readonly eventId: number;
		readonly chapterOrdinal: number;
	},
): { readonly storyId: string; readonly nodeId: string } {
	const story = store.createStory({ title: "原著绑定故事" });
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

describe("章节标识与开局关系", () => {
	it("merge-next 把下一章的事件与绑定重指到保留章，不级联删除", () => {
		const { store } = openTempStore();
		seedBookWithTwoChapters(store);
		const currentEventId = insertEvent(store, {
			bookId: "b1",
			chapterId: "c1",
			chapterOrdinal: 1,
			seq: 1,
			title: "保留章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		const nextEventId = insertEvent(store, {
			bookId: "b1",
			chapterId: "c2",
			chapterOrdinal: 2,
			seq: 1,
			title: "下一章事件",
			paragraphStart: 1,
			paragraphEnd: 2,
		});
		const { storyId, nodeId } = seedStoryBoundToEvent(store, {
			bookId: "b1",
			eventId: nextEventId,
			chapterOrdinal: 2,
		});
		insertEventEdit(store, { storyId, nodeId, eventId: nextEventId });
		const canon = canonStore(store);
		const merged = canon.mergeCanonChapterWithNext("b1", "c1");
		expect(merged?.id).toBe("c1");
		expect(canon.getCanonChapter("b1", "c2")).toBeNull();

		const rows = store.extensionDb
			.prepare(
				"SELECT id, chapter_id, chapter_ordinal, seq, title, paragraph_start, paragraph_end FROM canon_events ORDER BY id ASC",
			)
			.all() as Array<{
			readonly id: number;
			readonly chapter_id: string;
			readonly chapter_ordinal: number;
			readonly seq: number;
			readonly title: string;
			readonly paragraph_start: number;
			readonly paragraph_end: number;
		}>;
		expect(rows).toHaveLength(2);
		const kept = rows.find((row) => row.id === currentEventId);
		const moved = rows.find((row) => row.id === nextEventId);
		expect(kept?.chapter_id).toBe("c1");
		expect(kept?.chapter_ordinal).toBe(1);
		expect(kept?.paragraph_start).toBe(1);
		expect(kept?.paragraph_end).toBe(1);
		expect(moved?.chapter_id).toBe("c1");
		expect(moved?.chapter_ordinal).toBe(1);
		expect(moved?.paragraph_start).toBe(3);
		expect(moved?.paragraph_end).toBe(4);
		expect(moved?.seq).toBe(2);

		const binding = canon.getStoryCanonBinding(storyId);
		expect(binding).not.toBeNull();
		expect(binding?.startEventId).toBe(nextEventId);
		expect(binding?.startChapterOrdinal).toBe(1);
		const cursor = canon.getCanonCursor(storyId, nodeId);
		expect(cursor?.eventId).toBe(nextEventId);
		expect(cursor?.chapterOrdinal).toBe(1);
		expect(canon.listCanonEventEdits(storyId, nextEventId)).toHaveLength(1);
	});

	it("split 把落在后半段的事件与绑定重指到新章并重算段落偏移", () => {
		const { store } = openTempStore();
		seedBookWithOneLongChapter(store);
		const eventId = insertEvent(store, {
			bookId: "b2",
			chapterId: "k1",
			chapterOrdinal: 1,
			seq: 1,
			title: "后半事件",
			paragraphStart: 3,
			paragraphEnd: 4,
		});
		const { storyId, nodeId } = seedStoryBoundToEvent(store, {
			bookId: "b2",
			eventId,
			chapterOrdinal: 1,
		});
		const canon = canonStore(store);
		const result = canon.splitCanonChapter("b2", "k1", 2);
		expect(result).not.toBeNull();
		const chapters = canon.listCanonChapterRecords("b2");
		expect(chapters).toHaveLength(2);
		const second = chapters[1];
		expect(second?.title).toBe("长章（续）");
		expect(second?.ordinal).toBe(2);
		expect(second?.paragraphCount).toBe(2);
		expect(chapters[0]?.paragraphCount).toBe(2);

		const rows = store.extensionDb
			.prepare(
				"SELECT chapter_id, chapter_ordinal, paragraph_start, paragraph_end FROM canon_events",
			)
			.all() as Array<{
			readonly chapter_id: string;
			readonly chapter_ordinal: number;
			readonly paragraph_start: number;
			readonly paragraph_end: number;
		}>;
		expect(rows).toHaveLength(1);
		expect(rows[0]?.chapter_id).toBe(second?.id);
		expect(rows[0]?.chapter_ordinal).toBe(2);
		expect(rows[0]?.paragraph_start).toBe(1);
		expect(rows[0]?.paragraph_end).toBe(2);

		const binding = canon.getStoryCanonBinding(storyId);
		expect(binding?.startEventId).toBe(eventId);
		expect(binding?.startChapterOrdinal).toBe(2);
		const cursor = canon.getCanonCursor(storyId, nodeId);
		expect(cursor?.eventId).toBe(eventId);
		expect(cursor?.chapterOrdinal).toBe(2);
	});

	it("split 在前半章事件被引用时拒绝并回滚，事件、绑定、游标与修改都还在", () => {
		const { store } = openTempStore();
		seedBookWithOneLongChapter(store);
		const eventId = insertEvent(store, {
			bookId: "b2",
			chapterId: "k1",
			chapterOrdinal: 1,
			seq: 1,
			title: "前半事件",
			paragraphStart: 1,
			paragraphEnd: 2,
		});
		const { storyId, nodeId } = seedStoryBoundToEvent(store, {
			bookId: "b2",
			eventId,
			chapterOrdinal: 1,
		});
		insertEventEdit(store, { storyId, nodeId, eventId });
		const canon = canonStore(store);
		let caught: unknown;
		try {
			canon.splitCanonChapter("b2", "k1", 2);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(CanonChapterInUseError);
		const error = caught as CanonChapterInUseError;
		expect(error.code).toBe("canon_chapter_in_use");
		expect(error.bookId).toBe("b2");
		expect(error.chapterId).toBe("k1");
		expect(error.chapterTitle).toBe("长章");
		expect(error.storyIds).toEqual([storyId]);
		expect(error.message).toContain("故事绑定或游标引用");
		expect(error.message).toContain("长章");

		expect(canon.listCanonChapterRecords("b2")).toHaveLength(1);
		const eventRow = store.extensionDb
			.prepare(
				"SELECT chapter_id, chapter_ordinal FROM canon_events WHERE id = ?",
			)
			.get(eventId) as
			| { readonly chapter_id: string; readonly chapter_ordinal: number }
			| undefined;
		expect(eventRow?.chapter_id).toBe("k1");
		expect(eventRow?.chapter_ordinal).toBe(1);
		expect(canon.getStoryCanonBinding(storyId)?.startEventId).toBe(eventId);
		expect(canon.getCanonCursor(storyId, nodeId)?.eventId).toBe(eventId);
		expect(canon.listCanonEventEdits(storyId, eventId)).toHaveLength(1);
	});

	it("整书抽取在章节事件被引用时拒绝并列出全部被阻塞章节", () => {
		const { store } = openTempStore();
		seedBookWithTwoChapters(store);
		const event1 = insertEvent(store, {
			bookId: "b1",
			chapterId: "c1",
			chapterOrdinal: 1,
			seq: 1,
			title: "第一章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		const event2 = insertEvent(store, {
			bookId: "b1",
			chapterId: "c2",
			chapterOrdinal: 2,
			seq: 1,
			title: "第二章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		const story1 = seedStoryBoundToEvent(store, {
			bookId: "b1",
			eventId: event1,
			chapterOrdinal: 1,
		});
		const story2 = seedStoryBoundToEvent(store, {
			bookId: "b1",
			eventId: event2,
			chapterOrdinal: 2,
		});
		markChapterExtractionStale(store, {
			bookId: "b1",
			chapterId: "c1",
			chapterOrdinal: 1,
		});
		markChapterExtractionStale(store, {
			bookId: "b1",
			chapterId: "c2",
			chapterOrdinal: 2,
		});

		let caught: unknown;
		try {
			beginCanonExtraction(store, "b1", "fake-background");
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(CanonChapterInUseError);
		const error = caught as CanonChapterInUseError;
		expect(error.blockedChapters).toHaveLength(2);
		expect(error.storyIds).toEqual([story1.storyId, story2.storyId].sort());
		expect(error.message).toContain("第一章");
		expect(error.message).toContain("第二章");
		expect(error.message).toContain(story1.storyId);
		expect(error.message).toContain(story2.storyId);
		expect(canonStore(store).listCanonEvents("b1")).toHaveLength(2);
	});

	it("整书抽取在没有引用时照常清空旧结果并开始", () => {
		const { store } = openTempStore();
		seedBookWithTwoChapters(store);
		insertEvent(store, {
			bookId: "b1",
			chapterId: "c1",
			chapterOrdinal: 1,
			seq: 1,
			title: "第一章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		markChapterExtractionStale(store, {
			bookId: "b1",
			chapterId: "c1",
			chapterOrdinal: 1,
		});
		const extraction = beginCanonExtraction(store, "b1", "fake-background");
		expect(extraction.status).toBe("running");
		expect(canonStore(store).listCanonEvents("b1")).toHaveLength(0);
	});

	it("单章抽取在事件被引用时拒绝，无引用时照常清空并重新抽取", async () => {
		const { store } = openTempStore();
		seedBookWithOneLongChapter(store);
		const eventId = insertEvent(store, {
			bookId: "b2",
			chapterId: "k1",
			chapterOrdinal: 1,
			seq: 1,
			title: "长章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		seedStoryBoundToEvent(store, {
			bookId: "b2",
			eventId,
			chapterOrdinal: 1,
		});
		markChapterExtractionStale(store, {
			bookId: "b2",
			chapterId: "k1",
			chapterOrdinal: 1,
		});
		await expect(
			extractCanonChapter({
				store,
				client: emptyExtractionClient(),
				model: "fake-background",
				bookId: "b2",
				chapterId: "k1",
				mode: "resume",
			}),
		).rejects.toBeInstanceOf(CanonChapterInUseError);
		expect(canonStore(store).listCanonEvents("b2")).toHaveLength(1);

		const clean = openTempStore();
		seedBookWithOneLongChapter(clean.store);
		// 另开一本无绑定的书测无引用路径，避免清掉上面的绑定夹具。
		clean.store.extensionDb
			.prepare(
				"INSERT INTO canon_books (id, title, encoding, char_count, chapter_count, created_at) VALUES ('b3','书','utf-8',8,1,'2026-01-01T00:00:00.000Z')",
			)
			.run();
		clean.store.extensionDb
			.prepare(
				"INSERT INTO canon_chapters (id, book_id, ordinal, title, kind, paragraphs, paragraph_count, char_count, created_at) VALUES ('k2','b3',1,'长章二','chapter','[\"p1\",\"p2\",\"p3\",\"p4\"]',4,8,'2026-01-01T00:00:00.000Z')",
			)
			.run();
		insertEvent(clean.store, {
			bookId: "b3",
			chapterId: "k2",
			chapterOrdinal: 1,
			seq: 1,
			title: "无引用事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		markChapterExtractionStale(clean.store, {
			bookId: "b3",
			chapterId: "k2",
			chapterOrdinal: 1,
		});
		canonStore(clean.store).ensureCanonExtraction("b3");
		canonStore(clean.store).markCanonExtractionRunning("b3", "fake-background");
		const result = await extractCanonChapter({
			store: clean.store,
			client: emptyExtractionClient(),
			model: "fake-background",
			bookId: "b3",
			chapterId: "k2",
			mode: "resume",
		});
		expect(result.calls).toBeGreaterThan(0);
		expect(canonStore(clean.store).listCanonEvents("b3")).toHaveLength(0);
	});

	it("章节与抽取路由把引用拒绝映射为 409 canon_chapter_in_use", async () => {
		const { store } = openTempStore();
		seedBookWithOneLongChapter(store);
		const splitEventId = insertEvent(store, {
			bookId: "b2",
			chapterId: "k1",
			chapterOrdinal: 1,
			seq: 1,
			title: "前半事件",
			paragraphStart: 1,
			paragraphEnd: 2,
		});
		const splitStory = seedStoryBoundToEvent(store, {
			bookId: "b2",
			eventId: splitEventId,
			chapterOrdinal: 1,
		});
		const ctx = { store, maxJsonBodyBytes: 1024 * 1024, worker: null };
		const splitIo = fakeResponse();
		await handleCanonChapterMutation(
			fakeRequest({ paragraphIndex: 2 }),
			splitIo.res,
			ctx,
			"b2",
			"k1",
			"split",
		);
		expect(splitIo.state.status).toBe(409);
		const splitError = JSON.parse(splitIo.state.body) as {
			readonly error: {
				readonly code: string;
				readonly message: string;
				readonly bookId: string;
				readonly chapterId: string;
				readonly chapterTitle: string;
				readonly storyIds: readonly string[];
			};
		};
		expect(splitError.error.code).toBe("canon_chapter_in_use");
		expect(splitError.error.bookId).toBe("b2");
		expect(splitError.error.chapterId).toBe("k1");
		expect(splitError.error.chapterTitle).toBe("长章");
		expect(splitError.error.storyIds).toEqual([splitStory.storyId]);
		expect(splitError.error.message).toContain("故事绑定或游标引用");

		const chapterIo = fakeResponse();
		await handleCanonChapterExtractRoute(
			fakeRequest({ mode: "resume" }),
			chapterIo.res,
			ctx,
			"b2",
			"k1",
		);
		expect(chapterIo.state.status).toBe(409);
		const chapterError = JSON.parse(chapterIo.state.body) as {
			readonly error: {
				readonly code: string;
				readonly storyIds: readonly string[];
			};
		};
		expect(chapterError.error.code).toBe("canon_chapter_in_use");
		expect(chapterError.error.storyIds).toEqual([splitStory.storyId]);

		const { store: bookStore } = openTempStore();
		seedBookWithTwoChapters(bookStore);
		const bookEventId = insertEvent(bookStore, {
			bookId: "b1",
			chapterId: "c1",
			chapterOrdinal: 1,
			seq: 1,
			title: "第一章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		const bookStory = seedStoryBoundToEvent(bookStore, {
			bookId: "b1",
			eventId: bookEventId,
			chapterOrdinal: 1,
		});
		markChapterExtractionStale(bookStore, {
			bookId: "b1",
			chapterId: "c1",
			chapterOrdinal: 1,
		});
		const bookIo = fakeResponse();
		await handleCanonExtractBookRoute(
			bookIo.res,
			new URL("http://localhost/api/canon/books/b1/extract/start"),
			"POST",
			{ store: bookStore, maxJsonBodyBytes: 1024 * 1024, worker: null },
			"b1",
			["canon", "books", "b1", "extract", "start"],
		);
		expect(bookIo.state.status).toBe(409);
		const bookError = JSON.parse(bookIo.state.body) as {
			readonly error: {
				readonly code: string;
				readonly storyIds: readonly string[];
			};
		};
		expect(bookError.error.code).toBe("canon_chapter_in_use");
		expect(bookError.error.storyIds).toEqual([bookStory.storyId]);
	});

	it("删除原著路由响应头与日志报告级联删除的引用数", () => {
		const { store } = openTempStore();
		seedBookWithOneLongChapter(store);
		const eventId = insertEvent(store, {
			bookId: "b2",
			chapterId: "k1",
			chapterOrdinal: 1,
			seq: 1,
			title: "长章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		const { storyId, nodeId } = seedStoryBoundToEvent(store, {
			bookId: "b2",
			eventId,
			chapterOrdinal: 1,
		});
		insertEventEdit(store, { storyId, nodeId, eventId });
		const logs: string[] = [];
		const io = fakeResponse();
		handleCanonBookItem(
			io.res,
			"DELETE",
			{
				store,
				maxJsonBodyBytes: 1024 * 1024,
				worker: null,
				log: (line) => logs.push(line),
			},
			"b2",
		);
		expect(io.state.status).toBe(204);
		expect(io.state.headers["X-Canon-Deleted-Bindings"]).toBe("3");
		expect(logs.join("\n")).toContain("total=3");
	});

	it("deleteCanonBook 仍可删除整本原著并级联清理绑定", () => {
		const { store } = openTempStore();
		seedBookWithOneLongChapter(store);
		const eventId = insertEvent(store, {
			bookId: "b2",
			chapterId: "k1",
			chapterOrdinal: 1,
			seq: 1,
			title: "长章事件",
			paragraphStart: 1,
			paragraphEnd: 1,
		});
		const { storyId, nodeId } = seedStoryBoundToEvent(store, {
			bookId: "b2",
			eventId,
			chapterOrdinal: 1,
		});
		insertEventEdit(store, { storyId, nodeId, eventId });
		const canon = canonStore(store);
		expect(canon.countCanonBookBindingReferences("b2")).toEqual({
			storyCanon: 1,
			cursors: 1,
			eventEdits: 1,
			total: 3,
		});
		expect(canon.deleteCanonBook("b2")).toBe(true);
		expect(canon.getStoryCanonBinding(storyId)).toBeNull();
		expect(canon.getCanonCursor(storyId, nodeId)).toBeNull();
		expect(canon.listCanonEventEdits(storyId)).toHaveLength(0);
	});
});
