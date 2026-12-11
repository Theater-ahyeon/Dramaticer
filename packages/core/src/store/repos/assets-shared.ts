import type Database from "better-sqlite3";
import {
	type GlobalLorebookEntry,
	type GlobalLorebookKeywordLogic,
	type GlobalLorebookPosition,
	type GlobalLorebookRole,
	assertAssetExt,
	assertAssetName,
} from "../../domain/assets.js";
import { type JsonObject, isJsonObject } from "../../json.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

export function serializeAssetJson(value: unknown): string {
	return JSON.stringify(value);
}

export function parseAssetJson(value: string, label: string): unknown {
	try {
		return JSON.parse(value);
	} catch (error) {
		throw new Error(`${label} 必须是有效 JSON：${String(error)}`);
	}
}

export function parseStringArray(value: string, label: string): string[] {
	const parsed = parseAssetJson(value, label);
	if (
		!Array.isArray(parsed) ||
		parsed.some((item) => typeof item !== "string")
	) {
		throw new Error(`${label} 必须是字符串数组`);
	}
	return parsed as string[];
}

export function parseJsonObject(value: string, label: string): JsonObject {
	const parsed = parseAssetJson(value, label);
	if (!isJsonObject(parsed)) throw new Error(`${label} 必须是 JSON 对象`);
	return parsed;
}

export function optionalId(value: unknown, label: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || value.trim().length === 0)
		throw new Error(`${label} 必须是非空字符串`);
	return value.trim();
}

export function normalizeEntry(
	input: GlobalLorebookEntry,
): GlobalLorebookEntry {
	if (!isJsonObject(input)) throw new Error("设定书条目必须是对象");
	assertNonEmptyString(input.id, "条目 id");
	assertAssetName(input.name, "条目名称");
	for (const key of [
		"keywords",
		"secondaryKeywords",
		"characterFilter",
	] as const) {
		if (
			!Array.isArray(input[key]) ||
			input[key].some((item) => typeof item !== "string")
		) {
			throw new Error(`条目 ${key} 必须是字符串数组`);
		}
	}
	if (typeof input.enabled !== "boolean")
		throw new Error("条目 enabled 必须是布尔值");
	const enumValue = <T extends string>(
		value: unknown,
		allowed: readonly T[],
		label: string,
	): T => {
		if (typeof value !== "string" || !allowed.includes(value as T))
			throw new Error(`${label} 不合法：${String(value)}`);
		return value as T;
	};
	const depth = input.depth;
	if (
		depth !== null &&
		(typeof depth !== "number" || !Number.isInteger(depth) || depth < 0)
	)
		throw new Error("条目深度必须是非负整数或 null");
	const scanDepth = input.scanDepth;
	if (
		scanDepth !== null &&
		(typeof scanDepth !== "number" ||
			!Number.isInteger(scanDepth) ||
			scanDepth < 0)
	)
		throw new Error("扫描深度必须是非负整数或 null");
	const probability = input.probability;
	if (
		typeof probability !== "number" ||
		!Number.isFinite(probability) ||
		probability < 0 ||
		probability > 100
	)
		throw new Error("条目概率必须位于 0 到 100");
	if (typeof input.content !== "string")
		throw new Error("条目内容必须是字符串");
	for (const key of [
		"caseSensitive",
		"wholeWord",
		"useRecursion",
		"preventRecursion",
		"delayScanRecursion",
		"vectorized",
	] as const) {
		if (typeof input[key] !== "boolean")
			throw new Error(`条目 ${key} 必须是布尔值`);
	}
	for (const key of ["cooldown", "delay", "groupWeight", "priority"] as const) {
		if (
			typeof input[key] !== "number" ||
			!Number.isInteger(input[key]) ||
			input[key] < 0
		)
			throw new Error(`条目 ${key} 必须是非负整数`);
	}
	const sticky = input.sticky;
	if (
		sticky !== null &&
		(typeof sticky !== "number" || !Number.isInteger(sticky) || sticky < 0)
	)
		throw new Error("条目粘性必须是非负整数或 null");
	return {
		...input,
		keywords: [...input.keywords] as string[],
		secondaryKeywords: [...input.secondaryKeywords] as string[],
		characterFilter: [...input.characterFilter] as string[],
		keywordLogic: enumValue<GlobalLorebookKeywordLogic>(
			input.keywordLogic,
			["and", "any", "not", "not_all"],
			"关键词逻辑",
		),
		position: enumValue<GlobalLorebookPosition>(
			input.position,
			["before", "after"],
			"条目位置",
		),
		role: enumValue<GlobalLorebookRole>(
			input.role,
			["system", "user", "assistant"],
			"条目角色",
		),
		inclusionGroup: optionalId(input.inclusionGroup, "包含组"),
		ext: assertAssetExt(input.ext),
	};
}

export abstract class AssetRepo extends StoreRepo {
	protected requireStory(storyId: string): void {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) throw new Error(`故事不存在：${storyId}`);
	}

	protected requireUniqueId(
		db: Database.Database,
		table: string,
		id: string,
	): void {
		if (db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id))
			throw new Error(`资产已存在：${id}`);
	}
}
