import type {
	CharacterProfileFormat,
	CharacterProfileRecord,
} from "@dramaticer/core";
import type { StoryView } from "./story.js";

export type CharacterProfileDto = CharacterProfileRecord;
export type { CharacterProfileFormat } from "@dramaticer/core";

export interface CharacterProfileListRequest {
	readonly search?: string;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly format?: CharacterProfileFormat;
	readonly sortBy?: "updatedAt" | "createdAt" | "name";
	readonly sortOrder?: "asc" | "desc";
	readonly offset?: number;
	readonly limit?: number;
}

export interface CharacterProfileListResponse {
	readonly profiles: readonly CharacterProfileDto[];
	readonly total: number;
}

export interface CreateCharacterProfileRequest {
	readonly id?: string;
	readonly name: string;
	readonly avatarMediaId?: string | null;
	readonly sourceBlobId?: string | null;
	readonly format?: CharacterProfileFormat;
	readonly payloadJson: string;
	readonly ext?: Readonly<Record<string, unknown>>;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly creatorNotes?: string;
}

export interface UpdateCharacterProfileRequest {
	readonly name?: string;
	readonly avatarMediaId?: string | null;
	readonly sourceBlobId?: string | null;
	readonly format?: CharacterProfileFormat;
	readonly payloadJson?: string;
	readonly ext?: Readonly<Record<string, unknown>>;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly creatorNotes?: string;
}

export interface DeleteCharacterProfileResponse {
	readonly deleted: boolean;
}

export interface StoryProfileLinkDto {
	readonly storyId: string;
	readonly title: string;
	readonly updatedAt: string | null;
}

export interface CharacterProfileStoriesResponse {
	readonly profileId: string;
	readonly stories: readonly StoryProfileLinkDto[];
}

export interface CharacterProfileExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly profiles: readonly CharacterProfileDto[];
}

export interface CharacterProfileImportRequest {
	readonly profiles: readonly CreateCharacterProfileRequest[];
}

export interface CharacterProfileImportResponse {
	readonly profiles: readonly CharacterProfileDto[];
}

export interface StartStoryFromProfileRequest {
	readonly title?: string;
	readonly personaId?: string;
	readonly presetLibraryId?: string;
	readonly applyDefaultPreset?: boolean;
}

export interface StartStoryFromProfileResponse {
	readonly story: StoryView;
	readonly profileId: string;
}
