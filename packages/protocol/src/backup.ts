import type {
	ApplyObsidianWikiDiffResult,
	JsonValue,
	LightFactBackupManifest,
	StoryTemplatePayload,
} from "@dramaticer/core";
import type { ImportAuditWarning } from "./import-audit.js";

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

export interface StArchiveSkippedItemView {
	readonly path: string;
	readonly kind: string;
	readonly reason: string;
}

export interface StArchiveCountsView {
	readonly characterCards: number;
	readonly chats: number;
	readonly matchedChats: number;
	readonly unmatchedChats: number;
	readonly worldbooks: number;
	readonly presets: number;
	readonly personas: number;
	readonly quickReplies: number;
	readonly regexScripts: number;
}

export interface StArchiveRiskSummaryView {
	readonly highRiskScripts: readonly string[];
	readonly externalDomains: readonly string[];
	readonly xiaobaixTaskCards: readonly string[];
	readonly redosRegexScripts: readonly string[];
}

export interface StArchiveTierBPreviewView {
	readonly acuChats: number;
	readonly reasoningFloors: number;
	readonly lwbChats: number;
	readonly qrfPlotChats: number;
	readonly chatu8Chats: number;
}

export interface StArchiveManifestView {
	readonly format: "sillytavern-archive";
	readonly counts: StArchiveCountsView;
	readonly skippedOrDowngraded: readonly StArchiveSkippedItemView[];
	readonly riskSummary: StArchiveRiskSummaryView;
	readonly tierBPreview: StArchiveTierBPreviewView;
	readonly warnings: readonly ImportAuditWarning[];
}

export interface StArchiveCommittedSummaryView {
	readonly characterProfileIds: readonly string[];
	readonly storyIds: readonly string[];
	readonly loreLibraryIds: readonly string[];
	readonly writingPresetIds: readonly string[];
	readonly personaIds: readonly string[];
	readonly textTransformIds: readonly string[];
	readonly quickReplySetIds: readonly string[];
	readonly rescuedAcuStories: number;
	readonly preservedReasoningFloors: number;
	readonly rescuedOutlineStories: number;
	readonly rescuedMediaRecords: number;
}

export interface StArchiveImportRequest {
	readonly archiveBase64: string;
	readonly dryRun?: boolean;
	readonly importBatchId?: string;
}

export interface StArchiveImportResponse {
	readonly dryRun: boolean;
	readonly importBatchId: string;
	readonly manifest: StArchiveManifestView;
	readonly imported: StArchiveCommittedSummaryView | null;
}
