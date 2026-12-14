import type { JsonObject, JsonValue, WritingEntry } from "@dramaticer/core";
import type {
	ComfyUiSlotName,
	ImageMode,
	ImageOrganizerAngle,
	ImageOrganizerBody,
	ImageOrganizerExposure,
	ImagePromptStyle,
	ImageShot,
	ImageTrigger,
	NodeImageStatus,
	NovelAiNegativePreset,
	TagLibraryCategory,
	TagLibraryScope,
	VisualLockedField,
	VisualProfileSource,
	VisualSlotGrid,
} from "./images-vocab.js";

export type { WritingEntry };

/**
 * 角色视觉档案：生图提示词的基础素材。`backends` 留给各图像后端自己的
 * 额外配置，第一批固定为空对象。
 */
export interface CharacterVisualProfile {
	readonly character: string;
	/** 基础外貌标签，按稳定特征排列；分格为空时用它。 */
	readonly base: readonly string[];
	readonly defaultOutfit: string;
	/** 台账里当前服装的路径；为空表示始终使用 defaultOutfit。 */
	readonly outfitPath: readonly string[] | null;
	readonly negative: readonly string[];
	/** 固定 seed；为空时由出图任务自行生成。 */
	readonly seed: number | null;
	readonly backends: Readonly<Record<string, never>>;
	/** 锁定后后台自动生成不会覆盖这个人物。 */
	readonly locked: boolean;
	/** 按视觉字段细粒度锁定，后台提取、换装与战损同步不覆盖锁定字段；缺省为空数组。 */
	readonly lockedFields?: readonly VisualLockedField[];
	readonly slots: VisualSlotGrid;
}

/** 保存在数据库里的视觉档案；同一故事里的同一人物只有一行。 */
export interface CharacterVisualProfileRecord {
	readonly storyId: string;
	readonly character: string;
	readonly profile: CharacterVisualProfile;
	readonly source: VisualProfileSource;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface SaveCharacterVisualProfilesInput {
	readonly storyId: string;
	readonly profiles: readonly CharacterVisualProfile[];
	readonly source: VisualProfileSource;
	readonly createdAt?: string;
	readonly updatedAt?: string;
}

/**
 * 独立服装：归属人物，按上身 / 全身 × 可见 / 隐藏分开存标签。
 * 可见指该部位在画面里露出，隐藏指被裁掉或挡住。
 */
export interface CharacterOutfit {
	readonly id: string;
	readonly storyId: string;
	readonly character: string;
	readonly name: string;
	readonly upperVisible: readonly string[];
	readonly upperHidden: readonly string[];
	readonly fullVisible: readonly string[];
	readonly fullHidden: readonly string[];
	readonly isDefault: boolean;
	readonly locked: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface CharacterOutfitInput {
	readonly id?: string;
	readonly storyId?: string;
	readonly character: string;
	readonly name: string;
	readonly upperVisible?: readonly string[];
	readonly upperHidden?: readonly string[];
	readonly fullVisible?: readonly string[];
	readonly fullHidden?: readonly string[];
	readonly isDefault?: boolean;
	readonly locked?: boolean;
	readonly createdAt?: string;
	readonly updatedAt?: string;
}

export interface SaveCharacterOutfitsInput {
	readonly storyId: string;
	readonly outfits: readonly CharacterOutfitInput[];
}

export interface CharacterOutfitMetadata {
	readonly id: string;
	readonly storyId: string;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface SelectCharacterOutfitOptions {
	readonly storyId: string;
	readonly character: string;
	/** 画面整理或玩家指定的服装名称；命中优先于状态文本和默认服装。 */
	readonly outfitName?: string | null;
	/** 台账里读到的状态文本，用来模糊匹配服装名字。 */
	readonly stateText?: string | null;
}

/** 标签库条目：与写作条目同构，按关键词触发进画面整理。 */
export interface TagLibraryEntry {
	readonly id: string;
	/** 全局条目的 storyId 为 null；故事条目必须指向一个故事。 */
	readonly storyId: string | null;
	readonly scope: TagLibraryScope;
	readonly category: TagLibraryCategory;
	readonly name: string;
	readonly content: string;
	readonly keywords: readonly string[];
	/** 常驻条目不看关键词，每次都进整理输入。 */
	readonly constant: boolean;
	readonly enabled: boolean;
	/** 同分类里从大到小；导入默认 0。 */
	readonly priority: number;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface TagLibraryEntryInput {
	readonly id?: string;
	readonly storyId?: string | null;
	readonly scope?: TagLibraryScope;
	readonly category: TagLibraryCategory;
	readonly name: string;
	readonly content: string;
	readonly keywords?: readonly string[];
	readonly constant?: boolean;
	readonly enabled?: boolean;
	readonly priority?: number;
	readonly createdAt?: string;
	readonly updatedAt?: string;
}

export interface SaveTagLibraryEntriesInput {
	readonly storyId: string;
	readonly entries: readonly TagLibraryEntryInput[];
}

export interface TagLibraryEntryMetadata {
	readonly id: string;
	readonly storyId: string;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface TagLibraryGroup {
	readonly category: TagLibraryCategory;
	readonly entries: TagLibraryEntry[];
}

/** `illustrate` 工具的参数；提示词编译与工具校验共用这个形状。 */
export interface ImagePromptRequest {
	readonly characters?: readonly string[];
	readonly scene: string;
	readonly shot?: ImageShot;
	readonly mood?: string;
}

export interface CompileImagePromptInput {
	readonly profiles: readonly CharacterVisualProfile[];
	/** 楼层末端的台账快照；用来读取 `outfitPath` 指向的当前服装。 */
	readonly state: JsonObject;
	readonly request: ImagePromptRequest;
	readonly style: ImagePromptStyle;
}

export interface CompiledImagePrompt {
	readonly prompt: string;
	readonly negativePrompt: string;
	/** 请求里没有视觉档案的人物，按原顺序列出。 */
	readonly missingProfiles: readonly string[];
}

/** 提示词替换规则：字面或合法正则；只影响出图提示词，不改正文。 */
export interface ImageReplacementRule {
	readonly pattern: string;
	readonly replacement: string;
	readonly isRegex: boolean;
	readonly enabled: boolean;
}

/** 故事的出图配置；`mode` 只有 auto 会把 illustrate 工具发给模型。 */
export interface ImageConfig {
	readonly mode: ImageMode;
	/** 为空表示没有选择 workflow；手动与自动模式都需要它。 */
	readonly workflowId: string;
	/** 每楼最多接受几张图。 */
	readonly maxPerFloor: number;
	/** 两次出图之间至少隔多少个助手楼层。 */
	readonly minFloorsBetween: number;
	/** 画面整理何时自动运行。 */
	readonly trigger: ImageTrigger;
	/** 整理输入里附带的最近出图提示词条数。 */
	readonly recentPromptHistory: number;
	readonly replacementRules: readonly ImageReplacementRule[];
}

/**
 * NovelAI 出图模板的参数。字段名用本项目自己的写法，请求时再换成 NovelAI 的字段；
 * 提示词、负面提示词与 seed 由出图任务按楼层填入，不放在模板里。
 */
export interface NovelAiParameters {
	readonly model: string;
	readonly width: number;
	readonly height: number;
	readonly steps: number;
	/** 提示词引导强度（NovelAI 的 scale）。 */
	readonly scale: number;
	readonly sampler: string;
	readonly noiseSchedule: string;
	readonly sm: boolean;
	readonly smDyn: boolean;
	/** 打开后按尺寸与模型算 `skip_cfg_above_sigma`，画面更多变。 */
	readonly varietyBoost: boolean;
	/** 追加在提示词末尾的画质标签。 */
	readonly qualityTags: string;
	/** 放在负面提示词最前面的固定标签。 */
	readonly negativeTags: string;
	/** V5 的 Medium 档；其余模型忽略。 */
	readonly mediumTier: boolean;
	readonly negativePreset: NovelAiNegativePreset;
	/** 非空时出图固定使用这个 seed；为空时用楼层登记的 seed。 */
	readonly fixedSeed: number | null;
	/** 人物有坐标时是否按坐标排布；关闭时交给 AI 默认位置。 */
	readonly useCoords: boolean;
	/** V5 的 `straight_alpha`。 */
	readonly straightAlpha: boolean;
	/** V5 的 `tag_hint_qt`。 */
	readonly tagHintQt: boolean;
	/** V5 的 `tag_hint_uc_preset`。 */
	readonly tagHintUcPreset: boolean;
}

export interface ImageOrganizerCenter {
	readonly x: number;
	readonly y: number;
}

export interface ImageOrganizerCharacter {
	readonly name: string;
	readonly angle: ImageOrganizerAngle;
	readonly body: ImageOrganizerBody;
	readonly exposure: ImageOrganizerExposure;
	readonly outfitName: string | null;
	readonly action: string | null;
	readonly negative: string | null;
	readonly center: ImageOrganizerCenter | null;
}

export interface ImageOrganizerImage {
	readonly insertAfterParagraph: number;
	readonly title: string;
	readonly scene: string;
	readonly composition: string;
	readonly characters: readonly ImageOrganizerCharacter[];
	readonly negativePrompt: string | null;
}

export interface ExpandedOrganizerCharacter {
	readonly name: string;
	readonly prompt: string;
	readonly negative: string;
	readonly center: ImageOrganizerCenter | null;
	readonly outfitId: string | null;
}

export interface ExpandedOrganizerImage {
	readonly insertAfterParagraph: number;
	readonly title: string;
	readonly prompt: string;
	readonly negativePrompt: string;
	readonly characters: readonly ExpandedOrganizerCharacter[];
}

/** 存进 `node_images.organizer_result` 的完整结果；重试与重绘都复用它。 */
export interface ImageOrganizerResult {
	readonly images: readonly ImageOrganizerImage[];
	readonly expanded: readonly ExpandedOrganizerImage[];
}

/** ComfyUI API 格式的一个节点；`_meta` 等额外字段原样保留。 */
export interface ComfyUiNode {
	readonly class_type: string;
	readonly inputs: JsonObject;
	readonly [key: string]: JsonValue;
}

/** 节点 id 到节点的映射；顺序保留文件里的顺序。 */
export interface ComfyUiWorkflow {
	readonly [nodeId: string]: ComfyUiNode;
}

/** 插槽指向某个节点的某个输入。 */
export interface ComfyUiSlotRef {
	readonly nodeId: string;
	readonly input: string;
}

export interface ComfyUiSlots {
	readonly positive: ComfyUiSlotRef;
	readonly negative: ComfyUiSlotRef | null;
	readonly seed: ComfyUiSlotRef;
	readonly width: ComfyUiSlotRef | null;
	readonly height: ComfyUiSlotRef | null;
}

export type ComfyUiSlotCandidates = Readonly<
	Record<ComfyUiSlotName, readonly ComfyUiSlotRef[]>
>;

export interface ComfyUiSlotDetection {
	/** 只有单项采样器且正向提示词与 seed 都唯一时才会自动给出插槽。 */
	readonly slots: ComfyUiSlots | null;
	readonly candidates: ComfyUiSlotCandidates;
	/** 需要用户显式确认的插槽：缺少必需的候选，或出现多个候选。 */
	readonly unresolved: readonly ComfyUiSlotName[];
}

/** 楼层上的一条出图记录；图片是楼层的附属数据，不是原文的一部分。 */
export interface NodeImageRecord {
	readonly id: string;
	readonly storyId: string;
	readonly nodeId: string;
	readonly ordinal: number;
	readonly status: NodeImageStatus;
	/** 模型或玩家的原始生图请求。 */
	readonly request: ImagePromptRequest;
	readonly prompt: string | null;
	readonly negativePrompt: string | null;
	/** 画面整理给出的插入位置：插在第几段之后，0 表示开头。 */
	readonly insertAfterParagraph: number | null;
	/** 画面整理给出的短标题。 */
	readonly title: string | null;
	/** 画面整理的完整结构化结果与展开后的提示词；出图重试与重绘复用它。 */
	readonly organizerResult: ImageOrganizerResult | null;
	/** 玩家改过提示词；出图时以记录里的提示词为准，不再取整理结果里的人物。 */
	readonly promptEdited: boolean;
	readonly workflowId: string;
	readonly seed: number | null;
	readonly attempts: number;
	readonly fileName: string | null;
	readonly mediaType: string | null;
	readonly width: number | null;
	readonly height: number | null;
	readonly error: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface NewNodeImageInput {
	readonly storyId: string;
	readonly nodeId: string;
	readonly request: ImagePromptRequest;
	readonly workflowId: string;
	readonly seed: number | null;
	/** 画面整理已经展开好的提示词；给出时出图任务直接复用。 */
	readonly prompt?: string | null;
	readonly negativePrompt?: string | null;
	readonly insertAfterParagraph?: number | null;
	readonly title?: string | null;
	readonly organizerResult?: ImageOrganizerResult | null;
	readonly createdAt?: string;
}

/** 重绘的方式：换 seed、改提示词或换模板；三种都重置为待出图。 */
export type NodeImageRedrawOptions =
	| { readonly mode: "new_seed" }
	| {
			readonly mode: "edit_prompt";
			readonly prompt: string;
			readonly negativePrompt?: string | null;
			/** 不给出时沿用原来的 seed。 */
			readonly seed?: number;
	  }
	| { readonly mode: "switch_workflow"; readonly workflowId: string };

interface ImageWorkflowBase {
	readonly id: string;
	readonly name: string;
	readonly provider: string;
	readonly createdAt: string;
	readonly updatedAt: string;
}

/** ComfyUI 的 workflow 模板；`payload` 是原始 API 格式 JSON。 */
export interface ComfyUiWorkflowRecord extends ImageWorkflowBase {
	readonly kind: "comfyui";
	readonly payload: ComfyUiWorkflow;
	readonly slots: ComfyUiSlots;
}

/** NovelAI 的出图模板：模型、尺寸、采样等参数；提示词由出图任务填入。 */
export interface NovelAiWorkflowRecord extends ImageWorkflowBase {
	readonly kind: "novelai";
	readonly payload: NovelAiParameters;
	readonly slots: null;
}

export interface OpenAiImageParameters {
	readonly model: string;
	readonly size: string;
	readonly quality: string;
}

export interface OpenAiImageWorkflowRecord extends ImageWorkflowBase {
	readonly kind: "openai";
	readonly payload: OpenAiImageParameters;
	readonly slots: null;
}

export interface McpMediaTarget {
	readonly serverId: string;
	readonly toolName: string;
}

/** 通过标准 MCP 工具生成的模板。 */
export interface McpImageWorkflowRecord extends ImageWorkflowBase {
	readonly kind: "mcp";
	readonly payload: McpMediaTarget;
	readonly slots: null;
}

/** 保存在数据库里的出图模板，按 `kind` 区分后端。 */
export type ImageWorkflowRecord =
	| ComfyUiWorkflowRecord
	| NovelAiWorkflowRecord
	| OpenAiImageWorkflowRecord
	| McpImageWorkflowRecord;

export type SaveImageWorkflowInput =
	| {
			readonly kind?: "comfyui";
			readonly name: string;
			readonly provider: string;
			readonly payload: ComfyUiWorkflow;
			readonly slots: ComfyUiSlots;
	  }
	| {
			readonly kind: "novelai";
			readonly name: string;
			readonly provider: string;
			readonly payload: NovelAiParameters;
	  }
	| {
			readonly kind: "openai";
			readonly name: string;
			readonly provider: string;
			readonly payload: OpenAiImageParameters;
	  }
	| {
			readonly kind: "mcp";
			readonly name: string;
			readonly provider: string;
			readonly payload: McpMediaTarget;
	  };

/** 舞台背景资产记录（v96 `background_assets` 表）。 */
export interface BackgroundAssetRecord {
	readonly id: string;
	readonly storyId: string;
	readonly sceneKey: string;
	readonly location: string;
	readonly moodTag: string;
	readonly promptSummary: string;
	readonly mediaPath: string | null;
	/** 仅在 mediaPath 存在时由服务端填充可读路径 `/api/stories/:id/stage/background/:assetId/file?v=...`。 */
	readonly mediaUrl: string | null;
	readonly sourceNodeId: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface BackgroundAssetUpsertInput {
	readonly sceneKey?: string;
	readonly location?: string;
	readonly moodTag?: string;
	readonly promptSummary?: string;
	readonly mediaPath?: string | null;
	readonly sourceNodeId?: string | null;
}

export interface StageModeBackgroundActionRequest {
	readonly mode: "bind" | "generate";
	readonly sceneKey?: string;
	readonly location?: string;
	readonly moodTag?: string;
	readonly promptSummary?: string;
	readonly mediaPath?: string | null;
	readonly sourceNodeId?: string | null;
	readonly workflowId?: string;
}

export interface StageModeBackgroundActionResult {
	readonly storyId: string;
	readonly asset: BackgroundAssetRecord;
	readonly jobEnqueued: boolean;
}

export interface StageCharacterLayerView {
	readonly name: string;
	readonly entityId: string | null;
	readonly portraitUrl: string | null;
	readonly outfit: string | null;
	readonly mood: string | null;
	readonly posture: string | null;
	readonly status: string | null;
	readonly injuries: string | null;
	readonly surfaceAttitude: string | null;
	readonly lockedFields: readonly VisualLockedField[];
}

export interface StageModeStateView {
	readonly enabled: boolean;
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly sceneKey: string | null;
	readonly location: string | null;
	readonly weather: string | null;
	readonly atmosphere: string | null;
	readonly moodTag: string | null;
	readonly sceneSummary: string | null;
	readonly sceneReviewNodeId: string | null;
	readonly activeBackground: BackgroundAssetRecord | null;
	readonly availableBackgrounds: readonly BackgroundAssetRecord[];
	readonly characters: readonly StageCharacterLayerView[];
	readonly pendingBackgroundJob: boolean;
}
