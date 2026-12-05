import type {
	BackupMode,
	BackupStatusView,
	CreatePersonaRequest,
	DeletePersonaResponse,
	ImportStoryPackResult,
	PersonaDto,
	PersonaListResponse,
	RestoreResult,
	StoryStagePanelsResponse,
	UpdatePersonaRequest,
} from "@dramaticer/protocol";
import { type HttpTransport, queryText, storyPath } from "./http";

export function createAssetsApi(http: HttpTransport) {
	return {
		async getStoryStagePanel(
			storyId: string,
			nodeId?: string,
		): Promise<StoryStagePanelsResponse> {
			const query = new URLSearchParams();
			if (nodeId !== undefined && nodeId.length > 0) {
				query.set("nodeId", nodeId);
			}
			return http.json<StoryStagePanelsResponse>(
				"GET",
				`${storyPath(storyId)}/stage-panel${queryText(query)}`,
			);
		},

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
			return http.json<PersonaDto>(
				"PUT",
				`/api/personas/${encodeURIComponent(personaId)}`,
				request,
			);
		},

		async deletePersona(personaId: string): Promise<DeletePersonaResponse> {
			return http.json<DeletePersonaResponse>(
				"DELETE",
				`/api/personas/${encodeURIComponent(personaId)}`,
			);
		},

		async getBackupStatus(): Promise<BackupStatusView> {
			return http.json<BackupStatusView>("GET", "/api/backup/status");
		},

		async downloadBackup(mode: BackupMode) {
			const query = new URLSearchParams({ mode });
			return http.downloadBinary(`/api/backup${queryText(query)}`);
		},

		async restoreBackup(bytes: Uint8Array): Promise<RestoreResult> {
			return http.binaryJson<RestoreResult>("POST", "/api/restore", bytes);
		},

		async exportStoryPack(storyId: string) {
			return http.downloadBinary(`${storyPath(storyId)}/export-pack`);
		},

		async importStoryPack(
			bytes: Uint8Array,
			title?: string,
		): Promise<ImportStoryPackResult> {
			const query = new URLSearchParams();
			if (title !== undefined && title.trim().length > 0) {
				query.set("title", title.trim());
			}
			return http.binaryJson<ImportStoryPackResult>(
				"POST",
				`/api/stories/from-pack${queryText(query)}`,
				bytes,
				"application/zip",
			);
		},
	};
}

export type AssetsApi = ReturnType<typeof createAssetsApi>;
