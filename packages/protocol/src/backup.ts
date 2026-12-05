export type BackupMode = "light" | "full";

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
