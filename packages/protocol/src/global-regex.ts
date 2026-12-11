import type { GlobalRegexScriptRecord } from "@dramaticer/core";
import type {
	StoryRegexTestRequest,
	StoryRegexTestResponse,
} from "./regex-test.js";

export type GlobalRegexScriptDto = GlobalRegexScriptRecord;
export type {
	StoryRegexTestRequest,
	StoryRegexTestResponse,
} from "./regex-test.js";

export interface GlobalRegexListRequest {
	readonly search?: string;
	readonly disabled?: boolean;
	readonly sortBy?: "sortOrder" | "updatedAt" | "name";
	readonly sortOrder?: "asc" | "desc";
}

export interface GlobalRegexListResponse {
	readonly scripts: readonly GlobalRegexScriptDto[];
}

export interface CreateGlobalRegexScriptRequest {
	readonly id?: string;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimStrings?: readonly string[];
	readonly placement?: readonly string[];
	readonly disabled?: boolean;
	readonly displayOnly?: boolean;
	readonly promptOnly?: boolean;
	readonly minDepth?: number | null;
	readonly maxDepth?: number | null;
	readonly macroMode?: number;
	readonly sortOrder?: number;
}

export interface UpdateGlobalRegexScriptRequest {
	readonly name?: string;
	readonly findRegex?: string;
	readonly replaceString?: string;
	readonly trimStrings?: readonly string[];
	readonly placement?: readonly string[];
	readonly disabled?: boolean;
	readonly displayOnly?: boolean;
	readonly promptOnly?: boolean;
	readonly minDepth?: number | null;
	readonly maxDepth?: number | null;
	readonly macroMode?: number;
	readonly sortOrder?: number;
}

export interface DeleteGlobalRegexScriptResponse {
	readonly deleted: boolean;
}

export interface GlobalRegexReorderRequest {
	readonly scriptIds: readonly string[];
}

export interface GlobalRegexSetEnabledRequest {
	readonly enabled: boolean;
}

export interface GlobalRegexExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly scripts: readonly GlobalRegexScriptDto[];
}

export interface GlobalRegexImportRequest {
	readonly scripts: readonly CreateGlobalRegexScriptRequest[];
}

export interface GlobalRegexImportResponse {
	readonly scripts: readonly GlobalRegexScriptDto[];
}

export interface GlobalRegexTestRequest extends StoryRegexTestRequest {
	readonly scriptIds?: readonly string[];
}

export type GlobalRegexTestResponse = StoryRegexTestResponse;
