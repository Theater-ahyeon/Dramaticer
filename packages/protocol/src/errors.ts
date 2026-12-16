import type { CasConflictDetails } from "@dramaticer/core";

/** 所有 JSON 错误响应共用的错误码。 */
export const API_ERROR_CODES = [
	"bad_request",
	"unauthorized",
	"forbidden",
	"not_found",
	"conflict",
	"payload_too_large",
	"too_many_requests",
	"canon_chapter_in_use",
	"upstream_error",
	"not_implemented",
	"internal",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** HTTP 409 乐观锁冲突的标准 details 载荷（p0a-kernel/03）。 */
export type CasConflictErrorDetails = CasConflictDetails;

export interface ApiErrorBody {
	readonly code: ApiErrorCode;
	readonly message: string;
	/** 字段路径或其它可展示的补充信息，结构由具体接口决定。 */
	readonly details?: unknown;
	readonly bookId?: string;
	readonly chapterId?: string;
	readonly chapterTitle?: string;
	readonly storyIds?: readonly string[];
	readonly blockedChapters?: readonly {
		readonly chapterId: string;
		readonly chapterTitle: string;
		readonly storyIds: readonly string[];
	}[];
}

/** 服务端的统一错误形状。 */
export interface ApiErrorResponse {
	readonly error: ApiErrorBody;
}

/** 仅表示操作成功确认的通用响应。 */
export interface ApiOkResult {
	readonly ok: true;
}
