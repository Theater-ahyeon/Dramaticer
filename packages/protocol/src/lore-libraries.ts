import type {
	LoreLibraryEntry,
	LoreLibraryLinkRecord,
	LoreLibraryRecord,
} from "@dramaticer/core";

export type LoreLibraryEntryDto = LoreLibraryEntry;
export type LoreLibraryDto = LoreLibraryRecord;
export type LoreLibraryLinkDto = LoreLibraryLinkRecord;

export interface LoreLibraryListRequest {
	readonly search?: string;
	readonly sortBy?: "updatedAt" | "createdAt" | "name";
	readonly sortOrder?: "asc" | "desc";
}

export interface LoreLibraryListResponse {
	readonly libraries: readonly LoreLibraryDto[];
}

export interface CreateLoreLibraryRequest {
	readonly id?: string;
	readonly name: string;
	readonly description?: string;
	readonly entries?: readonly LoreLibraryEntryDto[];
	readonly ext?: Readonly<Record<string, unknown>>;
}

export interface UpdateLoreLibraryRequest {
	readonly name?: string;
	readonly description?: string;
	readonly entries?: readonly LoreLibraryEntryDto[];
	readonly ext?: Readonly<Record<string, unknown>>;
}

export interface DeleteLoreLibraryResponse {
	readonly deleted: boolean;
}

export interface CopyLoreLibraryRequest {
	readonly id?: string;
	readonly name?: string;
}

export interface LoreLibraryReorderRequest {
	readonly entryIds: readonly string[];
}

export interface SetLoreLibraryLinkRequest {
	readonly enabled?: boolean;
	readonly priority?: number;
}

export interface UpsertStoryLoreLibraryLinkRequest
	extends SetLoreLibraryLinkRequest {
	readonly libraryId: string;
}

export interface ReplaceStoryLoreLibraryLinksRequest {
	readonly links: readonly UpsertStoryLoreLibraryLinkRequest[];
}

export interface RemoveStoryLoreLibraryLinkRequest {
	readonly libraryId: string;
}

export interface DeleteLoreLibraryLinkResponse {
	readonly deleted: boolean;
}

export interface LoreLibraryLinksResponse {
	readonly storyId: string;
	readonly links: readonly LoreLibraryLinkDto[];
}

export interface LoreLibraryExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly libraries: readonly LoreLibraryDto[];
}

export interface LoreLibraryImportRequest {
	readonly libraries: readonly CreateLoreLibraryRequest[];
}

export interface LoreLibraryImportResponse {
	readonly libraries: readonly LoreLibraryDto[];
}

export interface LoreLibrarySimulationRequest {
	readonly storyId?: string;
	readonly text: string;
	readonly enabled?: boolean;
}

export interface LoreLibrarySimulationEntry {
	readonly libraryId: string;
	readonly libraryName: string;
	readonly entryId: string;
	readonly entryName: string;
	readonly applicable: boolean;
	readonly matched: boolean;
	readonly skipReason: string | null;
	readonly content: string | null;
}

export interface LoreLibrarySimulationResponse {
	readonly text: string;
	readonly entries: readonly LoreLibrarySimulationEntry[];
}
