/**
 * 端到端加密增量同步与 `sync_oplog` 跨端协议（W4-A / I2 / I4 / G9）。
 */

export type SyncOplogOp = "upsert" | "delete";

export interface SyncOplogEntryDto {
	readonly seq: number;
	readonly hlc: string;
	readonly deviceId: string;
	readonly entityTable: string;
	readonly entityId: string;
	readonly op: SyncOplogOp;
	readonly payloadHash: string;
	readonly payloadJson: string;
	readonly createdAt: string;
}

export interface SyncOplogListResponse {
	readonly deviceId: string;
	readonly latestSeq: number;
	readonly latestHlc: string | null;
	readonly entries: readonly SyncOplogEntryDto[];
}

export interface EncryptedSyncKdfParamsDto {
	readonly N: number;
	readonly r: number;
	readonly p: number;
	readonly keyLen: number;
}

export interface EncryptedSyncEnvelopeDto {
	readonly version: 1;
	readonly kdf: "scrypt";
	readonly kdfParams: EncryptedSyncKdfParamsDto;
	readonly cipher: "aes-256-gcm";
	readonly saltBase64: string;
	readonly ivBase64: string;
	readonly authTagBase64: string;
	readonly ciphertextBase64: string;
	readonly exportedAt: string;
	readonly sourceDeviceId: string;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly latestHlc: string | null;
}

export interface SyncExportDeltaRequest {
	readonly passphrase: string;
	readonly sinceSeq?: number;
	readonly sinceHlc?: string;
}

export interface SyncExportDeltaSummaryDto {
	readonly sourceDeviceId: string;
	readonly entryCount: number;
	readonly storyCount: number;
	readonly nodeCount: number;
	readonly playerEditCount: number;
	readonly assetCount: number;
	readonly mediaBlobCount: number;
	readonly fromSeq: number;
	readonly toSeq: number;
}

export interface SyncExportDeltaResponse {
	readonly envelope: EncryptedSyncEnvelopeDto;
	readonly summary: SyncExportDeltaSummaryDto;
}

export interface SyncApplyDeltaRequest {
	readonly passphrase: string;
	readonly envelope: EncryptedSyncEnvelopeDto;
}

export interface SyncApplyDeltaSummaryDto {
	readonly applied: number;
	readonly skipped: number;
	readonly rejected: number;
	readonly branchCount: number;
	readonly storiesMerged: number;
	readonly nodesInserted: number;
	readonly playerEditsInserted: number;
	readonly assetsMerged: number;
	readonly mediaBlobsMerged: number;
	readonly divergingStoryIds: readonly string[];
	readonly mergedHlc: string | null;
}

export interface SyncApplyDeltaResponse {
	readonly ok: true;
	readonly summary: SyncApplyDeltaSummaryDto;
}

export type SyncTransportKindDto = "webdav" | "s3" | "lan-peer";

export type SyncEngineStateDto =
	| "idle"
	| "syncing"
	| "backoff"
	| "error"
	| "paused";

export interface SyncWebDavTransportConfigView {
	readonly kind: "webdav";
	readonly baseUrl: string;
	readonly username: string;
	readonly hasPassword: boolean;
	readonly prefix: string;
	readonly allowPrivateNetworks: boolean;
}

export interface SyncS3TransportConfigView {
	readonly kind: "s3";
	readonly endpoint: string;
	readonly region: string;
	readonly bucket: string;
	readonly prefix: string;
	readonly accessKeyId: string;
	readonly hasSecretAccessKey: boolean;
	readonly forcePathStyle: boolean;
	readonly allowPrivateNetworks: boolean;
}

export interface SyncLanPeerTransportConfigView {
	readonly kind: "lan-peer";
	readonly peerUrl: string;
	readonly hasToken: boolean;
	readonly allowPrivateNetworks: boolean;
}

export type SyncTransportConfigView =
	| SyncWebDavTransportConfigView
	| SyncS3TransportConfigView
	| SyncLanPeerTransportConfigView;

export interface SyncWebDavTransportConfigInput {
	readonly kind: "webdav";
	readonly baseUrl: string;
	readonly username?: string;
	readonly password?: string;
	readonly prefix?: string;
	readonly allowPrivateNetworks?: boolean;
}

export interface SyncS3TransportConfigInput {
	readonly kind: "s3";
	readonly endpoint: string;
	readonly region: string;
	readonly bucket: string;
	readonly prefix?: string;
	readonly accessKeyId: string;
	readonly secretAccessKey?: string;
	readonly sessionToken?: string;
	readonly forcePathStyle?: boolean;
	readonly allowPrivateNetworks?: boolean;
}

export interface SyncLanPeerTransportConfigInput {
	readonly kind: "lan-peer";
	readonly peerUrl: string;
	readonly token?: string;
	readonly allowPrivateNetworks?: boolean;
}

export type SyncTransportConfigInput =
	| SyncWebDavTransportConfigInput
	| SyncS3TransportConfigInput
	| SyncLanPeerTransportConfigInput;

export interface SyncAutoConfigView {
	readonly enabled: boolean;
	readonly hasPassphrase: boolean;
	readonly debounceMs: number;
	readonly pollIntervalMs: number;
	readonly syncMediaOnPull: boolean;
	readonly transport: SyncTransportConfigView | null;
}

export interface SyncEngineStatusView {
	readonly enabled: boolean;
	readonly running: boolean;
	readonly state: SyncEngineStateDto;
	readonly deviceId: string;
	readonly transportKind: SyncTransportKindDto | null;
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

export interface SyncAutoStatusResponse {
	readonly config: SyncAutoConfigView;
	readonly status: SyncEngineStatusView;
}

export interface UpdateSyncAutoConfigRequest {
	readonly enabled: boolean;
	readonly passphrase?: string;
	readonly debounceMs?: number;
	readonly pollIntervalMs?: number;
	readonly syncMediaOnPull?: boolean;
	readonly transport: SyncTransportConfigInput;
}

export interface SyncPushResultDto {
	readonly pushed: boolean;
	readonly segmentKey: string | null;
	readonly entryCount: number;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly blobsUploaded: number;
}

export interface SyncPullResultDto {
	readonly segmentsApplied: number;
	readonly segmentsSkipped: number;
	readonly segmentsDeferred: number;
	readonly entriesApplied: number;
	readonly nodesInserted: number;
	readonly blobsDownloaded: number;
	readonly divergingStoryIds: readonly string[];
}

export interface SyncRunResponse {
	readonly ok: true;
	readonly push: SyncPushResultDto;
	readonly pull: SyncPullResultDto;
	readonly status: SyncEngineStatusView;
}

export interface SyncBlobFetchResponse {
	readonly ok: true;
	readonly sha256: string;
	readonly downloaded: boolean;
}

export interface SyncPeerSegmentRefDto {
	readonly key: string;
	readonly deviceId: string;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly fileName: string;
}

export interface SyncPeerSegmentListResponse {
	readonly segments: readonly SyncPeerSegmentRefDto[];
}

export interface SyncPeerPutResponse {
	readonly ok: true;
	readonly key: string;
}
