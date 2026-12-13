import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type EncryptedSyncEnvelope,
	SyncDecryptionError,
	applyEncryptedSyncDelta,
	captureLocalSyncOplog,
	exportEncryptedSyncDelta,
	isJsonObject,
	isReplayConflictError,
} from "@dramaticer/core";
import type {
	EncryptedSyncEnvelopeDto,
	SyncApplyDeltaResponse,
	SyncAutoStatusResponse,
	SyncBlobFetchResponse,
	SyncExportDeltaResponse,
	SyncOplogListResponse,
	SyncPeerPutResponse,
	SyncPeerSegmentListResponse,
	SyncRunResponse,
} from "@dramaticer/protocol";
import { HttpError, readJsonBody, sendJson } from "./http.js";
import { requireMethod } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import {
	buildIdleSyncEngineStatus,
	buildSyncAutoStatusResponse,
	ensureStoreSyncEngine,
	getStoreSyncVault,
	isValidSegmentFileName,
	isValidSha256Hex,
	isValidSyncDeviceId,
	parseSyncAutoConfigUpdate,
	readStoredSyncAutoConfig,
	reconfigureStoreSyncEngine,
} from "./sync/index.js";

const MAX_SYNC_SEGMENT_BYTES = 32 * 1024 * 1024;
const MAX_SYNC_BLOB_BYTES = 64 * 1024 * 1024;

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

async function readRawBodyBuffer(
	req: IncomingMessage,
	limitBytes: number,
): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of req) {
		const buf =
			typeof chunk === "string"
				? Buffer.from(chunk, "utf8")
				: Buffer.from(chunk);
		total += buf.length;
		if (total > limitBytes) {
			throw new HttpError(
				413,
				"payload_too_large",
				`同步负载超过上限 ${limitBytes} 字节`,
			);
		}
		chunks.push(buf);
	}
	return Buffer.concat(chunks);
}

function resolveSyncMediaDir(options: ApiRouteOptions): string {
	return options.mediaDir ?? options.imagesMediaDir;
}

function buildEngineDeps(options: ApiRouteOptions) {
	const customFetch = options.fetch;
	return {
		mediaDir: resolveSyncMediaDir(options),
		isBusy: () => options.turns.hasAnyActive(),
		...(customFetch === undefined
			? {}
			: {
					fetch: (input: string | URL, init?: RequestInit) =>
						customFetch(String(input), init),
				}),
		...(options.now === undefined ? {} : { now: options.now }),
		log: options.log,
	};
}

async function handleSyncPeerRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	const vault = getStoreSyncVault(options.store, resolveSyncMediaDir(options));
	const resource = parts[2];

	if (resource === "segments" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		const body: SyncPeerSegmentListResponse = {
			segments: vault.listSegments(),
		};
		sendJson(res, 200, body);
		return true;
	}

	if (
		resource === "segments" &&
		parts.length === 5 &&
		parts[3] !== undefined &&
		parts[4] !== undefined
	) {
		const deviceId = parts[3];
		const fileName = parts[4];
		if (!isValidSyncDeviceId(deviceId) || !isValidSegmentFileName(fileName)) {
			throw new HttpError(400, "bad_request", "非法的同步分段路径");
		}
		if (method === "PUT") {
			const buf = await readRawBodyBuffer(req, MAX_SYNC_SEGMENT_BYTES);
			const text = buf.toString("utf8");
			let parsed: unknown;
			try {
				parsed = JSON.parse(text);
			} catch {
				throw new HttpError(400, "bad_request", "同步分段必须是合法 JSON");
			}
			parseEnvelopeDto(parsed);
			vault.putSegment(deviceId, fileName, text);
			const body: SyncPeerPutResponse = {
				ok: true,
				key: `segments/${deviceId}/${fileName}`,
			};
			sendJson(res, 200, body);
			return true;
		}
		requireMethod(method, ["GET"]);
		const data = vault.getSegment(deviceId, fileName);
		if (data === null) {
			throw new HttpError(404, "not_found", "同步分段不存在");
		}
		const buf = Buffer.from(data, "utf8");
		res.writeHead(200, {
			"content-type": "application/json; charset=utf-8",
			"content-length": buf.length,
			"cache-control": "public, max-age=31536000, immutable",
		});
		res.end(buf);
		return true;
	}

	if (resource === "blobs" && parts.length === 4 && parts[3] !== undefined) {
		const sha256 = parts[3].trim().toLowerCase();
		if (!isValidSha256Hex(sha256)) {
			throw new HttpError(400, "bad_request", "非法媒体块 SHA-256");
		}
		if (method === "HEAD") {
			if (!vault.hasBlob(sha256)) {
				res.writeHead(404);
				res.end();
				return true;
			}
			res.writeHead(200, {
				"content-type": "application/octet-stream",
				"cache-control": "public, max-age=31536000, immutable",
			});
			res.end();
			return true;
		}
		if (method === "PUT") {
			const buf = await readRawBodyBuffer(req, MAX_SYNC_BLOB_BYTES);
			vault.putBlob(sha256, buf);
			const body: SyncPeerPutResponse = {
				ok: true,
				key: `blobs/${sha256}.enc.bin`,
			};
			sendJson(res, 200, body);
			return true;
		}
		requireMethod(method, ["GET"]);
		const data = vault.getBlob(sha256);
		if (data === null) {
			throw new HttpError(404, "not_found", "加密媒体块不存在");
		}
		res.writeHead(200, {
			"content-type": "application/octet-stream",
			"content-length": data.byteLength,
			"cache-control": "public, max-age=31536000, immutable",
		});
		res.end(Buffer.from(data));
		return true;
	}

	return false;
}

/** 处理 `/api/sync/**` 端到端加密同步路由（兼容手动增量包 + 自动后台引擎 + LAN Peer 密文库）；未命中返回 false。 */
export async function handleSyncRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	if (parts[0] !== "sync" || parts.length < 2) return false;
	const action = parts[1];

	if (action === "peer") {
		return await handleSyncPeerRoute(req, res, method, options, parts);
	}

	if (
		action === "blobs" &&
		parts.length === 4 &&
		parts[2] !== undefined &&
		parts[3] === "fetch"
	) {
		requireMethod(method, ["POST"]);
		const sha256 = parts[2].trim().toLowerCase();
		if (!isValidSha256Hex(sha256)) {
			throw new HttpError(400, "bad_request", "非法媒体块 SHA-256");
		}
		const engine = ensureStoreSyncEngine(
			options.store,
			buildEngineDeps(options),
		);
		if (engine === null) {
			throw new HttpError(400, "bad_request", "尚未配置自动加密同步传输目标");
		}
		const downloaded = await engine.ensureMediaBlob(sha256);
		const body: SyncBlobFetchResponse = {
			ok: true,
			sha256,
			downloaded,
		};
		sendJson(res, 200, body);
		return true;
	}

	if (parts.length !== 2) return false;

	if (action === "status") {
		requireMethod(method, ["GET"]);
		const stored = readStoredSyncAutoConfig(options.store);
		const engine = ensureStoreSyncEngine(
			options.store,
			buildEngineDeps(options),
		);
		const status =
			engine !== null
				? engine.getStatus()
				: buildIdleSyncEngineStatus(options.store, stored);
		const body: SyncAutoStatusResponse = buildSyncAutoStatusResponse(
			stored,
			status,
		);
		sendJson(res, 200, body);
		return true;
	}

	if (action === "config") {
		requireMethod(method, ["PUT"]);
		const raw = await readJsonBody(req, options.maxJsonBodyBytes);
		const existing = readStoredSyncAutoConfig(options.store);
		const nextConfig = parseSyncAutoConfigUpdate(raw, existing);
		const engine = await reconfigureStoreSyncEngine(
			options.store,
			nextConfig,
			buildEngineDeps(options),
		);
		const status =
			engine !== null
				? engine.getStatus()
				: buildIdleSyncEngineStatus(options.store, nextConfig);
		const body: SyncAutoStatusResponse = buildSyncAutoStatusResponse(
			nextConfig,
			status,
		);
		sendJson(res, 200, body);
		return true;
	}

	if (action === "run") {
		requireMethod(method, ["POST"]);
		const engine = ensureStoreSyncEngine(
			options.store,
			buildEngineDeps(options),
		);
		if (engine === null) {
			throw new HttpError(
				400,
				"bad_request",
				"尚未配置自动加密同步目标或口令，请先保存同步配置",
			);
		}
		try {
			const result = await engine.syncNow();
			const body: SyncRunResponse = {
				ok: true,
				push: result.push,
				pull: result.pull,
				status: result.status,
			};
			sendJson(res, 200, body);
			return true;
		} catch (error) {
			if (error instanceof SyncDecryptionError) {
				throw new HttpError(400, "bad_request", error.message, {
					code: error.code,
				});
			}
			throw error;
		}
	}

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
		if (options.turns.hasAnyActive()) {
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
			if (isReplayConflictError(error)) {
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
