import type { IncomingMessage, ServerResponse } from "node:http";
import { type Story, type StoryStore, isJsonObject } from "@dramaticer/core";
import type { ApiErrorCode, StoryView } from "@dramaticer/protocol";
import { canonStore } from "./canon-store.js";
import type { CanonChapterInUseError } from "./chapter-references.js";
import type { CanonBookRecord, CanonChapterRecord } from "./types.js";
import type { CanonExtractionWorker } from "./worker.js";

/** 32 MB 的 txt 经 base64 是 43 MB，留出余量。 */
export const CANON_IMPORT_MAX_BODY_BYTES = 48 * 1024 * 1024;

export class CanonHttpError extends Error {
	readonly status: number;
	readonly code: ApiErrorCode;
	readonly details: unknown;

	constructor(
		status: number,
		code: ApiErrorCode,
		message: string,
		details?: unknown,
	) {
		super(message);
		this.name = "HttpError";
		this.status = status;
		this.code = code;
		this.details = details;
	}
}

export interface CanonPreparedCardImport {
	readonly cardName: string | null;
	prepareStory?(title: string): void;
	applyInTransaction(startedStoryId: string): string | null;
	cleanup(): Promise<void>;
}

export interface CanonStartStoryHostSupport {
	readonly maxCardBodyBytes: number;
	resolvePersona(body: Record<string, unknown>): {
		readonly playerNameFallback: string | null;
		readonly personaText: string | null;
	};
	prepareCardImport(
		body: Record<string, unknown>,
		storyId: string,
	): Promise<CanonPreparedCardImport | null>;
	toStoryView(storyId: string): StoryView;
}

export interface CanonRouteContext {
	readonly store: StoryStore;
	readonly maxJsonBodyBytes: number;
	readonly worker: CanonExtractionWorker | null;
	readonly startStorySupport?: CanonStartStoryHostSupport;
	readonly log?: (line: string) => void;
}

/** 章节事件被故事引用时统一返回 409 与结构化字段。 */
export function sendCanonChapterInUse(
	res: ServerResponse,
	error: CanonChapterInUseError,
): void {
	const body: Record<string, unknown> = {
		code: error.code,
		message: error.message,
		bookId: error.bookId,
		chapterId: error.chapterId,
		chapterTitle: error.chapterTitle,
		storyIds: error.storyIds,
	};
	if (error.blockedChapters.length > 1) {
		body.blockedChapters = error.blockedChapters;
	}
	sendJson(res, 409, { error: body });
}

export function sendJson(
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Readonly<Record<string, string>> = {},
): void {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(payload),
		"X-Content-Type-Options": "nosniff",
		...headers,
	});
	res.end(payload);
}

export function sendEmpty(
	res: ServerResponse,
	status: number,
	headers: Readonly<Record<string, string>> = {},
): void {
	res.writeHead(status, headers);
	res.end();
}

export async function readJsonBody(
	req: IncomingMessage,
	limitBytes: number,
): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk)
			? chunk
			: Buffer.from(chunk as Uint8Array);
		size += buffer.length;
		if (size <= limitBytes) chunks.push(buffer);
	}
	if (size > limitBytes) {
		throw new CanonHttpError(
			413,
			"payload_too_large",
			`请求体超过 ${limitBytes} 字节上限`,
			{ limitBytes, size },
		);
	}
	if (size === 0) {
		throw new CanonHttpError(400, "bad_request", "请求体不能为空");
	}
	const text = Buffer.concat(chunks).toString("utf8");
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new CanonHttpError(400, "bad_request", "请求体不是合法 JSON");
	}
}

export async function readObjectBody(
	req: IncomingMessage,
	maxJsonBodyBytes: number,
): Promise<Record<string, unknown>> {
	const body = await readJsonBody(req, maxJsonBodyBytes);
	if (!isJsonObject(body)) {
		throw new CanonHttpError(400, "bad_request", "请求体必须是 JSON 对象");
	}
	return body;
}

export function fieldError(path: string, message: string): CanonHttpError {
	return new CanonHttpError(400, "bad_request", message, { path });
}

export function toBadRequest(error: unknown, path?: string): CanonHttpError {
	const message = error instanceof Error ? error.message : String(error);
	return path === undefined
		? new CanonHttpError(400, "bad_request", message)
		: fieldError(path, message);
}

export function assertKnownKeys(
	record: Record<string, unknown>,
	allowed: readonly string[],
): void {
	for (const key of Object.keys(record)) {
		if (!allowed.includes(key)) {
			throw fieldError(key, `未知字段：${key}`);
		}
	}
}

export function requireMethod(
	method: string,
	allowed: readonly string[],
): void {
	if (!allowed.includes(method)) {
		throw new CanonHttpError(405, "bad_request", `不支持的请求方法：${method}`);
	}
}

export function requireText(value: unknown, path: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw fieldError(path, `缺少非空字符串 ${path}`);
	}
	return value.trim();
}

export function queryInteger(
	url: URL,
	name: string,
	min: number,
	max: number,
): number | undefined {
	const raw = url.searchParams.get(name);
	if (raw === null) return undefined;
	if (!/^\d+$/.test(raw)) {
		throw fieldError(name, `${name} 必须是非负整数`);
	}
	const value = Number(raw);
	if (value < min || value > max) {
		throw fieldError(name, `${name} 必须在 ${min} 到 ${max} 之间`);
	}
	return value;
}

export function parseIntInRange(
	value: unknown,
	label: string,
	min: number,
	max: number,
): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < min ||
		value > max
	) {
		throw fieldError(label, `${label} 必须是 ${min} 到 ${max} 之间的整数`);
	}
	return value;
}

export function pathSegments(pathname: string): readonly string[] {
	return pathname
		.replace(/^\/api\/?/, "")
		.split("/")
		.filter((part) => part.length > 0)
		.map((part) => {
			try {
				return decodeURIComponent(part);
			} catch {
				throw new CanonHttpError(400, "bad_request", "请求路径编码不合法");
			}
		});
}

export function requireStory(store: StoryStore, storyId: string): Story {
	const story = store.getStory(storyId);
	if (story === null) {
		throw new CanonHttpError(404, "not_found", `故事不存在：${storyId}`);
	}
	return story;
}

export function requireCanonBook(
	ctx: CanonRouteContext,
	bookId: string,
): CanonBookRecord {
	const book = canonStore(ctx.store).getCanonBook(bookId);
	if (book === null) {
		throw new CanonHttpError(404, "not_found", `原著不存在：${bookId}`);
	}
	return book;
}

export function requireCanonChapter(
	ctx: CanonRouteContext,
	bookId: string,
	chapterId: string,
): CanonChapterRecord {
	const chapter = canonStore(ctx.store).getCanonChapter(bookId, chapterId);
	if (chapter === null) {
		throw new CanonHttpError(404, "not_found", `章节不存在：${chapterId}`);
	}
	return chapter;
}

export function requireCanonWorker(
	ctx: CanonRouteContext,
): CanonExtractionWorker {
	const worker = ctx.worker;
	if (worker === null) {
		throw new CanonHttpError(
			409,
			"conflict",
			"还没有配置模型渠道，不能调用原著的后台模型",
		);
	}
	return worker;
}
