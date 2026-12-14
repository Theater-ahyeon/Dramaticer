import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { V1HttpError } from "./errors.js";

/** 强 ETag：对规范化 JSON 的 SHA-256，客户端可原样回传 If-Match。 */
export function computeEtag(value: unknown): string {
	const digest = createHash("sha256")
		.update(JSON.stringify(value))
		.digest("base64url");
	return `"${digest}"`;
}

export function ifMatchHeader(req: IncomingMessage): string | null {
	const raw = req.headers["if-match"];
	if (typeof raw !== "string" || raw.trim().length === 0) return null;
	return raw.trim();
}

/**
 * CAS 校验：If-Match 必须存在且与当前 ETag 强匹配；`*` 只要求资源存在。
 * 未提供 If-Match 返回 428，避免调用方误以为是无条件写。
 */
export function requireIfMatch(
	req: IncomingMessage,
	currentEtag: string,
): void {
	const header = ifMatchHeader(req);
	if (header === null) {
		throw new V1HttpError(
			428,
			"precondition_failed",
			"写操作需要 If-Match 当前 ETag",
			{ details: { currentEtag } },
		);
	}
	const candidates = header.split(",").map((part) => part.trim());
	if (candidates.includes("*")) return;
	if (!candidates.includes(currentEtag)) {
		throw new V1HttpError(
			412,
			"precondition_failed",
			"资源已变化，请重新读取后再提交",
			{ details: { currentEtag } },
		);
	}
}
