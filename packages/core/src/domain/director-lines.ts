import { assertPlainObject, rejectUnknownKeys } from "../json.js";

/** 线的种类：主线问题、人物关系线、对手的图谋、伏笔与约定。 */
export const DIRECTOR_LINE_KINDS = [
	"main",
	"relationship",
	"opposition",
	"promise",
] as const;

export type DirectorLineKind = (typeof DIRECTOR_LINE_KINDS)[number];

export const DIRECTOR_LINE_KIND_LABELS: Record<DirectorLineKind, string> = {
	main: "主线问题",
	relationship: "人物关系线",
	opposition: "对手的图谋",
	promise: "伏笔与约定",
};

export const DIRECTOR_LINE_DIFF_ACTIONS = ["set", "delete"] as const;

export type DirectorLineDiffAction =
	(typeof DIRECTOR_LINE_DIFF_ACTIONS)[number];

/** 一个楼层最多的线修改条数。 */
export const MAX_DIRECTOR_LINE_DIFFS_PER_FLOOR = 50;

/** 一条线后台预备的发展最多三条。 */
export const MAX_DIRECTOR_LINE_PREPARATIONS = 3;

/** 线 id 的最大长度。 */
export const MAX_DIRECTOR_LINE_ID_CHARS = 64;

/** 线里单个文本字段的最大长度。 */
export const MAX_DIRECTOR_LINE_TEXT_CHARS = 500;

/**
 * 一条线。倒计时的单位是助手楼层：每生成一楼故事时间往前走一拍，
 * `countdown` 减去从上次被触及到现在的助手楼层数。
 */
export interface DirectorLine {
	/** 故事内唯一。 */
	readonly id: string;
	readonly kind: DirectorLineKind;
	/** 谁想要什么。 */
	readonly who: string;
	readonly want: string;
	/** 阻碍与代价。 */
	readonly obstacle: string;
	/** 还要多少拍到点；null 表示没有倒计时。 */
	readonly countdown: number | null;
	/** 后台预备的两三种发展。 */
	readonly preparations: readonly string[];
	/** 到点时即使玩家正在自己写也可以打断；每场最多一次。只在为真时出现。 */
	readonly mustInterrupt?: boolean;
}

/** 楼层上的一条线修改；`set` 带完整线，`delete` 只带 id。 */
export type DirectorLineDiff =
	| { readonly action: "set"; readonly line: DirectorLine }
	| { readonly action: "delete"; readonly id: string };

/** 一个楼层保存的线修改集合。 */
export interface DirectorLineRecord {
	readonly nodeId: string;
	readonly storyId: string;
	readonly diffs: readonly DirectorLineDiff[];
	readonly createdAt: string;
}

export interface NewDirectorLineRecordInput {
	readonly nodeId: string;
	readonly storyId: string;
	readonly diffs: readonly DirectorLineDiff[];
	readonly createdAt?: string;
}

/** 沿路径累加后的一条线；冷热是相对于当前路径的助手楼层深度。 */
export interface DirectorLineState {
	readonly line: DirectorLine;
	/** 第一次写入这条线时的助手楼层数。 */
	readonly openedDepth: number;
	/** 最近一次写入这条线时的助手楼层数。 */
	readonly lastTouchedDepth: number;
}

/**
 * 路径上出现过的全部线 id，包括后来被删除的线。清理过的线不在
 * `readDirectorLineStates` 里，判断一条铺垫是否已经写过要用这个集合。
 */
export function collectDirectorLineHistoryIds(
	records: readonly DirectorLineRecord[],
): string[] {
	const ids: string[] = [];
	for (const record of records) {
		for (const diff of record.diffs) {
			ids.push(diff.action === "set" ? diff.line.id : diff.id);
		}
	}
	return ids;
}

const LINE_KEYS = [
	"id",
	"kind",
	"who",
	"want",
	"obstacle",
	"countdown",
	"preparations",
	"mustInterrupt",
];

export function isDirectorLineKind(value: unknown): value is DirectorLineKind {
	return (
		typeof value === "string" &&
		(DIRECTOR_LINE_KINDS as readonly string[]).includes(value)
	);
}

function readText(value: unknown, label: string): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	const text = value.trim();
	if (text.length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	if (text.length > MAX_DIRECTOR_LINE_TEXT_CHARS) {
		throw new Error(`${label} 不能超过 ${MAX_DIRECTOR_LINE_TEXT_CHARS} 字`);
	}
	return text;
}

/** 校验一条线；字段路径写进错误信息。 */
export function assertDirectorLine(
	value: unknown,
	label: string,
): DirectorLine {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, LINE_KEYS, label);
	const id = readText(record.id, `${label}.id`);
	if (id.length > MAX_DIRECTOR_LINE_ID_CHARS) {
		throw new Error(`${label}.id 不能超过 ${MAX_DIRECTOR_LINE_ID_CHARS} 字`);
	}
	if (!isDirectorLineKind(record.kind)) {
		throw new Error(
			`${label}.kind 只能是 ${DIRECTOR_LINE_KINDS.join("、")}，收到 ${JSON.stringify(record.kind)}`,
		);
	}
	const who = readText(record.who, `${label}.who`);
	const want = readText(record.want, `${label}.want`);
	const obstacle = readText(record.obstacle, `${label}.obstacle`);
	const countdown = record.countdown;
	if (
		countdown !== null &&
		(!Number.isInteger(countdown) || (countdown as number) < 0)
	) {
		throw new Error(`${label}.countdown 必须是非负整数或 null`);
	}
	const preparations = record.preparations;
	if (!Array.isArray(preparations)) {
		throw new Error(`${label}.preparations 必须是数组`);
	}
	if (preparations.length > MAX_DIRECTOR_LINE_PREPARATIONS) {
		throw new Error(
			`${label}.preparations 最多 ${MAX_DIRECTOR_LINE_PREPARATIONS} 条`,
		);
	}
	const mustInterrupt = record.mustInterrupt;
	if (mustInterrupt !== undefined && typeof mustInterrupt !== "boolean") {
		throw new Error(`${label}.mustInterrupt 必须是布尔值`);
	}
	const seen = new Set<string>();
	const parsedPreparations = preparations.map((item, index) => {
		const text = readText(item, `${label}.preparations[${index}]`);
		if (seen.has(text)) {
			throw new Error(`${label}.preparations[${index}] 与前面的发展重复`);
		}
		seen.add(text);
		return text;
	});
	return {
		id,
		kind: record.kind,
		who,
		want,
		obstacle,
		countdown: countdown as number | null,
		preparations: parsedPreparations,
		...(mustInterrupt === true ? { mustInterrupt: true } : {}),
	};
}

/** 校验一条线修改；`set` 必须带完整线，`delete` 只带 id。 */
export function assertDirectorLineDiff(
	value: unknown,
	label: string,
): DirectorLineDiff {
	const record = assertPlainObject(value, label);
	const action = record.action;
	if (
		typeof action !== "string" ||
		!(DIRECTOR_LINE_DIFF_ACTIONS as readonly string[]).includes(action)
	) {
		throw new Error(
			`${label}.action 只能是 set 或 delete，收到 ${JSON.stringify(action)}`,
		);
	}
	if (action === "delete") {
		rejectUnknownKeys(record, ["action", "id"], label);
		return { action: "delete", id: readText(record.id, `${label}.id`) };
	}
	rejectUnknownKeys(record, ["action", "line"], label);
	return {
		action: "set",
		line: assertDirectorLine(record.line, `${label}.line`),
	};
}

/** 校验一个楼层的线修改数组；最多 50 条。 */
export function assertDirectorLineDiffs(
	value: unknown,
	label: string,
): DirectorLineDiff[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	if (value.length > MAX_DIRECTOR_LINE_DIFFS_PER_FLOOR) {
		throw new Error(`${label} 最多 ${MAX_DIRECTOR_LINE_DIFFS_PER_FLOOR} 条`);
	}
	return value.map((diff, index) =>
		assertDirectorLineDiff(diff, `${label}[${index}]`),
	);
}

/**
 * 依次应用一个楼层的线修改：`set` 覆盖同 id 的线，`delete` 移除线。
 * 后写的楼层覆盖先前的内容；`openedDepth` 保留第一次写入的位置。
 */
export function applyDirectorLineDiffs(
	states: readonly DirectorLineState[],
	diffs: readonly DirectorLineDiff[],
	depth: number,
): DirectorLineState[] {
	if (!Number.isInteger(depth) || depth < 0) {
		throw new Error(`线的楼层深度必须是非负整数，收到 ${String(depth)}`);
	}
	const map = new Map(states.map((state) => [state.line.id, state] as const));
	for (const diff of diffs) {
		if (diff.action === "set") {
			const existing = map.get(diff.line.id);
			map.set(diff.line.id, {
				line: diff.line,
				openedDepth: existing?.openedDepth ?? depth,
				lastTouchedDepth: depth,
			});
		} else {
			map.delete(diff.id);
		}
	}
	return [...map.values()].sort((left, right) =>
		left.line.id < right.line.id ? -1 : left.line.id > right.line.id ? 1 : 0,
	);
}

/** 线还剩多少拍到点；没有倒计时时为 null。 */
export function directorLineRemaining(
	state: DirectorLineState,
	depth: number,
): number | null {
	const countdown = state.line.countdown;
	if (countdown === null) return null;
	return countdown - (depth - state.lastTouchedDepth);
}

/** 当前打开（未兑现）的伏笔条数。 */
export function countOpenPromises(
	states: readonly DirectorLineState[],
): number {
	return states.filter((state) => state.line.kind === "promise").length;
}

/**
 * 未兑现伏笔的上限：新建伏笔超过上限时拒绝整批修改，
 * 已经在超限状态里的伏笔改内容仍然允许。
 */
export function assertPromiseBudget(
	states: readonly DirectorLineState[],
	diffs: readonly DirectorLineDiff[],
	maxOpenPromises: number,
	label = "线修改",
): void {
	if (!Number.isInteger(maxOpenPromises) || maxOpenPromises < 0) {
		throw new Error("伏笔上限必须是非负整数");
	}
	const before = countOpenPromises(states);
	const after = countOpenPromises(applyDirectorLineDiffs(states, diffs, 0));
	if (after <= maxOpenPromises || after <= before) return;
	throw new Error(
		`${label}会让未兑现伏笔达到 ${after} 条，超过上限 ${maxOpenPromises}`,
	);
}

/** 玩家在选择推进档位；null 表示常规回合。 */
export const DIRECTOR_PUSH_KINDS = ["advance", "quick", "jump"] as const;

export type DirectorPush = (typeof DIRECTOR_PUSH_KINDS)[number];

export const DIRECTOR_PUSH_LABELS: Record<DirectorPush, string> = {
	advance: "推进",
	quick: "快速推进",
	jump: "大幅推进",
};

export function isDirectorPush(value: unknown): value is DirectorPush {
	return (
		typeof value === "string" &&
		(DIRECTOR_PUSH_KINDS as readonly string[]).includes(value)
	);
}

export function assertDirectorPush(
	value: unknown,
	label = "推进档位",
): DirectorPush {
	if (!isDirectorPush(value)) {
		throw new Error(
			`${label}只能是 ${DIRECTOR_PUSH_KINDS.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

/** 章末对每条旧伏笔的处理：带到下一章，或者作废。 */
export const DIRECTOR_CHAPTER_PROMISE_DISPOSITIONS = [
	"carry",
	"retire",
] as const;

export type DirectorChapterPromiseDisposition =
	(typeof DIRECTOR_CHAPTER_PROMISE_DISPOSITIONS)[number];

export const DIRECTOR_CHAPTER_PROMISE_DISPOSITION_LABELS: Record<
	DirectorChapterPromiseDisposition,
	string
> = {
	carry: "带到下一章",
	retire: "作废",
};

/** 下一章聚焦的线至少与至多几条。 */
export const MIN_CHAPTER_FOCUS_LINES = 2;
export const MAX_CHAPTER_FOCUS_LINES = 3;

export interface DirectorChapterPromiseDecision {
	readonly lineId: string;
	readonly disposition: DirectorChapterPromiseDisposition;
}

/** 章末清点的内容：旧伏笔的逐条处理与下一章聚焦的线。 */
export interface DirectorChapterReviewPayload {
	readonly promises: readonly DirectorChapterPromiseDecision[];
	readonly focus: readonly string[];
}

/** 一个楼层的章末清点记录；只追加，不覆盖。 */
export interface DirectorChapterReview {
	readonly nodeId: string;
	readonly storyId: string;
	readonly payload: DirectorChapterReviewPayload;
	readonly createdAt: string;
}

export interface NewDirectorChapterReviewInput {
	readonly nodeId: string;
	readonly storyId: string;
	readonly payload: DirectorChapterReviewPayload;
	readonly createdAt?: string;
}

/** 一次章级规划要写的两个部分：线修改与章末清点；两者同一事务写入。 */
export interface NewDirectorChapterPlanInput {
	readonly nodeId: string;
	readonly storyId: string;
	/** 可以为空：这一章没有线需要改动时只写清点。 */
	readonly diffs: readonly DirectorLineDiff[];
	readonly review: DirectorChapterReviewPayload;
	readonly createdAt?: string;
}

export interface DirectorChapterPlanRecord {
	/** 没有线修改时为 null。 */
	readonly lines: DirectorLineRecord | null;
	readonly review: DirectorChapterReview;
}

export function isDirectorChapterPromiseDisposition(
	value: unknown,
): value is DirectorChapterPromiseDisposition {
	return (
		typeof value === "string" &&
		(DIRECTOR_CHAPTER_PROMISE_DISPOSITIONS as readonly string[]).includes(value)
	);
}

function readLineId(value: unknown, label: string): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	const id = value.trim();
	if (id.length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	if (id.length > MAX_DIRECTOR_LINE_ID_CHARS) {
		throw new Error(`${label} 不能超过 ${MAX_DIRECTOR_LINE_ID_CHARS} 字`);
	}
	return id;
}

/** 校验章末清点的形状；与当前线是否对得上由 `assertChapterReviewMatchesLines` 检查。 */
export function assertDirectorChapterReviewPayload(
	value: unknown,
	label = "章末清点",
): DirectorChapterReviewPayload {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, ["promises", "focus"], label);
	const promises = record.promises;
	if (!Array.isArray(promises)) {
		throw new Error(`${label}.promises 必须是数组`);
	}
	const seen = new Set<string>();
	const parsedPromises = promises.map(
		(item, index): DirectorChapterPromiseDecision => {
			const path = `${label}.promises[${index}]`;
			const decision = assertPlainObject(item, path);
			rejectUnknownKeys(decision, ["lineId", "disposition"], path);
			const lineId = readLineId(decision.lineId, `${path}.lineId`);
			if (seen.has(lineId)) {
				throw new Error(`${path}.lineId 与前面的伏笔重复：${lineId}`);
			}
			seen.add(lineId);
			if (!isDirectorChapterPromiseDisposition(decision.disposition)) {
				throw new Error(
					`${path}.disposition 只能是 ${DIRECTOR_CHAPTER_PROMISE_DISPOSITIONS.join("、")}，收到 ${JSON.stringify(decision.disposition)}`,
				);
			}
			return { lineId, disposition: decision.disposition };
		},
	);
	const focus = record.focus;
	if (!Array.isArray(focus)) {
		throw new Error(`${label}.focus 必须是数组`);
	}
	if (
		focus.length < MIN_CHAPTER_FOCUS_LINES ||
		focus.length > MAX_CHAPTER_FOCUS_LINES
	) {
		throw new Error(
			`${label}.focus 必须是 ${MIN_CHAPTER_FOCUS_LINES} 到 ${MAX_CHAPTER_FOCUS_LINES} 条线`,
		);
	}
	const focusIds = new Set<string>();
	const parsedFocus = focus.map((item, index) => {
		const lineId = readLineId(item, `${label}.focus[${index}]`);
		if (focusIds.has(lineId)) {
			throw new Error(`${label}.focus[${index}] 与前面的线重复：${lineId}`);
		}
		focusIds.add(lineId);
		return lineId;
	});
	return { promises: parsedPromises, focus: parsedFocus };
}

/**
 * 章末清点必须逐条处理当前路径上的全部伏笔，聚焦的线必须存在，
 * 作废的伏笔不能同时成为下一章的焦点。
 */
export function assertChapterReviewMatchesLines(
	payload: DirectorChapterReviewPayload,
	states: readonly DirectorLineState[],
	label = "章末清点",
): void {
	const known = new Set(states.map((state) => state.line.id));
	const openPromises = new Set(
		states
			.filter((state) => state.line.kind === "promise")
			.map((state) => state.line.id),
	);
	const covered = new Set<string>();
	const retired = new Set<string>();
	for (const decision of payload.promises) {
		if (!known.has(decision.lineId)) {
			throw new Error(
				`${label}.promises 引用了当前路径上不存在的线：${decision.lineId}`,
			);
		}
		if (!openPromises.has(decision.lineId)) {
			throw new Error(
				`${label}.promises 里的线不是未兑现的伏笔：${decision.lineId}`,
			);
		}
		covered.add(decision.lineId);
		if (decision.disposition === "retire") retired.add(decision.lineId);
	}
	for (const lineId of openPromises) {
		if (!covered.has(lineId)) {
			throw new Error(`${label}.promises 没有给出伏笔的处理：${lineId}`);
		}
	}
	for (const lineId of payload.focus) {
		if (!known.has(lineId)) {
			throw new Error(`${label}.focus 引用了当前路径上不存在的线：${lineId}`);
		}
		if (retired.has(lineId)) {
			throw new Error(
				`${label}.focus 不能聚焦同一份清点里作废的伏笔：${lineId}`,
			);
		}
	}
}
