import type { SqliteExtensionPort } from "@dramaticer/core";
import type {
	CanonBookRow,
	CanonChapterExtractionRow,
	CanonChapterRow,
	CanonCompilationRow,
	CanonCompiledEntityRow,
	CanonCursorRow,
	CanonEntityRow,
	CanonEventEditRow,
	CanonEventRow,
	CanonExtractionRow,
	CanonFactRow,
	CanonVoiceRow,
	StoryCanonRow,
} from "./repo-types.js";
import {
	type CanonBaseEntry,
	type CanonBookRecord,
	type CanonBookStatus,
	type CanonChapterExtractionRecord,
	type CanonChapterExtractionStatus,
	type CanonChapterRecord,
	type CanonChapterSummary,
	type CanonChunkProgress,
	type CanonCompilationRecord,
	type CanonCompilationStatus,
	type CanonCompiledEntityRecord,
	type CanonCursorRecord,
	type CanonEntityKind,
	type CanonEntityRecord,
	type CanonEventEditRecord,
	type CanonEventRecord,
	type CanonExtractionRecord,
	type CanonExtractionStatus,
	type CanonFactRecord,
	type CanonPlayerPage,
	type CanonStoryBindingRecord,
	type CanonVoiceKind,
	type CanonVoiceRecord,
	assertCanonChapterKind,
	assertCanonEventFieldValue,
	isCanonBookStatus,
	isCanonChapterExtractionStatus,
	isCanonCompilationStatus,
	isCanonEntityKind,
	isCanonEventEditSource,
	isCanonEventField,
	isCanonExtractionStatus,
	isCanonIdentityKind,
	isCanonWindowMode,
} from "./types.js";

export * from "./repo-types.js";

export function assertNonEmptyString(
	value: unknown,
	label: string,
): asserts value is string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
}

export function readBooleanColumn(value: number, label: string): boolean {
	if (value === 0) return false;
	if (value === 1) return true;
	throw new Error(`${label} 必须是 0 或 1：${String(value)}`);
}

export function storyExists(db: SqliteExtensionPort, storyId: string): boolean {
	const row = db
		.prepare("SELECT 1 AS present FROM stories WHERE id = ?")
		.get(storyId) as { readonly present: number } | undefined;
	return row !== undefined;
}

export function requireNodeStoryMatch(
	db: SqliteExtensionPort,
	storyId: string,
	nodeId: string,
): void {
	const row = db
		.prepare("SELECT story_id FROM nodes WHERE id = ?")
		.get(nodeId) as { readonly story_id: string } | undefined;
	if (row === undefined) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	if (row.story_id !== storyId) {
		throw new Error(`楼层 ${nodeId} 属于另一个故事`);
	}
}

export function readBookStatus(value: string): CanonBookStatus {
	if (!isCanonBookStatus(value)) {
		throw new Error(`原著状态不合法：${value}`);
	}
	return value;
}

export function parseParagraphs(
	value: string,
	label: string,
): readonly string[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) {
		throw new Error(`${label} 不是段落数组`);
	}
	return parsed.map((item, index) => {
		if (typeof item !== "string" || item.length === 0) {
			throw new Error(`${label} 第 ${index + 1} 段不是非空字符串`);
		}
		return item;
	});
}

export function rowToBook(row: CanonBookRow): CanonBookRecord {
	return {
		id: row.id,
		title: row.title,
		filename: row.filename,
		encoding: row.encoding,
		charCount: row.char_count,
		chapterCount: row.chapter_count,
		status: readBookStatus(row.status),
		hasText: row.has_text === 1,
		createdAt: row.created_at,
	};
}

export function rowToChapterSummary(row: CanonChapterRow): CanonChapterSummary {
	return {
		id: row.id,
		bookId: row.book_id,
		ordinal: row.ordinal,
		volumeTitle: row.volume_title,
		title: row.title,
		kind: assertCanonChapterKind(row.kind, `章节 ${row.id} 的类型`),
		paragraphCount: row.paragraph_count,
		charCount: row.char_count,
	};
}

export function rowToChapterRecord(row: CanonChapterRow): CanonChapterRecord {
	return {
		...rowToChapterSummary(row),
		paragraphs: parseParagraphs(row.paragraphs, `章节 ${row.id} 的原文`),
		createdAt: row.created_at,
	};
}

export function readExtractionStatus(value: string): CanonExtractionStatus {
	if (!isCanonExtractionStatus(value)) {
		throw new Error(`原著抽取状态不合法：${value}`);
	}
	return value;
}

export function readChapterExtractionStatus(
	value: string,
): CanonChapterExtractionStatus {
	if (!isCanonChapterExtractionStatus(value)) {
		throw new Error(`章节抽取状态不合法：${value}`);
	}
	return value;
}

export function readVoiceKind(value: string): CanonVoiceKind {
	if (value !== "speech" && value !== "thought") {
		throw new Error(`话术类别不合法：${value}`);
	}
	return value;
}

export function readEntityKind(value: string): CanonEntityKind {
	if (!isCanonEntityKind(value)) {
		throw new Error(`实体类别不合法：${value}`);
	}
	return value;
}

export function parseStringArray(
	value: string,
	label: string,
): readonly string[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) throw new Error(`${label} 不是字符串数组`);
	return parsed.map((item, index) => {
		if (typeof item !== "string" || item.trim().length === 0) {
			throw new Error(`${label} 第 ${index + 1} 项不是非空字符串`);
		}
		return item;
	});
}

export function parseBaseEntries(
	value: string,
	label: string,
): readonly CanonBaseEntry[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) throw new Error(`${label} 不是底色数组`);
	return parsed.map((item, index) => {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			throw new Error(`${label} 第 ${index + 1} 项不是对象`);
		}
		const record = item as Record<string, unknown>;
		if (
			typeof record.chapterOrdinal !== "number" ||
			!Number.isInteger(record.chapterOrdinal) ||
			record.chapterOrdinal < 1
		) {
			throw new Error(`${label} 第 ${index + 1} 项的章节号不合法`);
		}
		if (typeof record.text !== "string" || record.text.trim().length === 0) {
			throw new Error(`${label} 第 ${index + 1} 项的正文不能为空`);
		}
		return { chapterOrdinal: record.chapterOrdinal, text: record.text };
	});
}

export function parseChunkProgress(
	value: string,
	label: string,
): readonly CanonChunkProgress[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) throw new Error(`${label} 不是块数组`);
	return parsed.map((item, index) => {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			throw new Error(`${label} 第 ${index + 1} 块不是对象`);
		}
		const record = item as Record<string, unknown>;
		const status = record.status;
		if (
			status !== "pending" &&
			status !== "running" &&
			status !== "done" &&
			status !== "failed"
		) {
			throw new Error(`${label} 第 ${index + 1} 块的状态不合法`);
		}
		if (
			typeof record.index !== "number" ||
			typeof record.startParagraph !== "number" ||
			typeof record.endParagraph !== "number" ||
			typeof record.charCount !== "number" ||
			typeof record.tokens !== "number" ||
			(record.error !== null && typeof record.error !== "string")
		) {
			throw new Error(`${label} 第 ${index + 1} 块的字段不完整`);
		}
		return {
			index: record.index,
			startParagraph: record.startParagraph,
			endParagraph: record.endParagraph,
			charCount: record.charCount,
			status,
			error: record.error,
			tokens: record.tokens,
		};
	});
}

export function rowToExtraction(
	row: CanonExtractionRow,
): CanonExtractionRecord {
	return {
		bookId: row.book_id,
		status: readExtractionStatus(row.status),
		model: row.model,
		totalChapters: row.total_chapters,
		doneChapters: row.done_chapters,
		failedChapters: row.failed_chapters,
		llmCalls: row.llm_calls,
		llmTokens: row.llm_tokens,
		lastError: row.last_error,
		startedAt: row.started_at,
		updatedAt: row.updated_at,
	};
}

export function rowToChapterExtraction(
	row: CanonChapterExtractionRow,
): CanonChapterExtractionRecord {
	return {
		chapterId: row.chapter_id,
		bookId: row.book_id,
		chapterOrdinal: row.chapter_ordinal,
		status: readChapterExtractionStatus(row.status),
		chunks: parseChunkProgress(row.chunks, `章节 ${row.chapter_id} 的块进度`),
		lastError: row.last_error,
		tokens: row.tokens,
		updatedAt: row.updated_at,
	};
}

export function rowToEntity(row: CanonEntityRow): CanonEntityRecord {
	return {
		bookId: row.book_id,
		name: row.name,
		aliases: parseStringArray(row.aliases, `实体 ${row.name} 的别名`),
		kind: readEntityKind(row.kind),
		firstChapterOrdinal: row.first_chapter_ordinal,
		lastChapterOrdinal: row.last_chapter_ordinal,
	};
}

export function rowToEvent(row: CanonEventRow): CanonEventRecord {
	return {
		id: row.id,
		bookId: row.book_id,
		chapterId: row.chapter_id,
		chapterOrdinal: row.chapter_ordinal,
		seq: row.seq,
		title: row.title,
		summary: row.summary,
		digest: row.digest,
		participants: parseStringArray(
			row.participants,
			`事件 ${row.id} 的参与人物`,
		),
		location: row.location,
		timeText: row.time_text,
		paragraphStart: row.paragraph_start,
		paragraphEnd: row.paragraph_end,
		isInterlude: row.is_interlude === 1,
		timelineOrder: row.timeline_order,
		isTurningPoint: row.is_turning_point === 1,
		createdAt: row.created_at,
	};
}

export function rowToVoice(row: CanonVoiceRow): CanonVoiceRecord {
	return {
		id: row.id,
		bookId: row.book_id,
		chapterId: row.chapter_id,
		chapterOrdinal: row.chapter_ordinal,
		ordinal: row.ordinal,
		character: row.character,
		kind: readVoiceKind(row.kind),
		text: row.text,
		createdAt: row.created_at,
	};
}

export function rowToFact(row: CanonFactRow): CanonFactRecord {
	return {
		id: row.id,
		bookId: row.book_id,
		chapterId: row.chapter_id,
		chapterOrdinal: row.chapter_ordinal,
		entityName: row.entity_name,
		aliases: parseStringArray(row.aliases, `事实 ${row.id} 的别名`),
		entityKind: readEntityKind(row.entity_kind),
		fact: row.fact,
		createdAt: row.created_at,
	};
}

export function readCompilationStatus(value: string): CanonCompilationStatus {
	if (!isCanonCompilationStatus(value)) {
		throw new Error(`原著汇编状态不合法：${value}`);
	}
	return value;
}

export function rowToCompilation(
	row: CanonCompilationRow,
): CanonCompilationRecord {
	return {
		bookId: row.book_id,
		status: readCompilationStatus(row.status),
		model: row.model,
		llmCalls: row.llm_calls,
		llmTokens: row.llm_tokens,
		lastError: row.last_error,
		startedAt: row.started_at,
		updatedAt: row.updated_at,
	};
}

export function rowToCompiledEntity(
	row: CanonCompiledEntityRow,
): CanonCompiledEntityRecord {
	return {
		bookId: row.book_id,
		name: row.name,
		aliases: parseStringArray(row.aliases, `汇编实体 ${row.name} 的别名`),
		kind: readEntityKind(row.kind),
		lead: row.lead,
		base: row.base,
		baseEntries: parseBaseEntries(
			row.base_entries,
			`汇编实体 ${row.name} 的底色`,
		),
		firstChapterOrdinal: row.first_chapter_ordinal,
		lastChapterOrdinal: row.last_chapter_ordinal,
	};
}

function rowToPlayerPage(value: string | null): CanonPlayerPage | null {
	if (value === null) return null;
	const parsed = JSON.parse(value) as Record<string, unknown>;
	if (typeof parsed !== "object" || parsed === null) {
		throw new Error("原著扮演人物页必须是 JSON 对象");
	}
	const entries = parsed.entries;
	if (!Array.isArray(entries)) {
		throw new Error("原著扮演人物页缺少底色条目数组");
	}
	return {
		name: typeof parsed.name === "string" ? parsed.name : "",
		kind: readEntityKind(
			typeof parsed.kind === "string" ? parsed.kind : String(parsed.kind),
		),
		aliases: Array.isArray(parsed.aliases)
			? parsed.aliases.filter(
					(item): item is string => typeof item === "string",
				)
			: [],
		lead: typeof parsed.lead === "string" ? parsed.lead : "",
		base: typeof parsed.base === "string" ? parsed.base : "",
		entries: parseBaseEntries(JSON.stringify(entries), "原著扮演人物页的底色"),
	};
}

export function rowToStoryCanon(row: StoryCanonRow): CanonStoryBindingRecord {
	if (!isCanonIdentityKind(row.identity_kind)) {
		throw new Error(
			`故事 ${row.story_id} 的扮演身份不合法：${row.identity_kind}`,
		);
	}
	if (!isCanonWindowMode(row.window_mode)) {
		throw new Error(
			`故事 ${row.story_id} 的原著窗口模式不合法：${row.window_mode}`,
		);
	}
	return {
		storyId: row.story_id,
		bookId: row.book_id,
		startEventId: row.start_event_id,
		startChapterOrdinal: row.start_chapter_ordinal,
		identityKind: row.identity_kind,
		playerEntityName: row.player_entity_name,
		playerPage: rowToPlayerPage(row.player_page),
		allowFullBookSpoilers: readBooleanColumn(
			row.allow_full_book_spoilers,
			`故事 ${row.story_id} 的 allowFullBookSpoilers`,
		),
		windowMode: row.window_mode,
		pendingAdvance: row.pending_advance,
		createdAt: row.created_at,
	};
}

export function rowToCursor(row: CanonCursorRow): CanonCursorRecord {
	return {
		storyId: row.story_id,
		nodeId: row.node_id,
		eventId: row.event_id,
		eventOrdinal: row.event_ordinal,
		chapterOrdinal: row.chapter_ordinal,
		fromHere: readBooleanColumn(
			row.from_here,
			`故事 ${row.story_id} 游标 ${row.node_id} 的 fromHere`,
		),
		createdAt: row.created_at,
	};
}

export function rowToEventEdit(row: CanonEventEditRow): CanonEventEditRecord {
	if (!isCanonEventField(row.field)) {
		throw new Error(`原著事件修改的格不合法：${row.field}`);
	}
	if (!isCanonEventEditSource(row.source)) {
		throw new Error(`原著事件修改的来源不合法：${row.source}`);
	}
	return {
		id: row.id,
		storyId: row.story_id,
		eventId: row.event_id,
		nodeId: row.node_id,
		field: row.field,
		value: assertCanonEventFieldValue(row.field, JSON.parse(row.value)),
		source: row.source,
		note: row.note,
		createdAt: row.created_at,
	};
}
