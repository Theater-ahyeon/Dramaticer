import {
	type LlmClient,
	type LlmResult,
	NO_CONTINUATION,
} from "@dramaticer/core";
import {
	type CanonDbSource,
	type CanonStore,
	canonStore,
} from "./canon-store.js";
import {
	reconcileCanonChunkRanges,
	saveCanonChapterProgress,
	settledCanonChapterProgress,
} from "./chapter-progress.js";
import {
	CanonNoTextExtractionError,
	assertChaptersExtractable,
} from "./chapter-references.js";
import {
	canonicalizeExtraction,
	parseCanonExtractionResponse,
	validateCanonChunkExtraction,
} from "./extract-parse.js";
import { buildCanonExtractionPrompt } from "./prompt.js";
import type {
	CanonChapterExtractionRecord,
	CanonChapterRecord,
	CanonChunkProgress,
	CanonEntityKind,
	CanonEntityRecord,
	CanonExtractionRecord,
} from "./types.js";

function assertBookHasText(db: CanonStore, bookId: string): void {
	const book = db.getCanonBook(bookId);
	if (book === null) throw new Error(`原著 ${bookId} 不存在`);
	if (!book.hasText) {
		throw new CanonNoTextExtractionError(bookId, book.title);
	}
}

function chapterStructureMatches(
	db: CanonStore,
	bookId: string,
	chapterId: string,
	snapshot: CanonChapterRecord,
): boolean {
	const current = db.getCanonChapter(bookId, chapterId);
	if (current === null || current.ordinal !== snapshot.ordinal) return false;
	if (current.paragraphs.length !== snapshot.paragraphs.length) return false;
	return current.paragraphs.every(
		(paragraph, index) => paragraph === snapshot.paragraphs[index],
	);
}

export {
	type CanonChunkValidationContext,
	chunkPlanMatches,
	parseCanonExtractionResponse,
	validateCanonChunkExtraction,
} from "./extract-parse.js";

export const CANON_EXTRACT_MAX_TOKENS = 4_096;
/** 触发 `finishReason === "length"` 截断时自动重试的输出上限。 */
export const CANON_EXTRACT_RETRY_MAX_TOKENS = 8_192;

export interface CanonExtractionRunOptions {
	readonly store: CanonDbSource;
	readonly client: LlmClient;
	readonly model: string;
	readonly bookId: string;
	readonly signal?: AbortSignal;
	readonly onProgress?: (record: CanonExtractionRecord) => void;
}

export interface CanonChapterExtractionOptions {
	readonly store: CanonDbSource;
	readonly client: LlmClient;
	readonly model: string;
	readonly bookId: string;
	readonly chapterId: string;
	/** resume 只跑未完成的块；full 先清掉这一章的旧结果再整章重抽。 */
	readonly mode: "resume" | "full";
	readonly signal?: AbortSignal;
}

export interface CanonChapterExtractionResult {
	readonly chapter: CanonChapterExtractionRecord;
	readonly calls: number;
	readonly tokens: number;
}

interface ChapterExtractionPreparation {
	readonly chapter: CanonChapterRecord;
	readonly existing: CanonChapterExtractionRecord | null;
	readonly clearResults: boolean;
}

function chapterExtractionPreparation(
	db: CanonStore,
	chapter: CanonChapterRecord,
	mode: CanonChapterExtractionOptions["mode"],
): ChapterExtractionPreparation {
	const existing = db.getCanonChapterExtraction(chapter.id);
	return {
		chapter,
		existing,
		// 历史上仅有 done 标记和空块列表的行仍按整章重建处理。
		clearResults:
			mode === "full" ||
			(existing?.status === "done" && existing.chunks.length === 0),
	};
}

function assertChapterPreparationsAllowed(
	db: CanonStore,
	bookId: string,
	preparations: readonly ChapterExtractionPreparation[],
): void {
	assertChaptersExtractable(
		db.db,
		bookId,
		preparations
			.filter(({ existing, clearResults }) => clearResults || existing === null)
			.map(({ chapter }) => ({
				chapterId: chapter.id,
				chapterTitle: chapter.title,
			})),
	);
}

function prepareCanonChapter(
	db: CanonStore,
	{ chapter, existing, clearResults }: ChapterExtractionPreparation,
): void {
	if (clearResults) db.clearCanonChapterResults(chapter.id);
	const chunks = reconcileCanonChunkRanges(
		chapter.paragraphs,
		clearResults ? [] : existing?.chunks,
	);
	saveCanonChapterProgress(
		db.db,
		chapter,
		settledCanonChapterProgress(
			chunks,
			clearResults ? 0 : (existing?.tokens ?? 0),
		),
	);
}

/** 整书抽取的引用预检，路由用它提前返回 409。 */
export function assertCanonBookExtractionAllowed(
	store: CanonDbSource,
	bookId: string,
): void {
	const db = canonStore(store);
	assertBookHasText(db, bookId);
	assertChapterPreparationsAllowed(
		db,
		bookId,
		db
			.listCanonChapterRecords(bookId)
			.map((chapter) => chapterExtractionPreparation(db, chapter, "resume")),
	);
}

/** 开始或继续：把任务标成 running，并为每章补齐块进度。 */
export function beginCanonExtraction(
	store: CanonDbSource,
	bookId: string,
	model: string | null,
): CanonExtractionRecord {
	const db = canonStore(store);
	const run = db.db.transaction(() => {
		assertBookHasText(db, bookId);
		const preparations = db
			.listCanonChapterRecords(bookId)
			.map((chapter) => chapterExtractionPreparation(db, chapter, "resume"));
		assertChapterPreparationsAllowed(db, bookId, preparations);
		db.ensureCanonExtraction(bookId);
		for (const preparation of preparations)
			prepareCanonChapter(db, preparation);
		db.refreshCanonExtraction(bookId);
		return db.markCanonExtractionRunning(bookId, model);
	});
	return run();
}

/** 从头跑到尾：跳过已完成章，失败章会重试；暂停或中断时保留已完成章。 */
export async function runCanonBookExtraction(
	options: CanonExtractionRunOptions,
): Promise<CanonExtractionRecord> {
	const db = canonStore(options.store);
	const { bookId } = options;
	beginCanonExtraction(options.store, bookId, options.model);
	const chapters = db.listCanonChapterRecords(bookId);
	for (const chapter of chapters) {
		if (
			options.signal?.aborted ||
			db.getCanonExtraction(bookId)?.status !== "running"
		) {
			return db.pauseCanonExtraction(bookId);
		}
		if (db.getCanonChapter(bookId, chapter.id) === null) continue;
		if (db.getCanonChapterExtraction(chapter.id)?.status === "done") {
			options.onProgress?.(db.refreshCanonExtraction(bookId));
			continue;
		}
		await extractCanonChapter({
			store: options.store,
			client: options.client,
			model: options.model,
			bookId,
			chapterId: chapter.id,
			mode: "resume",
			...(options.signal === undefined ? {} : { signal: options.signal }),
		});
		options.onProgress?.(db.refreshCanonExtraction(bookId));
		if (options.signal?.aborted) {
			return db.pauseCanonExtraction(bookId);
		}
		if (db.getCanonExtraction(bookId)?.status === "paused") {
			return db.pauseCanonExtraction(bookId);
		}
	}
	return finalizeCanonExtraction(options.store, bookId);
}

/** 单章抽取的引用预检使用和整书抽取相同的判据。 */
export function assertCanonChapterExtractionAllowed(
	store: CanonDbSource,
	bookId: string,
	chapterId: string,
	mode: "resume" | "full",
): void {
	const db = canonStore(store);
	assertBookHasText(db, bookId);
	const chapter = db.getCanonChapter(bookId, chapterId);
	if (chapter === null) throw new Error(`章节不存在：${chapterId}`);
	assertChapterPreparationsAllowed(db, bookId, [
		chapterExtractionPreparation(db, chapter, mode),
	]);
}

/** 单章重跑；resume 只补没完成的块，full 清掉旧结果与名册后整章重来。 */
export async function extractCanonChapter(
	options: CanonChapterExtractionOptions,
): Promise<CanonChapterExtractionResult> {
	const db = canonStore(options.store);
	const { bookId, chapterId } = options;
	assertBookHasText(db, bookId);
	const chapter = db.getCanonChapter(bookId, chapterId);
	if (chapter === null) throw new Error(`章节不存在：${chapterId}`);
	const progress = db.db.transaction(() => {
		const preparation = chapterExtractionPreparation(db, chapter, options.mode);
		assertChapterPreparationsAllowed(db, bookId, [preparation]);
		db.ensureCanonExtraction(bookId);
		prepareCanonChapter(db, preparation);
		if (options.mode === "full")
			rebuildCanonEntityRoster(options.store, bookId);
		return requireChapterExtraction(db, chapterId);
	})();
	if (progress.status === "done")
		return { chapter: progress, calls: 0, tokens: progress.tokens };
	const chunks = [...progress.chunks];
	let calls = 0;
	let tokens = progress.tokens;
	let firstError: string | null = null;
	const abortStaleChunk = (
		chunkIndex: number,
		started: CanonChapterExtractionRecord,
	): CanonChapterExtractionResult => {
		const currentExtraction = db.getCanonChapterExtraction(chapterId);
		if (currentExtraction !== null) {
			let restored = currentExtraction;
			if (
				currentExtraction.updatedAt === started.updatedAt &&
				currentExtraction.chunks[chunkIndex]?.status === "running"
			) {
				const restoredChunks = currentExtraction.chunks.map((item, index) =>
					index === chunkIndex ? { ...item, status: "pending" as const } : item,
				);
				restored = db.setCanonChapterExtraction(
					bookId,
					chapterId,
					settledCanonChapterProgress(restoredChunks, tokens),
				);
				db.refreshCanonExtraction(bookId);
			}
			return {
				chapter: restored,
				calls,
				tokens,
			};
		}
		const currentChapter = db.getCanonChapter(bookId, chapterId);
		return {
			chapter: {
				chapterId,
				bookId,
				chapterOrdinal: currentChapter?.ordinal ?? chapter.ordinal,
				status: "pending",
				chunks: [],
				lastError: "章节结构在抽取期间发生变化，本次结果未写入",
				tokens: 0,
				updatedAt: new Date().toISOString(),
			},
			calls,
			tokens,
		};
	};
	for (const [index, chunk] of chunks.entries()) {
		if (chunk.status === "done") continue;
		if (
			db.getCanonExtraction(bookId)?.status !== "running" ||
			options.signal?.aborted
		) {
			db.setCanonChapterExtraction(
				bookId,
				chapterId,
				settledCanonChapterProgress(chunks, tokens),
			);
			db.refreshCanonExtraction(bookId);
			return {
				chapter: requireChapterExtraction(db, chapterId),
				calls,
				tokens,
			};
		}
		chunks[index] = { ...chunk, status: "running", error: null };
		const started = db.setCanonChapterExtraction(bookId, chapterId, {
			status: "running",
			chunks,
			lastError: firstError,
			tokens,
		});
		const canWrite = () => {
			if (
				options.signal?.aborted ||
				!chapterStructureMatches(db, bookId, chapterId, chapter)
			)
				return false;
			const active = db.getCanonChapterExtraction(chapterId);
			return (
				active?.updatedAt === started.updatedAt &&
				active.chunks[index]?.status === "running"
			);
		};
		const roster = db.listCanonEntities(bookId);
		const prompt = buildCanonExtractionPrompt({
			bookTitle: db.getCanonBook(bookId)?.title ?? "原著",
			chapterOrdinal: chapter.ordinal,
			chapterTitle: chapter.title,
			chunk,
			paragraphs: chapter.paragraphs,
			roster,
		});
		try {
			const messages = [
				{ role: "system" as const, content: prompt.system },
				{ role: "user" as const, content: prompt.user },
			];
			const recordUsage = (res: LlmResult): number => {
				const tok =
					res.usage.totalTokens ??
					(res.usage.promptTokens ?? 0) + (res.usage.completionTokens ?? 0);
				const callCount = res.cached ? 0 : Math.max(1, res.attempts);
				calls += callCount;
				tokens += tok;
				db.addCanonExtractionUsage(bookId, callCount, tok);
				return tok;
			};
			let usedTokens = 0;
			let activeMaxTokens = CANON_EXTRACT_MAX_TOKENS;
			let result = await options.client.complete(
				{
					messages,
					model: options.model,
					temperature: 0,
					maxTokens: activeMaxTokens,
					reasoning: "off",
					...(options.signal === undefined ? {} : { signal: options.signal }),
				},
				NO_CONTINUATION,
			);
			if (!canWrite()) return abortStaleChunk(index, started);
			usedTokens += recordUsage(result);
			if (isLengthTruncated(result) && !options.signal?.aborted) {
				activeMaxTokens = CANON_EXTRACT_RETRY_MAX_TOKENS;
				result = await options.client.complete(
					{
						messages,
						model: options.model,
						temperature: 0,
						maxTokens: activeMaxTokens,
						reasoning: "off",
						...(options.signal === undefined ? {} : { signal: options.signal }),
					},
					NO_CONTINUATION,
				);
				if (!canWrite()) return abortStaleChunk(index, started);
				usedTokens += recordUsage(result);
			}
			let extracted: ReturnType<typeof parseCanonExtractionResponse>;
			try {
				extracted = parseCanonExtractionResponse(result.text);
			} catch (parseError) {
				if (isLengthTruncated(result)) {
					throw new Error(
						`本章抽取回复达到输出上限被截断（maxTokens=${activeMaxTokens}），未能输出完整 JSON；请确认渠道已关闭思考或调高模型输出上限后重跑本章`,
						{ cause: parseError },
					);
				}
				throw parseError;
			}
			const validated = validateCanonChunkExtraction(extracted, {
				chunk,
				paragraphs: chapter.paragraphs,
				roster,
			});
			const canonical = canonicalizeExtraction(
				validated,
				roster,
				chapter.ordinal,
			);
			let staleAtCommit = false;
			db.db.transaction(() => {
				if (!canWrite()) {
					staleAtCommit = true;
					return;
				}
				db.insertCanonChunkResults({
					bookId,
					chapterId,
					chapterOrdinal: chapter.ordinal,
					events: canonical.events,
					voices: canonical.voices,
					facts: canonical.facts,
				});
				db.upsertCanonEntities(bookId, canonical.entities);
				chunks[index] = {
					...chunkStatus(chunks[index], "done"),
					error: null,
					tokens: (chunks[index]?.tokens ?? 0) + usedTokens,
				};
				db.setCanonChapterExtraction(bookId, chapterId, {
					status: "running",
					chunks,
					lastError: firstError,
					tokens,
				});
			})();
			if (staleAtCommit) return abortStaleChunk(index, started);
		} catch (error) {
			if (!canWrite()) return abortStaleChunk(index, started);
			const message = error instanceof Error ? error.message : String(error);
			firstError ??= message;
			chunks[index] = {
				...chunkStatus(chunks[index], "failed"),
				error: message,
			};
		}
		db.setCanonChapterExtraction(bookId, chapterId, {
			status: "running",
			chunks,
			lastError: firstError,
			tokens,
		});
		db.refreshCanonExtraction(bookId);
	}
	db.setCanonChapterExtraction(
		bookId,
		chapterId,
		settledCanonChapterProgress(chunks, tokens),
	);
	db.refreshCanonExtraction(bookId);
	return {
		chapter: requireChapterExtraction(db, chapterId),
		calls,
		tokens,
	};
}

/** 全书跑完后按实际进度收尾：全部完成是 done，有失败章是 failed。 */
export function finalizeCanonExtraction(
	store: CanonDbSource,
	bookId: string,
): CanonExtractionRecord {
	const db = canonStore(store);
	const refreshed = db.refreshCanonExtraction(bookId);
	if (
		refreshed.totalChapters > 0 &&
		refreshed.doneChapters === refreshed.totalChapters
	) {
		return db.finishCanonExtraction(bookId, "done", null);
	}
	if (refreshed.failedChapters > 0) {
		const first = db
			.listCanonChapterExtractions(bookId)
			.find((item) => item.status === "failed");
		return db.finishCanonExtraction(
			bookId,
			"failed",
			first?.lastError ?? "有章节抽取失败",
		);
	}
	return db.pauseCanonExtraction(bookId);
}

/** 从剩余事实与事件重建书级名册；整章重跑后用，避免旧别名继续影响后续章节。 */
export function rebuildCanonEntityRoster(
	store: CanonDbSource,
	bookId: string,
): readonly CanonEntityRecord[] {
	const db = canonStore(store);
	const facts = db.listCanonFacts(bookId);
	const events = db.listCanonEvents(bookId);
	const accumulated: Array<{
		name: string;
		aliases: string[];
		kind: CanonEntityKind;
		chapterOrdinal: number;
	}> = [];
	const resolve = (name: string) =>
		accumulated.find(
			(entry) => entry.name === name || entry.aliases.includes(name),
		);
	for (const fact of facts) {
		const existing = resolve(fact.entityName);
		if (existing === undefined) {
			accumulated.push({
				name: fact.entityName,
				aliases: fact.aliases.filter((alias) => alias !== fact.entityName),
				kind: fact.entityKind,
				chapterOrdinal: fact.chapterOrdinal,
			});
			continue;
		}
		for (const alias of fact.aliases) {
			if (alias !== existing.name && !existing.aliases.includes(alias)) {
				existing.aliases.push(alias);
			}
		}
	}
	for (const event of events) {
		for (const participant of event.participants) {
			if (resolve(participant) !== undefined) continue;
			accumulated.push({
				name: participant,
				aliases: [],
				kind: "人物",
				chapterOrdinal: event.chapterOrdinal,
			});
		}
	}
	db.replaceCanonEntities(bookId, accumulated);
	return db.listCanonEntities(bookId);
}

function isLengthTruncated(
	result: Pick<LlmResult, "stopReason" | "finishReason">,
): boolean {
	return result.stopReason === "length" || result.finishReason === "length";
}

function chunkStatus(
	chunk: CanonChunkProgress | undefined,
	status: "done" | "failed",
): CanonChunkProgress {
	if (chunk === undefined) throw new Error("块进度丢失");
	return { ...chunk, status };
}

function requireChapterExtraction(
	db: CanonStore,
	chapterId: string,
): CanonChapterExtractionRecord {
	const record = db.getCanonChapterExtraction(chapterId);
	if (record === null) throw new Error(`章节 ${chapterId} 的抽取进度不存在`);
	return record;
}
