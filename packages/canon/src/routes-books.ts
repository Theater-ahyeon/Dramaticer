import type { IncomingMessage, ServerResponse } from "node:http";
import { isJsonObject } from "@dramaticer/core";
import type {
	CanonBookDetailView,
	CanonBooksView,
	CanonChapterDetailView,
	ImportCanonBookResult,
	ImportCanonPackageResult,
} from "@dramaticer/protocol";
import { canonStore } from "./canon-store.js";
import { CanonChapterInUseError } from "./chapter-references.js";
import { canonBookTitle, decodeCanonBytes } from "./decode.js";
import { isEpubZipBytes, parseEpubToCanonChapters } from "./epub-import.js";
import { importCanonPackage } from "./package.js";
import type { CanonChapterSplitResult } from "./repo-mappers.js";
import {
	CANON_IMPORT_MAX_BODY_BYTES,
	CanonHttpError,
	type CanonRouteContext,
	assertKnownKeys,
	fieldError,
	readJsonBody,
	readObjectBody,
	requireCanonBook,
	requireCanonChapter,
	requireMethod,
	sendCanonChapterInUse,
	sendEmpty,
	sendJson,
	toBadRequest,
} from "./routes-common.js";
import { splitCanonText } from "./split.js";
import {
	type CanonChapterKind,
	type CanonChapterRecord,
	type NewCanonChapter,
	isCanonChapterKind,
} from "./types.js";

function decodeCanonBase64(value: string): Uint8Array {
	const compact = value.replace(/^data:[^,]*,/, "").replace(/\s/g, "");
	if (compact.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
		throw fieldError("dataBase64", "dataBase64 不是合法的 base64");
	}
	const bytes = Buffer.from(compact, "base64");
	if (bytes.length === 0) {
		throw fieldError("dataBase64", "dataBase64 解码后是空文件");
	}
	return new Uint8Array(bytes);
}

export async function handleImportCanonBook(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: CanonRouteContext,
): Promise<void> {
	const db = canonStore(ctx.store);
	const body = await readJsonBody(req, CANON_IMPORT_MAX_BODY_BYTES);
	if (!isJsonObject(body)) {
		throw fieldError("body", "请求体必须是 JSON 对象");
	}
	assertKnownKeys(body, ["title", "filename", "dataBase64", "text"]);
	for (const key of ["title", "filename", "dataBase64", "text"] as const) {
		const value = body[key];
		if (value !== undefined && typeof value !== "string") {
			throw fieldError(key, `${key} 必须是字符串`);
		}
	}
	const hasText = typeof body.text === "string" && body.text.trim().length > 0;
	const hasBase64 =
		typeof body.dataBase64 === "string" && body.dataBase64.trim().length > 0;
	if (hasText === hasBase64) {
		throw fieldError("body", "text 与 dataBase64 必须给一个，也只给一个");
	}
	const filename =
		typeof body.filename === "string" ? body.filename.trim() || null : null;
	let encoding: string;
	let chapters: readonly NewCanonChapter[];
	let epubTitle: string | null = null;
	if (hasText) {
		encoding = "utf-8";
		try {
			chapters = splitCanonText(body.text as string);
		} catch (error) {
			throw toBadRequest(error, "text");
		}
	} else {
		const bytes = decodeCanonBase64(body.dataBase64 as string);
		if (isEpubZipBytes(bytes) || filename?.toLowerCase().endsWith(".epub")) {
			try {
				const parsed = parseEpubToCanonChapters(bytes, {
					fallbackTitle: typeof body.title === "string" ? body.title : null,
				});
				chapters = parsed.chapters;
				encoding = parsed.encoding;
				epubTitle = parsed.title;
			} catch (error) {
				throw toBadRequest(error, "dataBase64");
			}
		} else {
			let text: string;
			try {
				const decoded = decodeCanonBytes(bytes);
				text = decoded.text;
				encoding = decoded.encoding;
			} catch (error) {
				throw toBadRequest(error, "dataBase64");
			}
			try {
				chapters = splitCanonText(text);
			} catch (error) {
				throw toBadRequest(error, "text");
			}
		}
	}
	const title = canonBookTitle(
		typeof body.title === "string" && body.title.trim().length > 0
			? body.title
			: epubTitle,
		filename,
	);
	const created = db.createCanonBook({
		title,
		filename,
		encoding,
		chapters,
	});
	const result: ImportCanonBookResult = {
		book: created.book,
		chapters: db.listCanonChapters(created.book.id),
	};
	sendJson(res, 201, result);
}

export async function handleCanonPackageImport(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: CanonRouteContext,
): Promise<void> {
	const body = await readJsonBody(req, CANON_IMPORT_MAX_BODY_BYTES);
	if (!isJsonObject(body)) {
		throw fieldError("body", "请求体必须是 JSON 对象");
	}
	assertKnownKeys(body, ["package"]);
	if (body.package === undefined) {
		throw fieldError("package", "缺少 package");
	}
	let created: ReturnType<typeof importCanonPackage>;
	try {
		created = importCanonPackage(ctx.store, body.package);
	} catch (error) {
		throw toBadRequest(error, "package");
	}
	const result: ImportCanonPackageResult = {
		book: created.book,
		chapters: created.chapters,
	};
	sendJson(res, 201, result);
}

export async function handleCanonBooksCollection(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	ctx: CanonRouteContext,
): Promise<void> {
	const db = canonStore(ctx.store);
	if (method === "GET") {
		const view: CanonBooksView = { books: db.listCanonBooks() };
		sendJson(res, 200, view);
		return;
	}
	requireMethod(method, ["POST"]);
	await handleImportCanonBook(req, res, ctx);
}

export function handleCanonBookItem(
	res: ServerResponse,
	method: string,
	ctx: CanonRouteContext,
	bookId: string,
): void {
	const db = canonStore(ctx.store);
	if (method === "DELETE") {
		const bindings = db.countCanonBookBindingReferences(bookId);
		if (!db.deleteCanonBook(bookId)) {
			throw new CanonHttpError(404, "not_found", `原著不存在：${bookId}`);
		}
		ctx.log?.(
			`[canon] 删除原著 ${bookId} 级联删除引用：story_canon=${bindings.storyCanon} canon_cursors=${bindings.cursors} canon_event_edits=${bindings.eventEdits} total=${bindings.total}`,
		);
		sendEmpty(res, 204, {
			"X-Canon-Deleted-Bindings": String(bindings.total),
		});
		return;
	}
	requireMethod(method, ["GET"]);
	const view: CanonBookDetailView = {
		book: requireCanonBook(ctx, bookId),
		chapters: db.listCanonChapters(bookId),
	};
	sendJson(res, 200, view);
}

export async function handleCanonChapterItem(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	ctx: CanonRouteContext,
	bookId: string,
	chapterId: string,
): Promise<void> {
	const db = canonStore(ctx.store);
	if (method === "GET") {
		const view: CanonChapterDetailView = {
			chapter: requireCanonChapter(ctx, bookId, chapterId),
		};
		sendJson(res, 200, view);
		return;
	}
	requireMethod(method, ["PATCH"]);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["title", "kind"]);
	if (body.title === undefined && body.kind === undefined) {
		throw fieldError("body", "至少给 title 或 kind");
	}
	const update: {
		title?: string;
		kind?: CanonChapterKind;
	} = {};
	if (body.title !== undefined) {
		if (typeof body.title !== "string") {
			throw fieldError("title", "title 必须是字符串");
		}
		update.title = body.title;
	}
	if (body.kind !== undefined) {
		if (!isCanonChapterKind(body.kind)) {
			throw fieldError(
				"kind",
				"kind 必须是 chapter、prologue、epilogue 或 extra",
			);
		}
		update.kind = body.kind;
	}
	let chapter: CanonChapterRecord | null;
	try {
		chapter = db.updateCanonChapter(bookId, chapterId, update);
	} catch (error) {
		throw toBadRequest(error, "title");
	}
	if (chapter === null) {
		throw new CanonHttpError(404, "not_found", `章节不存在：${chapterId}`);
	}
	const view: CanonChapterDetailView = { chapter };
	sendJson(res, 200, view);
}

export async function handleCanonChapterMutation(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: CanonRouteContext,
	bookId: string,
	chapterId: string,
	action: string,
): Promise<void> {
	const db = canonStore(ctx.store);
	if (action === "merge-next") {
		try {
			db.mergeCanonChapterWithNext(bookId, chapterId);
		} catch (error) {
			throw toBadRequest(error, "chapterId");
		}
		if (db.getCanonChapter(bookId, chapterId) === null) {
			throw new CanonHttpError(404, "not_found", `章节不存在：${chapterId}`);
		}
		const view: CanonBookDetailView = {
			book: requireCanonBook(ctx, bookId),
			chapters: db.listCanonChapters(bookId),
		};
		sendJson(res, 200, view);
		return;
	}
	if (action === "split") {
		const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
		assertKnownKeys(body, ["paragraphIndex"]);
		const paragraphIndex = body.paragraphIndex;
		if (
			typeof paragraphIndex !== "number" ||
			!Number.isInteger(paragraphIndex)
		) {
			throw fieldError("paragraphIndex", "paragraphIndex 必须是整数");
		}
		let result: CanonChapterSplitResult | null;
		try {
			result = db.splitCanonChapter(bookId, chapterId, paragraphIndex);
		} catch (error) {
			if (error instanceof CanonChapterInUseError) {
				sendCanonChapterInUse(res, error);
				return;
			}
			throw toBadRequest(error, "paragraphIndex");
		}
		if (result === null) {
			throw new CanonHttpError(404, "not_found", `章节不存在：${chapterId}`);
		}
		const view: CanonBookDetailView = {
			book: requireCanonBook(ctx, bookId),
			chapters: db.listCanonChapters(bookId),
		};
		sendJson(res, 200, view);
		return;
	}
	throw new CanonHttpError(404, "not_found", "没有这个接口");
}
