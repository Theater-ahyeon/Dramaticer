import type {
	ContextStaticSegment,
	ContextTemplate,
	ContextTemplateRecord,
	StorySettings as CoreStorySettings,
	StorySettingsUpdate as CoreStorySettingsUpdate,
	GenerationParams,
	PromptPostProcessingMode,
	SessionZeroCalibration,
	TurnMode,
} from "@dramaticer/core";
import type { ImageConfig } from "./images-types.js";

/** 界面与接口层支持的写法：包含由服务层编排的规划写法 `plan`。 */
export type WritingMode = TurnMode | "plan";

export interface StorySettings
	extends Omit<CoreStorySettings, "turnMode" | "imageConfig"> {
	readonly turnMode: WritingMode;
	readonly imageConfig: ImageConfig;
}

export type PromptPostProcessing = PromptPostProcessingMode;

export type DefaultGenerationParamsDto = GenerationParams & {
	readonly maxTokens?: number;
};

export interface DefaultGenerationParamsView {
	readonly params: DefaultGenerationParamsDto;
}

export interface DefaultGenerationParamsUpdateRequest {
	readonly params: DefaultGenerationParamsDto;
}

export type WritingModeSettingsView = StorySettings;

export interface StorySettingsUpdate
	extends Omit<CoreStorySettingsUpdate, "turnMode" | "imageConfig"> {
	readonly turnMode?: WritingMode;
	readonly imageConfig?: ImageConfig;
}

export type ContextTemplateListView = readonly ContextTemplateRecord[];

export type {
	ContextTemplateRecord,
	CreateContextTemplateInput as CreateContextTemplateRequest,
	UpdateContextTemplateInput as UpdateContextTemplateRequest,
} from "@dramaticer/core";

export type {
	FeatureSwitchChoice as StoryFeatureSwitchChoice,
	FeatureSwitchGroup,
	FeatureTier,
	SessionZeroCalibration,
	SessionZeroUpdateInput,
	StoryFeatureGroupView,
	StoryFeatureSwitchView,
	StoryFeatureView,
	WritingDialChoiceMeta,
	WritingDialId,
	WritingDialMeta,
	WritingDials,
	WritingView,
} from "@dramaticer/core";

/**
 * `GET /api/stories/:id/template` 的响应：故事实际使用的模板。
 * `source` 为 `default` 时 `templateId` 为 null，模板是内置默认模板。
 */
export interface StoryTemplateView {
	readonly storyId: string;
	readonly templateId: string | null;
	readonly source: "default" | "stored";
	readonly template: ContextTemplate;
	/** 当前 `structuredOutput` 对应的 `block_format` 段，界面用它增删该段。 */
	readonly blockFormatSegment: ContextStaticSegment;
}

/** `GET/PATCH /api/stories/:id/craft/session-zero` 的响应。 */
export interface SessionZeroView {
	readonly storyId: string;
	readonly sessionZero: SessionZeroCalibration | null;
	readonly exemplars: readonly string[];
}
