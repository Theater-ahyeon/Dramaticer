import { normalizeEntityName } from "../entity.js";
import { assertPlainObject, rejectUnknownKeys } from "../json.js";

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

const NAI_KEYS = Object.keys(
	DEFAULT_NOVELAI_PARAMETERS,
) as (keyof NovelAiParameters)[];

export const NOVELAI_MIN_SIZE = 64;
export const NOVELAI_MAX_SIZE = 2048;
export const NOVELAI_MAX_STEPS = 50;
export const NOVELAI_MAX_SCALE = 10;

function intIn(
	value: unknown,
	label: string,
	min: number,
	max: number,
	step = 1,
): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < min ||
		value > max ||
		value % step !== 0
	) {
		throw new Error(
			`${label} 必须是 ${min} 到 ${max} 之间的整数${step > 1 ? `，且是 ${step} 的倍数` : ""}`,
		);
	}
	return value;
}

function naiText(value: unknown, label: string, allowEmpty: boolean): string {
	if (typeof value !== "string" || (!allowEmpty && value.trim().length === 0)) {
		throw new Error(`${label} 必须是${allowEmpty ? "" : "非空"}字符串`);
	}
	return value.trim();
}

function naiBool(value: unknown, label: string): boolean {
	if (typeof value !== "boolean") throw new Error(`${label} 必须是布尔值`);
	return value;
}

function nullableSeed(value: unknown, label: string): number | null {
	if (value === null) return null;
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 0 ||
		value > Number.MAX_SAFE_INTEGER
	) {
		throw new Error(
			`${label} 必须是 0 到 ${Number.MAX_SAFE_INTEGER} 之间的整数或 null`,
		);
	}
	return value;
}

function negativePreset(value: unknown, label: string): NovelAiNegativePreset {
	if (!isNovelAiNegativePreset(value)) {
		throw new Error(`${label} 只能是 ${NOVELAI_NEGATIVE_PRESETS.join("、")}`);
	}
	return value;
}

/** 校验并补全 NovelAI 参数；缺省字段取默认值。 */
export function assertNovelAiParameters(
	value: unknown,
	label = "NovelAI 参数",
): NovelAiParameters {
	const record = assertPlainObject(value ?? {}, label);
	rejectUnknownKeys(record, NAI_KEYS, label);
	const merged = { ...DEFAULT_NOVELAI_PARAMETERS, ...record } as Record<
		string,
		unknown
	>;
	const scale = merged.scale;
	if (
		typeof scale !== "number" ||
		!Number.isFinite(scale) ||
		scale < 0 ||
		scale > NOVELAI_MAX_SCALE
	) {
		throw new Error(`${label}.scale 必须是 0 到 ${NOVELAI_MAX_SCALE} 之间的数`);
	}
	return {
		model: naiText(merged.model, `${label}.model`, false),
		width: intIn(
			merged.width,
			`${label}.width`,
			NOVELAI_MIN_SIZE,
			NOVELAI_MAX_SIZE,
			64,
		),
		height: intIn(
			merged.height,
			`${label}.height`,
			NOVELAI_MIN_SIZE,
			NOVELAI_MAX_SIZE,
			64,
		),
		steps: intIn(merged.steps, `${label}.steps`, 1, NOVELAI_MAX_STEPS),
		scale,
		sampler: naiText(merged.sampler, `${label}.sampler`, false),
		noiseSchedule: naiText(
			merged.noiseSchedule,
			`${label}.noiseSchedule`,
			false,
		),
		sm: naiBool(merged.sm, `${label}.sm`),
		smDyn: naiBool(merged.smDyn, `${label}.smDyn`),
		varietyBoost: naiBool(merged.varietyBoost, `${label}.varietyBoost`),
		qualityTags: naiText(merged.qualityTags, `${label}.qualityTags`, true),
		negativeTags: naiText(merged.negativeTags, `${label}.negativeTags`, true),
		mediumTier: naiBool(merged.mediumTier, `${label}.mediumTier`),
		negativePreset: negativePreset(
			merged.negativePreset,
			`${label}.negativePreset`,
		),
		fixedSeed: nullableSeed(merged.fixedSeed, `${label}.fixedSeed`),
		useCoords: naiBool(merged.useCoords, `${label}.useCoords`),
		straightAlpha: naiBool(merged.straightAlpha, `${label}.straightAlpha`),
		tagHintQt: naiBool(merged.tagHintQt, `${label}.tagHintQt`),
		tagHintUcPreset: naiBool(
			merged.tagHintUcPreset,
			`${label}.tagHintUcPreset`,
		),
	};
}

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

function requireOrganizerText(
	value: unknown,
	label: string,
	maxChars: number,
): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	const text = value.trim();
	if (text.length > maxChars) {
		throw new Error(
			`${label} 最多 ${maxChars} 个字符，实际为 ${text.length} 个`,
		);
	}
	return text;
}

function optionalOrganizerText(
	value: unknown,
	label: string,
	maxChars: number,
): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串或 null`);
	}
	const text = value.trim();
	if (text.length === 0) return null;
	if (text.length > maxChars) {
		throw new Error(
			`${label} 最多 ${maxChars} 个字符，实际为 ${text.length} 个`,
		);
	}
	return text;
}

function requireEnum<T extends string>(
	value: unknown,
	allowed: readonly T[],
	label: string,
): T {
	if (
		typeof value !== "string" ||
		!(allowed as readonly string[]).includes(value)
	) {
		throw new Error(`${label} 只能是 ${allowed.join("、")}`);
	}
	return value as T;
}

function assertCenter(
	value: unknown,
	label: string,
): ImageOrganizerCenter | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "object" || Array.isArray(value)) {
		throw new Error(`${label} 必须是 {x, y} 对象或 null`);
	}
	const record = value as Record<string, unknown>;
	rejectUnknownKeys(record, ["x", "y"], label);
	const x = record.x;
	const y = record.y;
	if (
		typeof x !== "number" ||
		!Number.isFinite(x) ||
		x < 0 ||
		x > 1 ||
		typeof y !== "number" ||
		!Number.isFinite(y) ||
		y < 0 ||
		y > 1
	) {
		throw new Error(`${label}.x 与 y 必须是 0 到 1 之间的数字`);
	}
	return { x, y };
}

function assertOrganizerCharacter(
	value: unknown,
	label: string,
): ImageOrganizerCharacter {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(
		record,
		[
			"name",
			"angle",
			"body",
			"exposure",
			"outfitName",
			"action",
			"negative",
			"center",
		],
		label,
	);
	return {
		name: requireOrganizerText(record.name, `${label}.name`, 80),
		angle: requireEnum(record.angle, IMAGE_ORGANIZER_ANGLES, `${label}.angle`),
		body: requireEnum(record.body, IMAGE_ORGANIZER_BODIES, `${label}.body`),
		exposure: requireEnum(
			record.exposure,
			IMAGE_ORGANIZER_EXPOSURES,
			`${label}.exposure`,
		),
		outfitName: optionalOrganizerText(
			record.outfitName,
			`${label}.outfitName`,
			120,
		),
		action: optionalOrganizerText(
			record.action,
			`${label}.action`,
			MAX_ORGANIZER_ACTION_CHARS,
		),
		negative: optionalOrganizerText(
			record.negative,
			`${label}.negative`,
			MAX_ORGANIZER_NEGATIVE_CHARS,
		),
		center: assertCenter(record.center, `${label}.center`),
	};
}

export function assertOrganizerImage(
	value: unknown,
	label: string,
	paragraphCount: number,
): ImageOrganizerImage {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(
		record,
		[
			"insertAfterParagraph",
			"title",
			"scene",
			"composition",
			"characters",
			"negativePrompt",
		],
		label,
	);
	const insertAfterParagraph = record.insertAfterParagraph;
	if (
		typeof insertAfterParagraph !== "number" ||
		!Number.isInteger(insertAfterParagraph) ||
		insertAfterParagraph < 0 ||
		insertAfterParagraph > paragraphCount
	) {
		throw new Error(
			`${label}.insertAfterParagraph 必须是 0 到 ${paragraphCount} 之间的整数`,
		);
	}
	const composition = record.composition;
	if (typeof composition !== "string") {
		throw new Error(`${label}.composition 必须是字符串`);
	}
	if (composition.trim().length > MAX_ORGANIZER_COMPOSITION_CHARS) {
		throw new Error(
			`${label}.composition 最多 ${MAX_ORGANIZER_COMPOSITION_CHARS} 个字符`,
		);
	}
	if (!Array.isArray(record.characters)) {
		throw new Error(`${label}.characters 必须是数组`);
	}
	if (record.characters.length > MAX_ORGANIZER_CHARACTERS) {
		throw new Error(`${label}.characters 最多 ${MAX_ORGANIZER_CHARACTERS} 个`);
	}
	const characters = record.characters.map((item, index) =>
		assertOrganizerCharacter(item, `${label}.characters[${index}]`),
	);
	const names = new Set<string>();
	for (const [index, character] of characters.entries()) {
		const key = normalizeEntityName(character.name);
		if (names.has(key)) {
			throw new Error(
				`${label}.characters[${index}].name 重复：${character.name}`,
			);
		}
		names.add(key);
	}
	return {
		insertAfterParagraph,
		title: requireOrganizerText(
			record.title,
			`${label}.title`,
			MAX_ORGANIZER_TITLE_CHARS,
		),
		scene: requireOrganizerText(
			record.scene,
			`${label}.scene`,
			MAX_ORGANIZER_SCENE_CHARS,
		),
		composition: composition.trim(),
		characters,
		negativePrompt: optionalOrganizerText(
			record.negativePrompt,
			`${label}.negativePrompt`,
			MAX_ORGANIZER_NEGATIVE_CHARS,
		),
	};
}

function assertExpandedCharacter(
	value: unknown,
	label: string,
): ExpandedOrganizerCharacter {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(
		record,
		["name", "prompt", "negative", "center", "outfitId"],
		label,
	);
	const prompt = record.prompt;
	const negative = record.negative;
	if (typeof prompt !== "string") {
		throw new Error(`${label}.prompt 必须是字符串`);
	}
	if (typeof negative !== "string") {
		throw new Error(`${label}.negative 必须是字符串`);
	}
	const outfitId = record.outfitId;
	if (outfitId !== null && typeof outfitId !== "string") {
		throw new Error(`${label}.outfitId 必须是字符串或 null`);
	}
	return {
		name: requireOrganizerText(record.name, `${label}.name`, 80),
		prompt,
		negative,
		center: assertCenter(record.center, `${label}.center`),
		outfitId,
	};
}

function assertExpandedImage(
	value: unknown,
	label: string,
): ExpandedOrganizerImage {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(
		record,
		["insertAfterParagraph", "title", "prompt", "negativePrompt", "characters"],
		label,
	);
	const insertAfterParagraph = record.insertAfterParagraph;
	if (
		typeof insertAfterParagraph !== "number" ||
		!Number.isInteger(insertAfterParagraph) ||
		insertAfterParagraph < 0
	) {
		throw new Error(`${label}.insertAfterParagraph 必须是非负整数`);
	}
	const prompt = record.prompt;
	const negativePrompt = record.negativePrompt;
	if (typeof prompt !== "string") {
		throw new Error(`${label}.prompt 必须是字符串`);
	}
	if (typeof negativePrompt !== "string") {
		throw new Error(`${label}.negativePrompt 必须是字符串`);
	}
	if (!Array.isArray(record.characters)) {
		throw new Error(`${label}.characters 必须是数组`);
	}
	return {
		insertAfterParagraph,
		title: requireOrganizerText(
			record.title,
			`${label}.title`,
			MAX_ORGANIZER_TITLE_CHARS,
		),
		prompt,
		negativePrompt,
		characters: record.characters.map((item, index) =>
			assertExpandedCharacter(item, `${label}.characters[${index}]`),
		),
	};
}

/** 校验存进数据库或从数据库读出的整理结果；未知字段直接拒绝。 */
export function assertImageOrganizerResult(
	value: unknown,
	label = "画面整理结果",
): ImageOrganizerResult {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, ["images", "expanded"], label);
	if (!Array.isArray(record.images) || record.images.length === 0) {
		throw new Error(`${label}.images 至少需要一项`);
	}
	if (!Array.isArray(record.expanded)) {
		throw new Error(`${label}.expanded 必须是数组`);
	}
	if (record.images.length !== record.expanded.length) {
		throw new Error(`${label}.images 与 expanded 的条数必须相同`);
	}
	const images = record.images.map((item, index) =>
		assertOrganizerImage(item, `${label}.images[${index}]`, 100_000),
	);
	const expanded = record.expanded.map((item, index) =>
		assertExpandedImage(item, `${label}.expanded[${index}]`),
	);
	return { images, expanded };
}
