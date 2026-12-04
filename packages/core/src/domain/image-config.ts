import {
	type JsonObject,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";
import { readStateValue } from "../state.js";
import type { CharacterVisualProfile } from "./image-profiles.js";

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

const SHOT_LABELS: Readonly<Record<ImageShot, string>> = {
	"close-up": "特写",
	medium: "中景",
	wide: "远景",
	scenery: "风景",
};

const REQUEST_KEYS = ["characters", "scene", "shot", "mood"] as const;

function requirePromptText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

/**
 * 校验 `illustrate` 的参数形状。工具注册、回合处理与数据库读回共用这一处，
 * 未知键、超长场景、过多人物与非法镜头都直接拒绝。
 */
export function validateImagePromptRequest(
	value: unknown,
	label = "生图请求",
): ImagePromptRequest {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${label} 必须是 JSON 对象`);
	}
	const record = value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!(REQUEST_KEYS as readonly string[]).includes(key)) {
			throw new Error(`${label} 不接受字段 ${key}`);
		}
	}
	const scene = requirePromptText(record.scene, `${label}.scene`);
	if (scene.length > MAX_IMAGE_SCENE_CHARS) {
		throw new Error(
			`${label}.scene 最多 ${MAX_IMAGE_SCENE_CHARS} 个字符，实际为 ${scene.length} 个`,
		);
	}
	const characters: string[] = [];
	const seen = new Set<string>();
	if (record.characters !== undefined) {
		if (!Array.isArray(record.characters)) {
			throw new Error(`${label}.characters 必须是字符串数组`);
		}
		if (record.characters.length > MAX_IMAGE_PROMPT_CHARACTERS) {
			throw new Error(
				`${label}.characters 最多 ${MAX_IMAGE_PROMPT_CHARACTERS} 个`,
			);
		}
		for (const [index, item] of record.characters.entries()) {
			const name = requirePromptText(item, `${label}.characters[${index}]`);
			if (seen.has(name)) continue;
			seen.add(name);
			characters.push(name);
		}
	}
	let shot: ImageShot | undefined;
	if (record.shot !== undefined) {
		if (!isImageShot(record.shot)) {
			throw new Error(`${label}.shot 必须是 ${IMAGE_SHOTS.join("、")} 之一`);
		}
		shot = record.shot;
	}
	const mood =
		record.mood === undefined
			? undefined
			: requirePromptText(record.mood, `${label}.mood`);
	return {
		...(characters.length === 0 ? {} : { characters }),
		scene,
		...(shot === undefined ? {} : { shot }),
		...(mood === undefined ? {} : { mood }),
	};
}

function normalizeRequest(request: ImagePromptRequest): {
	readonly characters: readonly string[];
	readonly scene: string;
	readonly shot: ImageShot | null;
	readonly mood: string | null;
} {
	const scene = requirePromptText(request.scene, "生图请求的 scene");
	const characters: string[] = [];
	const seen = new Set<string>();
	if (request.characters !== undefined) {
		if (!Array.isArray(request.characters)) {
			throw new Error("生图请求的 characters 必须是字符串数组");
		}
		if (request.characters.length > MAX_IMAGE_PROMPT_CHARACTERS) {
			throw new Error(
				`生图请求的 characters 最多 ${MAX_IMAGE_PROMPT_CHARACTERS} 个`,
			);
		}
		for (const [index, item] of request.characters.entries()) {
			const name = requirePromptText(item, `生图请求的 characters[${index}]`);
			if (seen.has(name)) continue;
			seen.add(name);
			characters.push(name);
		}
	}
	let shot: ImageShot | null = null;
	if (request.shot !== undefined) {
		if (!isImageShot(request.shot)) {
			throw new Error(`生图请求的 shot 必须是 ${IMAGE_SHOTS.join("、")} 之一`);
		}
		shot = request.shot;
	}
	const mood =
		request.mood === undefined
			? null
			: requirePromptText(request.mood, "生图请求的 mood");
	return { characters, scene, shot, mood };
}

function findProfile(
	profiles: readonly CharacterVisualProfile[],
	character: string,
): CharacterVisualProfile | null {
	return profiles.find((profile) => profile.character === character) ?? null;
}

/** 当前服装优先取台账里的值，读不到时用档案的默认服装。 */
function resolveOutfit(
	profile: CharacterVisualProfile,
	state: JsonObject,
): string {
	if (profile.outfitPath !== null) {
		const value = readStateValue(state, profile.outfitPath);
		if (typeof value === "string" && value.trim().length > 0) {
			return value.trim();
		}
	}
	return profile.defaultOutfit;
}

function compileTags(
	input: CompileImagePromptInput,
	request: ReturnType<typeof normalizeRequest>,
): CompiledImagePrompt {
	const tags: string[] = [];
	const seen = new Set<string>();
	const addTag = (value: string): void => {
		const tag = value.trim();
		if (tag.length === 0 || seen.has(tag)) return;
		seen.add(tag);
		tags.push(tag);
	};
	const negativeTags: string[] = [];
	const seenNegative = new Set<string>();
	const addNegative = (value: string): void => {
		const tag = value.trim();
		if (tag.length === 0 || seenNegative.has(tag)) return;
		seenNegative.add(tag);
		negativeTags.push(tag);
	};
	const missingProfiles: string[] = [];
	for (const character of request.characters) {
		const profile = findProfile(input.profiles, character);
		if (profile === null) {
			missingProfiles.push(character);
			addTag(character);
			continue;
		}
		for (const tag of profile.base) addTag(tag);
		addTag(resolveOutfit(profile, input.state));
		for (const tag of profile.negative) addNegative(tag);
	}
	addTag(request.scene);
	if (request.shot !== null) addTag(request.shot);
	if (request.mood !== null) addTag(request.mood);
	for (const tag of DEFAULT_IMAGE_NEGATIVE_TAGS) addNegative(tag);
	return {
		prompt: tags.join(", "),
		negativePrompt: negativeTags.join(", "),
		missingProfiles,
	};
}

function compileNatural(
	input: CompileImagePromptInput,
	request: ReturnType<typeof normalizeRequest>,
): CompiledImagePrompt {
	const missingProfiles: string[] = [];
	const descriptions: string[] = [];
	for (const character of request.characters) {
		const profile = findProfile(input.profiles, character);
		if (profile === null) {
			missingProfiles.push(character);
			descriptions.push(character);
			continue;
		}
		const traits = [...profile.base, resolveOutfit(profile, input.state)];
		descriptions.push(`${character}（${traits.join("，")}）`);
	}
	const sentences: string[] = [request.scene];
	if (descriptions.length > 0) {
		sentences.push(`人物：${descriptions.join("；")}`);
	}
	if (request.shot !== null) {
		sentences.push(`镜头：${SHOT_LABELS[request.shot]}`);
	}
	if (request.mood !== null) sentences.push(`气氛：${request.mood}`);
	const negativeTags: string[] = [];
	const seenNegative = new Set<string>();
	const addNegative = (value: string): void => {
		const tag = value.trim();
		if (tag.length === 0 || seenNegative.has(tag)) return;
		seenNegative.add(tag);
		negativeTags.push(tag);
	};
	for (const character of request.characters) {
		const profile = findProfile(input.profiles, character);
		if (profile === null) continue;
		for (const tag of profile.negative) addNegative(tag);
	}
	for (const tag of DEFAULT_IMAGE_NEGATIVE_TAGS) addNegative(tag);
	return {
		prompt: `${sentences.join("。")}。`,
		negativePrompt: negativeTags.join(", "),
		missingProfiles,
	};
}

/**
 * 把视觉档案与台账状态编译成生图提示词。纯函数：不读数据库、不调用模型，
 * 同一输入逐字节相同。没有档案的人物仍然进入提示词，只是被列进
 * `missingProfiles`。
 */
export function compileImagePrompt(
	input: CompileImagePromptInput,
): CompiledImagePrompt {
	if (!isImagePromptStyle(input.style)) {
		throw new Error("生图提示词风格必须是 tags 或 natural");
	}
	const request = normalizeRequest(input.request);
	return input.style === "tags"
		? compileTags(input, request)
		: compileNatural(input, request);
}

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

const IMAGE_CONFIG_KEYS = [
	"mode",
	"workflowId",
	"maxPerFloor",
	"minFloorsBetween",
	"trigger",
	"recentPromptHistory",
	"replacementRules",
] as const;

function assertReplacementRule(
	value: unknown,
	label: string,
): ImageReplacementRule {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${label} 必须是 JSON 对象`);
	}
	const record = value as Record<string, unknown>;
	rejectUnknownKeys(
		record,
		["pattern", "replacement", "isRegex", "enabled"],
		label,
	);
	const pattern = record.pattern;
	if (
		typeof pattern !== "string" ||
		pattern.length === 0 ||
		pattern.length > MAX_IMAGE_REPLACEMENT_PATTERN_CHARS
	) {
		throw new Error(
			`${label}.pattern 必须是 1 到 ${MAX_IMAGE_REPLACEMENT_PATTERN_CHARS} 个字符的字符串`,
		);
	}
	const replacement = record.replacement;
	if (
		typeof replacement !== "string" ||
		replacement.length > MAX_IMAGE_REPLACEMENT_VALUE_CHARS
	) {
		throw new Error(
			`${label}.replacement 必须是不超过 ${MAX_IMAGE_REPLACEMENT_VALUE_CHARS} 个字符的字符串`,
		);
	}
	const isRegex = record.isRegex ?? false;
	if (typeof isRegex !== "boolean") {
		throw new Error(`${label}.isRegex 必须是布尔值`);
	}
	const enabled = record.enabled ?? true;
	if (typeof enabled !== "boolean") {
		throw new Error(`${label}.enabled 必须是布尔值`);
	}
	if (isRegex) {
		try {
			new RegExp(pattern, "g");
		} catch (error) {
			throw new Error(
				`${label}.pattern 不是合法正则：${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	return { pattern, replacement, isRegex, enabled };
}

/** 校验故事设置里的出图配置；范围与工具注册、频率检查共用。 */
export function assertImageConfig(
	value: unknown,
	label = "故事设置的 imageConfig",
): ImageConfig {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, IMAGE_CONFIG_KEYS, label);
	if (!isImageMode(record.mode)) {
		throw new Error(`${label}.mode 必须是 off、manual 或 auto`);
	}
	if (typeof record.workflowId !== "string") {
		throw new Error(`${label}.workflowId 必须是字符串`);
	}
	const maxPerFloor = record.maxPerFloor;
	if (
		typeof maxPerFloor !== "number" ||
		!Number.isInteger(maxPerFloor) ||
		maxPerFloor < MIN_IMAGES_PER_FLOOR ||
		maxPerFloor > MAX_IMAGES_PER_FLOOR
	) {
		throw new Error(
			`${label}.maxPerFloor 必须是 ${MIN_IMAGES_PER_FLOOR} 到 ${MAX_IMAGES_PER_FLOOR} 之间的整数`,
		);
	}
	const minFloorsBetween = record.minFloorsBetween;
	if (
		typeof minFloorsBetween !== "number" ||
		!Number.isInteger(minFloorsBetween) ||
		minFloorsBetween < MIN_IMAGE_FLOOR_GAP ||
		minFloorsBetween > MAX_IMAGE_FLOOR_GAP
	) {
		throw new Error(
			`${label}.minFloorsBetween 必须是 ${MIN_IMAGE_FLOOR_GAP} 到 ${MAX_IMAGE_FLOOR_GAP} 之间的整数`,
		);
	}
	const trigger = record.trigger ?? DEFAULT_IMAGE_CONFIG.trigger;
	if (!isImageTrigger(trigger)) {
		throw new Error(`${label}.trigger 只能是 ${IMAGE_TRIGGERS.join("、")}`);
	}
	const recentPromptHistory =
		record.recentPromptHistory ?? DEFAULT_IMAGE_CONFIG.recentPromptHistory;
	if (
		typeof recentPromptHistory !== "number" ||
		!Number.isInteger(recentPromptHistory) ||
		recentPromptHistory < MIN_RECENT_IMAGE_PROMPTS ||
		recentPromptHistory > MAX_RECENT_IMAGE_PROMPTS
	) {
		throw new Error(
			`${label}.recentPromptHistory 必须是 ${MIN_RECENT_IMAGE_PROMPTS} 到 ${MAX_RECENT_IMAGE_PROMPTS} 之间的整数`,
		);
	}
	const rawRules = record.replacementRules ?? [];
	if (!Array.isArray(rawRules)) {
		throw new Error(`${label}.replacementRules 必须是数组`);
	}
	if (rawRules.length > MAX_IMAGE_REPLACEMENT_RULES) {
		throw new Error(
			`${label}.replacementRules 最多 ${MAX_IMAGE_REPLACEMENT_RULES} 条`,
		);
	}
	const replacementRules = rawRules.map((rule, index) =>
		assertReplacementRule(rule, `${label}.replacementRules[${index}]`),
	);
	return {
		mode: record.mode,
		workflowId: record.workflowId.trim(),
		maxPerFloor,
		minFloorsBetween,
		trigger,
		recentPromptHistory,
		replacementRules,
	};
}
