/** 全局写作预设库记录（跨故事复用，只保存原始 JSON 文本与元信息，不耦合特定外部格式）。 */
export interface WritingPresetRecord {
	readonly id: string;
	readonly name: string;
	readonly rawJson: string;
	readonly isDefault: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface CreateWritingPresetInput {
	readonly id?: string;
	readonly name: string;
	readonly rawJson: string;
	readonly isDefault?: boolean;
	readonly createdAt?: string;
}

export interface UpdateWritingPresetInput {
	readonly name?: string;
	readonly rawJson?: string;
	readonly isDefault?: boolean;
}

export function assertWritingPresetName(
	value: unknown,
	label = "预设名称",
): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

export function assertWritingPresetJson(
	value: unknown,
	label = "预设内容",
): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空 JSON 文本`);
	}
	const trimmed = value.trim();
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		throw new Error(`${label} 不是合法的 JSON`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`${label} 必须是 JSON 对象`);
	}
	return trimmed;
}
