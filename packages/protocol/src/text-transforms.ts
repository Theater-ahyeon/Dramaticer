import type { TextTransformRecord } from "@dramaticer/core";
import type {
	StoryRegexTestRequest,
	StoryRegexTestResponse,
} from "./regex-test.js";

export type TextTransformDto = TextTransformRecord;
export type {
	StoryRegexTestRequest,
	StoryRegexTestResponse,
} from "./regex-test.js";

export interface TextTransformListRequest {
	readonly search?: string;
	readonly disabled?: boolean;
	readonly sortBy?: "sortOrder" | "updatedAt" | "name";
	readonly sortOrder?: "asc" | "desc";
}

export interface TextTransformListResponse {
	readonly transforms: readonly TextTransformDto[];
}

export interface CreateTextTransformRequest {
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
	readonly ext?: Readonly<Record<string, unknown>>;
}

export interface UpdateTextTransformRequest {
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
	readonly ext?: Readonly<Record<string, unknown>>;
}

export interface DeleteTextTransformResponse {
	readonly deleted: boolean;
}

export interface TextTransformReorderRequest {
	readonly transformIds: readonly string[];
}

export interface TextTransformSetEnabledRequest {
	readonly enabled: boolean;
}

export interface TextTransformExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly transforms: readonly TextTransformDto[];
}

export interface TextTransformImportRequest {
	readonly transforms: readonly CreateTextTransformRequest[];
}

export interface TextTransformImportResponse {
	readonly transforms: readonly TextTransformDto[];
}

export interface TextTransformTestRequest extends StoryRegexTestRequest {
	readonly transformIds?: readonly string[];
}

export type TextTransformTestResponse = StoryRegexTestResponse;
