import { assertPlainObject, rejectUnknownKeys } from "@dramaticer/core";
import {
	DEFAULT_IMAGE_CONFIG,
	IMAGE_SHOTS,
	IMAGE_TRIGGERS,
	type ImageConfig,
	type ImagePromptRequest,
	type ImageReplacementRule,
	type ImageShot,
	MAX_IMAGES_PER_FLOOR,
	MAX_IMAGE_FLOOR_GAP,
	MAX_IMAGE_PROMPT_CHARACTERS,
	MAX_IMAGE_REPLACEMENT_PATTERN_CHARS,
	MAX_IMAGE_REPLACEMENT_RULES,
	MAX_IMAGE_REPLACEMENT_VALUE_CHARS,
	MAX_IMAGE_SCENE_CHARS,
	MAX_RECENT_IMAGE_PROMPTS,
	MIN_IMAGES_PER_FLOOR,
	MIN_IMAGE_FLOOR_GAP,
	MIN_RECENT_IMAGE_PROMPTS,
	isImageMode,
	isImageShot,
	isImageTrigger,
} from "@dramaticer/protocol";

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

/** 删除仍被图片记录引用的 workflow。 */
export class ImageWorkflowInUseError extends Error {
	readonly workflowId: string;
	readonly imageCount: number;

	constructor(workflowId: string, imageCount: number) {
		super(
			`图片 workflow ${workflowId} 仍被 ${imageCount} 条图片记录引用，不能删除`,
		);
		this.name = "ImageWorkflowInUseError";
		this.workflowId = workflowId;
		this.imageCount = imageCount;
	}
}
