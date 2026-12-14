import type { URL } from "node:url";
import { V1HttpError } from "./errors.js";

export interface Page<T> {
	readonly items: readonly T[];
	readonly nextCursor: string | null;
}

export interface CursorValue {
	readonly key: string;
	readonly id: string | null;
}

const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;

/**
 * 游标是 base64url(JSON)，客户端不可解析也不可依赖其内部结构。
 * 同时携带 createdAt 与 id：同一毫秒内的多条记录也能稳定翻页。
 */
export function encodeCursor(key: string, id?: string | null): string {
	return Buffer.from(
		JSON.stringify({ v: 1, k: key, ...(id == null ? {} : { i: id }) }),
		"utf8",
	).toString("base64url");
}

export function decodeCursor(cursor: string): CursorValue {
	if (!CURSOR_PATTERN.test(cursor)) {
		throw new V1HttpError(400, "bad_request", "cursor 格式不合法");
	}
	try {
		const parsed = JSON.parse(
			Buffer.from(cursor, "base64url").toString("utf8"),
		) as unknown;
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			(parsed as { v?: unknown }).v === 1 &&
			typeof (parsed as { k?: unknown }).k === "string" &&
			(parsed as { k: string }).k.length > 0 &&
			((parsed as { i?: unknown }).i === undefined ||
				typeof (parsed as { i?: unknown }).i === "string")
		) {
			const id = (parsed as { i?: string }).i;
			return {
				key: (parsed as { k: string }).k,
				id: id === undefined || id.length === 0 ? null : id,
			};
		}
	} catch {
		// 落到统一错误。
	}
	throw new V1HttpError(400, "bad_request", "cursor 格式不合法");
}

/**
 * 倒序列表（createdAt desc, id desc）的“游标之后”判断。
 * 旧游标没有 id 时退化为按 createdAt 严格小于。
 */
export function isAfterCursor(
	item: { readonly createdAt: string; readonly id: string },
	cursor: CursorValue | null,
): boolean {
	if (cursor === null) return true;
	if (item.createdAt < cursor.key) return true;
	if (item.createdAt > cursor.key) return false;
	return cursor.id !== null && item.id < cursor.id;
}

export function parseLimit(url: URL, fallback = 50, max = 200): number {
	const raw = url.searchParams.get("limit");
	if (raw === null) return fallback;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1 || value > max) {
		throw new V1HttpError(400, "bad_request", `limit 必须是 1-${max} 的整数`);
	}
	return value;
}

export function parseCursor(url: URL): CursorValue | null {
	const raw = url.searchParams.get("cursor");
	return raw === null || raw.length === 0 ? null : decodeCursor(raw);
}

export function toPage<
	T extends { readonly createdAt: string; readonly id: string },
>(items: readonly T[], limit: number): Page<T> {
	const page = items.slice(0, limit);
	const last = page[page.length - 1];
	return {
		items: page,
		nextCursor:
			items.length > limit && last !== undefined
				? encodeCursor(last.createdAt, last.id)
				: null,
	};
}
