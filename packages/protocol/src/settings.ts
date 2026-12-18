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
	/** 当前故事副本对应的库预设。旧服务未提供此字段。 */
	readonly presetLibraryId?: string | null;
	readonly presetName?: string | null;
	/** 旧档或尚未指定上限时，按思考档位得到的建议值，仍受模型上限约束。 */
	readonly adaptiveOutputLimit?: number;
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

/**
 * 尚未保存故事设置时使用的跨端默认值契约（零 core 运行时依赖，由契约单测与 core 逐项比对一致）。
 */
export const DEFAULT_STORY_SETTINGS_VALUES = {
	budgetTokens: 12_000,
	structuredOutput: "text-tags",
	temperature: 0.8,
	maxTokens: 4_096,
	reasoning: "low",
	turnMode: "fast",
	maxReadRounds: 3,
	deepMaxToolCalls: 40,
	deepTimeoutMs: 600_000,
	deepContextTokenLimit: 48_000,
	deepRecentToolSteps: 4,
	directorConfig: {
		mode: "transparent",
		clueAgeWarning: 12,
		maxOpenClues: 5,
		maxOpenPromises: 5,
		chapterFloors: 20,
		stallFloors: 3,
		surprise: 1,
		similarityThreshold: 0.73,
		similarityWindow: 20,
		similarityStep: 10,
		similarityRiseWindows: 5,
		similarityRiseDelta: 0.02,
		similarityRiseMinimum: 0.03,
		sceneRepeatThreshold: 7,
		tensionEscalate: 0.33,
		tensionClimax: 0.67,
		tensionStateWeight: 0.4,
		tensionNoteWeight: 0.3,
		tensionEventWeight: 0.3,
		tensionStateDiffsPerFloor: 2,
		tensionNotesPerFloor: 1,
		pace: 1,
		minSetupFloors: 2,
		minEscalateFloors: 2,
		climaxFloors: 7,
		breatheFloors: 6,
		openingFloors: 10,
		openingIntensity: "natural",
		intensity: "natural",
	},
	directorOrganization: "lines",
	historyBlockPolicy: Object.freeze({
		mode: "default",
		overrides: Object.freeze({}),
	}),
	contextLayout: "volatility",
	sceneLogEnabled: false,
	gapPlanSeconds: 212,
	imageConfig: null as ImageConfig | null,
	pluginOverrides: Object.freeze({
		config: Object.freeze({}),
		switches: Object.freeze({}),
	}),
	worldModel: "ledger",
	importMode: "upgrade",
	blueprintSpoilers: "show",
	featureTier: "standard",
	featureSwitches: Object.freeze({}),
	excludedLorePatterns: [] as readonly string[],
	batchMaxFloors: 20,
} as const;
