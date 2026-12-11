import type {
	CharacterCardFormat,
	CharacterCardRecord,
} from "@dramaticer/core";

export type CharacterCardDto = CharacterCardRecord;
export type { CharacterCardFormat } from "@dramaticer/core";

export interface CharacterCardListRequest {
	readonly search?: string;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly format?: CharacterCardFormat;
	readonly sortBy?: "updatedAt" | "createdAt" | "name";
	readonly sortOrder?: "asc" | "desc";
	readonly offset?: number;
	readonly limit?: number;
}

export interface CharacterCardListResponse {
	readonly cards: readonly CharacterCardDto[];
	readonly total: number;
}

export interface CreateCharacterCardRequest {
	readonly id?: string;
	readonly name: string;
	readonly avatarMediaId?: string | null;
	readonly format?: CharacterCardFormat;
	readonly payloadJson: string;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly creatorNotes?: string;
}

export interface UpdateCharacterCardRequest {
	readonly name?: string;
	readonly avatarMediaId?: string | null;
	readonly format?: CharacterCardFormat;
	readonly payloadJson?: string;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly creatorNotes?: string;
}

export interface DeleteCharacterCardResponse {
	readonly deleted: boolean;
}

export interface StoryCardLinkDto {
	readonly storyId: string;
	readonly title: string;
	readonly updatedAt: string | null;
}

export interface CharacterCardStoriesResponse {
	readonly cardId: string;
	readonly stories: readonly StoryCardLinkDto[];
}

export interface CharacterCardExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly cards: readonly CharacterCardDto[];
}

export interface CharacterCardImportRequest {
	readonly cards: readonly CreateCharacterCardRequest[];
}

export interface CharacterCardImportResponse {
	readonly cards: readonly CharacterCardDto[];
}
