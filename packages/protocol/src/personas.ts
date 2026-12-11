import type { PersonaRecord } from "@dramaticer/core";

export type PersonaDto = PersonaRecord;

export interface PersonaListResponse {
	readonly personas: readonly PersonaDto[];
	readonly defaultPersonaId?: string | null;
}

export interface CreatePersonaRequest {
	readonly name: string;
	readonly description: string;
	readonly defaultRoleSlot?: string | null;
	readonly avatarMediaId?: string | null;
	readonly injectPosition?: string | null;
	readonly injectDepth?: number | null;
	readonly injectRole?: string | null;
	readonly defaultCardId?: string | null;
}

export interface UpdatePersonaRequest {
	readonly name?: string;
	readonly description?: string;
	readonly defaultRoleSlot?: string | null;
	readonly avatarMediaId?: string | null;
	readonly injectPosition?: string | null;
	readonly injectDepth?: number | null;
	readonly injectRole?: string | null;
	readonly defaultCardId?: string | null;
}

export interface DeletePersonaResponse {
	readonly deleted: boolean;
}
