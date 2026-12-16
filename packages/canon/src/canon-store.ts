import type { SqliteExtensionPort } from "@dramaticer/core";
import { getCanonChapterExtraction } from "./chapter-progress.js";
import {
	type CanonBookBindingReferenceCounts,
	countCanonBookBindingReferences,
} from "./chapter-references.js";
import {
	clearCanonChapterResults,
	createCanonBook,
	deleteCanonBook,
	getCanonBook,
	getCanonChapter,
	listCanonBooks,
	listCanonChapterRecords,
	listCanonChapters,
	mergeCanonChapterWithNext,
	splitCanonChapter,
	updateCanonChapter,
} from "./repo-books.js";
import {
	addCanonCompilationUsage,
	applyCanonEntityMerges,
	applyCanonEventTimeline,
	ensureCanonCompilation,
	finishCanonCompilation,
	getCanonCompilation,
	importCanonPackage,
	listCanonCompiledEntities,
	markCanonCompilationRunning,
	markInterruptedCanonCompilations,
	replaceCanonCompiledEntities,
} from "./repo-compile.js";
import {
	addCanonExtractionUsage,
	ensureCanonChapterExtraction,
	ensureCanonExtraction,
	finishCanonExtraction,
	getCanonExtraction,
	insertCanonChunkResults,
	listCanonChapterExtractions,
	markCanonExtractionRunning,
	markInterruptedCanonExtractions,
	pauseCanonExtraction,
	refreshCanonExtraction,
	resetCanonChapterExtraction,
	setCanonChapterExtraction,
} from "./repo-extraction.js";
import type {
	AppendCanonEventEditInput,
	CanonChapterExtractionDefaults,
	CanonChapterExtractionPatch,
	CanonChapterSplitResult,
	CanonChapterUpdate,
	CanonChunkResultsInput,
	CanonCompiledEntityInput,
	CanonEntityInput,
	CanonEventTimelinePatch,
	CanonStorySettingsUpdate,
	CreateCanonBookInput,
	SaveCanonCursorInput,
	SaveStoryCanonBindingInput,
} from "./repo-mappers.js";
import {
	listCanonEntities,
	listCanonEvents,
	listCanonFacts,
	listCanonTimeline,
	listCanonVoices,
	replaceCanonEntities,
	upsertCanonEntities,
} from "./repo-records.js";
import {
	appendCanonEventEdit,
	clearPendingAdvanceInTx,
	getCanonCursor,
	getLatestCanonCursor,
	getStoryCanonBinding,
	listCanonCursors,
	listCanonEventEdits,
	saveCanonCursor,
	saveStoryCanonBinding,
	updateStoryCanonSettings,
} from "./repo-story.js";
import type {
	CanonBookRecord,
	CanonChapterExtractionRecord,
	CanonChapterRecord,
	CanonChapterSummary,
	CanonCompilationRecord,
	CanonCompiledEntityRecord,
	CanonCursorRecord,
	CanonEntityMerge,
	CanonEntityRecord,
	CanonEventEditRecord,
	CanonEventRecord,
	CanonExtractionRecord,
	CanonFactRecord,
	CanonPackage,
	CanonStoryBindingRecord,
	CanonVoiceRecord,
} from "./types.js";

export type CanonDbSource =
	| SqliteExtensionPort
	| { readonly extensionDb: SqliteExtensionPort };

function resolveExtensionDb(source: CanonDbSource): SqliteExtensionPort {
	return "extensionDb" in source ? source.extensionDb : source;
}

/** 原著模块唯一数据库仓储入口，经 `SqliteExtensionPort` 访问宿主 SQLite。 */
export class CanonStore {
	readonly db: SqliteExtensionPort;

	constructor(source: CanonDbSource) {
		this.db = resolveExtensionDb(source);
	}

	createCanonBook(input: CreateCanonBookInput): {
		readonly book: CanonBookRecord;
		readonly chapters: readonly CanonChapterRecord[];
	} {
		return createCanonBook(this.db, input);
	}

	listCanonBooks(): readonly CanonBookRecord[] {
		return listCanonBooks(this.db);
	}

	getCanonBook(bookId: string): CanonBookRecord | null {
		return getCanonBook(this.db, bookId);
	}

	listCanonChapters(bookId: string): readonly CanonChapterSummary[] {
		return listCanonChapters(this.db, bookId);
	}

	listCanonChapterRecords(bookId: string): readonly CanonChapterRecord[] {
		return listCanonChapterRecords(this.db, bookId);
	}

	getCanonChapter(
		bookId: string,
		chapterId: string,
	): CanonChapterRecord | null {
		return getCanonChapter(this.db, bookId, chapterId);
	}

	updateCanonChapter(
		bookId: string,
		chapterId: string,
		update: CanonChapterUpdate,
	): CanonChapterRecord | null {
		return updateCanonChapter(this.db, bookId, chapterId, update);
	}

	mergeCanonChapterWithNext(
		bookId: string,
		chapterId: string,
	): CanonChapterRecord | null {
		return mergeCanonChapterWithNext(this.db, bookId, chapterId, (id) =>
			refreshCanonExtraction(this.db, id),
		);
	}

	splitCanonChapter(
		bookId: string,
		chapterId: string,
		paragraphIndex: number,
	): CanonChapterSplitResult | null {
		return splitCanonChapter(this.db, bookId, chapterId, paragraphIndex, (id) =>
			refreshCanonExtraction(this.db, id),
		);
	}

	deleteCanonBook(bookId: string): boolean {
		return deleteCanonBook(this.db, bookId);
	}

	countCanonBookBindingReferences(
		bookId: string,
	): CanonBookBindingReferenceCounts {
		return countCanonBookBindingReferences(this.db, bookId);
	}

	getCanonExtraction(bookId: string): CanonExtractionRecord | null {
		return getCanonExtraction(this.db, bookId);
	}

	ensureCanonExtraction(bookId: string): CanonExtractionRecord {
		return ensureCanonExtraction(this.db, bookId);
	}

	markCanonExtractionRunning(
		bookId: string,
		model: string | null,
	): CanonExtractionRecord {
		return markCanonExtractionRunning(this.db, bookId, model);
	}

	pauseCanonExtraction(bookId: string): CanonExtractionRecord {
		return pauseCanonExtraction(this.db, bookId);
	}

	finishCanonExtraction(
		bookId: string,
		status: "done" | "failed" | "paused",
		lastError: string | null,
	): CanonExtractionRecord {
		return finishCanonExtraction(this.db, bookId, status, lastError);
	}

	addCanonExtractionUsage(bookId: string, calls: number, tokens: number): void {
		addCanonExtractionUsage(this.db, bookId, calls, tokens);
	}

	refreshCanonExtraction(bookId: string): CanonExtractionRecord {
		return refreshCanonExtraction(this.db, bookId);
	}

	markInterruptedCanonExtractions(): number {
		return markInterruptedCanonExtractions(this.db);
	}

	ensureCanonChapterExtraction(
		bookId: string,
		chapterId: string,
		defaults: CanonChapterExtractionDefaults,
	): CanonChapterExtractionRecord {
		return ensureCanonChapterExtraction(this.db, bookId, chapterId, defaults);
	}

	getCanonChapterExtraction(
		chapterId: string,
	): CanonChapterExtractionRecord | null {
		return getCanonChapterExtraction(this.db, chapterId);
	}

	listCanonChapterExtractions(
		bookId: string,
	): readonly CanonChapterExtractionRecord[] {
		return listCanonChapterExtractions(this.db, bookId);
	}

	setCanonChapterExtraction(
		bookId: string,
		chapterId: string,
		patch: CanonChapterExtractionPatch,
	): CanonChapterExtractionRecord {
		return setCanonChapterExtraction(this.db, bookId, chapterId, patch);
	}

	resetCanonChapterExtraction(
		bookId: string,
		chapterId: string,
		defaults: CanonChapterExtractionDefaults,
	): CanonChapterExtractionRecord {
		return resetCanonChapterExtraction(this.db, bookId, chapterId, defaults);
	}

	clearCanonChapterResults(chapterId: string): void {
		clearCanonChapterResults(this.db, chapterId);
	}

	insertCanonChunkResults(input: CanonChunkResultsInput): void {
		insertCanonChunkResults(this.db, input);
	}

	listCanonEntities(bookId: string): readonly CanonEntityRecord[] {
		return listCanonEntities(this.db, bookId);
	}

	upsertCanonEntities(
		bookId: string,
		entries: readonly CanonEntityInput[],
	): void {
		upsertCanonEntities(this.db, bookId, entries);
	}

	replaceCanonEntities(
		bookId: string,
		entries: readonly CanonEntityInput[],
	): void {
		replaceCanonEntities(this.db, bookId, entries);
	}

	listCanonEvents(
		bookId: string,
		options: { readonly chapterId?: string } = {},
	): readonly CanonEventRecord[] {
		return listCanonEvents(this.db, bookId, options);
	}

	listCanonTimeline(
		bookId: string,
		options: { readonly chapterId?: string } = {},
	): readonly CanonEventRecord[] {
		return listCanonTimeline(this.db, bookId, options);
	}

	listCanonVoices(
		bookId: string,
		options: { readonly chapterId?: string } = {},
	): readonly CanonVoiceRecord[] {
		return listCanonVoices(this.db, bookId, options);
	}

	listCanonFacts(
		bookId: string,
		options: { readonly chapterId?: string } = {},
	): readonly CanonFactRecord[] {
		return listCanonFacts(this.db, bookId, options);
	}

	getCanonCompilation(bookId: string): CanonCompilationRecord | null {
		return getCanonCompilation(this.db, bookId);
	}

	ensureCanonCompilation(bookId: string): CanonCompilationRecord {
		return ensureCanonCompilation(this.db, bookId);
	}

	markCanonCompilationRunning(
		bookId: string,
		model: string | null,
	): CanonCompilationRecord {
		return markCanonCompilationRunning(this.db, bookId, model);
	}

	addCanonCompilationUsage(
		bookId: string,
		calls: number,
		tokens: number,
	): void {
		addCanonCompilationUsage(this.db, bookId, calls, tokens);
	}

	finishCanonCompilation(
		bookId: string,
		status: "done" | "failed",
		lastError: string | null,
	): CanonCompilationRecord {
		return finishCanonCompilation(this.db, bookId, status, lastError);
	}

	markInterruptedCanonCompilations(): number {
		return markInterruptedCanonCompilations(this.db);
	}

	listCanonCompiledEntities(
		bookId: string,
	): readonly CanonCompiledEntityRecord[] {
		return listCanonCompiledEntities(this.db, bookId);
	}

	replaceCanonCompiledEntities(
		bookId: string,
		entries: readonly CanonCompiledEntityInput[],
	): void {
		replaceCanonCompiledEntities(this.db, bookId, entries);
	}

	applyCanonEntityMerges(
		bookId: string,
		merges: readonly CanonEntityMerge[],
	): readonly CanonEntityRecord[] {
		return applyCanonEntityMerges(this.db, bookId, merges);
	}

	applyCanonEventTimeline(
		bookId: string,
		patches: readonly CanonEventTimelinePatch[],
	): void {
		applyCanonEventTimeline(this.db, bookId, patches);
	}

	importCanonPackage(pkg: CanonPackage): {
		readonly book: CanonBookRecord;
		readonly chapters: readonly CanonChapterSummary[];
	} {
		return importCanonPackage(this.db, pkg, (id) =>
			listCanonChapters(this.db, id),
		);
	}

	saveStoryCanonBinding(
		input: SaveStoryCanonBindingInput,
	): CanonStoryBindingRecord {
		return saveStoryCanonBinding(this.db, input);
	}

	getStoryCanonBinding(storyId: string): CanonStoryBindingRecord | null {
		return getStoryCanonBinding(this.db, storyId);
	}

	updateStoryCanonSettings(
		storyId: string,
		update: CanonStorySettingsUpdate,
	): CanonStoryBindingRecord {
		return updateStoryCanonSettings(this.db, storyId, update);
	}

	clearPendingAdvanceInTx(storyId: string): void {
		clearPendingAdvanceInTx(this.db, storyId);
	}

	saveCanonCursor(input: SaveCanonCursorInput): CanonCursorRecord {
		return saveCanonCursor(this.db, input);
	}

	getCanonCursor(storyId: string, nodeId: string): CanonCursorRecord | null {
		return getCanonCursor(this.db, storyId, nodeId);
	}

	listCanonCursors(storyId: string): readonly CanonCursorRecord[] {
		return listCanonCursors(this.db, storyId);
	}

	getLatestCanonCursor(storyId: string): CanonCursorRecord | null {
		return getLatestCanonCursor(this.db, storyId);
	}

	appendCanonEventEdit(input: AppendCanonEventEditInput): CanonEventEditRecord {
		return appendCanonEventEdit(this.db, input);
	}

	listCanonEventEdits(
		storyId: string,
		eventId?: number,
	): readonly CanonEventEditRecord[] {
		return listCanonEventEdits(this.db, storyId, eventId);
	}
}

export function canonStore(source: CanonDbSource): CanonStore {
	return new CanonStore(source);
}
