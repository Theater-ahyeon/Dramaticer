import type { PersonaDto } from "./personas.js";

/** 同名不同内容人设导入时的冲突处理策略。 */
export type PersonaDuplicateStrategy = "rename" | "skip" | "overwrite";

export interface SetDefaultPersonaRequest {
	readonly isDefault?: boolean;
}

export interface SetDefaultPersonaResponse {
	readonly persona: PersonaDto;
	readonly defaultPersonaId: string | null;
}

export interface ImportStPersonasRequest {
	/** ST `personas.json`（或兼容平铺数组 / settings.json）原始 JSON 文本。 */
	readonly rawJson: string;
	/** 仅预览待导入/重名/跳过条数，不写入数据库。 */
	readonly dryRun?: boolean;
	/** 同名不同内容时的冲突策略，默认 `rename` 安全另存。 */
	readonly onDuplicate?: PersonaDuplicateStrategy;
}

export interface ImportStPersonaPreviewItem {
	readonly name: string;
	readonly finalName: string;
	readonly action: "create" | "rename" | "overwrite" | "skip";
	readonly isDefault: boolean;
	readonly reason?: string;
}

export interface ImportStPersonasResponse {
	readonly dryRun: boolean;
	readonly totalParsed: number;
	readonly imported: number;
	readonly created: number;
	readonly renamed: number;
	readonly overwritten: number;
	readonly skipped: number;
	readonly defaultPersonaId: string | null;
	readonly personas: readonly PersonaDto[];
	readonly items: readonly ImportStPersonaPreviewItem[];
}

export interface ExportStPersonasResponse {
	readonly fileName: string;
	readonly content: string;
	readonly personaCount: number;
	readonly defaultPersonaId: string | null;
}
