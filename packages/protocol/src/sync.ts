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
