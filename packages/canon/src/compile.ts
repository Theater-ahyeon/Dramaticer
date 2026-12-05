import { canonStore } from "./canon-store.js";
import {
	type CanonCompileCallOptions,
	markCanonTurningPoints,
	mergeCanonEntities,
	requireCompilation,
} from "./compile-merge.js";
import { compileCanonEntityPages } from "./compile-pages.js";
import type { CanonCompilationRecord } from "./types.js";

export {
	CANON_COMPILE_MAX_TOKENS,
	CANON_MERGE_ENTITIES_PER_CALL,
	CANON_TURNING_POINTS_PER_CALL,
	type CanonCompileCallOptions,
	type CanonMergeBatch,
	type CanonMergePlan,
	buildCanonTimelinePatches,
	markCanonTurningPoints,
	mergeCanonEntities,
	planCanonEntityMerges,
} from "./compile-merge.js";
export {
	CANON_PAGES_PER_CALL,
	CANON_WORLD_INDEX_MAX_CHARS,
	buildCanonStartingPages,
	buildCanonWorldIndex,
	compileCanonEntityPages,
	renderCanonWorldIndex,
	sliceCanonEntityPage,
} from "./compile-pages.js";

export interface CanonCompileOptions extends CanonCompileCallOptions {}

/** 一次完整汇编：合并 → 时间线与关键转折 → 实体页。失败写 failed，成功写 done。 */
export async function runCanonCompilation(
	options: CanonCompileOptions,
): Promise<CanonCompilationRecord> {
	const db = canonStore(options.store);
	const { bookId } = options;
	const book = db.getCanonBook(bookId);
	if (book === null) throw new Error(`原著 ${bookId} 不存在`);
	if (!book.hasText) {
		throw new Error("这本原著包不含原文，不需要再汇编");
	}
	if (db.getCanonExtraction(bookId)?.status !== "done") {
		throw new Error("按章抽取还没有完成，不能汇编");
	}
	db.ensureCanonCompilation(bookId);
	db.markCanonCompilationRunning(bookId, options.model);
	options.onProgress?.(requireCompilation(db, bookId));
	try {
		await mergeCanonEntities(options);
		await markCanonTurningPoints(options);
		await compileCanonEntityPages(options);
		return db.finishCanonCompilation(bookId, "done", null);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		db.finishCanonCompilation(bookId, "failed", message);
		throw error;
	}
}
