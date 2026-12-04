import { assertPlainObject, rejectUnknownKeys } from "../json.js";
import {
	type BlueprintDiff,
	type BlueprintEntry,
	type BlueprintEntryKind,
	type StoryBlueprintRecord,
	applyBlueprintDiffs,
	assertBlueprintDiffs,
} from "./blueprint.js";

/** 剧透设置：显示全部条目，或只显示玩家自己写的条目与 AI 补的条数。 */
export const BLUEPRINT_SPOILER_MODES = ["show", "hide"] as const;

export type BlueprintSpoilerMode = (typeof BLUEPRINT_SPOILER_MODES)[number];

export const BLUEPRINT_SPOILER_MODE_LABELS: Record<
	BlueprintSpoilerMode,
	string
> = {
	show: "显示",
	hide: "隐藏",
};

export const DEFAULT_BLUEPRINT_SPOILER_MODE: BlueprintSpoilerMode = "show";

export function isBlueprintSpoilerMode(
	value: unknown,
): value is BlueprintSpoilerMode {
	return (
		typeof value === "string" &&
		(BLUEPRINT_SPOILER_MODES as readonly string[]).includes(value)
	);
}

export function assertBlueprintSpoilerMode(
	value: unknown,
	label = "剧透设置",
): BlueprintSpoilerMode {
	if (!isBlueprintSpoilerMode(value)) {
		throw new Error(
			`${label}只能是 ${BLUEPRINT_SPOILER_MODES.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

/** 被隐藏的条目按层计数；界面只显示这几个数字。 */
export interface BlueprintHiddenCounts {
	readonly premise: number;
	readonly volume: number;
	readonly milestone: number;
	readonly total: number;
}

/** 给玩家看的蓝图：可见条目与被隐藏的条数；没有隐藏任何内容时 `hidden` 为 null。 */
export interface BlueprintView {
	readonly entries: readonly BlueprintEntry[];
	readonly hidden: BlueprintHiddenCounts | null;
}

function countByKind(
	entries: readonly BlueprintEntry[],
): BlueprintHiddenCounts {
	const counts: Record<BlueprintEntryKind, number> = {
		premise: 0,
		volume: 0,
		milestone: 0,
	};
	for (const entry of entries) {
		counts[entry.kind] += 1;
	}
	return {
		premise: counts.premise,
		volume: counts.volume,
		milestone: counts.milestone,
		total: entries.length,
	};
}

/**
 * 按剧透设置派生给玩家看的蓝图：`hide` 时不返回 AI 补的条目，只给按层的条数；
 * 玩家写的条目原样保留，不改写字段。返回值只用于显示，不写回存储。
 */
export function readBlueprintView(
	entries: readonly BlueprintEntry[],
	mode: BlueprintSpoilerMode = DEFAULT_BLUEPRINT_SPOILER_MODE,
): BlueprintView {
	assertBlueprintSpoilerMode(mode);
	const hiddenEntries =
		mode === "hide" ? entries.filter((entry) => entry.source === "ai") : [];
	const visible =
		hiddenEntries.length === 0
			? [...entries]
			: entries.filter((entry) => entry.source !== "ai");
	return {
		entries: visible,
		hidden: hiddenEntries.length === 0 ? null : countByKind(hiddenEntries),
	};
}

/** 玩家可以发起的五个蓝图建议操作。 */
export const BLUEPRINT_SUGGESTION_OPERATIONS = [
	"complete",
	"find-flaws",
	"three-directions",
	"expand-volume",
	"recent-update",
] as const;

export type BlueprintSuggestionOperation =
	(typeof BLUEPRINT_SUGGESTION_OPERATIONS)[number];

export const BLUEPRINT_SUGGESTION_OPERATION_LABELS: Record<
	BlueprintSuggestionOperation,
	string
> = {
	complete: "帮我补全",
	"find-flaws": "找漏洞",
	"three-directions": "给三种走向",
	"expand-volume": "展开这一卷",
	"recent-update": "按最近剧情更新",
};

/** 后台任务类型：为一条待处理的建议请求生成建议。 */
export const BLUEPRINT_SUGGESTION_JOB_KIND = "blueprint_suggestion";

/** 建议读取的最近楼层数。 */
export const BLUEPRINT_SUGGESTION_WINDOW_FLOORS = 12;

/** 一轮最多返回的建议条数。 */
export const MAX_BLUEPRINT_SUGGESTIONS = 5;

/** 建议标题的最大长度。 */
export const MAX_BLUEPRINT_SUGGESTION_TITLE_CHARS = 80;

/** 建议理由的最大长度。 */
export const MAX_BLUEPRINT_SUGGESTION_REASON_CHARS = 500;

/** 玩家补充说明的最大长度。 */
export const MAX_BLUEPRINT_SUGGESTION_NOTE_CHARS = 500;

/** 建议请求的状态：等待生成或已经生成。 */
export const BLUEPRINT_SUGGESTION_REQUEST_STATUSES = [
	"pending",
	"done",
] as const;

export type BlueprintSuggestionRequestStatus =
	(typeof BLUEPRINT_SUGGESTION_REQUEST_STATUSES)[number];

/** 建议的状态：等待玩家决定、已接受或已拒绝。 */
export const BLUEPRINT_SUGGESTION_STATUSES = [
	"pending",
	"accepted",
	"rejected",
] as const;

export type BlueprintSuggestionStatus =
	(typeof BLUEPRINT_SUGGESTION_STATUSES)[number];

export const BLUEPRINT_SUGGESTION_STATUS_LABELS: Record<
	BlueprintSuggestionStatus,
	string
> = {
	pending: "待决定",
	accepted: "已接受",
	rejected: "已拒绝",
};

/** 玩家发起的一次建议请求；后台任务一次处理一条待处理的请求。 */
export interface BlueprintSuggestionRequest {
	readonly id: number;
	readonly storyId: string;
	readonly operation: BlueprintSuggestionOperation;
	/** 玩家补充说明；可以为空。 */
	readonly note: string;
	readonly status: BlueprintSuggestionRequestStatus;
	readonly createdAt: string;
	readonly finishedAt: string | null;
}

export interface NewBlueprintSuggestionRequestInput {
	readonly storyId: string;
	readonly operation: BlueprintSuggestionOperation;
	readonly note?: string;
	readonly createdAt?: string;
}

/** 一条建议；生成时不写蓝图，玩家接受后才写入。 */
export interface BlueprintSuggestion {
	readonly id: number;
	readonly requestId: number;
	readonly storyId: string;
	readonly title: string;
	readonly reason: string;
	readonly diffs: readonly BlueprintDiff[];
	readonly status: BlueprintSuggestionStatus;
	readonly createdAt: string;
	readonly decidedAt: string | null;
}

export interface NewBlueprintSuggestionInput {
	readonly title: string;
	readonly reason: string;
	readonly diffs: readonly BlueprintDiff[];
}

export interface AcceptBlueprintSuggestionInput {
	readonly id: number;
	/** 接受后把修改写入的楼层；通常是当前 head。 */
	readonly nodeId: string;
	readonly createdAt?: string;
}

export interface BlueprintSuggestionAcceptance {
	readonly suggestion: BlueprintSuggestion;
	readonly record: StoryBlueprintRecord;
}

export interface RejectBlueprintSuggestionInput {
	readonly id: number;
	readonly decidedAt?: string;
}

export function isBlueprintSuggestionOperation(
	value: unknown,
): value is BlueprintSuggestionOperation {
	return (
		typeof value === "string" &&
		(BLUEPRINT_SUGGESTION_OPERATIONS as readonly string[]).includes(value)
	);
}

export function assertBlueprintSuggestionOperation(
	value: unknown,
	label = "蓝图建议操作",
): BlueprintSuggestionOperation {
	if (!isBlueprintSuggestionOperation(value)) {
		throw new Error(
			`${label}只能是 ${BLUEPRINT_SUGGESTION_OPERATIONS.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

export function isBlueprintSuggestionStatus(
	value: unknown,
): value is BlueprintSuggestionStatus {
	return (
		typeof value === "string" &&
		(BLUEPRINT_SUGGESTION_STATUSES as readonly string[]).includes(value)
	);
}

export function assertBlueprintSuggestionStatus(
	value: unknown,
	label = "蓝图建议状态",
): BlueprintSuggestionStatus {
	if (!isBlueprintSuggestionStatus(value)) {
		throw new Error(
			`${label}只能是 ${BLUEPRINT_SUGGESTION_STATUSES.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

export function isBlueprintSuggestionRequestStatus(
	value: unknown,
): value is BlueprintSuggestionRequestStatus {
	return (
		typeof value === "string" &&
		(BLUEPRINT_SUGGESTION_REQUEST_STATUSES as readonly string[]).includes(value)
	);
}

export function assertBlueprintSuggestionRequestStatus(
	value: unknown,
	label = "蓝图建议请求状态",
): BlueprintSuggestionRequestStatus {
	if (!isBlueprintSuggestionRequestStatus(value)) {
		throw new Error(
			`${label}只能是 ${BLUEPRINT_SUGGESTION_REQUEST_STATUSES.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

/** 建议的补充说明允许为空，但不能超过上限。 */
export function readBlueprintSuggestionNote(
	value: unknown,
	label = "蓝图建议的补充说明",
): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	const note = value.trim();
	if (note.length > MAX_BLUEPRINT_SUGGESTION_NOTE_CHARS) {
		throw new Error(
			`${label} 不能超过 ${MAX_BLUEPRINT_SUGGESTION_NOTE_CHARS} 字`,
		);
	}
	return note;
}

function readSuggestionText(
	value: unknown,
	label: string,
	maxChars: number,
): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	const text = value.trim();
	if (text.length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	if (text.length > maxChars) {
		throw new Error(`${label} 不能超过 ${maxChars} 字`);
	}
	return text;
}

/**
 * 跳过锁定条目的修改。AI 生成与玩家接受都用这一处口径：生成时模型改写
 * 锁定的条目会被丢掉，接受时蓝图已经变化（后来被锁定）的条目同样跳过。
 */
export function filterLockedBlueprintDiffs(
	entries: readonly BlueprintEntry[],
	diffs: readonly BlueprintDiff[],
	label = "蓝图建议",
): BlueprintDiff[] {
	const parsed = assertBlueprintDiffs(diffs, `${label}的 diffs`);
	const locked = new Set(
		entries.filter((entry) => entry.locked).map((entry) => entry.id),
	);
	return parsed.filter((diff) => {
		const id = diff.action === "set" ? diff.entry.id : diff.id;
		return !locked.has(id);
	});
}

/**
 * AI 建议里的条目出处固定为 AI，锁定标记沿用当前条目；新条目不加锁。
 * 锁定条目的修改在此之前已经被过滤掉。
 */
function normalizeSuggestionDiffs(
	entries: readonly BlueprintEntry[],
	diffs: readonly BlueprintDiff[],
	label: string,
): BlueprintDiff[] {
	const byId = new Map(entries.map((entry) => [entry.id, entry] as const));
	return filterLockedBlueprintDiffs(entries, diffs, label).map(
		(diff): BlueprintDiff => {
			if (diff.action === "delete") return diff;
			return {
				action: "set",
				entry: {
					...diff.entry,
					source: "ai",
					locked: byId.get(diff.entry.id)?.locked ?? false,
				},
			};
		},
	);
}

/** 模型输出的一条建议草稿；导入存储前已经去掉了被锁定的修改。 */
export function assertBlueprintSuggestionDraft(
	value: unknown,
	entries: readonly BlueprintEntry[],
	label: string,
): NewBlueprintSuggestionInput | null {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, ["title", "reason", "diffs"], label);
	const title = readSuggestionText(
		record.title,
		`${label}.title`,
		MAX_BLUEPRINT_SUGGESTION_TITLE_CHARS,
	);
	const reason = readSuggestionText(
		record.reason,
		`${label}.reason`,
		MAX_BLUEPRINT_SUGGESTION_REASON_CHARS,
	);
	const parsed = assertBlueprintDiffs(record.diffs, `${label}.diffs`);
	if (parsed.length === 0) {
		throw new Error(`${label}.diffs 至少要有一条`);
	}
	const diffs = normalizeSuggestionDiffs(entries, parsed, label);
	if (diffs.length === 0) return null;
	applyBlueprintDiffs(entries, diffs, label);
	return { title, reason, diffs };
}

/** 校验已经归一化的建议；存储层不接受未标为 AI 或带锁的条目。 */
export function assertStoredBlueprintSuggestion(
	value: unknown,
	label: string,
): NewBlueprintSuggestionInput {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, ["title", "reason", "diffs"], label);
	const title = readSuggestionText(
		record.title,
		`${label}.title`,
		MAX_BLUEPRINT_SUGGESTION_TITLE_CHARS,
	);
	const reason = readSuggestionText(
		record.reason,
		`${label}.reason`,
		MAX_BLUEPRINT_SUGGESTION_REASON_CHARS,
	);
	const diffs = assertBlueprintDiffs(record.diffs, `${label}.diffs`);
	if (diffs.length === 0) {
		throw new Error(`${label}.diffs 至少要有一条`);
	}
	for (const diff of diffs) {
		if (diff.action !== "set") continue;
		if (diff.entry.source !== "ai") {
			throw new Error(`${label} 的条目出处必须是 AI：${diff.entry.id}`);
		}
		if (diff.entry.locked) {
			throw new Error(`${label} 不能自己锁定条目：${diff.entry.id}`);
		}
	}
	return { title, reason, diffs };
}
