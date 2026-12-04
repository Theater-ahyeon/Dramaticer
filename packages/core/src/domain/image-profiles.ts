import { normalizeEntityName } from "../entity.js";
import {
	type JsonObject,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";
import { readStateValue } from "../state.js";
import {
	VISUAL_DRESS_STATES,
	VISUAL_SLOT_PARTS,
	VISUAL_SLOT_VIEWS,
	type VisualSlotGrid,
	emptyVisualSlotGrid,
} from "./image-vocabulary.js";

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
	readonly slots: VisualSlotGrid;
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

const PROFILE_FIELDS = [
	"character",
	"base",
	"defaultOutfit",
	"outfitPath",
	"negative",
	"seed",
	"backends",
	"locked",
	"slots",
] as const;

const MAX_PROFILE_SEED = Number.MAX_SAFE_INTEGER;

function requireProfileText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function requireTagList(
	value: unknown,
	label: string,
	allowEmpty: boolean,
): string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是字符串数组`);
	}
	if (!allowEmpty && value.length === 0) {
		throw new Error(`${label} 至少需要一项`);
	}
	return value.map((item, index) =>
		requireProfileText(item, `${label}[${index}]`),
	);
}

function requireOutfitPath(value: unknown, label: string): string[] | null {
	if (value === null) return null;
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${label} 必须是非空路径数组或 null`);
	}
	return value.map((item, index) =>
		requireProfileText(item, `${label}[${index}]`),
	);
}

function requireSeed(value: unknown, label: string): number | null {
	if (value === null) return null;
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 0 ||
		value > MAX_PROFILE_SEED
	) {
		throw new Error(
			`${label} 必须是 0 到 ${MAX_PROFILE_SEED} 之间的整数或 null`,
		);
	}
	return value;
}

function requireEmptyBackends(
	value: unknown,
	label: string,
): Record<string, never> {
	const object = assertPlainObject(value, label);
	rejectUnknownKeys(object, [], label);
	return {};
}

function requireSlotGrid(value: unknown, label: string): VisualSlotGrid {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, VISUAL_SLOT_PARTS, label);
	const grid = emptyVisualSlotGrid();
	const mutable: Record<string, unknown> = {};
	for (const part of VISUAL_SLOT_PARTS) {
		const rawPart = record[part];
		if (rawPart === undefined) {
			mutable[part] = grid[part];
			continue;
		}
		const partLabel = `${label}.${part}`;
		const partRecord = assertPlainObject(rawPart, partLabel);
		rejectUnknownKeys(partRecord, VISUAL_SLOT_VIEWS, partLabel);
		const partViews: Record<string, unknown> = {};
		for (const view of VISUAL_SLOT_VIEWS) {
			const rawView = partRecord[view];
			if (rawView === undefined) {
				partViews[view] = grid[part][view];
				continue;
			}
			const viewLabel = `${partLabel}.${view}`;
			const viewRecord = assertPlainObject(rawView, viewLabel);
			rejectUnknownKeys(viewRecord, VISUAL_DRESS_STATES, viewLabel);
			const states: Record<string, unknown> = {};
			for (const state of VISUAL_DRESS_STATES) {
				const rawState = viewRecord[state];
				states[state] =
					rawState === undefined
						? []
						: requireTagList(rawState, `${viewLabel}.${state}`, true);
			}
			partViews[view] = states;
		}
		mutable[part] = partViews;
	}
	return mutable as VisualSlotGrid;
}

/** 校验视觉档案的字段形状；人物是否已知由调用方判断。 */
export function assertCharacterVisualProfile(
	value: unknown,
	label = "视觉档案",
): CharacterVisualProfile {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, PROFILE_FIELDS, label);
	const character = requireProfileText(record.character, `${label}.character`);
	const base = requireTagList(record.base, `${label}.base`, false);
	const defaultOutfit = requireProfileText(
		record.defaultOutfit,
		`${label}.defaultOutfit`,
	);
	const outfitPath =
		record.outfitPath === undefined
			? null
			: requireOutfitPath(record.outfitPath, `${label}.outfitPath`);
	const negative =
		record.negative === undefined
			? []
			: requireTagList(record.negative, `${label}.negative`, true);
	const seed =
		record.seed === undefined
			? null
			: requireSeed(record.seed, `${label}.seed`);
	const backends =
		record.backends === undefined
			? {}
			: requireEmptyBackends(record.backends, `${label}.backends`);
	const locked = record.locked ?? false;
	if (typeof locked !== "boolean") {
		throw new Error(`${label}.locked 必须是布尔值`);
	}
	const slots =
		record.slots === undefined
			? emptyVisualSlotGrid()
			: requireSlotGrid(record.slots, `${label}.slots`);
	return {
		character,
		base,
		defaultOutfit,
		outfitPath,
		negative,
		seed,
		backends,
		locked,
		slots,
	};
}

/** 同一批档案里的人物不能重复；比较时忽略大小写与标点。 */
export function assertUniqueVisualProfiles(
	profiles: readonly CharacterVisualProfile[],
	label = "视觉档案",
): void {
	const seen = new Map<string, number>();
	profiles.forEach((profile, index) => {
		const key = normalizeEntityName(profile.character);
		const first = seen.get(key);
		if (first !== undefined) {
			throw new Error(
				`${label}[${index}].character 与第 ${first} 条重复：${profile.character}`,
			);
		}
		seen.set(key, index);
	});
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

/** 写入服装时客户端给出的形状；id 与时间戳缺省时由存储层补。 */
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

const OUTFIT_FIELDS = [
	"id",
	"storyId",
	"character",
	"name",
	"upperVisible",
	"upperHidden",
	"fullVisible",
	"fullHidden",
	"isDefault",
	"locked",
	"createdAt",
	"updatedAt",
] as const;

function optionalTags(value: unknown, label: string): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`${label} 必须是字符串数组`);
	return value.map((item, index) =>
		requireProfileText(item, `${label}[${index}]`),
	);
}

function optionalFlag(value: unknown, label: string): boolean {
	if (value === undefined) return false;
	if (typeof value !== "boolean") throw new Error(`${label} 必须是布尔值`);
	return value;
}

function optionalTimestamp(value: unknown, label: string): string | null {
	if (value === undefined) return null;
	return requireProfileText(value, label);
}

/**
 * 把客户端或数据库里的服装记录整理成完整形状；缺省的元数据用调用方
 * 给出的值补。未知字段直接拒绝，避免拼错的字段被静默忽略。
 */
export function normalizeCharacterOutfit(
	value: unknown,
	metadata: CharacterOutfitMetadata,
	label = "服装",
): CharacterOutfit {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, OUTFIT_FIELDS, label);
	const id =
		record.id === undefined
			? metadata.id
			: requireProfileText(record.id, `${label}.id`);
	const storyId =
		record.storyId === undefined
			? metadata.storyId
			: requireProfileText(record.storyId, `${label}.storyId`);
	const createdAt =
		optionalTimestamp(record.createdAt, `${label}.createdAt`) ??
		metadata.createdAt;
	const updatedAt =
		optionalTimestamp(record.updatedAt, `${label}.updatedAt`) ??
		metadata.updatedAt;
	return {
		id,
		storyId,
		character: requireProfileText(record.character, `${label}.character`),
		name: requireProfileText(record.name, `${label}.name`),
		upperVisible: optionalTags(record.upperVisible, `${label}.upperVisible`),
		upperHidden: optionalTags(record.upperHidden, `${label}.upperHidden`),
		fullVisible: optionalTags(record.fullVisible, `${label}.fullVisible`),
		fullHidden: optionalTags(record.fullHidden, `${label}.fullHidden`),
		isDefault: optionalFlag(record.isDefault, `${label}.isDefault`),
		locked: optionalFlag(record.locked, `${label}.locked`),
		createdAt,
		updatedAt,
	};
}

/** 同一人物最多一套默认服装；名称在人物内不能重复。 */
export function assertUniqueCharacterOutfits(
	outfits: readonly CharacterOutfit[],
	label = "服装",
): void {
	const names = new Map<string, number>();
	const defaults = new Set<string>();
	outfits.forEach((outfit, index) => {
		const key = `${outfit.character}\u0000${outfit.name}`;
		const first = names.get(key);
		if (first !== undefined) {
			throw new Error(
				`${label}[${index}] 与第 ${first} 套重复：${outfit.character} 的 ${outfit.name}`,
			);
		}
		names.set(key, index);
		if (!outfit.isDefault) return;
		if (defaults.has(outfit.character)) {
			throw new Error(
				`${label}[${index}] 是重复的默认服装：${outfit.character}`,
			);
		}
		defaults.add(outfit.character);
	});
}

export interface SelectCharacterOutfitOptions {
	/** 选中的服装 id 或名称。 */
	readonly selected?: string | null;
	/** 读台账当前服装用的档案；只在没有显式选择时使用。 */
	readonly profile?: CharacterVisualProfile;
	readonly state?: JsonObject;
}

/**
 * 按显式选择、台账当前服装、默认服装的顺序取一套；都没有时返回 null。
 */
export function selectCharacterOutfit(
	outfits: readonly CharacterOutfit[],
	character: string,
	options: SelectCharacterOutfitOptions = {},
): CharacterOutfit | null {
	const own = outfits.filter((outfit) => outfit.character === character);
	if (own.length === 0) return null;
	const selected = options.selected?.trim() ?? "";
	if (selected.length > 0) {
		return (
			own.find((outfit) => outfit.id === selected) ??
			own.find((outfit) => outfit.name === selected) ??
			null
		);
	}
	const profile = options.profile;
	if (profile?.outfitPath != null && options.state !== undefined) {
		const value = readStateValue(options.state, profile.outfitPath);
		if (typeof value === "string" && value.trim().length > 0) {
			const name = value.trim();
			return own.find((outfit) => outfit.name === name) ?? null;
		}
	}
	return own.find((outfit) => outfit.isDefault) ?? own[0] ?? null;
}
