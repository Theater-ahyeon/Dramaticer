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

export interface DeleteWritingPresetResponse {
	readonly deleted: boolean;
}
