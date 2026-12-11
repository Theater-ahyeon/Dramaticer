import { assertJsonValue, isJsonObject } from "../json.js";

export type CharacterCardFormat = "dramaticer" | "ext-card-v2" | "ext-card-v3";

export interface CharacterCardRecord {
	readonly id: string;
	readonly name: string;
	readonly avatarMediaId: string | null;
	readonly format: CharacterCardFormat;
	readonly payloadJson: string;
	readonly tags: readonly string[];
	readonly folder: string | null;
	readonly favorite: boolean;
	readonly creatorNotes: string;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface NewCharacterCardInput {
	readonly id?: string;
	readonly name: string;
	readonly avatarMediaId?: string | null;
	readonly format?: CharacterCardFormat;
	readonly payloadJson: string;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly creatorNotes?: string;
	readonly createdAt?: string;
}

export interface UpdateCharacterCardInput {
	readonly name?: string;
	readonly avatarMediaId?: string | null;
	readonly format?: CharacterCardFormat;
	readonly payloadJson?: string;
	readonly tags?: readonly string[];
	readonly folder?: string | null;
	readonly favorite?: boolean;
	readonly creatorNotes?: string;
}

export type MediaBlobKind =
	| "avatar"
	| "wallpaper"
	| "font"
	| "attachment"
	| "card_asset";

export interface MediaBlobRecord {
	readonly id: string;
	readonly sha256: string;
	readonly mimeType: string;
	readonly byteSize: number;
	readonly kind: MediaBlobKind;
	readonly filename: string;
	readonly createdAt: string;
}

export interface NewMediaBlobInput {
	readonly id?: string;
	readonly content: Uint8Array;
	readonly mimeType: string;
	readonly kind: MediaBlobKind;
	readonly filename?: string;
}

export type GlobalLorebookKeywordLogic = "and" | "any" | "not" | "not_all";
export type GlobalLorebookPosition = "before" | "after";
export type GlobalLorebookRole = "system" | "user" | "assistant";

/** 全局设定书的中性通用条目结构；外部格式字段统一保存在 ext。 */
export interface GlobalLorebookEntry {
	readonly id: string;
	readonly name: string;
	readonly enabled: boolean;
	readonly keywords: readonly string[];
	readonly secondaryKeywords: readonly string[];
	readonly keywordLogic: GlobalLorebookKeywordLogic;
	readonly content: string;
	readonly position: GlobalLorebookPosition;
	readonly depth: number | null;
	readonly role: GlobalLorebookRole;
	readonly probability: number;
	readonly scanDepth: number | null;
	readonly caseSensitive: boolean;
	readonly wholeWord: boolean;
	readonly useRecursion: boolean;
	readonly preventRecursion: boolean;
	readonly delayScanRecursion: boolean;
	readonly sticky: number | null;
	readonly cooldown: number;
	readonly delay: number;
	readonly inclusionGroup: string | null;
	readonly groupWeight: number;
	readonly priority: number;
	readonly characterFilter: readonly string[];
	readonly vectorized: boolean;
	readonly ext: Readonly<Record<string, unknown>>;
}

export interface GlobalLorebookRecord {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly entries: readonly GlobalLorebookEntry[];
	readonly ext: Readonly<Record<string, unknown>>;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface NewGlobalLorebookInput {
	readonly id?: string;
	readonly name: string;
	readonly description?: string;
	readonly entries?: readonly GlobalLorebookEntry[];
	readonly ext?: Readonly<Record<string, unknown>>;
	readonly createdAt?: string;
}

export interface UpdateGlobalLorebookInput {
	readonly name?: string;
	readonly description?: string;
	readonly entries?: readonly GlobalLorebookEntry[];
	readonly ext?: Readonly<Record<string, unknown>>;
}

export interface StoryLorebookLinkRecord {
	readonly storyId: string;
	readonly lorebookId: string;
	readonly enabled: boolean;
	readonly priority: number;
	readonly updatedAt: string;
}

export interface GlobalRegexScriptRecord {
	readonly id: string;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimStrings: readonly string[];
	readonly placement: readonly string[];
	readonly disabled: boolean;
	readonly displayOnly: boolean;
	readonly promptOnly: boolean;
	readonly minDepth: number | null;
	readonly maxDepth: number | null;
	readonly macroMode: number;
	readonly sortOrder: number;
	readonly updatedAt: string;
}

export interface NewGlobalRegexScriptInput {
	readonly id?: string;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimStrings?: readonly string[];
	readonly placement?: readonly string[];
	readonly disabled?: boolean;
	readonly displayOnly?: boolean;
	readonly promptOnly?: boolean;
	readonly minDepth?: number | null;
	readonly maxDepth?: number | null;
	readonly macroMode?: number;
	readonly sortOrder?: number;
}

export interface UpdateGlobalRegexScriptInput {
	readonly name?: string;
	readonly findRegex?: string;
	readonly replaceString?: string;
	readonly trimStrings?: readonly string[];
	readonly placement?: readonly string[];
	readonly disabled?: boolean;
	readonly displayOnly?: boolean;
	readonly promptOnly?: boolean;
	readonly minDepth?: number | null;
	readonly maxDepth?: number | null;
	readonly macroMode?: number;
	readonly sortOrder?: number;
}

export const CHARACTER_CARD_FORMATS = [
	"dramaticer",
	"ext-card-v2",
	"ext-card-v3",
] as const;

export function assertAssetName(value: unknown, label = "资产名称"): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

export function assertCharacterCardFormat(value: unknown): CharacterCardFormat {
	if (
		typeof value !== "string" ||
		!(CHARACTER_CARD_FORMATS as readonly string[]).includes(value)
	) {
		throw new Error(`角色卡格式不合法：${String(value)}`);
	}
	return value as CharacterCardFormat;
}

export function assertCardPayloadJson(value: unknown): string {
	if (typeof value !== "string") throw new Error("payloadJson 必须是字符串");
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch (error) {
		throw new Error(`payloadJson 必须是有效 JSON：${String(error)}`);
	}
	if (!isJsonObject(parsed)) throw new Error("payloadJson 必须是 JSON 对象");
	return value;
}

export function assertAssetStringList(
	value: unknown,
	label: string,
): readonly string[] {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
		throw new Error(`${label} 必须是字符串数组`);
	}
	return [...value];
}

export function assertAssetInteger(
	value: unknown,
	label: string,
	minimum = 0,
): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < minimum
	) {
		throw new Error(`${label} 必须是大于等于 ${minimum} 的整数`);
	}
	return value;
}

export function assertAssetProbability(value: unknown): number {
	if (
		typeof value !== "number" ||
		!Number.isFinite(value) ||
		value < 0 ||
		value > 100
	) {
		throw new Error("概率必须是 0 到 100 之间的数字");
	}
	return value;
}

export function assertAssetExt(
	value: unknown,
): Readonly<Record<string, unknown>> {
	if (!isJsonObject(value)) throw new Error("ext 必须是 JSON 对象");
	assertJsonValue(value, "ext");
	return value;
}
