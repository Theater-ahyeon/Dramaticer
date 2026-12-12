import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type EncryptedSyncEnvelope,
	ReplayConflictError,
	SyncDecryptionError,
	applyEncryptedSyncDelta,
	captureLocalSyncOplog,
	exportEncryptedSyncDelta,
	isJsonObject,
} from "@dramaticer/core";
import type {
	EncryptedSyncEnvelopeDto,
	SyncApplyDeltaResponse,
	SyncExportDeltaResponse,
	SyncOplogListResponse,
} from "@dramaticer/protocol";
import { HttpError, readJsonBody, sendJson } from "./http.js";
import { requireMethod } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

function parseNonNegativeIntParam(
	raw: string | null,
	name: string,
): number | undefined {
	if (raw === null || raw.trim().length === 0) return undefined;
	const n = Number(raw);
	if (!Number.isInteger(n) || n < 0) {
		throw new HttpError(400, "bad_request", `查询参数 ${name} 必须是非负整数`);
	}
	return n;
}

function parseEnvelopeDto(raw: unknown): EncryptedSyncEnvelope {
	if (!isJsonObject(raw)) {
		throw new HttpError(400, "bad_request", "请求体缺少加密信封对象 envelope");
	}
	const kdfParams = raw.kdfParams;
	if (
		raw.version !== 1 ||
		raw.kdf !== "scrypt" ||
		raw.cipher !== "aes-256-gcm" ||
		!isJsonObject(kdfParams) ||
		typeof kdfParams.N !== "number" ||
		typeof kdfParams.r !== "number" ||
		typeof kdfParams.p !== "number" ||
		typeof kdfParams.keyLen !== "number" ||
		typeof raw.saltBase64 !== "string" ||
		typeof raw.ivBase64 !== "string" ||
		typeof raw.authTagBase64 !== "string" ||
		typeof raw.ciphertextBase64 !== "string" ||
		typeof raw.exportedAt !== "string" ||
		typeof raw.sourceDeviceId !== "string" ||
		typeof raw.fromSeq !== "number" ||
		typeof raw.toSeq !== "number" ||
		(raw.latestHlc !== null && typeof raw.latestHlc !== "string")
	) {
		throw new HttpError(400, "bad_request", "envelope 结构不合法");
	}
	const envelope: EncryptedSyncEnvelopeDto = {
		version: 1,
		kdf: "scrypt",
		kdfParams: {
			N: kdfParams.N,
			r: kdfParams.r,
			p: kdfParams.p,
			keyLen: kdfParams.keyLen,
		},
		cipher: "aes-256-gcm",
		saltBase64: raw.saltBase64,
		ivBase64: raw.ivBase64,
		authTagBase64: raw.authTagBase64,
		ciphertextBase64: raw.ciphertextBase64,
		exportedAt: raw.exportedAt,
		sourceDeviceId: raw.sourceDeviceId,
		fromSeq: raw.fromSeq,
		toSeq: raw.toSeq,
		latestHlc: raw.latestHlc,
	};
	return envelope;
}

/** 处理 `/api/sync/**` 加密增量同步路由；未命中返回 false。 */
export async function handleSyncRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	if (parts[0] !== "sync" || parts.length !== 2) return false;
	const action = parts[1];

	if (action === "oplog") {
		requireMethod(method, ["GET"]);
		const sinceSeq = parseNonNegativeIntParam(
			url.searchParams.get("sinceSeq"),
			"sinceSeq",
		);
		const limit = parseNonNegativeIntParam(
			url.searchParams.get("limit"),
			"limit",
		);
		const sinceHlc = url.searchParams.get("sinceHlc") ?? undefined;
		captureLocalSyncOplog(options.store, {
			...(options.now === undefined ? {} : { nowMs: options.now() }),
		});
		const state = options.store.getSyncOplogState();
		const entries = options.store.listSyncOplogEntries({
			...(sinceSeq === undefined ? {} : { sinceSeq }),
			...(sinceHlc === undefined || sinceHlc.trim().length === 0
				? {}
				: { sinceHlc }),
			...(limit !== undefined && limit > 0 ? { limit } : {}),
		});
		const body: SyncOplogListResponse = {
			deviceId: state.deviceId,
			latestSeq: state.latestSeq,
			latestHlc: state.latestHlc,
			entries,
		};
		sendJson(res, 200, body);
		return true;
	}

	if (action === "export-delta") {
		requireMethod(method, ["POST"]);
		const raw = await readJsonBody(req, options.maxJsonBodyBytes);
		if (
			!isJsonObject(raw) ||
			typeof raw.passphrase !== "string" ||
			raw.passphrase.trim().length === 0
		) {
			throw new HttpError(
				400,
				"bad_request",
				"请求体缺少非空字符串字段 passphrase",
			);
		}
		if (
			raw.sinceSeq !== undefined &&
			(typeof raw.sinceSeq !== "number" ||
				!Number.isInteger(raw.sinceSeq) ||
				raw.sinceSeq < 0)
		) {
			throw new HttpError(400, "bad_request", "sinceSeq 必须是非负整数");
		}
		if (raw.sinceHlc !== undefined && typeof raw.sinceHlc !== "string") {
			throw new HttpError(400, "bad_request", "sinceHlc 必须是字符串");
		}
		const exported = exportEncryptedSyncDelta(options.store, {
			passphrase: raw.passphrase,
			...(raw.sinceSeq === undefined ? {} : { sinceSeq: raw.sinceSeq }),
			...(raw.sinceHlc === undefined ? {} : { sinceHlc: raw.sinceHlc }),
			...(options.now === undefined ? {} : { nowMs: options.now() }),
		});
		const body: SyncExportDeltaResponse = {
			envelope: exported.envelope,
			summary: exported.summary,
		};
		sendJson(res, 200, body);
		return true;
	}

	if (action === "apply-delta") {
		requireMethod(method, ["POST"]);
		if (
			options.turns.hasAnyActive() ||
			options.turns.replay.hasAnyActive() ||
			options.turns.correct.hasAnyActive()
		) {
			throw new HttpError(
				409,
				"conflict",
				"当前仍有正在进行的写作回合、重放或改写，请等待完成后再合并同步增量包",
			);
		}
		const raw = await readJsonBody(req, options.maxJsonBodyBytes);
		if (
			!isJsonObject(raw) ||
			typeof raw.passphrase !== "string" ||
			raw.passphrase.trim().length === 0
		) {
			throw new HttpError(
				400,
				"bad_request",
				"请求体缺少非空字符串字段 passphrase",
			);
		}
		const envelope = parseEnvelopeDto(raw.envelope);
		try {
			const summary = applyEncryptedSyncDelta(options.store, {
				passphrase: raw.passphrase,
				envelope,
				...(options.now === undefined ? {} : { nowMs: options.now() }),
			});
			const body: SyncApplyDeltaResponse = {
				ok: true,
				summary,
			};
			sendJson(res, 200, body);
			return true;
		} catch (error) {
			if (error instanceof ReplayConflictError) {
				throw new HttpError(409, "conflict", error.message);
			}
			if (error instanceof SyncDecryptionError) {
				throw new HttpError(400, "bad_request", error.message, {
					code: error.code,
				});
			}
			throw error;
		}
	}

	return false;
}
