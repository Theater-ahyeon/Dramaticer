import type {
	ApplyObsidianWikiDiffResult,
	JsonValue,
	LightFactBackupManifest,
	StoryTemplatePayload,
} from "@dramaticer/core";

export type BackupMode = "light" | "full";

export interface LightFactBackupJsonResponse {
	readonly manifest: LightFactBackupManifest;
	readonly tables: Readonly<
		Record<string, readonly Record<string, JsonValue>[]>
	>;
}

export type StoryTemplateExportDto = StoryTemplatePayload;

export type ApplyObsidianWikiDiffResponse = ApplyObsidianWikiDiffResult;

export interface BackupManifest {
	readonly format: "dramaticer-backup";
	readonly version: 1;
	readonly kind: BackupMode;
	readonly createdAt: string;
	readonly schemaVersion: number;
	readonly includesMedia: boolean;
	readonly mediaFileCount: number;
}

export interface BackupStatusView {
	readonly fileBacked: boolean;
	readonly schemaVersion: number;
	readonly dbSizeBytes: number;
	readonly mediaFileCount: number;
	readonly mediaSizeBytes: number;
	readonly activeTurnCount: number;
	readonly activeAssistantCount: number;
	readonly activeWorldsmithCount?: number;
	readonly lastBackupAt: string | null;
}

export interface RestoreResult {
	readonly ok: true;
	readonly kind: BackupMode;
	readonly schemaVersion: number;
	readonly restoredStoriesCount: number;
	readonly restoredMediaFiles: number;
	readonly preRestoreSafetyPath: string | null;
}

/** 自动本地安全点摘要（严守 I2：仅暴露文件名，不暴露任何绝对磁盘路径）。 */
export interface SafetySnapshotView {
	readonly name: string;
	readonly reason: string;
	readonly createdAt: string;
	readonly sizeBytes: number;
	readonly schemaVersion: number | null;
}

export interface SafetySnapshotsListView {
	readonly fileBacked: boolean;
	readonly maxKeep: number;
	readonly snapshots: readonly SafetySnapshotView[];
}

export interface RestoreSafetySnapshotResult {
	readonly ok: true;
	readonly name: string;
	readonly schemaVersion: number;
	readonly restoredStoriesCount: number;
}
