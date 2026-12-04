import type { EntityKind } from "../entity.js";
import {
	type JsonObject,
	type JsonValue,
	assertJsonValue,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";
import { readStateValue } from "../state.js";
import type { StateDiffOp, StoryTime } from "../timeline.js";
import { mvuLedgerPath, validateLedgerDiff } from "./ledger-schema.js";
import type { LedgerSource } from "./ledger.js";

/** 结算器允许的修复动作：补值、删除非法条目、改写线索状态、拒绝与原文冲突的事实。 */
export const LEDGER_REPAIR_ACTIONS = [
	"fill",
	"delete",
	"rewrite_status",
	"conflict",
] as const;
export type LedgerRepairAction = (typeof LEDGER_REPAIR_ACTIONS)[number];

export interface LedgerRepair {
	readonly path: readonly string[];
	readonly action: LedgerRepairAction;
	readonly reason: string;
}

/** 一个楼层的结算结果；与楼层绑定，同一楼层只有一行。 */
export interface LedgerSettlement {
	readonly nodeId: string;
	readonly storyId: string;
	/** 本条结算记录的来源：结构化写入已覆盖全部事实时为 model，调用过模型时为 settler。 */
	readonly source: LedgerSource;
	readonly addedCount: number;
	readonly repairs: readonly LedgerRepair[];
	readonly createdAt: string;
}

export interface NewLedgerSettlement {
	readonly nodeId: string;
	readonly storyId: string;
	readonly source: LedgerSource;
	readonly addedCount: number;
	readonly repairs: readonly LedgerRepair[];
	readonly createdAt?: string;
}

/** 结算时出现、但还没有建档的实体名称。 */
export interface EntityCandidate {
	readonly storyId: string;
	readonly normalizedName: string;
	readonly kind: EntityKind;
	readonly hits: number;
	readonly firstNodeId: string;
	readonly createdAt: string;
}

export interface NewEntityCandidateInput {
	readonly storyId: string;
	readonly name: string;
	readonly kind: EntityKind;
	readonly nodeId: string;
	readonly createdAt?: string;
}

export function isLedgerRepairAction(
	value: unknown,
): value is LedgerRepairAction {
	return (
		typeof value === "string" &&
		(LEDGER_REPAIR_ACTIONS as readonly string[]).includes(value)
	);
}

/** 校验一条修复记录并返回字段完整的副本；错误信息带序号与路径。 */
export function assertLedgerRepair(
	value: unknown,
	label: string,
): LedgerRepair {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${label} 必须是对象`);
	}
	const record = value as Record<string, unknown>;
	const path = readRepairPath(record.path, label);
	if (!isLedgerRepairAction(record.action)) {
		throw new Error(
			`${label} 的 action 只能是 ${LEDGER_REPAIR_ACTIONS.join("、")}，收到 ${JSON.stringify(record.action)}`,
		);
	}
	if (typeof record.reason !== "string" || record.reason.trim().length === 0) {
		throw new Error(`${label} 的 reason 必须是非空字符串`);
	}
	return { path, action: record.action, reason: record.reason };
}

export function assertLedgerRepairs(
	value: unknown,
	label: string,
): readonly LedgerRepair[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 的 repairs 必须是数组`);
	}
	return value.map((repair, index) =>
		assertLedgerRepair(repair, `${label} 的 repairs[${index}]`),
	);
}

function readRepairPath(value: unknown, label: string): readonly string[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${label} 的 path 必须是字符串组成的非空数组`);
	}
	for (const [index, segment] of value.entries()) {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(`${label} 的 path[${index}] 必须是非空字符串`);
		}
	}
	return value as readonly string[];
}

/** 检定用的骰子面数；难度是 d20 的目标点数。 */
export const RULE_CHECK_DIE = 20;

/** 规则结果在台账里的路径：`rule.<id>.result`。 */
export const RULE_RESULT_FIELD = "result";

export interface DramaticerRuleResource {
	/** 资源在卡变量里的路径；执行时映射到 `mvu.<路径>`。 */
	readonly path: readonly string[];
	/** 每次检定消耗的数量。 */
	readonly cost: number;
}

/** 卡在 `extensions.dramaticer.rules` 里声明的检定。 */
export interface DramaticerRuleDeclaration {
	readonly id: string;
	/** 用途说明，例如“剑术检定”。 */
	readonly label: string;
	/** 检定的目标，例如“剑术”。 */
	readonly target: string;
	/** d20 的目标点数，掷出大于等于它的点数算成功。 */
	readonly difficulty: number;
	readonly resource: DramaticerRuleResource | null;
}

export interface RuleCheckLedgerWrite {
	readonly path: readonly string[];
	readonly value: JsonValue;
}

export interface RuleCheckResourceChange {
	readonly path: readonly string[];
	readonly cost: number;
	readonly before: number;
	readonly after: number;
}

export interface RuleCheckOutcome {
	readonly ruleId: string;
	readonly label: string;
	readonly target: string;
	readonly roll: number;
	readonly difficulty: number;
	readonly success: boolean;
	readonly resource: RuleCheckResourceChange | null;
	/** 需要写入台账的条目：资源余量（如果有）与这次检定的结果。 */
	readonly writes: readonly RuleCheckLedgerWrite[];
}

export interface RuleCheckOptions {
	/** 当前台账快照，用来读资源余量。 */
	readonly snapshot: JsonObject;
	/** 骰点；省略时随机取 1 到 20。测试与回放显式传入。 */
	readonly roll?: number;
}

const RULE_KEYS = ["id", "label", "target", "difficulty", "resource"] as const;
const RESOURCE_KEYS = ["path", "cost"] as const;

/** 台账里规则结果的路径；结果字段固定为 `result`。 */
export function ruleResultLedgerPath(ruleId: string): string[] {
	return ["rule", ruleId, RULE_RESULT_FIELD];
}

/**
 * 解析卡的规则声明。未知字段、空字符串、重复 id、越界难度与非法资源都抛错，
 * 错误信息带 `extensions.dramaticer.rules[...]` 路径。
 */
export function parseDramaticerRuleDeclarations(
	value: unknown,
	label = "extensions.dramaticer.rules",
): DramaticerRuleDeclaration[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const seen = new Set<string>();
	return value.map((item, index) => {
		const path = `${label}[${index}]`;
		const rule = parseRule(item, path);
		if (seen.has(rule.id)) {
			throw new Error(`${path}.id 重复：${rule.id}`);
		}
		seen.add(rule.id);
		return rule;
	});
}

function parseRule(value: unknown, path: string): DramaticerRuleDeclaration {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, RULE_KEYS, path);
	const id = readNonEmptyRuleString(object.id, `${path}.id`);
	const label = readNonEmptyRuleString(object.label, `${path}.label`);
	const target = readNonEmptyRuleString(object.target, `${path}.target`);
	const difficulty = object.difficulty;
	if (
		typeof difficulty !== "number" ||
		!Number.isInteger(difficulty) ||
		difficulty < 1 ||
		difficulty > RULE_CHECK_DIE
	) {
		throw new Error(
			`${path}.difficulty 必须是 1 到 ${RULE_CHECK_DIE} 之间的整数，收到 ${JSON.stringify(difficulty)}`,
		);
	}
	const resource =
		object.resource === undefined || object.resource === null
			? null
			: parseResource(object.resource, `${path}.resource`);
	return { id, label, target, difficulty, resource };
}

function parseResource(value: unknown, path: string): DramaticerRuleResource {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, RESOURCE_KEYS, path);
	if (!Array.isArray(object.path) || object.path.length === 0) {
		throw new Error(`${path}.path 必须是非空字符串数组`);
	}
	const resourcePath = object.path.map((segment, index) => {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(
				`${path}.path[${index}] 必须是非空字符串，收到 ${JSON.stringify(segment)}`,
			);
		}
		return segment;
	});
	const cost = object.cost;
	if (typeof cost !== "number" || !Number.isInteger(cost) || cost < 1) {
		throw new Error(`${path}.cost 必须是正整数，收到 ${JSON.stringify(cost)}`);
	}
	return { path: resourcePath, cost };
}

function readNonEmptyRuleString(value: unknown, path: string): string {
	if (typeof value !== "string") {
		throw new Error(`${path} 必须是字符串`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new Error(`${path} 不能是空字符串`);
	}
	return trimmed;
}

/**
 * 由程序执行一次检定：掷 d20，成功与否与资源扣减都由这里决定。
 * 资源不足、路径不存在或当前值不是数字时直接抛错并指出字段。
 */
export function executeRuleCheck(
	rule: DramaticerRuleDeclaration,
	options: RuleCheckOptions,
): RuleCheckOutcome {
	const roll = options.roll ?? Math.floor(Math.random() * RULE_CHECK_DIE) + 1;
	if (!Number.isInteger(roll) || roll < 1 || roll > RULE_CHECK_DIE) {
		throw new Error(
			`规则 ${rule.id} 的 roll 必须是 1 到 ${RULE_CHECK_DIE} 之间的整数，收到 ${JSON.stringify(roll)}`,
		);
	}
	const success = roll >= rule.difficulty;
	const writes: RuleCheckLedgerWrite[] = [];
	let resource: RuleCheckResourceChange | null = null;
	if (rule.resource !== null) {
		const ledgerPath = mvuLedgerPath(rule.resource.path);
		const current = readStateValue(options.snapshot, ledgerPath);
		if (typeof current !== "number" || !Number.isFinite(current)) {
			throw new Error(
				`规则 ${rule.id} 的资源 ${rule.resource.path.join(".")} 当前值不是数字：${JSON.stringify(current)}`,
			);
		}
		if (current < rule.resource.cost) {
			throw new Error(
				`规则 ${rule.id} 的资源 ${rule.resource.path.join(".")} 不足：当前 ${current}，需要 ${rule.resource.cost}`,
			);
		}
		const after = current - rule.resource.cost;
		resource = {
			path: rule.resource.path,
			cost: rule.resource.cost,
			before: current,
			after,
		};
		writes.push({ path: ledgerPath, value: after });
	}
	writes.push({
		path: ruleResultLedgerPath(rule.id),
		value: { roll, difficulty: rule.difficulty, success },
	});
	return {
		ruleId: rule.id,
		label: rule.label,
		target: rule.target,
		roll,
		difficulty: rule.difficulty,
		success,
		resource,
		writes,
	};
}

export const LEDGER_CHANGE_CARD_STATUSES = [
	"pending",
	"approved",
	"rejected",
	"rolled_back",
] as const;
export type LedgerChangeCardStatus =
	(typeof LEDGER_CHANGE_CARD_STATUSES)[number];

/** 变更卡来源；助手生成的卡片单独标注，批准后事实来源仍是 `player`。 */
export const LEDGER_CHANGE_CARD_SOURCES = [
	"model",
	"settler",
	"player",
	"import",
	"assistant",
] as const;
export type LedgerChangeCardSource =
	(typeof LEDGER_CHANGE_CARD_SOURCES)[number];

/** 变更卡操作失败的原因；调用方据此区分“不存在”和“状态不允许”。 */
export type LedgerChangeCardErrorCode = "not_found" | "invalid_status";

export class LedgerChangeCardError extends Error {
	readonly code: LedgerChangeCardErrorCode;

	constructor(code: LedgerChangeCardErrorCode, message: string) {
		super(message);
		this.name = "LedgerChangeCardError";
		this.code = code;
	}
}

const CARD_DIFF_KEYS = ["path", "op", "value"] as const;
const CARD_BEFORE_KEYS = ["path", "existed", "value"] as const;

/** 变更卡里的一条台账修改；批准时按它写入。 */
export interface LedgerChangeCardDiff {
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	/** op 为 set 时的值；delete 时不出现。 */
	readonly value?: unknown;
}

/** 批准前该路径上的原值，回滚时用它恢复。 */
export interface LedgerBeforeEntry {
	readonly path: readonly string[];
	readonly existed: boolean;
	/** existed 为 true 时的原值。 */
	readonly value?: unknown;
}

export interface LedgerChangeCard {
	readonly id: string;
	readonly storyId: string;
	/** 卡片来源：玩家提出、结算冲突、正文模型提案或应用内助手。 */
	readonly source: LedgerChangeCardSource;
	/** 助手生成的卡片所属会话；其余来源为 null。 */
	readonly assistantConversationId: string | null;
	readonly sourceNodeId: string;
	readonly text: string;
	readonly diffs: readonly LedgerChangeCardDiff[];
	readonly before: readonly LedgerBeforeEntry[];
	readonly status: LedgerChangeCardStatus;
	/** 草案被拒绝时的原因；其余情况为 null。 */
	readonly rejectionReason: string | null;
	readonly createdAt: string;
	readonly decidedAt: string | null;
}

export interface NewLedgerChangeCardInput {
	readonly id: string;
	readonly storyId: string;
	readonly source: LedgerChangeCardSource;
	readonly assistantConversationId?: string | null;
	readonly sourceNodeId: string;
	readonly text: string;
	readonly diffs: readonly LedgerChangeCardDiff[];
	readonly before: readonly LedgerBeforeEntry[];
	readonly status: LedgerChangeCardStatus;
	readonly rejectionReason?: string | null;
	readonly createdAt?: string;
	readonly decidedAt?: string | null;
}

export function isLedgerChangeCardStatus(
	value: unknown,
): value is LedgerChangeCardStatus {
	return (
		typeof value === "string" &&
		(LEDGER_CHANGE_CARD_STATUSES as readonly string[]).includes(value)
	);
}

/** 校验一条变更卡修改；写库前与批准前都用同一套台账规则。 */
export function assertLedgerChangeCardDiff(
	value: unknown,
	label: string,
): LedgerChangeCardDiff {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, CARD_DIFF_KEYS, label);
	const path = readCardPath(record.path, `${label}.path`);
	const op = record.op;
	if (op !== "set" && op !== "delete") {
		throw new Error(`${label}.op 只能是 set 或 delete，收到 ${String(op)}`);
	}
	if (op === "delete") {
		if (Object.hasOwn(record, "value")) {
			throw new Error(`${label} 的 delete 不能带 value`);
		}
		validateLedgerDiff({ path, op, source: "player" });
		return { path, op };
	}
	if (!Object.hasOwn(record, "value")) {
		throw new Error(`${label} 的 set 必须带 value`);
	}
	validateLedgerDiff({ path, op, value: record.value, source: "player" });
	return { path, op, value: record.value };
}

export function assertLedgerChangeCardDiffs(
	value: unknown,
	label: string,
): LedgerChangeCardDiff[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value.map((item, index) =>
		assertLedgerChangeCardDiff(item, `${label}[${index}]`),
	);
}

/**
 * 校验批准前的原值记录：与 diffs 一一对应，路径序列必须相同；
 * 不存在过的路径不能带 value。
 */
export function assertLedgerBeforeEntries(
	value: unknown,
	diffs: readonly LedgerChangeCardDiff[],
	label: string,
): LedgerBeforeEntry[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	if (value.length !== diffs.length) {
		throw new Error(
			`${label} 的条数必须与 diffs 相同：${value.length} 与 ${diffs.length}`,
		);
	}
	return value.map((item, index) => {
		const itemLabel = `${label}[${index}]`;
		const record = assertPlainObject(item, itemLabel);
		rejectUnknownKeys(record, CARD_BEFORE_KEYS, itemLabel);
		const path = readCardPath(record.path, `${itemLabel}.path`);
		const expected = diffs[index] as LedgerChangeCardDiff;
		if (JSON.stringify(path) !== JSON.stringify(expected.path)) {
			throw new Error(
				`${itemLabel}.path 必须与 diffs[${index}].path 相同：${path
					.map((segment) => JSON.stringify(segment))
					.join(".")}`,
			);
		}
		if (typeof record.existed !== "boolean") {
			throw new Error(`${itemLabel}.existed 必须是布尔值`);
		}
		if (!record.existed) {
			if (Object.hasOwn(record, "value")) {
				throw new Error(`${itemLabel} 不存在过的路径不能带 value`);
			}
			return { path, existed: false };
		}
		if (!Object.hasOwn(record, "value")) {
			throw new Error(`${itemLabel} 存在过的路径必须带原值 value`);
		}
		assertJsonValue(record.value, `${itemLabel}.value`);
		return { path, existed: true, value: record.value };
	});
}

function readCardPath(value: unknown, label: string): string[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${label} 必须是字符串组成的非空数组`);
	}
	const path: string[] = [];
	for (const [index, segment] of value.entries()) {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(`${label}[${index}] 必须是非空字符串`);
		}
		path.push(segment);
	}
	return path;
}

/** 校验并复制一条台账路径（非空字符串组成的非空数组）。 */
export function readLedgerPathArray(
	value: unknown,
	label: string,
): readonly string[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${label} 必须是字符串组成的非空数组`);
	}
	return value.map((segment, index) => {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(`${label}[${index}] 必须是非空字符串`);
		}
		return segment;
	});
}

/** 校验可选的 storyTime 对象；缺省或 null 返回 null。 */
export function readOptionalStoryTime(
	value: unknown,
	label: string,
): StoryTime | null {
	if (value === undefined || value === null) return null;
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, ["start", "end"], label);
	return {
		start: readStoryTimeBound(record.start, `${label}.start`),
		end: readStoryTimeBound(record.end, `${label}.end`),
	};
}

function readStoryTimeBound(value: unknown, label: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串或 null`);
	}
	return value;
}

/** 从未知提案对象里尽量提取路径用于错误/拒收展示，失败时退回 `["-"]`。 */
export function bestEffortLedgerPath(value: unknown): readonly string[] {
	if (typeof value === "object" && value !== null && !Array.isArray(value)) {
		const path = (value as Record<string, unknown>).path;
		if (
			Array.isArray(path) &&
			path.length > 0 &&
			path.every((segment) => typeof segment === "string" && segment.length > 0)
		) {
			return path as readonly string[];
		}
	}
	return ["-"];
}
