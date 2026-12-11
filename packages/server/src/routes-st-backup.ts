import type { IncomingMessage, ServerResponse } from "node:http";
import type { StoryStore } from "@dramaticer/core";
import type { ImportAuditWarning } from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/** SillyTavern / TauriTavern 备份归档单次上传体上限（128 MiB）。 */
export const ST_BACKUP_ARCHIVE_MAX_BODY_BYTES = 128 * 1024 * 1024;

const ST_ARCHIVE_IMPORTER_SYMBOL = Symbol.for("dramaticer.archiveImporter.st");

interface ExternalArchiveImportResult<W extends ImportAuditWarning> {
	readonly dryRun: boolean;
	readonly importBatchId: string;
	readonly manifest: {
		readonly format: string;
		readonly counts: Readonly<Record<string, number>>;
		readonly skippedOrDowngraded: readonly {
			readonly path: string;
			readonly kind: string;
			readonly reason: string;
		}[];
		readonly riskSummary: Readonly<Record<string, readonly string[]>>;
		readonly tierBPreview: Readonly<Record<string, number>>;
		readonly warnings: readonly W[];
	};
	readonly imported: Readonly<Record<string, unknown>> | null;
}

type ExternalArchiveImporter = (
	store: StoryStore,
	zipBytes: Uint8Array,
	options?: { readonly dryRun?: boolean; readonly importBatchId?: string },
) => Promise<ExternalArchiveImportResult<ImportAuditWarning>>;

function resolveArchiveImporter(): ExternalArchiveImporter {
	const reg = globalThis as Record<symbol, unknown>;
	const fn = reg[ST_ARCHIVE_IMPORTER_SYMBOL];
	if (typeof fn !== "function") {
		throw new HttpError(
			503,
			"internal",
			"外部备份导入插件尚未注册，请先加载兼容扩展",
		);
	}
	return fn as ExternalArchiveImporter;
}

function normContentType(raw: string | undefined): string {
	return (raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

async function readBinaryBody(
	req: IncomingMessage,
	limitBytes: number,
): Promise<Uint8Array> {
	const declared = Number(req.headers["content-length"]);
	if (Number.isSafeInteger(declared) && declared > limitBytes) {
		throw new HttpError(
			413,
			"payload_too_large",
			`归档体积超过 ${limitBytes} 字节上限`,
			{ limitBytes, size: declared },
		);
	}
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of req) {
		const buf = Buffer.isBuffer(chunk)
			? chunk
			: Buffer.from(chunk as Uint8Array);
		total += buf.length;
		if (total > limitBytes) {
			throw new HttpError(
				413,
				"payload_too_large",
				`归档体积超过 ${limitBytes} 字节上限`,
				{ limitBytes, size: total },
			);
		}
		chunks.push(buf);
	}
	if (total === 0) {
		throw new HttpError(400, "bad_request", "请求体不能为空");
	}
	return new Uint8Array(Buffer.concat(chunks));
}

function parseDryRunQuery(url: URL): boolean | undefined {
	const raw = url.searchParams.get("dryRun");
	if (raw === null) return undefined;
	const norm = raw.trim().toLowerCase();
	if (norm === "1" || norm === "true") return true;
	if (norm === "0" || norm === "false") return false;
	throw fieldError("dryRun", 'dryRun 只支持 "1"、"0"、"true" 或 "false"');
}

/** 处理 `POST /api/import/sillytavern-archive`（支持 `?dryRun=1` 预览与正式导入）。 */
export async function handleStBackupImportRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	if (
		parts.length !== 2 ||
		parts[0] !== "import" ||
		parts[1] !== "sillytavern-archive"
	) {
		return false;
	}
	requireMethod(method, ["POST"]);

	const importer = resolveArchiveImporter();
	const queryDryRun = parseDryRunQuery(url);
	const contentType = normContentType(req.headers["content-type"]);

	let zipBytes: Uint8Array;
	let dryRun = queryDryRun ?? false;
	let importBatchId: string | undefined;

	if (contentType === "application/json") {
		const body = await readObjectBody(
			req,
			Math.max(options.maxJsonBodyBytes, ST_BACKUP_ARCHIVE_MAX_BODY_BYTES),
		);
		assertKnownKeys(body, ["archiveBase64", "dryRun", "importBatchId"]);
		const b64 = requireText(body.archiveBase64, "archiveBase64")
			.replace(/^data:[^;]+;base64,/i, "")
			.trim();
		zipBytes = new Uint8Array(Buffer.from(b64, "base64"));
		if (body.dryRun !== undefined) {
			if (typeof body.dryRun !== "boolean") {
				throw fieldError("dryRun", "dryRun 必须是布尔值");
			}
			dryRun = queryDryRun ?? body.dryRun;
		}
		if (body.importBatchId !== undefined) {
			importBatchId = requireText(body.importBatchId, "importBatchId");
		}
	} else {
		zipBytes = await readBinaryBody(req, ST_BACKUP_ARCHIVE_MAX_BODY_BYTES);
		const batchParam = url.searchParams.get("importBatchId")?.trim();
		if (batchParam) importBatchId = batchParam;
	}

	let payload: ExternalArchiveImportResult<ImportAuditWarning>;
	try {
		payload = await importer(options.store, zipBytes, {
			dryRun,
			...(importBatchId !== undefined ? { importBatchId } : {}),
		});
	} catch (error) {
		const errCode = (error as { readonly code?: unknown } | null)?.code;
		if (errCode === "archive_security_violation") {
			throw new HttpError(
				400,
				"bad_request",
				error instanceof Error ? error.message : String(error),
				{ code: errCode },
			);
		}
		throw toBadRequest(error, "archive");
	}

	sendJson(res, dryRun ? 200 : 201, payload);
	return true;
}
