import type {
	BackupMode,
	BackupStatusView,
	CharacterProfileDto,
	CharacterProfileListRequest,
	CharacterProfileListResponse,
	CreateCharacterProfileRequest,
	CreateLoreLibraryRequest,
	CreatePersonaRequest,
	CreateQuickReplySetRequest,
	CreateTextTransformRequest,
	CreateWritingPresetRequest,
	DeleteCharacterProfileResponse,
	DeleteLoreLibraryLinkResponse,
	DeleteLoreLibraryResponse,
	DeletePersonaResponse,
	DeleteQuickReplySetResponse,
	DeleteTextTransformResponse,
	DeleteWritingPresetResponse,
	ImportStoryPackResult,
	ImportWritingPresetResult,
	LoreLibraryDto,
	LoreLibraryLinksResponse,
	LoreLibraryListRequest,
	LoreLibraryListResponse,
	MediaBlobUploadRequest,
	MediaBlobUploadResponse,
	PersonaDto,
	PersonaListResponse,
	QuickReplyScope,
	QuickReplySetDto,
	QuickReplySetListResponse,
	ReplaceStoryLoreLibraryLinksRequest,
	RestoreResult,
	SetDefaultPersonaRequest,
	SetDefaultPersonaResponse,
	SetDefaultWritingPresetRequest,
	StArchiveImportResponse,
	StartStoryFromProfileRequest,
	StartStoryFromProfileResponse,
	StoryRegexTestRequest,
	StoryRegexTestResponse,
	StorySettings,
	StorySettingsUpdate,
	StoryStagePanelsResponse,
	StoryView,
	TextTransformDto,
	TextTransformListRequest,
	TextTransformListResponse,
	UpdateCharacterProfileRequest,
	UpdateLoreLibraryRequest,
	UpdatePersonaRequest,
	UpdateQuickReplySetRequest,
	UpdateTextTransformRequest,
	UpdateWritingPresetRequest,
	UpsertStoryLoreLibraryLinkRequest,
	WritingPresetDetailDto,
	WritingPresetDto,
	WritingPresetListResponse,
} from "@dramaticer/protocol";
import { HttpTransport, queryText, storyPath } from "./http";

const enc = (value: string) => encodeURIComponent(value);

export function createAssetsApi(http: HttpTransport) {
	return {
		async listStories(options?: {
			readonly archived?: "active" | "archived" | "all";
		}): Promise<readonly StoryView[]> {
			const q = new URLSearchParams();
			if (options?.archived !== undefined) {
				q.set("archived", options.archived);
			}
			return http.json<readonly StoryView[]>(
				"GET",
				`/api/stories${queryText(q)}`,
			);
		},

		async getStorySettings(storyId: string): Promise<StorySettings> {
			return http.json<StorySettings>("GET", `${storyPath(storyId)}/settings`);
		},

		async updateStorySettings(
			storyId: string,
			update: StorySettingsUpdate,
		): Promise<StorySettings> {
			return http.json<StorySettings>(
				"PUT",
				`${storyPath(storyId)}/settings`,
				update,
			);
		},

		async applyStoryPreset(
			storyId: string,
			request: { readonly preset: string; readonly name?: string },
		): Promise<ImportWritingPresetResult> {
			return http.json<ImportWritingPresetResult>(
				"POST",
				`${storyPath(storyId)}/writing/preset`,
				request,
			);
		},

		async testStoryRegex(
			storyId: string,
			request: StoryRegexTestRequest,
		): Promise<StoryRegexTestResponse> {
			return http.json<StoryRegexTestResponse>(
				"POST",
				`${storyPath(storyId)}/regex/test`,
				request,
			);
		},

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
				`/api/personas/${enc(personaId)}`,
				request,
			);
		},

		async deletePersona(personaId: string): Promise<DeletePersonaResponse> {
			return http.json<DeletePersonaResponse>(
				"DELETE",
				`/api/personas/${enc(personaId)}`,
			);
		},

		async setDefaultPersona(
			personaId: string,
			isDefault = true,
		): Promise<SetDefaultPersonaResponse> {
			const payload: SetDefaultPersonaRequest = { isDefault };
			return http.json<SetDefaultPersonaResponse>(
				"POST",
				`/api/personas/${enc(personaId)}/default`,
				payload,
			);
		},

		async listPresets(): Promise<WritingPresetListResponse> {
			return http.json<WritingPresetListResponse>("GET", "/api/presets");
		},

		async getPreset(presetId: string): Promise<WritingPresetDetailDto> {
			return http.json<WritingPresetDetailDto>(
				"GET",
				`/api/presets/${enc(presetId)}`,
			);
		},

		async createPreset(
			request: CreateWritingPresetRequest,
		): Promise<WritingPresetDto> {
			return http.json<WritingPresetDto>("POST", "/api/presets", request);
		},

		async updatePreset(
			presetId: string,
			request: UpdateWritingPresetRequest,
		): Promise<WritingPresetDto> {
			return http.json<WritingPresetDto>(
				"PATCH",
				`/api/presets/${enc(presetId)}`,
				request,
			);
		},

		async setDefaultPreset(
			presetId: string,
			isDefault = true,
		): Promise<WritingPresetDto> {
			const payload: SetDefaultWritingPresetRequest = { isDefault };
			return http.json<WritingPresetDto>(
				"POST",
				`/api/presets/${enc(presetId)}/default`,
				payload,
			);
		},

		async deletePreset(presetId: string): Promise<DeleteWritingPresetResponse> {
			return http.json<DeleteWritingPresetResponse>(
				"DELETE",
				`/api/presets/${enc(presetId)}`,
			);
		},

		async listCharacterProfiles(
			filter?: CharacterProfileListRequest,
		): Promise<CharacterProfileListResponse> {
			const q = new URLSearchParams();
			if (filter?.search) q.set("search", filter.search);
			if (filter?.folder !== undefined && filter.folder !== null) {
				q.set("folder", filter.folder);
			}
			if (filter?.favorite !== undefined) {
				q.set("favorite", String(filter.favorite));
			}
			if (filter?.format) q.set("format", filter.format);
			if (filter?.offset !== undefined) q.set("offset", String(filter.offset));
			if (filter?.limit !== undefined) q.set("limit", String(filter.limit));
			return http.json<CharacterProfileListResponse>(
				"GET",
				`/api/assets/profiles${queryText(q)}`,
			);
		},

		async getCharacterProfile(profileId: string): Promise<CharacterProfileDto> {
			return http.json<CharacterProfileDto>(
				"GET",
				`/api/assets/profiles/${enc(profileId)}`,
			);
		},

		async createCharacterProfile(
			request: CreateCharacterProfileRequest,
		): Promise<CharacterProfileDto> {
			return http.json<CharacterProfileDto>(
				"POST",
				"/api/assets/profiles",
				request,
			);
		},

		async updateCharacterProfile(
			profileId: string,
			request: UpdateCharacterProfileRequest,
		): Promise<CharacterProfileDto> {
			return http.json<CharacterProfileDto>(
				"PATCH",
				`/api/assets/profiles/${enc(profileId)}`,
				request,
			);
		},

		async deleteCharacterProfile(
			profileId: string,
		): Promise<DeleteCharacterProfileResponse> {
			return http.json<DeleteCharacterProfileResponse>(
				"DELETE",
				`/api/assets/profiles/${enc(profileId)}`,
			);
		},

		async startStoryFromProfile(
			profileId: string,
			request?: StartStoryFromProfileRequest,
		): Promise<StartStoryFromProfileResponse> {
			return http.json<StartStoryFromProfileResponse>(
				"POST",
				`/api/assets/profiles/${enc(profileId)}/start-story`,
				request ?? {},
			);
		},

		async listLoreLibraries(
			filter?: LoreLibraryListRequest,
		): Promise<LoreLibraryListResponse> {
			const q = new URLSearchParams();
			if (filter?.search) q.set("search", filter.search);
			return http.json<LoreLibraryListResponse>(
				"GET",
				`/api/assets/lore-libraries${queryText(q)}`,
			);
		},

		async getLoreLibrary(libraryId: string): Promise<LoreLibraryDto> {
			return http.json<LoreLibraryDto>(
				"GET",
				`/api/assets/lore-libraries/${enc(libraryId)}`,
			);
		},

		async createLoreLibrary(
			request: CreateLoreLibraryRequest,
		): Promise<LoreLibraryDto> {
			return http.json<LoreLibraryDto>(
				"POST",
				"/api/assets/lore-libraries",
				request,
			);
		},

		async updateLoreLibrary(
			libraryId: string,
			request: UpdateLoreLibraryRequest,
		): Promise<LoreLibraryDto> {
			return http.json<LoreLibraryDto>(
				"PATCH",
				`/api/assets/lore-libraries/${enc(libraryId)}`,
				request,
			);
		},

		async deleteLoreLibrary(
			libraryId: string,
		): Promise<DeleteLoreLibraryResponse> {
			return http.json<DeleteLoreLibraryResponse>(
				"DELETE",
				`/api/assets/lore-libraries/${enc(libraryId)}`,
			);
		},

		async listStoryLoreLibraries(
			storyId: string,
		): Promise<LoreLibraryLinksResponse> {
			return http.json<LoreLibraryLinksResponse>(
				"GET",
				`${storyPath(storyId)}/lore-libraries`,
			);
		},

		async putStoryLoreLibraries(
			storyId: string,
			request:
				| UpsertStoryLoreLibraryLinkRequest
				| ReplaceStoryLoreLibraryLinksRequest,
		): Promise<LoreLibraryLinksResponse> {
			return http.json<LoreLibraryLinksResponse>(
				"PUT",
				`${storyPath(storyId)}/lore-libraries`,
				request,
			);
		},

		async deleteStoryLoreLibrary(
			storyId: string,
			libraryId: string,
		): Promise<DeleteLoreLibraryLinkResponse> {
			return http.json<DeleteLoreLibraryLinkResponse>(
				"DELETE",
				`${storyPath(storyId)}/lore-libraries/${enc(libraryId)}`,
			);
		},

		async listTextTransforms(
			filter?: TextTransformListRequest,
		): Promise<TextTransformListResponse> {
			const q = new URLSearchParams();
			if (filter?.search) q.set("search", filter.search);
			if (filter?.disabled !== undefined) {
				q.set("disabled", String(filter.disabled));
			}
			return http.json<TextTransformListResponse>(
				"GET",
				`/api/assets/text-transforms${queryText(q)}`,
			);
		},

		async getTextTransform(transformId: string): Promise<TextTransformDto> {
			return http.json<TextTransformDto>(
				"GET",
				`/api/assets/text-transforms/${enc(transformId)}`,
			);
		},

		async createTextTransform(
			request: CreateTextTransformRequest,
		): Promise<TextTransformDto> {
			return http.json<TextTransformDto>(
				"POST",
				"/api/assets/text-transforms",
				request,
			);
		},

		async updateTextTransform(
			transformId: string,
			request: UpdateTextTransformRequest,
		): Promise<TextTransformDto> {
			return http.json<TextTransformDto>(
				"PATCH",
				`/api/assets/text-transforms/${enc(transformId)}`,
				request,
			);
		},

		async deleteTextTransform(
			transformId: string,
		): Promise<DeleteTextTransformResponse> {
			return http.json<DeleteTextTransformResponse>(
				"DELETE",
				`/api/assets/text-transforms/${enc(transformId)}`,
			);
		},

		async listQuickReplies(
			scope?: QuickReplyScope,
			scopeId?: string,
		): Promise<QuickReplySetListResponse> {
			const q = new URLSearchParams();
			if (scope) q.set("scope", scope);
			if (scopeId) q.set("scopeId", scopeId);
			return http.json<QuickReplySetListResponse>(
				"GET",
				`/api/assets/quick-replies${queryText(q)}`,
			);
		},

		async getQuickReplySet(setId: string): Promise<QuickReplySetDto> {
			return http.json<QuickReplySetDto>(
				"GET",
				`/api/assets/quick-replies/${enc(setId)}`,
			);
		},

		async createQuickReplySet(
			request: CreateQuickReplySetRequest,
		): Promise<QuickReplySetDto> {
			return http.json<QuickReplySetDto>(
				"POST",
				"/api/assets/quick-replies",
				request,
			);
		},

		async updateQuickReplySet(
			setId: string,
			request: UpdateQuickReplySetRequest,
		): Promise<QuickReplySetDto> {
			return http.json<QuickReplySetDto>(
				"PATCH",
				`/api/assets/quick-replies/${enc(setId)}`,
				request,
			);
		},

		async deleteQuickReplySet(
			setId: string,
		): Promise<DeleteQuickReplySetResponse> {
			return http.json<DeleteQuickReplySetResponse>(
				"DELETE",
				`/api/assets/quick-replies/${enc(setId)}`,
			);
		},

		async uploadMediaBlob(
			request: MediaBlobUploadRequest,
		): Promise<MediaBlobUploadResponse> {
			return http.json<MediaBlobUploadResponse>(
				"POST",
				"/api/media/blobs",
				request,
			);
		},

		mediaBlobUrl(blobId: string, width?: number): string {
			const q = new URLSearchParams();
			if (width !== undefined) q.set("w", String(width));
			return `${http.baseUrl}/api/media/blobs/${enc(blobId)}${queryText(q)}`;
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

		async exportStoryCard(
			storyId: string,
			format: "png" | "charx",
			signal?: AbortSignal,
		) {
			const query = new URLSearchParams({ format });
			return http.downloadBinary(
				`${storyPath(storyId)}/export-card${queryText(query)}`,
				signal,
			);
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

		async importStArchive(
			bytes: Uint8Array,
			options?: {
				readonly dryRun?: boolean;
				readonly importBatchId?: string;
				readonly contentType?: string;
			},
		): Promise<StArchiveImportResponse> {
			const query = new URLSearchParams();
			if (options?.dryRun !== undefined) {
				query.set("dryRun", options.dryRun ? "1" : "0");
			}
			if (
				options?.importBatchId !== undefined &&
				options.importBatchId.trim().length > 0
			) {
				query.set("importBatchId", options.importBatchId.trim());
			}
			return http.binaryJson<StArchiveImportResponse>(
				"POST",
				`/api/import/sillytavern-archive${queryText(query)}`,
				bytes,
				options?.contentType ?? "application/octet-stream",
			);
		},
	};
}

export type AssetsApi = ReturnType<typeof createAssetsApi>;

export const assetsApi: AssetsApi = createAssetsApi(new HttpTransport());
