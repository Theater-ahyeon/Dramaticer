import { HttpError } from "./http.js";
import { toBadRequest } from "./routes-common.js";

const RESTORE_IO_ERROR_CODES: Readonly<Record<string, true>> = {
	EACCES: true,
	EBUSY: true,
	EEXIST: true,
	EIO: true,
	EISDIR: true,
	EMFILE: true,
	ENFILE: true,
	ENOENT: true,
	ENOSPC: true,
	ENOTDIR: true,
	ENOTEMPTY: true,
	EPERM: true,
	EROFS: true,
	EXDEV: true,
};

/** 文件系统失败属于服务端恢复故障，不能向客户端报告备份格式错误。 */
export function toRestoreError(error: unknown): HttpError {
	if (error instanceof HttpError) return error;
	if (
		error instanceof Error &&
		"code" in error &&
		typeof error.code === "string" &&
		RESTORE_IO_ERROR_CODES[error.code] === true
	) {
		return new HttpError(500, "internal", `恢复失败：${error.message}`, {
			path: "backup",
			ioCode: error.code,
		});
	}
	return toBadRequest(error, "backup");
}
