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
	CanonNoTextExtractionError,
	assertChapterEventsUnreferenced,
	assertChaptersExtractable,
} from "./chapter-references.js";
import { planCanonChunks } from "./estimate.js";
import {
	canonicalizeExtraction,
	chunkPlanMatches,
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

function collectStaleExtractedChapters(
	db: CanonStore,
	bookId: string,
): readonly { readonly chapterId: string; readonly chapterTitle: string }[] {
	const stale: { readonly chapterId: string; readonly chapterTitle: string }[] =
		[];
	for (const chapter of db.listCanonChapterRecords(bookId)) {
		const existing = db.getCanonChapterExtraction(chapter.id);
		if (existing !== null && chunkPlanMatches(existing.chunks, chapter)) {
			continue;
		}
		if (existing !== null) {
			stale.push({ chapterId: chapter.id, chapterTitle: chapter.title });
		}
	}
	return stale;
}

/** 整书抽取前检查所有会被清理旧结果的章节是否被故事引用；路由用它提前返回 409。 */
export function assertCanonBookExtractionAllowed(
	store: CanonDbSource,
	bookId: string,
): void {
	const db = canonStore(store);
	assertBookHasText(db, bookId);
	assertChaptersExtractable(
		db.db,
		bookId,
		collectStaleExtractedChapters(db, bookId),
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
		const chapters = db.listCanonChapterRecords(bookId);
		assertChaptersExtractable(
			db.db,
			bookId,
			collectStaleExtractedChapters(db, bookId),
		);
		db.ensureCanonExtraction(bookId);
		for (const chapter of chapters) {
			const existing = db.getCanonChapterExtraction(chapter.id);
			if (existing !== null && chunkPlanMatches(existing.chunks, chapter))
				continue;
			if (existing !== null) {
				db.clearCanonChapterResults(chapter.id);
			}
			db.resetCanonChapterExtraction(bookId, chapter.id, {
				chapterOrdinal: chapter.ordinal,
				chunks: planCanonChunks(chapter.paragraphs),
			});
		}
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
		const existing = db.getCanonChapterExtraction(chapter.id);
		if (
			existing?.status === "done" &&
			chunkPlanMatches(existing.chunks, chapter)
		) {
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

/** 单章抽取会在清理旧结果时检查章节事件是否被故事引用；路由用它提前返回 409。 */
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
	const existing = db.getCanonChapterExtraction(chapterId);
	const stale =
		mode === "full" ||
		existing === null ||
		!chunkPlanMatches(existing.chunks, chapter);
	if (!stale) return;
	assertChapterEventsUnreferenced(db.db, {
		bookId,
		chapterId,
		chapterTitle: chapter.title,
	});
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
	db.ensureCanonExtraction(bookId);
	const plan = planCanonChunks(chapter.paragraphs);
	const existing = db.getCanonChapterExtraction(chapterId);
	const stale =
		options.mode === "full" ||
		existing === null ||
		!chunkPlanMatches(existing.chunks, chapter);
	if (stale) {
		db.clearCanonChapterResults(chapterId);
		if (options.mode === "full")
			rebuildCanonEntityRoster(options.store, bookId);
	}
	const progress = stale
		? db.resetCanonChapterExtraction(bookId, chapterId, {
				chapterOrdinal: chapter.ordinal,
				chunks: plan,
			})
		: existing;
	if (progress === null) {
		throw new Error(`章节 ${chapterId} 的抽取进度创建失败`);
	}
	const base = progress;
	const chunks = plan.map(
		(chunk, index) =>
			base.chunks[index] ?? {
				...chunk,
				status: "pending" as const,
				error: null,
				tokens: 0,
			},
	);
	db.setCanonChapterExtraction(bookId, chapterId, {
		status: "running",
		chunks,
		lastError: null,
		tokens: base.tokens,
	});
	let calls = 0;
	let tokens = progress.tokens;
	let firstError: string | null = null;
	const abortStaleChunk = (
		chunkIndex: number,
	): CanonChapterExtractionResult => {
		const currentExtraction = db.getCanonChapterExtraction(chapterId);
		if (currentExtraction !== null) {
			const restoredChunks = currentExtraction.chunks.map((item, index) =>
				index === chunkIndex && item.status === "running"
					? { ...item, status: "pending" as const, error: null }
					: item,
			);
			db.setCanonChapterExtraction(bookId, chapterId, {
				status: hasFailed(restoredChunks) ? "failed" : "pending",
				chunks: restoredChunks,
				lastError: currentExtraction.lastError,
				tokens: currentExtraction.tokens,
			});
			db.refreshCanonExtraction(bookId);
			return {
				chapter: requireChapterExtraction(db, chapterId),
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
	for (let index = 0; index < plan.length; index += 1) {
		const chunk = plan[index];
		const current = chunks[index];
		if (chunk === undefined || current === undefined) continue;
		if (current.status === "done") continue;
		if (
			db.getCanonExtraction(bookId)?.status !== "running" ||
			options.signal?.aborted
		) {
			db.setCanonChapterExtraction(bookId, chapterId, {
				status: hasFailed(chunks) ? "failed" : "pending",
				chunks,
				lastError: firstError,
				tokens,
			});
			db.refreshCanonExtraction(bookId);
			return {
				chapter: requireChapterExtraction(db, chapterId),
				calls,
				tokens,
			};
		}
		chunks[index] = { ...current, status: "running", error: null };
		db.setCanonChapterExtraction(bookId, chapterId, {
			status: "running",
			chunks,
			lastError: firstError,
			tokens,
		});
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
			if (!chapterStructureMatches(db, bookId, chapterId, chapter)) {
				return abortStaleChunk(index);
			}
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
				if (!chapterStructureMatches(db, bookId, chapterId, chapter)) {
					return abortStaleChunk(index);
				}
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
				if (!chapterStructureMatches(db, bookId, chapterId, chapter)) {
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
			if (staleAtCommit) return abortStaleChunk(index);
		} catch (error) {
			if (options.signal?.aborted) {
				chunks[index] = {
					...chunkStatus(chunks[index], "pending"),
					error: null,
				};
				db.setCanonChapterExtraction(bookId, chapterId, {
					status: "pending",
					chunks,
					lastError: firstError,
					tokens,
				});
				db.refreshCanonExtraction(bookId);
				return {
					chapter: requireChapterExtraction(db, chapterId),
					calls,
					tokens,
				};
			}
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
	const status = hasFailed(chunks) ? "failed" : "done";
	db.setCanonChapterExtraction(bookId, chapterId, {
		status,
		chunks,
		lastError: firstError,
		tokens,
	});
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
	status: "pending" | "done" | "failed",
): CanonChunkProgress {
	if (chunk === undefined) throw new Error("块进度丢失");
	return { ...chunk, status };
}

function hasFailed(chunks: readonly CanonChunkProgress[]): boolean {
	return chunks.some((chunk) => chunk.status === "failed");
}

function requireChapterExtraction(
	db: CanonStore,
	chapterId: string,
): CanonChapterExtractionRecord {
	const record = db.getCanonChapterExtraction(chapterId);
	if (record === null) throw new Error(`章节 ${chapterId} 的抽取进度不存在`);
	return record;
}
