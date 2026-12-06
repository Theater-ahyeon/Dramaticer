import type {
	CreateWritingPresetRequest,
	DeleteWritingPresetResponse,
	SetDefaultWritingPresetRequest,
	UpdateWritingPresetRequest,
	WritingPresetDetailDto,
	WritingPresetDto,
	WritingPresetListResponse,
} from "@dramaticer/protocol";
import type { HttpTransport } from "./http";

function presetPath(presetId: string): string {
	return `/api/presets/${encodeURIComponent(presetId)}`;
}

export function createPresetsApi(http: HttpTransport) {
	return {
		async listPresets(): Promise<WritingPresetListResponse> {
			return http.json<WritingPresetListResponse>("GET", "/api/presets");
		},

		async getPreset(presetId: string): Promise<WritingPresetDetailDto> {
			return http.json<WritingPresetDetailDto>("GET", presetPath(presetId));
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
				presetPath(presetId),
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
				`${presetPath(presetId)}/default`,
				payload,
			);
		},

		async deletePreset(presetId: string): Promise<DeleteWritingPresetResponse> {
			return http.json<DeleteWritingPresetResponse>(
				"DELETE",
				presetPath(presetId),
			);
		},
	};
}

export type PresetsApi = ReturnType<typeof createPresetsApi>;
