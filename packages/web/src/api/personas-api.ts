import type {
	CreatePersonaRequest,
	DeletePersonaResponse,
	ExportStPersonasResponse,
	ImportStPersonasRequest,
	ImportStPersonasResponse,
	PersonaDto,
	PersonaListResponse,
	SetDefaultPersonaRequest,
	SetDefaultPersonaResponse,
	UpdatePersonaRequest,
} from "@dramaticer/protocol";
import { HttpTransport } from "./http";

function personaPath(personaId: string): string {
	return `/api/personas/${encodeURIComponent(personaId)}`;
}

export function createPersonasApi(http: HttpTransport) {
	return {
		async listPersonas(): Promise<PersonaListResponse> {
			return http.json<PersonaListResponse>("GET", "/api/personas");
		},

		async createPersona(request: CreatePersonaRequest): Promise<PersonaDto> {
			return http.json<PersonaDto>("POST", "/api/personas", request);
		},

		async updatePersona(
			personaId: string,
			request: UpdatePersonaRequest,
		): Promise<PersonaDto> {
			return http.json<PersonaDto>("PATCH", personaPath(personaId), request);
		},

		async deletePersona(personaId: string): Promise<DeletePersonaResponse> {
			return http.json<DeletePersonaResponse>("DELETE", personaPath(personaId));
		},

		async setDefaultPersona(
			personaId: string,
			isDefault = true,
		): Promise<SetDefaultPersonaResponse> {
			const payload: SetDefaultPersonaRequest = { isDefault };
			return http.json<SetDefaultPersonaResponse>(
				"POST",
				`${personaPath(personaId)}/default`,
				payload,
			);
		},

		async importStPersonas(
			request: ImportStPersonasRequest,
		): Promise<ImportStPersonasResponse> {
			return http.json<ImportStPersonasResponse>(
				"POST",
				"/api/personas/import-st",
				request,
			);
		},

		async exportStPersonas(): Promise<ExportStPersonasResponse> {
			return http.json<ExportStPersonasResponse>(
				"GET",
				"/api/personas/export-st",
			);
		},
	};
}

export type PersonasApi = ReturnType<typeof createPersonasApi>;

export const personasApi: PersonasApi = createPersonasApi(new HttpTransport());
