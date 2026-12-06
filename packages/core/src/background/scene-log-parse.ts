import type { DirectorBit } from "../domain/director-plan.js";
import { parseDirectorBitJudgmentResponse } from "../domain/director-plan.js";
import type { SceneObservationSchemaField } from "../domain/host-extensions.js";
import { parseJsonOutputObject } from "../domain/json-output.js";
import { quoteMatches } from "../domain/quote.js";
import {
	NO_SITUATION_PARTS,
	SECRET_LEAK_REASON,
	type SceneCard,
	type SceneLogConditionJudgment,
	type SceneLogQuoteStats,
	type SceneLogState,
	type SituationParts,
	assertSceneCard,
	assertSceneLogState,
} from "../domain/scene-log.js";
import { assertPlainObject, rejectUnknownKeys } from "../json.js";
import { bestEffortLedgerPath } from "../ledger/gateway.js";
import { isForbiddenPerFloorRelationPath } from "../ledger/settle-prompt.js";
import type { LedgerRepair } from "../ledger/settlement.js";
import {
	type CapturedUserWill,
	parseUserWillResponse,
} from "../ledger/user-will.js";
import {
	type ExtractedEvent,
	parseEventExtraction,
} from "../memory/extract.js";
import {
	type StoryFeatureStore,
	readStoryFeatureState,
} from "../settings/features.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";

export {
	assertNewSceneLog,
	assertSceneCard,
	assertSceneLogCondition,
	assertSceneLogConditions,
	assertSceneLogQuotes,
	assertSceneLogState,
	assertSceneLogStates,
	NO_SITUATION_PARTS,
	type NewSceneLog,
	SCENE_LOG_JOB_KIND,
	SCENE_LOG_WINDOW_FLOORS,
	SECRET_LEAK_REASON,
	type SceneCard,
	type SceneCardActor,
	type SceneLog,
	type SceneLogConditionJudgment,
	type SceneLogQuoteStats,
	type SceneLogState,
	type SituationParts,
} from "../domain/scene-log.js";

const STATE_FIELDS = [
	"path",
	"op",
	"value",
	"reason",
	"confidence",
	"storyTime",
	"sourceQuote",
] as const;

const RESPONSE_KEYS = [
	"beat",
	"states",
	"present",
	"sceneEnds",
	"sceneCard",
	"bits",
	"conditions",
	"options",
	"events",
	"will",
] as const;

/** 局面更新顺带产出的行动选项条数范围。 */
export const SCENE_LOG_OPTION_MIN = 2;
export const SCENE_LOG_OPTION_MAX = 4;

/** 按故事的功能开关决定这一楼的局面更新要顺带哪些部分。 */
export function readSituationParts(
	store: StoryFeatureStore,
	storyId: string,
): SituationParts {
	const features = readStoryFeatureState(store, storyId).values;
	return { options: features.choices === true, events: true, will: true };
}

export interface SceneLogParseInput {
	readonly nodeId: string;
	/** 任务楼层的原文；引文必须逐字出现在里面。 */
	readonly floorRaw: string;
	/** 这一楼是否开了一个新场；新场必须给场面卡。 */
	readonly sceneStarts: boolean;
	/** 故事里已有的剧情小品；bits 只能从这个列表里选。 */
	readonly bits: readonly DirectorBit[];
	/** 需要判断的文本条件；conditions 必须恰好覆盖这些 id。 */
	readonly conditions: readonly {
		readonly id: string;
		readonly text: string;
	}[];
	/** 要顺带的部分；不传时只解析场记本身。 */
	readonly parts?: SituationParts;
	/** 用户意志的引文只能来自这些玩家楼层。 */
	readonly players?: readonly TimelineNode[];
	/** 扩展钩子追加的可选响应字段 schema。 */
	readonly extraFields?: readonly SceneObservationSchemaField[];
}

export interface ParsedSceneLog {
	readonly beat: string;
	readonly states: readonly SceneLogState[];
	readonly present: readonly string[];
	readonly sceneEnds: boolean;
	readonly sceneCard: SceneCard | null;
	readonly bits: readonly string[];
	readonly conditions: readonly SceneLogConditionJudgment[];
	readonly quotes: SceneLogQuoteStats;
	readonly repairs: readonly LedgerRepair[];
	readonly options: readonly string[];
	readonly events: readonly ExtractedEvent[];
	readonly will: readonly CapturedUserWill[];
	/** 扩展钩子追加字段的已校验解析结果。 */
	readonly extraFields: Readonly<Record<string, unknown>>;
}

/**
 * 解析场记输出：形状错误整次拒绝；单条状态引文对不上只拒绝这一条，并把
 * 原因记进 repairs。`bits` 里不认识的 id 同样逐条拒绝。
 */
export function parseSceneLogResponse(
	text: string,
	input: SceneLogParseInput,
): ParsedSceneLog {
	const record = assertPlainObject(
		parseJsonOutputObject(text, "场记记录"),
		"场记记录",
	);
	const allowedKeys = [
		...RESPONSE_KEYS,
		...(input.extraFields ?? []).map((field) => field.key),
	];
	rejectUnknownKeys(record, allowedKeys, "场记记录");
	const beat = requireNonEmptyString(record.beat, "场记记录.beat");
	if (!Array.isArray(record.states)) {
		throw new Error("场记记录.states 必须是数组");
	}
	if (
		record.present !== undefined &&
		record.present !== null &&
		!Array.isArray(record.present)
	) {
		throw new Error("场记记录.present 必须是数组");
	}
	if (typeof record.sceneEnds !== "boolean") {
		throw new Error("场记记录.sceneEnds 必须是布尔值");
	}
	const repairs: LedgerRepair[] = [];
	let submitted = 0;
	let verified = 0;
	const states: SceneLogState[] = [];
	for (const [index, value] of record.states.entries()) {
		submitted += 1;
		const label = `场记记录.states[${index}]`;
		const quote = quoteOf(value);
		const matched = quote !== null && quoteMatches(input.floorRaw, quote);
		if (matched) verified += 1;
		try {
			const state = readProposedState(value, label);
			if (isForbiddenPerFloorRelationPath(state.path)) {
				repairs.push({
					path: state.path,
					action: "delete",
					reason: `每楼快线（floor_facts）禁止写入关系情绪弧（由场末深线 scene_review 写入）：${state.path.join(".")}`,
				});
				continue;
			}
			// v5 §3.5：引文只用来定位，对不上照样按楼层锚点写入；只有「谁得知了
			// 什么」必须在原文里有得知的经过，否则就是让未知情者知道了秘密。
			if (!matched && state.path[0] === "knowledge") {
				repairs.push({
					path: state.path,
					action: "delete",
					reason: `${SECRET_LEAK_REASON}：${state.path.join(".")}`,
				});
				continue;
			}
			states.push(state);
		} catch (error) {
			repairs.push({
				path: bestEffortLedgerPath(value),
				action: "delete",
				reason: `${label}：${error instanceof Error ? error.message : String(error)}`,
			});
		}
	}
	const present = Array.isArray(record.present)
		? record.present.map((name, index) =>
				requireNonEmptyString(name, `场记记录.present[${index}]`),
			)
		: (() => {
				repairs.push({
					path: ["present"],
					action: "fill",
					reason: "场记记录缺少 present，已按空数组处理",
				});
				return [];
			})();
	const dedupedPresent = dedupe(present);
	const sceneCard = readSceneCard(
		record.sceneCard,
		input.sceneStarts,
		dedupedPresent,
		beat,
		repairs,
	);
	const bits = readBits(record.bits, input.bits, repairs);
	const conditions =
		input.conditions.length === 0
			? readEmptyConditions(record.conditions, repairs)
			: parseDirectorBitJudgmentResponse(
					JSON.stringify({ judgments: record.conditions }),
					input.conditions.map((condition) => condition.id),
				);
	const parts = input.parts ?? NO_SITUATION_PARTS;
	const extraFields: Record<string, unknown> = {};
	for (const field of input.extraFields ?? []) {
		const rawValue = record[field.key];
		field.validate?.(rawValue);
		if (rawValue !== undefined) {
			extraFields[field.key] = rawValue;
		}
	}
	return {
		beat,
		states,
		present: dedupedPresent,
		sceneEnds: record.sceneEnds,
		sceneCard,
		bits,
		conditions,
		quotes: { submitted, verified },
		repairs,
		options: parts.options ? readOptions(record.options, repairs) : [],
		events: parts.events ? readEvents(record.events, repairs) : [],
		will: parts.will ? readWill(record.will, input.players ?? [], repairs) : [],
		extraFields,
	};
}

/**
 * 顺带的部分格式不对时只丢掉这一部分并记进 repairs，场记本身照常落地：
 * v5 的校验只拦冲突与泄密，格式问题由程序修复，不打回。
 */
function readOptions(value: unknown, repairs: LedgerRepair[]): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) {
		repairs.push({
			path: ["options"],
			action: "delete",
			reason: "场记记录.options 不是数组，已丢弃",
		});
		return [];
	}
	const options = dedupe(
		value
			.filter((item): item is string => typeof item === "string")
			.map((item) => item.trim())
			.filter((item) => item.length > 0),
	).slice(0, SCENE_LOG_OPTION_MAX);
	if (options.length < SCENE_LOG_OPTION_MIN) {
		if (value.length > 0) {
			repairs.push({
				path: ["options"],
				action: "delete",
				reason: `场记记录.options 少于 ${SCENE_LOG_OPTION_MIN} 条可用选项，已丢弃`,
			});
		}
		return [];
	}
	return options;
}

function readEvents(
	value: unknown,
	repairs: LedgerRepair[],
): readonly ExtractedEvent[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) {
		repairs.push({
			path: ["events"],
			action: "delete",
			reason: "场记记录.events 不是数组，已丢弃",
		});
		return [];
	}
	const events: ExtractedEvent[] = [];
	for (const [index, item] of value.entries()) {
		try {
			events.push(...parseEventExtraction(JSON.stringify([item])));
		} catch (error) {
			repairs.push({
				path: ["events", String(index)],
				action: "delete",
				reason: `场记记录.events[${index}]：${error instanceof Error ? error.message : String(error)}`,
			});
		}
	}
	return events;
}

function readWill(
	value: unknown,
	players: readonly TimelineNode[],
	repairs: LedgerRepair[],
): readonly CapturedUserWill[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) {
		repairs.push({
			path: ["will"],
			action: "delete",
			reason: "场记记录.will 不是数组，已丢弃",
		});
		return [];
	}
	const captured: CapturedUserWill[] = [];
	for (const [index, item] of value.entries()) {
		try {
			captured.push(...parseUserWillResponse(JSON.stringify([item]), players));
		} catch (error) {
			repairs.push({
				path: ["will", String(index)],
				action: "delete",
				reason: `场记记录.will[${index}]：${error instanceof Error ? error.message : String(error)}`,
			});
		}
	}
	return captured;
}

/**
 * 场面卡只在新场的第一楼要求；其余楼层模型照旧给出时按空处理并记入
 * repairs，不整次拒绝。
 */
function readSceneCard(
	value: unknown,
	sceneStarts: boolean,
	present: readonly string[],
	beat: string,
	repairs: LedgerRepair[],
): SceneCard | null {
	if (value === undefined || value === null) {
		if (sceneStarts) {
			if (present.length === 0) {
				repairs.push({
					path: ["sceneCard"],
					action: "delete",
					reason: "开新场缺少 sceneCard 且无在场人物，已置空",
				});
				return null;
			}
			repairs.push({
				path: ["sceneCard"],
				action: "fill",
				reason: "开新场缺少 sceneCard，已按在场人物与本楼变化自动补齐",
			});
			return {
				present: present.map((who) => ({ who, want: "应对当前局面" })),
				change: beat,
			};
		}
		return null;
	}
	if (!sceneStarts) {
		repairs.push({
			path: ["sceneCard"],
			action: "delete",
			reason: "这一楼没有开场，sceneCard 已丢弃",
		});
		return null;
	}
	return assertSceneCard(value, "场记记录.sceneCard");
}

function readEmptyConditions(
	value: unknown,
	repairs: LedgerRepair[],
): readonly SceneLogConditionJudgment[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error("场记记录.conditions 必须是数组");
	}
	if (value.length > 0) {
		repairs.push({
			path: ["conditions"],
			action: "delete",
			reason: "故事里没有待判断的文本条件，conditions 里给出的条目已丢弃",
		});
	}
	return [];
}

function readBits(
	value: unknown,
	known: readonly DirectorBit[],
	repairs: LedgerRepair[],
): readonly string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error("场记记录.bits 必须是数组");
	}
	const allowed = new Set(known.map((bit) => bit.id));
	const selected: string[] = [];
	for (const [index, item] of value.entries()) {
		const id = requireNonEmptyString(item, `场记记录.bits[${index}]`);
		if (!allowed.has(id)) {
			repairs.push({
				path: ["bits", id],
				action: "delete",
				reason: `场记记录.bits[${index}] 不是这个故事的剧情小品：${id}`,
			});
			continue;
		}
		selected.push(id);
	}
	return dedupe(selected);
}

function readProposedState(value: unknown, label: string): SceneLogState {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, STATE_FIELDS, label);
	const state = assertSceneLogState(
		{
			...record,
			value: record.op === "delete" ? null : record.value,
		},
		label,
	);
	return state;
}

function quoteOf(value: unknown): string | null {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return null;
	}
	const quote = (value as Record<string, unknown>).sourceQuote;
	return typeof quote === "string" && quote.length > 0 ? quote : null;
}

function requireNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function dedupe(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const value of values) {
		if (seen.has(value)) continue;
		seen.add(value);
		result.push(value);
	}
	return result;
}
