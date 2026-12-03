import type { JsonValue } from "../json.js";

/** 后台预算延后与限流记录在 `story_kv` 中的键名（供 Trace / 排障 / 检视器读取）。 */
export const BACKGROUND_BUDGET_EVENTS_KV_KEY = "background.budget_events";

export const BACKGROUND_BUDGET_CATEGORIES = [
	"regular",
	"exempt_import",
	"exempt_illustration",
	"exempt_replay",
] as const;

export type BackgroundBudgetCategory =
	(typeof BACKGROUND_BUDGET_CATEGORIES)[number];

export function isBackgroundBudgetCategory(
	value: unknown,
): value is BackgroundBudgetCategory {
	return (
		typeof value === "string" &&
		(BACKGROUND_BUDGET_CATEGORIES as readonly string[]).includes(value)
	);
}

export type BackgroundBudgetEventCode =
	| "budget_exhausted"
	| "retry_cap_exceeded";

export interface BackgroundBudgetEvent {
	readonly kind: string;
	readonly nodeId: string | null;
	readonly category: BackgroundBudgetCategory;
	readonly code: BackgroundBudgetEventCode;
	readonly reason: string;
	readonly regularUsed: number;
	readonly regularLimit: number;
	readonly at: string;
}

/** 从 `story_kv` 原始值解析合法的后台预算延后与限流记录。 */
export function parseStoredBackgroundBudgetEvents(
	raw: JsonValue | null,
): readonly BackgroundBudgetEvent[] {
	if (!Array.isArray(raw)) return [];
	const result: BackgroundBudgetEvent[] = [];
	for (const item of raw) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			continue;
		}
		const rec = item as Record<string, unknown>;
		if (
			typeof rec.kind !== "string" ||
			(rec.nodeId !== null && typeof rec.nodeId !== "string") ||
			!isBackgroundBudgetCategory(rec.category) ||
			(rec.code !== "budget_exhausted" && rec.code !== "retry_cap_exceeded") ||
			typeof rec.reason !== "string" ||
			typeof rec.regularUsed !== "number" ||
			typeof rec.regularLimit !== "number" ||
			typeof rec.at !== "string"
		) {
			continue;
		}
		result.push({
			kind: rec.kind,
			nodeId: rec.nodeId,
			category: rec.category,
			code: rec.code,
			reason: rec.reason,
			regularUsed: rec.regularUsed,
			regularLimit: rec.regularLimit,
			at: rec.at,
		});
	}
	return result;
}
