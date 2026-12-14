import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { ApiErrorCode, V1Error } from "@dramaticer/protocol";
import { sendJson } from "../http.js";

export class V1HttpError extends Error {
	readonly status: number;
	readonly code: ApiErrorCode;
	readonly details: unknown;
	readonly retryable: boolean;
	readonly retryAfterSeconds: number | null;

	constructor(
		status: number,
		code: ApiErrorCode,
		message: string,
		options: {
			readonly details?: unknown;
			readonly retryable?: boolean;
			readonly retryAfterSeconds?: number;
		} = {},
	) {
		super(message);
		this.name = "V1HttpError";
		this.status = status;
		this.code = code;
		this.details = options.details;
		this.retryable = options.retryable ?? false;
		this.retryAfterSeconds = options.retryAfterSeconds ?? null;
	}
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export function resolveRequestId(
	headers: Readonly<Record<string, string | string[] | undefined>>,
): string {
	const raw = headers["x-request-id"];
	const value = Array.isArray(raw) ? raw[0] : raw;
	if (typeof value === "string" && REQUEST_ID_PATTERN.test(value)) return value;
	return randomUUID();
}

export function sendV1Error(
	res: ServerResponse,
	error: V1HttpError,
	requestId: string,
): void {
	const body: V1Error = {
		error: {
			code: error.code,
			message: error.message,
			...(error.details === undefined ? {} : { details: error.details }),
			requestId,
			retryable: error.retryable,
		},
	};
	sendJson(res, error.status, body, {
		"X-Request-Id": requestId,
		...(error.retryable
			? { "Retry-After": String(error.retryAfterSeconds ?? 1) }
			: {}),
	});
}

export function asV1Error(error: unknown, requestId: string): V1HttpError {
	if (error instanceof V1HttpError) return error;
	return new V1HttpError(500, "internal", "服务器内部错误", {
		details: { requestId },
	});
}
