/** 视觉舞台内置规范情绪标签（中英文别名在解析时归一至此集合，其余保留规范化原标签）。 */
export const STAGE_CANONICAL_EMOTIONS = [
	"happy",
	"angry",
	"sad",
	"surprised",
	"shy",
	"serious",
	"neutral",
] as const;

export type StageCanonicalEmotion = (typeof STAGE_CANONICAL_EMOTIONS)[number];

/** 界面展示用的中文情绪标签映射。 */
export const STAGE_EMOTION_LABELS: Readonly<
	Record<StageCanonicalEmotion, string>
> = {
	happy: "开心",
	angry: "生气",
	sad: "难过",
	surprised: "惊讶",
	shy: "害羞",
	serious: "严肃",
	neutral: "默认",
};

/** 多图批量上传里的单个表情立绘文件。 */
export interface StageExpressionImportFileInput {
	/** 原始文件名（如 `smile.png`、`生气.webp`），用于自动推导情绪标签。 */
	readonly fileName: string;
	/** 图片内容 Base64（允许纯 Base64 或 `data:image/...;base64,...` 形式）。 */
	readonly dataBase64: string;
	/** 可选显式情绪标签；省略时由文件名推导并规范化。 */
	readonly emotion?: string;
}

/** `POST /api/stories/:id/visual-stage/expressions/import` 的请求体。 */
export interface StageExpressionImportRequest {
	/** 归属角色名称（非空）。 */
	readonly characterName: string;
	/** 表情立绘 ZIP 压缩包 Base64（与 `files` 至少提供一个）。 */
	readonly zipBase64?: string;
	/** 多图批量上传清单（与 `zipBase64` 至少提供一个）。 */
	readonly files?: readonly StageExpressionImportFileInput[];
}

/** 表情立绘来源：`pack` 为表情包导入，`charx` 为 `.charx` 角色卡附带立绘。 */
export type StageExpressionSource = "pack" | "charx";

/** 单张已存储的角色表情立绘条目。 */
export interface StageExpressionItemView {
	readonly characterName: string;
	/** 规范化情绪标签（如 `happy`、`angry`、`neutral` 或规范化自定义标签）。 */
	readonly emotion: string;
	/** 存储在 `story_media(slot="portrait")` 中的名称。 */
	readonly mediaName: string;
	/** 可直接用于 `<img src>` 的立绘路径。 */
	readonly url: string;
	readonly mediaType: string;
	readonly byteSize: number;
	readonly source: StageExpressionSource;
	readonly createdAt: string;
}

/** 按角色分组的表情立绘清单。 */
export interface StageExpressionCharacterGroupView {
	readonly characterName: string;
	/** 该角色默认立绘地址（无独立默认立绘时为 null）。 */
	readonly defaultPortraitUrl: string | null;
	readonly expressions: readonly StageExpressionItemView[];
}

/** `GET /api/stories/:id/visual-stage/expressions` 的响应体。 */
export interface StageExpressionsView {
	readonly storyId: string;
	readonly characters: readonly StageExpressionCharacterGroupView[];
	readonly totalExpressions: number;
}

/** 批量导入时被跳过的条目与原因。 */
export interface StageExpressionSkippedItem {
	readonly fileName: string;
	readonly reason: string;
}

/** `POST /api/stories/:id/visual-stage/expressions/import` 的响应体。 */
export interface StageExpressionImportResult {
	readonly storyId: string;
	readonly characterName: string;
	readonly imported: readonly StageExpressionItemView[];
	readonly skipped: readonly StageExpressionSkippedItem[];
}
