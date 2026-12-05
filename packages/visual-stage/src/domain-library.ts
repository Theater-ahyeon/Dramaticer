import {
	type JsonObject,
	assertPlainObject,
	readStateValue,
	rejectUnknownKeys,
} from "@dramaticer/core";
import {
	type CharacterOutfit,
	type CharacterVisualProfile,
	TAG_LIBRARY_CATEGORIES,
	type TagLibraryCategory,
	type TagLibraryEntry,
	type TagLibraryEntryMetadata,
	type TagLibraryGroup,
	type VisualLockedField,
	isTagLibraryCategory,
	isTagLibraryScope,
} from "@dramaticer/protocol";
import { resolveEffectiveLockedFields } from "./domain-profiles.js";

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

function requireLibraryText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function optionalTags(value: unknown, label: string): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`${label} 必须是字符串数组`);
	return value.map((item, index) =>
		requireLibraryText(item, `${label}[${index}]`),
	);
}

function optionalFlag(value: unknown, label: string): boolean {
	if (value === undefined) return false;
	if (typeof value !== "boolean") throw new Error(`${label} 必须是布尔值`);
	return value;
}

function optionalTimestamp(value: unknown, label: string): string | null {
	if (value === undefined) return null;
	return requireLibraryText(value, label);
}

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
			: requireLibraryText(record.id, `${label}.id`);
	const storyId =
		record.storyId === undefined
			? metadata.storyId
			: requireLibraryText(record.storyId, `${label}.storyId`);
	const createdAt =
		optionalTimestamp(record.createdAt, `${label}.createdAt`) ??
		metadata.createdAt;
	const updatedAt =
		optionalTimestamp(record.updatedAt, `${label}.updatedAt`) ??
		metadata.updatedAt;
	return {
		id,
		storyId,
		character: requireLibraryText(record.character, `${label}.character`),
		name: requireLibraryText(record.name, `${label}.name`),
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
	readonly selected?: string | null;
	readonly profile?: CharacterVisualProfile;
	readonly state?: JsonObject;
}

/**
 * 按显式选择、台账当前服装、默认服装的顺序取一套；
 * 若角色锁定了 `"outfit"`（或整卡锁定），则忽略非默认动态换装，返回默认或锁定服装。
 */
export function selectCharacterOutfit(
	outfits: readonly CharacterOutfit[],
	character: string,
	options: SelectCharacterOutfitOptions = {},
): CharacterOutfit | null {
	const own = outfits.filter((outfit) => outfit.character === character);
	if (own.length === 0) return null;
	const profile = options.profile;
	const locks =
		profile === undefined
			? new Set<VisualLockedField>()
			: new Set(resolveEffectiveLockedFields(profile));
	const outfitLocked = locks.has("outfit");
	const defaultOutfit = own.find((outfit) => outfit.isDefault) ?? null;
	const lockedOutfit = own.find((outfit) => outfit.locked) ?? null;
	if (outfitLocked) {
		return lockedOutfit ?? defaultOutfit;
	}
	const selected = options.selected?.trim() ?? "";
	if (selected.length > 0) {
		return (
			own.find((outfit) => outfit.id === selected) ??
			own.find((outfit) => outfit.name === selected) ??
			null
		);
	}
	if (profile?.outfitPath != null && options.state !== undefined) {
		const value = readStateValue(options.state, profile.outfitPath);
		if (typeof value === "string" && value.trim().length > 0) {
			const name = value.trim();
			return own.find((outfit) => outfit.name === name) ?? null;
		}
	}
	return defaultOutfit ?? own[0] ?? null;
}

const TAG_ENTRY_FIELDS = [
	"id",
	"storyId",
	"scope",
	"category",
	"name",
	"content",
	"keywords",
	"constant",
	"enabled",
	"priority",
	"createdAt",
	"updatedAt",
] as const;

function requireKeywordList(value: unknown, label: string): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`${label} 必须是字符串数组`);
	return value.map((item, index) =>
		requireLibraryText(item, `${label}[${index}]`),
	);
}

function requireFlag(
	value: unknown,
	fallback: boolean,
	label: string,
): boolean {
	if (value === undefined) return fallback;
	if (typeof value !== "boolean") throw new Error(`${label} 必须是布尔值`);
	return value;
}

export function normalizeTagLibraryEntry(
	value: unknown,
	metadata: TagLibraryEntryMetadata,
	label = "标签库条目",
): TagLibraryEntry {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, TAG_ENTRY_FIELDS, label);
	if (!isTagLibraryCategory(record.category)) {
		throw new Error(
			`${label}.category 只能是 ${TAG_LIBRARY_CATEGORIES.join("、")}`,
		);
	}
	const storyIdRaw =
		record.storyId === undefined ? metadata.storyId : record.storyId;
	let storyId: string | null;
	if (storyIdRaw === null) {
		storyId = null;
	} else {
		storyId = requireLibraryText(storyIdRaw, `${label}.storyId`);
	}
	const scope = record.scope ?? (storyId === null ? "global" : "story");
	if (!isTagLibraryScope(scope)) {
		throw new Error(`${label}.scope 只能是 story 或 global`);
	}
	if (scope === "global" && storyId !== null) {
		throw new Error(`${label} 的全局条目不能同时属于某个故事`);
	}
	if (scope === "story" && storyId === null) {
		throw new Error(`${label} 的故事条目必须给出 storyId`);
	}
	const priority = record.priority ?? 0;
	if (
		typeof priority !== "number" ||
		!Number.isInteger(priority) ||
		Math.abs(priority) > 1_000_000
	) {
		throw new Error(`${label}.priority 必须是绝对值不超过 1000000 的整数`);
	}
	return {
		id: requireLibraryText(record.id ?? metadata.id, `${label}.id`),
		storyId,
		scope,
		category: record.category,
		name: requireLibraryText(record.name, `${label}.name`),
		content: requireLibraryText(record.content, `${label}.content`),
		keywords: requireKeywordList(record.keywords, `${label}.keywords`),
		constant: requireFlag(record.constant, false, `${label}.constant`),
		enabled: requireFlag(record.enabled, true, `${label}.enabled`),
		priority,
		createdAt:
			typeof record.createdAt === "string" && record.createdAt.trim().length > 0
				? record.createdAt.trim()
				: metadata.createdAt,
		updatedAt:
			typeof record.updatedAt === "string" && record.updatedAt.trim().length > 0
				? record.updatedAt.trim()
				: metadata.updatedAt,
	};
}

export function assertUniqueTagLibraryEntries(
	entries: readonly TagLibraryEntry[],
	label = "标签库条目",
): void {
	const ids = new Set<string>();
	entries.forEach((entry, index) => {
		if (ids.has(entry.id)) {
			throw new Error(`${label}[${index}].id 重复：${entry.id}`);
		}
		ids.add(entry.id);
	});
}

const CATEGORY_ORDER = new Map<TagLibraryCategory, number>(
	TAG_LIBRARY_CATEGORIES.map((category, index) => [category, index]),
);

export function sortTagLibraryEntries(
	entries: readonly TagLibraryEntry[],
): TagLibraryEntry[] {
	return [...entries].sort((left, right) => {
		const category =
			(CATEGORY_ORDER.get(left.category) ?? 0) -
			(CATEGORY_ORDER.get(right.category) ?? 0);
		if (category !== 0) return category;
		if (left.priority !== right.priority) return right.priority - left.priority;
		return left.name.localeCompare(right.name, "zh-Hans-CN");
	});
}

export function tagLibraryEntryMatches(
	entry: TagLibraryEntry,
	sourceText: string,
): boolean {
	if (!entry.enabled) return false;
	if (entry.constant) return true;
	const text = sourceText.normalize("NFKC").toLocaleLowerCase();
	for (const keyword of entry.keywords) {
		const needle = keyword.trim().normalize("NFKC").toLocaleLowerCase();
		if (needle.length > 0 && text.includes(needle)) return true;
	}
	return false;
}

export function matchTagLibraryEntries(
	entries: readonly TagLibraryEntry[],
	sourceText: string,
): TagLibraryEntry[] {
	return sortTagLibraryEntries(
		entries.filter((entry) => tagLibraryEntryMatches(entry, sourceText)),
	);
}

export function groupTagLibraryEntries(
	entries: readonly TagLibraryEntry[],
): TagLibraryGroup[] {
	const groups = new Map<TagLibraryCategory, TagLibraryEntry[]>();
	for (const entry of sortTagLibraryEntries(entries)) {
		const list = groups.get(entry.category);
		if (list === undefined) groups.set(entry.category, [entry]);
		else list.push(entry);
	}
	return [...groups].map(([category, list]) => ({ category, entries: list }));
}
