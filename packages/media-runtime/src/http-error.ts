import type { ApiErrorCode } from "@dramaticer/protocol";

export class VisualStageHttpError extends Error {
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
