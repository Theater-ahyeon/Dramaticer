import type { ImageConfig, NovelAiParameters } from "./images-types.js";

/**
 * 生图词表与协议常量：分格维度、锁定字段、标签库分类、出图/模板默认值。
 * 纯常量与纯类型，零外部包运行时依赖，浏览器端与服务端共用。
 */

export const VISUAL_SLOT_PARTS = ["face", "upper", "full"] as const;

export type VisualSlotPart = (typeof VISUAL_SLOT_PARTS)[number];

export const VISUAL_SLOT_VIEWS = ["front", "back"] as const;

export type VisualSlotView = (typeof VISUAL_SLOT_VIEWS)[number];

export const VISUAL_DRESS_STATES = ["clothed", "bare"] as const;

export type VisualDressState = (typeof VISUAL_DRESS_STATES)[number];

export type VisualSlotTags = readonly string[];

export type VisualSlotGrid = Readonly<
	Record<
		VisualSlotPart,
		Readonly<
			Record<VisualSlotView, Readonly<Record<VisualDressState, VisualSlotTags>>>
		>
	>
>;

/** 12 格都为空的分格；校验与导入的默认值。 */
export function emptyVisualSlotGrid(): VisualSlotGrid {
	return {
		face: {
			front: { clothed: [], bare: [] },
			back: { clothed: [], bare: [] },
		},
		upper: {
			front: { clothed: [], bare: [] },
			back: { clothed: [], bare: [] },
		},
		full: {
			front: { clothed: [], bare: [] },
			back: { clothed: [], bare: [] },
		},
	};
}

/** 角色视觉 DNA 的按字段锁定键；整卡 `locked` 之外可单独锁某一项。 */
export const VISUAL_LOCKED_FIELDS = [
	"hair",
	"eyes",
	"skin",
	"body",
	"outfit",
	"face",
	"seed",
] as const;

export type VisualLockedField = (typeof VISUAL_LOCKED_FIELDS)[number];

export const VISUAL_LOCKED_FIELD_LABELS: Readonly<
	Record<VisualLockedField, string>
> = {
	hair: "发型发色",
	eyes: "瞳色眼型",
	skin: "肤色特征",
	body: "体型身高",
	outfit: "默认服装",
	face: "五官脸型",
	seed: "固定种子",
};

export function isVisualLockedField(
	value: unknown,
): value is VisualLockedField {
	return (
		typeof value === "string" &&
		(VISUAL_LOCKED_FIELDS as readonly string[]).includes(value)
	);
}

export const VISUAL_PROFILE_SOURCES = ["model", "player", "import"] as const;

export type VisualProfileSource = (typeof VISUAL_PROFILE_SOURCES)[number];

export function isVisualProfileSource(
	value: unknown,
): value is VisualProfileSource {
	return (
		typeof value === "string" &&
		(VISUAL_PROFILE_SOURCES as readonly string[]).includes(value)
	);
}

/** 标签库分类；顺序也是画面整理里的分组顺序。 */
export const TAG_LIBRARY_CATEGORIES = [
	"action",
	"pose",
	"composition",
	"expression",
	"clothing",
	"scene",
	"style",
	"other",
] as const;

export type TagLibraryCategory = (typeof TAG_LIBRARY_CATEGORIES)[number];

export const TAG_LIBRARY_CATEGORY_LABELS: Readonly<
	Record<TagLibraryCategory, string>
> = {
	action: "动作",
	pose: "姿势",
	composition: "构图",
	expression: "表情",
	clothing: "服饰",
	scene: "场景",
	style: "风格",
	other: "其他",
};

export function isTagLibraryCategory(
	value: unknown,
): value is TagLibraryCategory {
	return (
		typeof value === "string" &&
		(TAG_LIBRARY_CATEGORIES as readonly string[]).includes(value)
	);
}

export const TAG_LIBRARY_SCOPES = ["story", "global"] as const;

export type TagLibraryScope = (typeof TAG_LIBRARY_SCOPES)[number];

export function isTagLibraryScope(value: unknown): value is TagLibraryScope {
	return (
		typeof value === "string" &&
		(TAG_LIBRARY_SCOPES as readonly string[]).includes(value)
	);
}

export const IMAGE_SHOTS = ["close-up", "medium", "wide", "scenery"] as const;

export type ImageShot = (typeof IMAGE_SHOTS)[number];

export function isImageShot(value: unknown): value is ImageShot {
	return (
		typeof value === "string" &&
		(IMAGE_SHOTS as readonly string[]).includes(value)
	);
}

export type ImagePromptStyle = "tags" | "natural";

export function isImagePromptStyle(value: unknown): value is ImagePromptStyle {
	return value === "tags" || value === "natural";
}

/** 所有后端共用的负向标签；角色自己的负向标签会合并进去。 */
export const DEFAULT_IMAGE_NEGATIVE_TAGS = [
	"lowres",
	"bad anatomy",
	"extra fingers",
	"watermark",
	"text",
] as const;

export const DEFAULT_IMAGE_NEGATIVE_PROMPT =
	DEFAULT_IMAGE_NEGATIVE_TAGS.join(", ");

export const MAX_IMAGE_PROMPT_CHARACTERS = 4;
export const MAX_IMAGE_SCENE_CHARS = 500;

export const IMAGE_MODES = ["off", "manual", "auto"] as const;

export type ImageMode = (typeof IMAGE_MODES)[number];

export function isImageMode(value: unknown): value is ImageMode {
	return (
		typeof value === "string" &&
		(IMAGE_MODES as readonly string[]).includes(value)
	);
}

/** 画面整理的触发频率；`manual` 只由玩家手动触发。 */
export const IMAGE_TRIGGERS = ["scene_end", "floor", "manual"] as const;

export type ImageTrigger = (typeof IMAGE_TRIGGERS)[number];

export function isImageTrigger(value: unknown): value is ImageTrigger {
	return (
		typeof value === "string" &&
		(IMAGE_TRIGGERS as readonly string[]).includes(value)
	);
}

export const MIN_IMAGES_PER_FLOOR = 1;
export const MAX_IMAGES_PER_FLOOR = 4;
export const MIN_IMAGE_FLOOR_GAP = 0;
export const MAX_IMAGE_FLOOR_GAP = 100;
export const MIN_RECENT_IMAGE_PROMPTS = 0;
export const MAX_RECENT_IMAGE_PROMPTS = 10;
export const MAX_IMAGE_REPLACEMENT_RULES = 32;
export const MAX_IMAGE_REPLACEMENT_PATTERN_CHARS = 200;
export const MAX_IMAGE_REPLACEMENT_VALUE_CHARS = 200;

export const DEFAULT_IMAGE_CONFIG: ImageConfig = {
	mode: "off",
	workflowId: "",
	maxPerFloor: 1,
	minFloorsBetween: 3,
	trigger: "scene_end",
	recentPromptHistory: 3,
	replacementRules: [],
};

export const COMFYUI_SLOT_NAMES = [
	"positive",
	"negative",
	"seed",
	"width",
	"height",
] as const;

export type ComfyUiSlotName = (typeof COMFYUI_SLOT_NAMES)[number];

export const NODE_IMAGE_STATUSES = [
	"pending",
	"running",
	"done",
	"failed",
] as const;

export type NodeImageStatus = (typeof NODE_IMAGE_STATUSES)[number];

export function isNodeImageStatus(value: unknown): value is NodeImageStatus {
	return (
		typeof value === "string" &&
		(NODE_IMAGE_STATUSES as readonly string[]).includes(value)
	);
}

export const IMAGE_WORKFLOW_KINDS = [
	"comfyui",
	"novelai",
	"openai",
	"mcp",
] as const;

export type ImageWorkflowKind = (typeof IMAGE_WORKFLOW_KINDS)[number];

/** NovelAI 的负面预设；数值与官方请求里的 `ucPreset` 一致。 */
export const NOVELAI_NEGATIVE_PRESETS = [
	"heavy",
	"light",
	"human_focus",
	"furry_focus",
	"none",
] as const;

export type NovelAiNegativePreset = (typeof NOVELAI_NEGATIVE_PRESETS)[number];

export function isNovelAiNegativePreset(
	value: unknown,
): value is NovelAiNegativePreset {
	return (
		typeof value === "string" &&
		(NOVELAI_NEGATIVE_PRESETS as readonly string[]).includes(value)
	);
}

export const NOVELAI_UC_PRESET_VALUES: Readonly<
	Record<NovelAiNegativePreset, number>
> = {
	heavy: 0,
	light: 1,
	furry_focus: 2,
	human_focus: 3,
	none: 4,
};

export const DEFAULT_NOVELAI_PARAMETERS: NovelAiParameters = {
	model: "nai-diffusion-4-5-full",
	width: 832,
	height: 1216,
	steps: 28,
	scale: 5,
	sampler: "k_euler_ancestral",
	noiseSchedule: "karras",
	sm: false,
	smDyn: false,
	varietyBoost: false,
	qualityTags: "best quality, amazing quality, very aesthetic, absurdres",
	negativeTags:
		"lowres, bad anatomy, bad hands, text, error, worst quality, jpeg artifacts, watermark, signature",
	mediumTier: false,
	negativePreset: "heavy",
	fixedSeed: null,
	useCoords: false,
	straightAlpha: false,
	tagHintQt: false,
	tagHintUcPreset: false,
};

export const NOVELAI_MIN_SIZE = 64;
export const NOVELAI_MAX_SIZE = 2048;
export const NOVELAI_MAX_STEPS = 50;
export const NOVELAI_MAX_SCALE = 10;

export const IMAGE_ORGANIZER_JOB_KIND = "image_organize";

export const MAX_ORGANIZER_TITLE_CHARS = 60;
export const MAX_ORGANIZER_SCENE_CHARS = 500;
export const MAX_ORGANIZER_COMPOSITION_CHARS = 300;
export const MAX_ORGANIZER_ACTION_CHARS = 200;
export const MAX_ORGANIZER_NEGATIVE_CHARS = 500;
export const MAX_ORGANIZER_CHARACTERS = 4;

export const IMAGE_ORGANIZER_ANGLES = ["front", "back"] as const;
export type ImageOrganizerAngle = (typeof IMAGE_ORGANIZER_ANGLES)[number];

export const IMAGE_ORGANIZER_BODIES = ["face", "upper", "full"] as const;
export type ImageOrganizerBody = (typeof IMAGE_ORGANIZER_BODIES)[number];

export const IMAGE_ORGANIZER_EXPOSURES = ["clothed", "bare", "hidden"] as const;
export type ImageOrganizerExposure = (typeof IMAGE_ORGANIZER_EXPOSURES)[number];
