import type {
	GenerationParams,
	PromptPostProcessingMode,
} from "@dramaticer/core";

/** 写作预设摘要（不耦合具体外部格式，仅提取常见只读统计供列表预览）。 */
export interface WritingPresetSummary {
	/** 原始 JSON 字节大小。 */
	readonly sizeBytes: number;
	/** 提示词条目总数；不可识别时为 null。 */
	readonly promptCount: number | null;
	/** 已启用的提示词条目数；不可识别时为 null。 */
	readonly enabledPromptCount: number | null;
	/** 附带正则脚本数；不可识别时为 null。 */
	readonly regexCount: number | null;
	/** 采样温度；未声明时为 null。 */
	readonly temperature: number | null;
	/** 最大输出长度；未声明时为 null。 */
	readonly maxTokens: number | null;
}

/** 全局写作预设库列表项（不含 rawJson 正文，避免列表接口膨胀）。 */
export interface WritingPresetDto {
	readonly id: string;
	readonly name: string;
	readonly isDefault: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly summary: WritingPresetSummary;
}

/** 单个写作预设详情（含原始 JSON）。 */
export interface WritingPresetDetailDto extends WritingPresetDto {
	readonly rawJson: string;
}

export interface WritingPresetListResponse {
	readonly presets: readonly WritingPresetDto[];
}

export interface CreateWritingPresetRequest {
	readonly name?: string;
	readonly rawJson: string;
	readonly isDefault?: boolean;
}

export interface UpdateWritingPresetRequest {
	readonly name?: string;
	readonly rawJson?: string;
	readonly isDefault?: boolean;
}

export interface SetDefaultWritingPresetRequest {
	readonly isDefault?: boolean;
}

export type PromptEntryRole = "system" | "user" | "assistant";
export type PromptEntryPosition = "relative" | "in_chat" | "absolute";

export interface PromptEntryDto {
	readonly id: string;
	readonly name: string;
	readonly enabled: boolean;
	readonly role: PromptEntryRole;
	readonly position: PromptEntryPosition;
	readonly depth: number | null;
	readonly order: number;
	readonly trigger: readonly string[];
	readonly injection: {
		readonly position: PromptEntryPosition;
		readonly depth: number | null;
		readonly order: number;
	};
	readonly content: string;
	readonly identifier: string | null;
	readonly systemPrompt: boolean;
	readonly marker: boolean;
	readonly preventsRecursion: boolean;
	readonly delayUntilRecursion: boolean;
	readonly sticky: number | null;
	readonly cooldown: number;
	readonly delay: number;
	readonly source: "native" | "imported";
	readonly ext: Readonly<Record<string, unknown>>;
}

export type GenerationParamsDto = GenerationParams & {
	readonly maxTokens?: number;
};

export type { PromptPostProcessingMode } from "@dramaticer/core";

export interface PromptReorderRequest {
	readonly entryIds: readonly string[];
}

export interface DynamicMacroWarningDto {
	readonly entryId: string | null;
	readonly macro: string;
	readonly message: string;
}

export interface DroppedParamDto {
	readonly name: string;
	readonly value: unknown;
	readonly reason: string;
}

export interface DroppedParamsView {
	readonly droppedParams: readonly DroppedParamDto[];
}

export interface WritingPresetUpdateRequest {
	readonly name?: string;
	readonly prompts?: readonly PromptEntryDto[];
	readonly promptOrder?: readonly string[];
	readonly generationParams?: GenerationParamsDto;
	readonly regexScriptIds?: readonly string[];
	readonly isDefault?: boolean;
}

export type PresetUpdateRequest = WritingPresetUpdateRequest;

export type PresetImportExportDto = WritingPresetImportExportRequest;

export interface WritingPresetDetailView extends WritingPresetDetailDto {
	readonly prompts: readonly PromptEntryDto[];
	readonly generationParams: GenerationParamsDto;
	readonly regexScriptIds: readonly string[];
	readonly macroWarnings: readonly DynamicMacroWarningDto[];
	readonly droppedParams: readonly DroppedParamDto[];
}

export interface WritingPresetImportRequest {
	readonly name?: string;
	readonly isDefault?: boolean;
	readonly preset: WritingPresetUpdateRequest;
}

export interface WritingPresetImportResponse {
	readonly preset: WritingPresetDetailView;
	readonly importedPrompts: number;
	readonly droppedParams: readonly DroppedParamDto[];
}

export interface WritingPresetExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly preset: WritingPresetDetailView;
}

export interface WritingPresetImportExportRequest {
	readonly name?: string;
	readonly isDefault?: boolean;
	readonly presets: readonly WritingPresetImportRequest[];
}

export interface WritingPresetImportExportResponse {
	readonly presets: readonly WritingPresetDetailView[];
}

export interface DeleteWritingPresetResponse {
	readonly deleted: boolean;
}
