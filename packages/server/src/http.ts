import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import {
	brotliCompress,
	brotliCompressSync,
	gzip,
	gzipSync,
	constants as zlibConstants,
} from "node:zlib";
import type { ApiErrorCode, ApiErrorResponse } from "@dramaticer/protocol";

export type SupportedEncoding = "br" | "gzip" | null;

const JSON_COMPRESS_MIN_BYTES = 2_048;
const ASYNC_COMPRESS_MIN_BYTES = 32 * 1024;
const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const PENDING_RESPONSES = new WeakMap<ServerResponse, Promise<void>>();

/** 按客户端 `Accept-Encoding` 选择压缩算法（优先 `br`，其次 `gzip`）。 */
export function selectContentEncoding(
	acceptEncoding: string | string[] | undefined,
): SupportedEncoding {
	if (acceptEncoding === undefined) return null;
	const raw = Array.isArray(acceptEncoding)
		? acceptEncoding.join(",")
		: acceptEncoding;
	const lower = raw.toLowerCase();
	if (/\bbr\b/.test(lower) && !/\bbr\s*;\s*q=0(?:\.0+)?\b/.test(lower)) {
		return "br";
	}
	if (/\bgzip\b/.test(lower) && !/\bgzip\s*;\s*q=0(?:\.0+)?\b/.test(lower)) {
		return "gzip";
	}
	return null;
}

export function compressBuffer(
	buffer: Buffer,
	encoding: Exclude<SupportedEncoding, null>,
): Buffer {
	if (encoding === "br") {
		return brotliCompressSync(buffer, {
			params: {
				[zlibConstants.BROTLI_PARAM_QUALITY]: 4,
			},
		});
	}
	return gzipSync(buffer, { level: 6 });
}

export async function compressBufferAsync(
	buffer: Buffer,
	encoding: Exclude<SupportedEncoding, null>,
): Promise<Buffer> {
	if (encoding === "br") {
		return await brotliCompressAsync(buffer, {
			params: {
				[zlibConstants.BROTLI_PARAM_QUALITY]: 4,
			},
		});
	}
	return await gzipAsync(buffer, { level: 6 });
}

/** 等待通过 `sendJson` 发起的异步大体积响应压缩完成。 */
export async function flushPendingResponse(res: ServerResponse): Promise<void> {
	const pending = PENDING_RESPONSES.get(res);
	if (pending !== undefined) {
		await pending;
	}
}

/** 路由里抛出的错误；统一转换成 `{error:{code,message,details?}}`。 */
export class HttpError extends Error {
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

export function sendJson(
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Readonly<Record<string, string>> = {},
): void {
	res.statusCode = status;
	const raw = Buffer.from(JSON.stringify(body), "utf8");
	const encoding =
		raw.length >= JSON_COMPRESS_MIN_BYTES && !("Content-Encoding" in headers)
			? selectContentEncoding(res.req?.headers?.["accept-encoding"])
			: null;
	const writePayload = (
		payload: Buffer,
		appliedEncoding: SupportedEncoding,
	): void => {
		if (res.writableEnded || res.destroyed) return;
		const outHeaders: Record<string, string | number> = {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Length": payload.length,
			"X-Content-Type-Options": "nosniff",
			...headers,
		};
		if (appliedEncoding !== null) {
			outHeaders["Content-Encoding"] = appliedEncoding;
			outHeaders.Vary = "Accept-Encoding";
		}
		res.writeHead(status, outHeaders);
		res.end(payload);
	};
	if (encoding !== null && raw.length > ASYNC_COMPRESS_MIN_BYTES) {
		const task = compressBufferAsync(raw, encoding)
			.then((compressed) => {
				writePayload(compressed, encoding);
			})
			.catch(() => {
				writePayload(raw, null);
			});
		PENDING_RESPONSES.set(res, task);
		return;
	}
	const payload = encoding !== null ? compressBuffer(raw, encoding) : raw;
	writePayload(payload, encoding);
}

export function sendError(
	res: ServerResponse,
	status: number,
	code: ApiErrorCode,
	message: string,
	details?: unknown,
): void {
	const body: ApiErrorResponse =
		details === undefined
			? { error: { code, message } }
			: { error: { code, message, details } };
	sendJson(res, status, body);
}

export function sendEmpty(
	res: ServerResponse,
	status: number,
	headers: Readonly<Record<string, string>> = {},
): void {
	res.writeHead(status, headers);
	res.end();
}

/**
 * 读完整个请求体再判断是否超限：直接截断会让客户端先收到连接错误，
 * 看不到 413。超限的部分丢弃，内存占用不随请求体增长。
 */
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
		throw new HttpError(
			413,
			"payload_too_large",
			`请求体超过 ${limitBytes} 字节上限`,
			{ limitBytes, size },
		);
	}
	if (size === 0) {
		throw new HttpError(400, "bad_request", "请求体不能为空");
	}
	const text = Buffer.concat(chunks).toString("utf8");
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new HttpError(400, "bad_request", "请求体不是合法 JSON");
	}
}

/** 读取原始二进制请求体；空体与超限都按统一 HTTP 错误处理。 */
export async function readBinaryBody(
	req: IncomingMessage,
	limitBytes: number,
): Promise<Buffer> {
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
		throw new HttpError(
			413,
			"payload_too_large",
			`请求体超过 ${limitBytes} 字节上限`,
			{ limitBytes, size },
		);
	}
	if (size === 0) {
		throw new HttpError(400, "bad_request", "请求体不能为空");
	}
	return Buffer.concat(chunks);
}

/** 与 `readJsonBody` 相同，但没有请求体时返回 null；重 roll 的原因可以省略。 */
export async function readOptionalJsonBody(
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
		throw new HttpError(
			413,
			"payload_too_large",
			`请求体超过 ${limitBytes} 字节上限`,
			{ limitBytes, size },
		);
	}
	if (size === 0) return null;
	const text = Buffer.concat(chunks).toString("utf8");
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new HttpError(400, "bad_request", "请求体不是合法 JSON");
	}
}
