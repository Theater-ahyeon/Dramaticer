import type { EncryptedSyncKdfParams } from "@dramaticer/core";

export type SyncTransportKind = "webdav" | "s3" | "lan-peer";

export interface RemoteSegmentRef {
	readonly key: string;
	readonly deviceId: string;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly fileName: string;
}

export interface SyncTransport {
	readonly kind: SyncTransportKind;
	listSegments(signal?: AbortSignal): Promise<readonly RemoteSegmentRef[]>;
	putSegment(
		ref: RemoteSegmentRef,
		payload: string,
		signal?: AbortSignal,
	): Promise<void>;
	getSegment(key: string, signal?: AbortSignal): Promise<string | null>;
	hasBlob(sha256: string, signal?: AbortSignal): Promise<boolean>;
	putBlob(
		sha256: string,
		payload: Uint8Array,
		signal?: AbortSignal,
	): Promise<void>;
	getBlob(sha256: string, signal?: AbortSignal): Promise<Uint8Array | null>;
}

export interface WebDavTransportConfig {
	readonly kind: "webdav";
	readonly baseUrl: string;
	readonly username?: string;
	readonly password?: string;
	readonly prefix?: string;
	readonly allowPrivateNetworks?: boolean;
}

export interface S3TransportConfig {
	readonly kind: "s3";
	readonly endpoint: string;
	readonly region: string;
	readonly bucket: string;
	readonly prefix?: string;
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	readonly sessionToken?: string;
	readonly forcePathStyle?: boolean;
	readonly allowPrivateNetworks?: boolean;
}

export interface LanPeerTransportConfig {
	readonly kind: "lan-peer";
	readonly peerUrl: string;
	readonly token?: string;
	readonly allowPrivateNetworks?: boolean;
}

export type SyncTransportConfig =
	| WebDavTransportConfig
	| S3TransportConfig
	| LanPeerTransportConfig;

export interface SyncAutoStoredConfig {
	readonly enabled: boolean;
	readonly passphrase: string;
	readonly debounceMs: number;
	readonly pollIntervalMs: number;
	readonly syncMediaOnPull: boolean;
	readonly transport: SyncTransportConfig;
}

export type SyncEngineState =
	| "idle"
	| "syncing"
	| "backoff"
	| "error"
	| "paused";

export interface SyncEngineStatus {
	readonly enabled: boolean;
	readonly running: boolean;
	readonly state: SyncEngineState;
	readonly deviceId: string;
	readonly transportKind: SyncTransportKind | null;
	readonly lastSyncAt: string | null;
	readonly lastPushAt: string | null;
	readonly lastPullAt: string | null;
	readonly lastError: string | null;
	readonly pendingConflictCount: number;
	readonly conflictRetryCount: number;
	readonly nextRetryAt: string | null;
	readonly pushedSegments: number;
	readonly pulledSegments: number;
	readonly pushedBlobs: number;
	readonly pulledBlobs: number;
}

export interface SyncPushResult {
	readonly pushed: boolean;
	readonly segmentKey: string | null;
	readonly entryCount: number;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly blobsUploaded: number;
}

export interface SyncPullResult {
	readonly segmentsApplied: number;
	readonly segmentsSkipped: number;
	readonly segmentsDeferred: number;
	readonly entriesApplied: number;
	readonly nodesInserted: number;
	readonly blobsDownloaded: number;
	readonly divergingStoryIds: readonly string[];
}

export interface SyncCycleResult {
	readonly push: SyncPushResult;
	readonly pull: SyncPullResult;
	readonly status: SyncEngineStatus;
}

export interface SyncCryptoOptions {
	readonly kdfParams?: EncryptedSyncKdfParams;
}

export type SyncFetchFn = (
	input: string | URL,
	init?: RequestInit,
) => Promise<Response>;

const SAFE_DEVICE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const SEGMENT_FILE_RE = /^(\d{12})-(\d{12})-([A-Za-z0-9._-]{1,64})\.enc\.json$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function isValidSyncDeviceId(deviceId: string): boolean {
	return (
		SAFE_DEVICE_ID_RE.test(deviceId) && deviceId !== "." && deviceId !== ".."
	);
}

export function isValidSegmentFileName(fileName: string): boolean {
	return SEGMENT_FILE_RE.test(fileName);
}

export function isValidSha256Hex(sha256: string): boolean {
	return SHA256_HEX_RE.test(sha256);
}

export function buildRemoteSegmentRef(
	deviceId: string,
	fromSeq: number,
	toSeq: number,
	segmentId: string,
): RemoteSegmentRef {
	if (!isValidSyncDeviceId(deviceId)) {
		throw new Error(`非法同步设备标识：${deviceId}`);
	}
	const safeId = segmentId.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64) || "s";
	const fromPadded = String(Math.max(0, Math.floor(fromSeq))).padStart(12, "0");
	const toPadded = String(Math.max(0, Math.floor(toSeq))).padStart(12, "0");
	const fileName = `${fromPadded}-${toPadded}-${safeId}.enc.json`;
	return {
		key: `segments/${deviceId}/${fileName}`,
		deviceId,
		fromSeq: Math.max(0, Math.floor(fromSeq)),
		toSeq: Math.max(0, Math.floor(toSeq)),
		fileName,
	};
}

export function parseRemoteSegmentKey(rawKey: string): RemoteSegmentRef | null {
	const normalized = rawKey.replace(/\\/g, "/").replace(/^\/+/, "");
	const marker = "segments/";
	const idx = normalized.lastIndexOf(marker);
	if (idx < 0) return null;
	const rel = normalized.slice(idx);
	const parts = rel.split("/");
	if (parts.length !== 3 || parts[0] !== "segments") return null;
	const deviceId = parts[1] ?? "";
	const fileName = parts[2] ?? "";
	if (!isValidSyncDeviceId(deviceId)) return null;
	const match = SEGMENT_FILE_RE.exec(fileName);
	if (!match) return null;
	const fromSeq = Number.parseInt(match[1] ?? "0", 10);
	const toSeq = Number.parseInt(match[2] ?? "0", 10);
	if (!Number.isSafeInteger(fromSeq) || !Number.isSafeInteger(toSeq)) {
		return null;
	}
	return {
		key: `segments/${deviceId}/${fileName}`,
		deviceId,
		fromSeq,
		toSeq,
		fileName,
	};
}

export function normalizeSyncPrefix(prefix?: string): string {
	if (prefix === undefined) return "";
	const cleaned = prefix
		.trim()
		.replace(/\\/g, "/")
		.replace(/^\/+/, "")
		.replace(/\/+$/, "");
	return cleaned.length === 0 ? "" : `${cleaned}/`;
}
