import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	CanonChapterExtractRequest,
	CanonCompiledView,
	CanonEstimateView,
	CanonExtractionOverviewView,
	CanonExtractionView,
	CanonPackageView,
} from "@dramaticer/protocol";
import { canonStore } from "./canon-store.js";
import {
	CanonChapterInUseError,
	CanonNoTextExtractionError,
} from "./chapter-references.js";
import { buildCanonStartingPages, buildCanonWorldIndex } from "./compile.js";
import { estimateCanonExtraction } from "./estimate.js";
import {
	assertCanonBookExtractionAllowed,
	assertCanonChapterExtractionAllowed,
} from "./extract.js";
import { canonPackageFilename, exportCanonPackage } from "./package.js";
import {
	CanonHttpError,
	type CanonRouteContext,
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	requireCanonBook,
	requireCanonChapter,
	requireCanonWorker,
	requireMethod,
	sendCanonChapterInUse,
	sendJson,
} from "./routes-common.js";

export function canonExtractionView(
	ctx: CanonRouteContext,
	bookId: string,
	chapterId?: string,
): CanonExtractionView {
	const db = canonStore(ctx.store);
	const extraction =
		db.getCanonExtraction(bookId) ?? db.ensureCanonExtraction(bookId);
	const chapterProgress = new Map(
		db
			.listCanonChapterExtractions(bookId)
			.map((item) => [item.chapterId, item]),
	);
	return {
		extraction,
		chapters: db.listCanonChapters(bookId).map((chapter) => ({
			chapter,
			extraction: chapterProgress.get(chapter.id) ?? null,
		})),
		events: db.listCanonEvents(bookId, { chapterId }),
		voices: db.listCanonVoices(bookId, { chapterId }),
		facts: db.listCanonFacts(bookId, { chapterId }),
		entities: db.listCanonEntities(bookId),
	};
}

function requireCanonCompilation(ctx: CanonRouteContext, bookId: string) {
	const compilation = canonStore(ctx.store).getCanonCompilation(bookId);
	if (compilation === null) {
		throw new CanonHttpError(409, "conflict", "这本原著还没有汇编任务");
	}
	return compilation;
}

/** 汇编结果；带截止章节时附上防剧透切片后的记事页与世界索引预览。 */
export function canonCompiledView(
	ctx: CanonRouteContext,
	bookId: string,
	upToChapter?: number,
): CanonCompiledView {
	const db = canonStore(ctx.store);
	return {
		compilation: requireCanonCompilation(ctx, bookId),
		entities: db.listCanonCompiledEntities(bookId),
		events: db.listCanonEvents(bookId),
		voices: db.listCanonVoices(bookId),
		facts: db.listCanonFacts(bookId),
		pages:
			upToChapter === undefined
				? null
				: buildCanonStartingPages(ctx.store, bookId, upToChapter),
		worldIndex:
			upToChapter === undefined
				? null
				: buildCanonWorldIndex(ctx.store, bookId, upToChapter),
	};
}

export function handleCanonExtractOverview(
	res: ServerResponse,
	ctx: CanonRouteContext,
): void {
	const db = canonStore(ctx.store);
	const overview: CanonExtractionOverviewView = {
		books: db.listCanonBooks().map((book) => ({
			book,
			extraction: db.getCanonExtraction(book.id),
			compilation: db.getCanonCompilation(book.id),
		})),
	};
	sendJson(res, 200, overview);
}

export async function handleCanonCompileStart(
	res: ServerResponse,
	ctx: CanonRouteContext,
	bookId: string,
): Promise<void> {
	const db = canonStore(ctx.store);
	const book = requireCanonBook(ctx, bookId);
	if (!book.hasText) {
		throw new CanonHttpError(409, "conflict", "这本原著包不含原文，不需要汇编");
	}
	if (db.getCanonExtraction(bookId)?.status !== "done") {
		throw new CanonHttpError(409, "conflict", "按章抽取还没有完成，不能汇编");
	}
	const worker = requireCanonWorker(ctx);
	const model = await worker.modelAlias();
	if (model === null) {
		throw new CanonHttpError(
			409,
			"conflict",
			"没有可用的后台模型：在设置里配置 background 或 settler 角色",
		);
	}
	db.ensureCanonCompilation(bookId);
	db.markCanonCompilationRunning(bookId, model);
	worker.startCompile(bookId);
	sendJson(res, 202, canonCompiledView(ctx, bookId));
}

export function handleCanonCompiledGet(
	res: ServerResponse,
	url: URL,
	ctx: CanonRouteContext,
	bookId: string,
): void {
	const db = canonStore(ctx.store);
	const book = requireCanonBook(ctx, bookId);
	const upToChapter = queryInteger(
		url,
		"upToChapter",
		1,
		Math.max(book.chapterCount, 1),
	);
	db.ensureCanonCompilation(bookId);
	sendJson(res, 200, canonCompiledView(ctx, bookId, upToChapter));
}

export function handleCanonExportGet(
	res: ServerResponse,
	url: URL,
	ctx: CanonRouteContext,
	bookId: string,
): void {
	requireCanonBook(ctx, bookId);
	const raw = url.searchParams.get("includeText");
	if (raw !== null && raw !== "0" && raw !== "1") {
		throw fieldError("includeText", "includeText 只能是 0 或 1");
	}
	let payload: CanonPackageView;
	try {
		payload = exportCanonPackage(ctx.store, bookId, {
			includeText: raw === "1",
		});
	} catch (error) {
		throw new CanonHttpError(
			409,
			"conflict",
			error instanceof Error ? error.message : String(error),
		);
	}
	const filename = canonPackageFilename(ctx.store, bookId);
	sendJson(res, 200, payload, {
		"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
	});
}

export async function handleCanonEstimateGet(
	res: ServerResponse,
	ctx: CanonRouteContext,
	bookId: string,
): Promise<void> {
	const db = canonStore(ctx.store);
	requireCanonBook(ctx, bookId);
	const model = ctx.worker === null ? null : await ctx.worker.modelAlias();
	const chapters = db.listCanonChapterRecords(bookId);
	const view: CanonEstimateView = estimateCanonExtraction({
		bookId,
		chapters: chapters.map((chapter) => ({ paragraphs: chapter.paragraphs })),
		model,
		roster: db.listCanonEntities(bookId).map((entity) => ({
			name: entity.name,
			aliases: entity.aliases,
			kind: entity.kind,
		})),
	});
	sendJson(res, 200, view);
}

export async function handleCanonExtractBookRoute(
	res: ServerResponse,
	url: URL,
	method: string,
	ctx: CanonRouteContext,
	bookId: string,
	parts: readonly string[],
): Promise<void> {
	const db = canonStore(ctx.store);
	if (parts.length === 4) {
		requireMethod(method, ["GET"]);
		requireCanonBook(ctx, bookId);
		const chapterId = url.searchParams.get("chapterId") ?? undefined;
		if (chapterId !== undefined) {
			requireCanonChapter(ctx, bookId, chapterId);
		}
		sendJson(res, 200, canonExtractionView(ctx, bookId, chapterId));
		return;
	}
	const action = parts[4];
	if ((action !== "start" && action !== "pause") || parts.length !== 5) {
		throw new CanonHttpError(404, "not_found", "没有这个接口");
	}
	requireMethod(method, ["POST"]);
	requireCanonBook(ctx, bookId);
	if (action === "pause") {
		db.pauseCanonExtraction(bookId);
		sendJson(res, 200, canonExtractionView(ctx, bookId));
		return;
	}
	try {
		assertCanonBookExtractionAllowed(ctx.store, bookId);
	} catch (error) {
		if (error instanceof CanonChapterInUseError) {
			sendCanonChapterInUse(res, error);
			return;
		}
		if (error instanceof CanonNoTextExtractionError) {
			throw new CanonHttpError(409, "conflict", error.message);
		}
		throw error;
	}
	const worker = requireCanonWorker(ctx);
	const model = await worker.modelAlias();
	if (model === null) {
		throw new CanonHttpError(
			409,
			"conflict",
			"没有可用的后台模型：在设置里配置 background 或 settler 角色",
		);
	}
	db.markCanonExtractionRunning(bookId, model);
	worker.startBook(bookId);
	sendJson(res, 202, canonExtractionView(ctx, bookId));
}

export async function handleCanonChapterExtractRoute(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: CanonRouteContext,
	bookId: string,
	chapterId: string,
): Promise<void> {
	const db = canonStore(ctx.store);
	requireCanonBook(ctx, bookId);
	requireCanonChapter(ctx, bookId, chapterId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["mode"]);
	let mode: CanonChapterExtractRequest["mode"] = "resume";
	if (body.mode !== undefined) {
		if (body.mode !== "resume" && body.mode !== "full") {
			throw fieldError("mode", "mode 只能是 resume 或 full");
		}
		mode = body.mode;
	}
	try {
		assertCanonChapterExtractionAllowed(ctx.store, bookId, chapterId, mode);
	} catch (error) {
		if (error instanceof CanonChapterInUseError) {
			sendCanonChapterInUse(res, error);
			return;
		}
		if (error instanceof CanonNoTextExtractionError) {
			throw new CanonHttpError(409, "conflict", error.message);
		}
		throw error;
	}
	const worker = requireCanonWorker(ctx);
	const model = await worker.modelAlias();
	if (model === null) {
		throw new CanonHttpError(
			409,
			"conflict",
			"没有可用的后台模型：在设置里配置 background 或 settler 角色",
		);
	}
	db.markCanonExtractionRunning(bookId, model);
	worker.reextractChapter(bookId, chapterId, mode);
	sendJson(res, 202, canonExtractionView(ctx, bookId, chapterId));
}
