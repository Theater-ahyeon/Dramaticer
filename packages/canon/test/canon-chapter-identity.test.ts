import type { StoryStore } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { canonStore } from "../src/index.js";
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

	it("split 后前半章事件的故事绑定与游标仍然保留", () => {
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
		const canon = canonStore(store);
		const result = canon.splitCanonChapter("b2", "k1", 2);
		expect(result).not.toBeNull();

		const eventRow = store.extensionDb
			.prepare(
				"SELECT chapter_id, chapter_ordinal FROM canon_events WHERE id = ?",
			)
			.get(eventId) as
			| { readonly chapter_id: string; readonly chapter_ordinal: number }
			| undefined;
		expect(eventRow?.chapter_id).toBe("k1");
		expect(eventRow?.chapter_ordinal).toBe(1);

		const binding = canon.getStoryCanonBinding(storyId);
		expect(binding).not.toBeNull();
		expect(binding?.startEventId).toBe(eventId);
		expect(binding?.startChapterOrdinal).toBe(1);
		const cursor = canon.getCanonCursor(storyId, nodeId);
		expect(cursor).not.toBeNull();
		expect(cursor?.eventId).toBe(eventId);
		expect(cursor?.chapterOrdinal).toBe(1);
	});
});
