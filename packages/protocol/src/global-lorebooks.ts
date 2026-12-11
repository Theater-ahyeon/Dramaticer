import type {
	GlobalLorebookEntry,
	GlobalLorebookRecord,
	StoryLorebookLinkRecord,
} from "@dramaticer/core";

export type GlobalLorebookEntryDto = GlobalLorebookEntry;
export type GlobalLorebookDto = GlobalLorebookRecord;
export type StoryLorebookLinkDto = StoryLorebookLinkRecord;

export interface GlobalLorebookListRequest {
	readonly search?: string;
	readonly sortBy?: "updatedAt" | "createdAt" | "name";
	readonly sortOrder?: "asc" | "desc";
}

export interface GlobalLorebookListResponse {
	readonly lorebooks: readonly GlobalLorebookDto[];
}

export interface CreateGlobalLorebookRequest {
	readonly id?: string;
	readonly name: string;
	readonly description?: string;
	readonly entries?: readonly GlobalLorebookEntryDto[];
	readonly ext?: Readonly<Record<string, unknown>>;
}

export interface UpdateGlobalLorebookRequest {
	readonly name?: string;
	readonly description?: string;
	readonly entries?: readonly GlobalLorebookEntryDto[];
	readonly ext?: Readonly<Record<string, unknown>>;
}

export interface DeleteGlobalLorebookResponse {
	readonly deleted: boolean;
}

export interface CopyGlobalLorebookRequest {
	readonly id?: string;
	readonly name?: string;
}

export interface GlobalLorebookReorderRequest {
	readonly entryIds: readonly string[];
}

export interface SetStoryLorebookLinkRequest {
	readonly enabled?: boolean;
	readonly priority?: number;
}

export interface DeleteStoryLorebookLinkResponse {
	readonly deleted: boolean;
}

export interface StoryLorebookLinksResponse {
	readonly storyId: string;
	readonly links: readonly StoryLorebookLinkDto[];
}

export interface GlobalLorebookExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly lorebooks: readonly GlobalLorebookDto[];
}

export interface GlobalLorebookImportRequest {
	readonly lorebooks: readonly CreateGlobalLorebookRequest[];
}

export interface GlobalLorebookImportResponse {
	readonly lorebooks: readonly GlobalLorebookDto[];
}

export interface GlobalLorebookSimulationRequest {
	readonly storyId?: string;
	readonly text: string;
	readonly enabled?: boolean;
}

export interface GlobalLorebookSimulationEntry {
	readonly lorebookId: string;
	readonly lorebookName: string;
	readonly entryId: string;
	readonly entryName: string;
	readonly applicable: boolean;
	readonly matched: boolean;
	readonly skipReason: string | null;
	readonly content: string | null;
}

export interface GlobalLorebookSimulationResponse {
	readonly text: string;
	readonly entries: readonly GlobalLorebookSimulationEntry[];
}
