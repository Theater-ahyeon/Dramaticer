import { assertPlainObject, rejectUnknownKeys } from "../json.js";
import type { StateDiffOp, StoryTime } from "../timeline.js";
import {
	type LedgerRepair,
	assertLedgerRepairs,
	readLedgerPathArray,
	readOptionalStoryTime,
} from "./ledger-records.js";

export const GAP_PASS_JOB_KIND = "gap_pass";

/** 合并调用输出里的段落名；每个段落各自校验、各自写入。 */
export const GAP_PASS_SEGMENTS = [
	"settlement",
	"scene",
	"userWill",
	"revision",
	"events",
] as const;
export type GapPassSegment = (typeof GAP_PASS_SEGMENTS)[number];

export function isGapPassSegment(value: unknown): value is GapPassSegment {
	return (
		typeof value === "string" &&
		(GAP_PASS_SEGMENTS as readonly string[]).includes(value)
	);
}

/** 一次合并调用里被拒绝的段落与原因；其余段落照常写入。 */
export interface GapPassSegmentRejection {
	readonly segment: GapPassSegment;
	readonly reason: string;
}

/** 会按楼层逐条判定的段落：窗口外的条目丢弃，不连累同一段的其他条目。 */
export const GAP_PASS_DROPPED_SEGMENTS = ["settlement", "events"] as const;
export type GapPassDroppedSegment = (typeof GAP_PASS_DROPPED_SEGMENTS)[number];

/** 合并调用里逐条丢弃的窗口外条目；只丢弃这一条，不整段拒绝。 */
export interface GapPassDroppedEntry {
	readonly segment: GapPassDroppedSegment;
	readonly nodeId: string;
	readonly reason: string;
}

/** 一个楼层的合并调用执行记录；同一楼层重复执行覆盖同一行。 */
export interface GapPassRun {
	readonly nodeId: string;
	readonly storyId: string;
	readonly rejectedSegments: readonly GapPassSegmentRejection[];
	readonly droppedEntries: readonly GapPassDroppedEntry[];
	readonly createdAt: string;
}

export interface NewGapPassRun {
	readonly nodeId: string;
	readonly storyId: string;
	readonly rejectedSegments: readonly GapPassSegmentRejection[];
	readonly droppedEntries?: readonly GapPassDroppedEntry[];
	readonly createdAt?: string;
}

/** 校验一组段落拒绝记录并返回去掉首尾空白的副本。 */
export function assertGapPassRejections(
	value: unknown,
	label: string,
): readonly GapPassSegmentRejection[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value.map((item, index) => {
		const entryLabel = `${label}[${index}]`;
		const record = assertPlainObject(item, entryLabel);
		rejectUnknownKeys(record, ["segment", "reason"], entryLabel);
		if (!isGapPassSegment(record.segment)) {
			throw new Error(
				`${entryLabel}.segment 只能是 ${GAP_PASS_SEGMENTS.join("、")}`,
			);
		}
		const reason = record.reason;
		if (typeof reason !== "string" || reason.trim().length === 0) {
			throw new Error(`${entryLabel}.reason 必须是非空字符串`);
		}
		return { segment: record.segment, reason: reason.trim() };
	});
}

/** 校验一组丢弃记录并返回去掉首尾空白的副本。 */
export function assertGapPassDroppedEntries(
	value: unknown,
	label: string,
): readonly GapPassDroppedEntry[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value.map((item, index) => {
		const entryLabel = `${label}[${index}]`;
		const record = assertPlainObject(item, entryLabel);
		rejectUnknownKeys(record, ["segment", "nodeId", "reason"], entryLabel);
		if (
			typeof record.segment !== "string" ||
			!(GAP_PASS_DROPPED_SEGMENTS as readonly string[]).includes(record.segment)
		) {
			throw new Error(
				`${entryLabel}.segment 只能是 ${GAP_PASS_DROPPED_SEGMENTS.join("、")}`,
			);
		}
		const nodeId = record.nodeId;
		if (typeof nodeId !== "string" || nodeId.trim().length === 0) {
			throw new Error(`${entryLabel}.nodeId 必须是非空字符串`);
		}
		const reason = record.reason;
		if (typeof reason !== "string" || reason.trim().length === 0) {
			throw new Error(`${entryLabel}.reason 必须是非空字符串`);
		}
		return {
			segment: record.segment as GapPassDroppedSegment,
			nodeId: nodeId.trim(),
			reason: reason.trim(),
		};
	});
}

export const SCENE_LOG_JOB_KIND = "scene_log";

/** 后台写入被拒的第二种原因（v5 §3.5）；另一种是与玩家锁定的事实冲突。 */
export const SECRET_LEAK_REASON = "让未知情者知道了秘密，原文里没有得知的经过";

/** 场记读取的最近楼层数；默认 6，与现场分析一致。 */
export const SCENE_LOG_WINDOW_FLOORS = 6;

const STATE_FIELDS = [
	"path",
	"op",
	"value",
	"reason",
	"confidence",
	"storyTime",
	"sourceQuote",
] as const;

const CONDITION_KEYS = ["id", "matched", "reason"] as const;
const SCENE_CARD_KEYS = ["present", "change"] as const;
const SCENE_CARD_PRESENT_KEYS = ["who", "want"] as const;

/**
 * 局面更新（v5）在场记这一次调用里顺带产出的部分；每楼只发这一次后台调用，
 * 替代候选行动、事件抽取与用户意志的分散调用。
 */
export interface SituationParts {
	/** 2–4 条行动选项；功能页「行动选项」关掉时不要。 */
	readonly options: boolean;
	/** 这一楼值得记住的事件，写进只追加的记录表。 */
	readonly events: boolean;
	/** 最近一条玩家消息里跨楼层有效的偏好、底线与纠正。 */
	readonly will: boolean;
}

export const NO_SITUATION_PARTS: SituationParts = {
	options: false,
	events: false,
	will: false,
};

/** 场面卡里一个在场者：谁、此刻想要什么。 */
export interface SceneCardActor {
	readonly who: string;
	readonly want: string;
}

/** 一场开始时写下的场面卡；这一场结束时应该改变什么也在这里。 */
export interface SceneCard {
	readonly present: readonly SceneCardActor[];
	readonly change: string;
}

/** 一条通过引文校验的硬状态提案；引文逐字摘自任务楼层的原文。 */
export interface SceneLogState {
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	/** op 为 delete 时为 null。 */
	readonly value: unknown;
	readonly storyTime: StoryTime | null;
	readonly confidence: number;
	readonly reason: string | null;
	readonly sourceQuote: string;
}

/** 对一条文本条件的判断；与剧情小品任务共用同一形状。 */
export interface SceneLogConditionJudgment {
	readonly id: string;
	readonly matched: boolean;
	readonly reason: string;
}

export interface SceneLogQuoteStats {
	/** 模型提交的 states 条目数。 */
	readonly submitted: number;
	/** 引文逐字出现在任务楼层原文里的条目数。 */
	readonly verified: number;
}

export const SCENE_LOG_HINT_KINDS = [
	"suspectedInfoLeak",
	"suspectedOoc",
	"bannedWords",
] as const;

export type SceneLogHintKind = (typeof SCENE_LOG_HINT_KINDS)[number];

/** 0-LLM 预筛写出的非阻断楼层角标提示（泄密嫌疑 / OOC / 违禁词）。 */
export interface SceneLogHint {
	readonly kind: SceneLogHintKind;
	readonly reason: string;
	readonly excerpt?: string;
	readonly target?: string;
}

export function isSceneLogHintKind(value: unknown): value is SceneLogHintKind {
	return (
		typeof value === "string" &&
		(SCENE_LOG_HINT_KINDS as readonly string[]).includes(value)
	);
}

/** 校验一组场记非阻断角标提示。 */
export function assertSceneLogHints(
	value: unknown,
	label: string,
): readonly SceneLogHint[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value.map((item, index) => {
		const entryLabel = `${label}[${index}]`;
		const record = assertPlainObject(item, entryLabel);
		rejectUnknownKeys(
			record,
			["kind", "reason", "excerpt", "target"],
			entryLabel,
		);
		if (!isSceneLogHintKind(record.kind)) {
			throw new Error(
				`${entryLabel}.kind 只能是 ${SCENE_LOG_HINT_KINDS.join("、")}`,
			);
		}
		const reason = requireNonEmptyString(record.reason, `${entryLabel}.reason`);
		const excerpt =
			record.excerpt === undefined
				? undefined
				: requireNonEmptyString(record.excerpt, `${entryLabel}.excerpt`);
		const target =
			record.target === undefined
				? undefined
				: requireNonEmptyString(record.target, `${entryLabel}.target`);
		return {
			kind: record.kind,
			reason,
			...(excerpt === undefined ? {} : { excerpt }),
			...(target === undefined ? {} : { target }),
		};
	});
}

/** 一个楼层的场记记录；与楼层绑定，同一楼层只有一行。 */
export interface SceneLog {
	readonly nodeId: string;
	readonly storyId: string;
	readonly beat: string;
	readonly present: readonly string[];
	readonly sceneEnds: boolean;
	/** 这一楼开了一个新场时写下的场面卡；其余楼层为 null。 */
	readonly sceneCard: SceneCard | null;
	readonly bits: readonly string[];
	readonly conditions: readonly SceneLogConditionJudgment[];
	readonly states: readonly SceneLogState[];
	readonly quotes: SceneLogQuoteStats;
	readonly repairs: readonly LedgerRepair[];
	readonly hints?: readonly SceneLogHint[];
	readonly sceneTone?: string | null;
	readonly storyDayOffset?: number | null;
	readonly createdAt: string;
}

export interface NewSceneLog {
	readonly nodeId: string;
	readonly storyId: string;
	readonly beat: string;
	readonly present: readonly string[];
	readonly sceneEnds: boolean;
	readonly sceneCard: SceneCard | null;
	readonly bits: readonly string[];
	readonly conditions: readonly SceneLogConditionJudgment[];
	readonly states: readonly SceneLogState[];
	readonly quotes: SceneLogQuoteStats;
	readonly repairs: readonly LedgerRepair[];
	readonly hints?: readonly SceneLogHint[];
	readonly sceneTone?: string | null;
	readonly storyDayOffset?: number | null;
	readonly createdAt?: string;
}

function requireNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function readNullableText(value: unknown, label: string): string | null {
	if (value === undefined || value === null) return null;
	return requireNonEmptyString(value, label);
}

function readCount(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
		throw new Error(`${label} 必须是非负整数`);
	}
	return value;
}

/** 校验场面卡；空在场者、空文本与重复人物都拒绝。 */
export function assertSceneCard(value: unknown, label: string): SceneCard {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, SCENE_CARD_KEYS, label);
	if (!Array.isArray(record.present)) {
		throw new Error(`${label}.present 必须是数组`);
	}
	if (record.present.length === 0) {
		throw new Error(`${label}.present 至少要有一个人`);
	}
	const seen = new Set<string>();
	const present = record.present.map((item, index): SceneCardActor => {
		const path = `${label}.present[${index}]`;
		const actor = assertPlainObject(item, path);
		rejectUnknownKeys(actor, SCENE_CARD_PRESENT_KEYS, path);
		const who = requireNonEmptyString(actor.who, `${path}.who`);
		if (seen.has(who)) {
			throw new Error(`${path}.who 与前面的人物重复：${who}`);
		}
		seen.add(who);
		return { who, want: requireNonEmptyString(actor.want, `${path}.want`) };
	});
	return {
		present,
		change: requireNonEmptyString(record.change, `${label}.change`),
	};
}

/** 校验存储里的一条场记状态；引文只查形状，原文可能已经不在当前路径上。 */
export function assertSceneLogState(
	value: unknown,
	label: string,
): SceneLogState {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, STATE_FIELDS, label);
	const path = readLedgerPathArray(record.path, `${label}.path`);
	const op = record.op;
	if (op !== "set" && op !== "delete") {
		throw new Error(`${label}.op 只能是 set 或 delete`);
	}
	if (op === "delete" && record.value !== null) {
		throw new Error(`${label} 的 delete 的 value 必须是 null`);
	}
	if (op === "set" && !Object.hasOwn(record, "value")) {
		throw new Error(`${label} 的 set 必须带 value`);
	}
	const confidence = record.confidence;
	if (
		typeof confidence !== "number" ||
		!Number.isFinite(confidence) ||
		confidence < 0 ||
		confidence > 1
	) {
		throw new Error(`${label}.confidence 必须是 0 到 1 的数字`);
	}
	const storyTime = readOptionalStoryTime(
		record.storyTime,
		`${label}.storyTime`,
	);
	const reason = readNullableText(record.reason, `${label}.reason`);
	const sourceQuote = requireNonEmptyString(
		record.sourceQuote,
		`${label}.sourceQuote`,
	);
	return {
		path,
		op,
		value: op === "set" ? record.value : null,
		storyTime,
		confidence,
		reason,
		sourceQuote,
	};
}

/** 校验存储里的一组状态；错误信息带序号。 */
export function assertSceneLogStates(
	value: unknown,
	label: string,
): readonly SceneLogState[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value.map((item, index) =>
		assertSceneLogState(item, `${label}[${index}]`),
	);
}

/** 校验一条存储里的条件判断。 */
export function assertSceneLogCondition(
	value: unknown,
	label: string,
): SceneLogConditionJudgment {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, CONDITION_KEYS, label);
	const id = requireNonEmptyString(record.id, `${label}.id`);
	if (typeof record.matched !== "boolean") {
		throw new Error(`${label}.matched 必须是布尔值`);
	}
	const reason = requireNonEmptyString(record.reason, `${label}.reason`);
	return { id, matched: record.matched, reason };
}

/** 校验一组条件判断；错误信息带序号。 */
export function assertSceneLogConditions(
	value: unknown,
	label: string,
): readonly SceneLogConditionJudgment[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value.map((item, index) =>
		assertSceneLogCondition(item, `${label}[${index}]`),
	);
}

/** 校验引文统计。 */
export function assertSceneLogQuotes(
	value: unknown,
	label: string,
): SceneLogQuoteStats {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, ["submitted", "verified"], label);
	const submitted = readCount(record.submitted, `${label}.submitted`);
	const verified = readCount(record.verified, `${label}.verified`);
	if (verified > submitted) {
		throw new Error(`${label}.verified 不能大于 submitted`);
	}
	return { submitted, verified };
}

/** 供存储层读取时复用的完整校验；返回字段齐全的副本。 */
export function assertNewSceneLog(input: NewSceneLog): NewSceneLog {
	return {
		nodeId: requireNonEmptyString(input.nodeId, "场记记录的楼层 id"),
		storyId: requireNonEmptyString(input.storyId, "场记记录的故事 id"),
		beat: requireNonEmptyString(input.beat, "场记记录的 beat"),
		present: input.present.map((name, index) =>
			requireNonEmptyString(name, `场记记录的 present[${index}]`),
		),
		sceneEnds: input.sceneEnds,
		sceneCard:
			input.sceneCard === null
				? null
				: assertSceneCard(input.sceneCard, "场记记录的 sceneCard"),
		bits: input.bits.map((id, index) =>
			requireNonEmptyString(id, `场记记录的 bits[${index}]`),
		),
		conditions: assertSceneLogConditions(
			input.conditions,
			"场记记录的 conditions",
		),
		states: assertSceneLogStates(input.states, "场记记录的 states"),
		quotes: assertSceneLogQuotes(input.quotes, "场记记录的 quotes"),
		repairs: assertLedgerRepairs(input.repairs, "场记记录的 repairs"),
		...(input.hints !== undefined && input.hints.length > 0
			? { hints: assertSceneLogHints(input.hints, "场记记录的 hints") }
			: {}),
		...(input.sceneTone !== undefined && input.sceneTone !== null
			? {
					sceneTone: requireNonEmptyString(
						input.sceneTone,
						"场记记录的 sceneTone",
					),
				}
			: {}),
		...(input.storyDayOffset !== undefined && input.storyDayOffset !== null
			? {
					storyDayOffset: (() => {
						if (
							typeof input.storyDayOffset !== "number" ||
							!Number.isInteger(input.storyDayOffset)
						) {
							throw new Error("场记记录的 storyDayOffset 必须是整数");
						}
						return input.storyDayOffset;
					})(),
				}
			: {}),
	};
}

/** 玩家在游玩页能直接做的三种场面控制。 */
export const SCENE_CONTROL_KINDS = ["end-scene", "jump-time", "pace"] as const;

export type SceneControlKind = (typeof SCENE_CONTROL_KINDS)[number];

export const SCENE_CONTROL_LABELS: Readonly<Record<SceneControlKind, string>> =
	{
		"end-scene": "结束这一场",
		"jump-time": "跳到某个时间",
		pace: "调整节奏",
	};

/** 节奏三档；值直接写进导演配置的 `pace`。 */
export const SCENE_PACE_STEPS = ["slow", "normal", "fast"] as const;

export type ScenePace = (typeof SCENE_PACE_STEPS)[number];

export const SCENE_PACE_LABELS: Readonly<Record<ScenePace, string>> = {
	slow: "放慢",
	normal: "照常",
	fast: "加快",
};

/** 三档对应的 `DirectorConfig.pace`；越小进入冲突所需楼层越多。 */
export const SCENE_PACE_VALUES: Readonly<Record<ScenePace, number>> = {
	slow: 0.6,
	normal: 1,
	fast: 1.6,
};

export interface EndScenePayload {
	readonly note: string | null;
}

export interface JumpTimePayload {
	readonly time: string;
}

export interface PacePayload {
	readonly pace: ScenePace;
}

export type SceneControlPayload =
	| EndScenePayload
	| JumpTimePayload
	| PacePayload;

/** 一个楼层上的一条场面控制记录；同一楼层同一操作只留一条。 */
export interface SceneControl {
	readonly nodeId: string;
	readonly storyId: string;
	readonly kind: SceneControlKind;
	readonly payload: SceneControlPayload;
	readonly createdAt: string;
}

export interface NewSceneControl {
	readonly nodeId: string;
	readonly storyId: string;
	readonly kind: SceneControlKind;
	readonly payload: SceneControlPayload;
	readonly createdAt?: string;
}

export function isSceneControlKind(value: unknown): value is SceneControlKind {
	return (
		typeof value === "string" &&
		(SCENE_CONTROL_KINDS as readonly string[]).includes(value)
	);
}

export function assertSceneControlKind(
	value: unknown,
	label = "场面控制的种类",
): SceneControlKind {
	if (!isSceneControlKind(value)) {
		throw new Error(
			`${label}只能是 ${SCENE_CONTROL_KINDS.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

export function isScenePace(value: unknown): value is ScenePace {
	return (
		typeof value === "string" &&
		(SCENE_PACE_STEPS as readonly string[]).includes(value)
	);
}

export function assertScenePace(value: unknown, label = "节奏档位"): ScenePace {
	if (!isScenePace(value)) {
		throw new Error(
			`${label}只能是 ${SCENE_PACE_STEPS.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

/** 按种类校验载荷；未知字段与错误取值都指出字段路径。 */
export function assertSceneControlPayload(
	kind: SceneControlKind,
	value: unknown,
	label = "场面控制的载荷",
): SceneControlPayload {
	const record = assertPlainObject(value, label);
	switch (kind) {
		case "end-scene": {
			rejectUnknownKeys(record, ["note"], label);
			const note = record.note;
			if (note !== null && note !== undefined && typeof note !== "string") {
				throw new Error(`${label}.note 必须是字符串或 null`);
			}
			const text = typeof note === "string" ? note.trim() : "";
			return { note: text.length === 0 ? null : text };
		}
		case "jump-time":
			rejectUnknownKeys(record, ["time"], label);
			return { time: requireNonEmptyString(record.time, `${label}.time`) };
		case "pace":
			rejectUnknownKeys(record, ["pace"], label);
			return { pace: assertScenePace(record.pace, `${label}.pace`) };
	}
}
