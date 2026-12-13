import { isJsonObject } from "@dramaticer/core";
import type {
	SyncAutoConfigView,
	SyncAutoStatusResponse,
	SyncEngineStatusView,
	SyncTransportConfigView,
} from "@dramaticer/protocol";
import { HttpError } from "../http.js";
import type {
	SyncAutoStoredConfig,
	SyncEngineStatus,
	SyncTransportConfig,
} from "./types.js";

function requireNonEmptyStr(raw: unknown, field: string): string {
	if (typeof raw !== "string" || raw.trim().length === 0) {
		throw new HttpError(400, "bad_request", `字段 ${field} 必须是非空字符串`);
	}
	return raw.trim();
}

function optionalStr(raw: unknown, field: string): string | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string") {
		throw new HttpError(400, "bad_request", `字段 ${field} 必须是字符串`);
	}
	return raw.trim();
}

function optionalBool(raw: unknown, field: string): boolean | undefined {
	if (raw === undefined) return undefined;
	if (typeof raw !== "boolean") {
		throw new HttpError(400, "bad_request", `字段 ${field} 必须是布尔值`);
	}
	return raw;
}

function optionalIntRange(
	raw: unknown,
	field: string,
	min: number,
	max: number,
	fallback: number,
): number {
	if (raw === undefined) return fallback;
	if (
		typeof raw !== "number" ||
		!Number.isInteger(raw) ||
		raw < min ||
		raw > max
	) {
		throw new HttpError(
			400,
			"bad_request",
			`字段 ${field} 必须是 ${min}–${max} 之间的整数`,
		);
	}
	return raw;
}

function assertHttpUrl(rawUrl: string, field: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new HttpError(400, "bad_request", `字段 ${field} 不是合法 URL`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new HttpError(
			400,
			"bad_request",
			`字段 ${field} 仅支持 http/https 协议`,
		);
	}
	return rawUrl;
}

/** 解析并校验 `PUT /api/sync/config` 请求体，保留已有凭据以便仅修改部分字段。 */
export function parseSyncAutoConfigUpdate(
	raw: unknown,
	existing: SyncAutoStoredConfig | null,
): SyncAutoStoredConfig {
	if (!isJsonObject(raw)) {
		throw new HttpError(400, "bad_request", "请求体必须是 JSON 对象");
	}
	if (typeof raw.enabled !== "boolean") {
		throw new HttpError(400, "bad_request", "字段 enabled 必须是布尔值");
	}
	const passphraseInput = optionalStr(raw.passphrase, "passphrase");
	const passphrase =
		passphraseInput !== undefined && passphraseInput.length > 0
			? passphraseInput
			: (existing?.passphrase ?? "");
	if (raw.enabled && passphrase.length === 0) {
		throw new HttpError(
			400,
			"bad_request",
			"启用自动加密同步前必须设置端到端加密口令",
		);
	}
	if (!isJsonObject(raw.transport)) {
		throw new HttpError(400, "bad_request", "请求体缺少 transport 配置对象");
	}
	const t = raw.transport;
	const kind = t.kind;
	let transport: SyncTransportConfig;

	if (kind === "webdav") {
		const prev =
			existing?.transport.kind === "webdav" ? existing.transport : null;
		const baseUrl = assertHttpUrl(
			requireNonEmptyStr(t.baseUrl, "transport.baseUrl"),
			"transport.baseUrl",
		);
		const username = optionalStr(t.username, "transport.username");
		const passwordInput = optionalStr(t.password, "transport.password");
		const password =
			passwordInput !== undefined && passwordInput.length > 0
				? passwordInput
				: prev?.password;
		const prefix = optionalStr(t.prefix, "transport.prefix");
		const allowPrivateNetworks =
			optionalBool(t.allowPrivateNetworks, "transport.allowPrivateNetworks") ??
			prev?.allowPrivateNetworks ??
			true;
		transport = {
			kind: "webdav",
			baseUrl,
			...(username === undefined ? {} : { username }),
			...(password === undefined ? {} : { password }),
			...(prefix === undefined ? {} : { prefix }),
			allowPrivateNetworks,
		};
	} else if (kind === "s3") {
		const prev = existing?.transport.kind === "s3" ? existing.transport : null;
		const endpoint = assertHttpUrl(
			requireNonEmptyStr(t.endpoint, "transport.endpoint"),
			"transport.endpoint",
		);
		const region = optionalStr(t.region, "transport.region") || "auto";
		const bucket = requireNonEmptyStr(t.bucket, "transport.bucket");
		const accessKeyId = requireNonEmptyStr(
			t.accessKeyId,
			"transport.accessKeyId",
		);
		const secretInput = optionalStr(
			t.secretAccessKey,
			"transport.secretAccessKey",
		);
		const secretAccessKey =
			secretInput !== undefined && secretInput.length > 0
				? secretInput
				: (prev?.secretAccessKey ?? "");
		if (secretAccessKey.length === 0) {
			throw new HttpError(
				400,
				"bad_request",
				"S3 传输目标必须提供 secretAccessKey",
			);
		}
		const prefix = optionalStr(t.prefix, "transport.prefix");
		const sessionToken = optionalStr(t.sessionToken, "transport.sessionToken");
		const forcePathStyle =
			optionalBool(t.forcePathStyle, "transport.forcePathStyle") ??
			prev?.forcePathStyle ??
			true;
		const allowPrivateNetworks =
			optionalBool(t.allowPrivateNetworks, "transport.allowPrivateNetworks") ??
			prev?.allowPrivateNetworks ??
			false;
		transport = {
			kind: "s3",
			endpoint,
			region,
			bucket,
			accessKeyId,
			secretAccessKey,
			...(prefix === undefined ? {} : { prefix }),
			...(sessionToken === undefined ? {} : { sessionToken }),
			forcePathStyle,
			allowPrivateNetworks,
		};
	} else if (kind === "lan-peer") {
		const prev =
			existing?.transport.kind === "lan-peer" ? existing.transport : null;
		const peerUrl = assertHttpUrl(
			requireNonEmptyStr(t.peerUrl, "transport.peerUrl"),
			"transport.peerUrl",
		);
		const tokenInput = optionalStr(t.token, "transport.token");
		const token =
			tokenInput !== undefined && tokenInput.length > 0
				? tokenInput
				: prev?.token;
		const allowPrivateNetworks =
			optionalBool(t.allowPrivateNetworks, "transport.allowPrivateNetworks") ??
			prev?.allowPrivateNetworks ??
			true;
		transport = {
			kind: "lan-peer",
			peerUrl,
			...(token === undefined ? {} : { token }),
			allowPrivateNetworks,
		};
	} else {
		throw new HttpError(
			400,
			"bad_request",
			"transport.kind 必须是 webdav、s3 或 lan-peer",
		);
	}

	return {
		enabled: raw.enabled,
		passphrase,
		debounceMs: optionalIntRange(
			raw.debounceMs,
			"debounceMs",
			0,
			60_000,
			existing?.debounceMs ?? 1_500,
		),
		pollIntervalMs: optionalIntRange(
			raw.pollIntervalMs,
			"pollIntervalMs",
			200,
			3_600_000,
			existing?.pollIntervalMs ?? 15_000,
		),
		syncMediaOnPull:
			optionalBool(raw.syncMediaOnPull, "syncMediaOnPull") ??
			existing?.syncMediaOnPull ??
			true,
		transport,
	};
}

/** 脱敏自动同步配置（永不向前端回显口令、密码、S3 Secret 或 LAN Token）。 */
export function redactSyncAutoConfig(
	stored: SyncAutoStoredConfig | null,
): SyncAutoConfigView {
	if (stored === null) {
		return {
			enabled: false,
			hasPassphrase: false,
			debounceMs: 1_500,
			pollIntervalMs: 15_000,
			syncMediaOnPull: true,
			transport: null,
		};
	}
	let transport: SyncTransportConfigView;
	if (stored.transport.kind === "webdav") {
		transport = {
			kind: "webdav",
			baseUrl: stored.transport.baseUrl,
			username: stored.transport.username ?? "",
			hasPassword:
				stored.transport.password !== undefined &&
				stored.transport.password.length > 0,
			prefix: stored.transport.prefix ?? "",
			allowPrivateNetworks: stored.transport.allowPrivateNetworks ?? true,
		};
	} else if (stored.transport.kind === "s3") {
		transport = {
			kind: "s3",
			endpoint: stored.transport.endpoint,
			region: stored.transport.region,
			bucket: stored.transport.bucket,
			prefix: stored.transport.prefix ?? "",
			accessKeyId: stored.transport.accessKeyId,
			hasSecretAccessKey: stored.transport.secretAccessKey.length > 0,
			forcePathStyle: stored.transport.forcePathStyle ?? true,
			allowPrivateNetworks: stored.transport.allowPrivateNetworks ?? false,
		};
	} else {
		transport = {
			kind: "lan-peer",
			peerUrl: stored.transport.peerUrl,
			hasToken:
				stored.transport.token !== undefined &&
				stored.transport.token.length > 0,
			allowPrivateNetworks: stored.transport.allowPrivateNetworks ?? true,
		};
	}
	return {
		enabled: stored.enabled,
		hasPassphrase: stored.passphrase.length > 0,
		debounceMs: stored.debounceMs,
		pollIntervalMs: stored.pollIntervalMs,
		syncMediaOnPull: stored.syncMediaOnPull,
		transport,
	};
}

export function buildSyncAutoStatusResponse(
	stored: SyncAutoStoredConfig | null,
	status: SyncEngineStatus,
): SyncAutoStatusResponse {
	const statusView: SyncEngineStatusView = {
		enabled: status.enabled,
		running: status.running,
		state: status.state,
		deviceId: status.deviceId,
		transportKind: status.transportKind,
		lastSyncAt: status.lastSyncAt,
		lastPushAt: status.lastPushAt,
		lastPullAt: status.lastPullAt,
		lastError: status.lastError,
		pendingConflictCount: status.pendingConflictCount,
		conflictRetryCount: status.conflictRetryCount,
		nextRetryAt: status.nextRetryAt,
		pushedSegments: status.pushedSegments,
		pulledSegments: status.pulledSegments,
		pushedBlobs: status.pushedBlobs,
		pulledBlobs: status.pulledBlobs,
	};
	return {
		config: redactSyncAutoConfig(stored),
		status: statusView,
	};
}
