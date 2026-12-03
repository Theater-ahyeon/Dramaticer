import {
	LEDGER_SOURCES,
	type LedgerSource,
	assertLedgerConfidence,
} from "../domain/ledger.js";
import {
	assertJsonValue,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";
import type { StateDiffOp, StoryTime } from "../timeline.js";

export {
	LEDGER_SOURCES,
	type LedgerSource,
	assertLedgerConfidence,
} from "../domain/ledger.js";

export const LEDGER_NAMESPACES = [
	"character",
	"relation",
	"item",
	"scene",
	"time",
	"clue",
	"knowledge",
	"userWill",
	"mvu",
	"rule",
] as const;

export type LedgerNamespace = (typeof LEDGER_NAMESPACES)[number];

export const CHARACTER_TIERS = ["lead", "minor"] as const;
export type CharacterTier = (typeof CHARACTER_TIERS)[number];

/** 好感分内在与外在，都用同一组五档文字表示。 */
export const AFFECTION_LEVELS = [
	"敌对",
	"冷淡",
	"平常",
	"亲近",
	"倾心",
] as const;
export type AffectionLevel = (typeof AFFECTION_LEVELS)[number];

export const CLUE_STATUSES = ["open", "progress", "fulfilled"] as const;
export type ClueStatus = (typeof CLUE_STATUSES)[number];

export const USER_WILL_KINDS = [
	"preference",
	"boundary",
	"correction",
] as const;
export type UserWillKind = (typeof USER_WILL_KINDS)[number];

const CHARACTER_TEXT_FIELDS = [
	"identity",
	"appearance",
	"outfit",
	"status",
	"location",
	"posture",
	"mood",
] as const;

/** 易变角色状态域：后台结算/场记变化时须输出完整新值，由结算器比对旧快照精准落盘。 */
export const VOLATILE_CHARACTER_FIELDS = [
	"location",
	"outfit",
	"injuries",
	"status",
	"posture",
	"mood",
] as const;

export type VolatileCharacterField = (typeof VOLATILE_CHARACTER_FIELDS)[number];

const RELATION_TEXT_FIELDS = ["type", "stage", "turningPoint"] as const;

const AFFECTION_FIELDS = ["affectionInner", "affectionOuter"] as const;

const ITEM_TEXT_FIELDS = ["holder", "location", "origin"] as const;

const PLACE_TEXT_FIELDS = ["name", "description"] as const;

const SCENE_FIELDS = ["place", "posture", "atmosphere"] as const;

const CLUE_TEXT_FIELDS = ["text", "openedAt", "updatedAt"] as const;

const USER_WILL_FIELDS = ["kind", "text", "sourceNodeId", "createdAt"] as const;

/** 知情条目的值：事实 id 指向事件或线索，正文写这条知识的具体内容。 */
const KNOWLEDGE_FIELDS = ["factId", "text"] as const;

export interface LedgerDiffInput {
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	readonly value?: unknown;
	/** 事实成立的故事内时间段；缺省表示未指定。 */
	readonly storyTime?: StoryTime | null;
	/** 事实来源；缺省由写入方补齐。 */
	readonly source?: LedgerSource;
	/** 结算置信度；缺省表示这条事实来自正文模型。 */
	readonly confidence?: number | null;
}

/**
 * 校验一条台账 diff。路径第一段是命名空间，后续路径段按各命名空间的
 * 固定结构解释；删除操作只校验路径形状，值只对 set 校验。
 */
export function validateLedgerDiff(diff: LedgerDiffInput): void {
	if (diff.op !== "set" && diff.op !== "delete") {
		fail(diff.path, `op 只能是 set 或 delete，收到 ${String(diff.op)}`);
	}
	const path = diff.path;
	if (!Array.isArray(path) || path.length === 0) {
		fail(path, "路径必须是非空数组");
	}
	for (let index = 0; index < path.length; index += 1) {
		const segment = path[index];
		if (typeof segment !== "string" || segment.length === 0) {
			fail(path, `第 ${index + 1} 个路径段必须是非空字符串`);
		}
	}
	if (diff.op === "set") {
		assertJsonValue(diff.value, `台账路径 ${pathLabel(path)} 的值`);
	}
	validateSource(path, diff.source);
	validateStoryTime(path, diff.storyTime);
	assertLedgerConfidence(
		diff.confidence,
		`台账路径 ${pathLabel(path)} 的 confidence`,
	);
	const [namespace, ...rest] = path as [string, ...string[]];
	if (!isLedgerNamespace(namespace)) {
		fail(path, `未知台账命名空间 ${JSON.stringify(namespace)}`);
	}
	switch (namespace) {
		case "character":
			validateCharacter(path, rest, diff);
			return;
		case "relation":
			validateRelation(path, rest, diff);
			return;
		case "item":
			validateItem(path, rest, diff);
			return;
		case "scene":
			validateScene(path, rest, diff);
			return;
		case "time":
			validateTime(path, rest, diff);
			return;
		case "clue":
			validateClue(path, rest, diff);
			return;
		case "knowledge":
			validateKnowledge(path, rest, diff);
			return;
		case "userWill":
			validateUserWill(path, rest, diff);
			return;
		case "mvu":
			validateMvu(path, rest);
			return;
		case "rule":
			validateRule(path, rest, diff);
			return;
	}
}

export function isLedgerNamespace(value: string): value is LedgerNamespace {
	return (LEDGER_NAMESPACES as readonly string[]).includes(value);
}

/** 把 MVU 变量的原始路径映射到台账的 `mvu` 命名空间。 */
export function mvuLedgerPath(path: readonly string[]): string[] {
	if (!Array.isArray(path) || path.length === 0) {
		throw new Error("MVU 变量路径必须是非空数组");
	}
	return ["mvu", ...path];
}

function validateCharacter(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length === 1) {
		requireEntityDeletion(path, diff, "character.<id>");
		return;
	}
	if (rest.length === 3 && rest[1] === "injuries") {
		requireText(path, diff, "injuries");
		return;
	}
	if (rest.length !== 2) {
		fail(
			path,
			"character 的路径必须是 character.<id>.<字段> 或 character.<id>.injuries.<伤势键>",
		);
	}
	const field = rest[1] as string;
	if (field === "tier") {
		requireEnum(path, diff, field, CHARACTER_TIERS);
		return;
	}
	if (field === "injuries") {
		requireStringArray(path, diff, field);
		return;
	}
	if (includes(CHARACTER_TEXT_FIELDS, field)) {
		requireText(path, diff, field);
		return;
	}
	fail(path, `未知 character 字段 ${JSON.stringify(field)}`);
}

function validateRelation(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length === 2) {
		requireEntityDeletion(path, diff, "relation.<from>.<to>");
		return;
	}
	if (rest.length !== 3) {
		fail(path, "relation 的路径必须是 relation.<from>.<to>.<字段>");
	}
	const field = rest[2] as string;
	if (includes(RELATION_TEXT_FIELDS, field)) {
		requireText(path, diff, field);
		return;
	}
	if (includes(AFFECTION_FIELDS, field)) {
		requireEnum(path, diff, field, AFFECTION_LEVELS);
		return;
	}
	if (field === "inertia") {
		if (diff.op === "delete") return;
		if (
			typeof diff.value !== "number" ||
			!Number.isFinite(diff.value) ||
			diff.value < 0 ||
			diff.value > 1
		) {
			fail(path, "inertia 必须是 0 到 1 之间的数字");
		}
		return;
	}
	fail(path, `未知 relation 字段 ${JSON.stringify(field)}`);
}

function validateItem(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length === 1) {
		requireEntityDeletion(path, diff, "item.<id>");
		return;
	}
	if (rest.length === 2) {
		const field = rest[1] as string;
		if (field === "log") {
			requireEntityDeletion(path, diff, "item.<id>.log");
			return;
		}
		if (!includes(ITEM_TEXT_FIELDS, field)) {
			fail(path, `未知 item 字段 ${JSON.stringify(field)}`);
		}
		requireText(path, diff, field);
		return;
	}
	if (rest.length === 3 && rest[1] === "log") {
		if (diff.op === "delete") return;
		const label = `台账路径 ${pathLabel(path)} 的值`;
		const entry = assertPlainObject(diff.value, label);
		rejectUnknownKeys(entry, ["text", "nodeId", "at"], label);
		requireObjectText(entry, "text", label);
		requireObjectText(entry, "nodeId", label);
		requireObjectText(entry, "at", label);
		return;
	}
	fail(path, "item 的路径必须是 item.<id>.<字段> 或 item.<id>.log.<条目 id>");
}

function validateScene(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest[0] === "places") {
		if (rest.length === 2) {
			requireEntityDeletion(path, diff, "scene.places.<地点 id>");
			return;
		}
		if (rest.length !== 3) {
			fail(path, "scene.places 的路径必须是 scene.places.<地点 id>.<字段>");
		}
		const field = rest[2] as string;
		if (field === "parent") {
			if (diff.op === "delete") return;
			if (
				diff.value !== null &&
				(typeof diff.value !== "string" || diff.value.trim().length === 0)
			) {
				fail(path, "parent 必须是非空字符串或 null");
			}
			return;
		}
		if (includes(PLACE_TEXT_FIELDS, field)) {
			requireText(path, diff, field);
			return;
		}
		fail(path, `未知 scene.places 字段 ${JSON.stringify(field)}`);
	}
	if (rest[0] === "current") {
		if (rest.length === 1) {
			requireEntityDeletion(path, diff, "scene.current");
			return;
		}
		if (rest.length !== 2) {
			fail(path, "scene.current 的路径必须是 scene.current.<字段>");
		}
		const field = rest[1] as string;
		if (field === "participants") {
			requireStringArray(path, diff, field);
			return;
		}
		if (includes(SCENE_FIELDS, field)) {
			requireText(path, diff, field);
			return;
		}
		fail(path, `未知 scene.current 字段 ${JSON.stringify(field)}`);
	}
	fail(path, "scene 的路径必须以 places 或 current 开头");
}

function validateTime(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length !== 1 || rest[0] !== "current") {
		fail(path, "time 的路径必须是 time.current");
	}
	requireText(path, diff, "current");
}

function validateClue(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length === 1) {
		requireEntityDeletion(path, diff, "clue.<id>");
		return;
	}
	if (rest.length !== 2) {
		fail(path, "clue 的路径必须是 clue.<id>.<字段>");
	}
	const field = rest[1] as string;
	if (field === "status") {
		requireEnum(path, diff, field, CLUE_STATUSES);
		return;
	}
	if (includes(CLUE_TEXT_FIELDS, field)) {
		requireText(path, diff, field);
		return;
	}
	fail(path, `未知 clue 字段 ${JSON.stringify(field)}`);
}

function validateKnowledge(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length === 1) {
		requireEntityDeletion(path, diff, "knowledge.<知情者>");
		return;
	}
	if (rest.length !== 2) {
		fail(path, "knowledge 的路径必须是 knowledge.<知情者>.<条目 id>");
	}
	if (diff.op === "delete") return;
	const label = `台账路径 ${pathLabel(path)} 的值`;
	const value = assertPlainObject(diff.value, label);
	rejectUnknownKeys(value, KNOWLEDGE_FIELDS, label);
	requireObjectText(value, "factId", label);
	requireObjectText(value, "text", label);
}

function validateUserWill(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length !== 1) {
		fail(path, "userWill 的路径必须是 userWill.<id>");
	}
	if (diff.op === "delete") return;
	const label = `台账路径 ${pathLabel(path)} 的值`;
	const value = assertPlainObject(diff.value, label);
	rejectUnknownKeys(value, USER_WILL_FIELDS, label);
	requireEnumValue(value, "kind", USER_WILL_KINDS, path);
	requireObjectText(value, "text", label);
	requireObjectText(value, "sourceNodeId", label);
	requireObjectText(value, "createdAt", label);
}

function validateRule(
	path: readonly string[],
	rest: readonly string[],
	diff: LedgerDiffInput,
): void {
	if (rest.length !== 2 || rest[1] !== "result") {
		fail(path, "rule 的路径必须是 rule.<id>.result");
	}
	if (diff.op === "delete") return;
	const value = diff.value;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fail(path, "result 必须是对象");
	}
	const record = value as Record<string, unknown>;
	rejectUnknownKeys(
		record,
		["roll", "difficulty", "success"],
		`台账路径 ${pathLabel(path)} 的 result`,
	);
	const roll = record.roll;
	if (
		typeof roll !== "number" ||
		!Number.isInteger(roll) ||
		roll < 1 ||
		roll > 20
	) {
		fail(path, "result.roll 必须是 1 到 20 之间的整数");
	}
	const difficulty = record.difficulty;
	if (
		typeof difficulty !== "number" ||
		!Number.isInteger(difficulty) ||
		difficulty < 1 ||
		difficulty > 20
	) {
		fail(path, "result.difficulty 必须是 1 到 20 之间的整数");
	}
	const success = record.success;
	if (typeof success !== "boolean") {
		fail(path, "result.success 必须是布尔值");
	}
	if (success !== roll >= difficulty) {
		fail(path, "result.success 与 roll 和 difficulty 不一致");
	}
}

function validateMvu(path: readonly string[], rest: readonly string[]): void {
	if (rest.length === 0) {
		fail(path, "mvu 路径必须至少包含一个变量路径段");
	}
}

function requireEntityDeletion(
	path: readonly string[],
	diff: LedgerDiffInput,
	shape: string,
): void {
	if (diff.op === "set") {
		fail(path, `${shape} 只能删除，字段必须逐项写入`);
	}
}

function requireText(
	path: readonly string[],
	diff: LedgerDiffInput,
	field: string,
): void {
	if (diff.op === "delete") return;
	if (typeof diff.value !== "string" || diff.value.trim().length === 0) {
		fail(path, `${field} 必须是非空字符串`);
	}
}

function requireStringArray(
	path: readonly string[],
	diff: LedgerDiffInput,
	field: string,
): void {
	if (diff.op === "delete") return;
	if (!Array.isArray(diff.value)) {
		fail(path, `${field} 必须是字符串数组`);
	}
	for (let index = 0; index < diff.value.length; index += 1) {
		const item = diff.value[index];
		if (typeof item !== "string" || item.trim().length === 0) {
			fail(path, `${field}[${index}] 必须是非空字符串`);
		}
	}
}

function requireEnum<T extends string>(
	path: readonly string[],
	diff: LedgerDiffInput,
	field: string,
	allowed: readonly T[],
): void {
	if (diff.op === "delete") return;
	if (
		typeof diff.value !== "string" ||
		!(allowed as readonly string[]).includes(diff.value)
	) {
		fail(path, `${field} 只能是 ${allowed.join("、")}`);
	}
}

function requireEnumValue(
	value: Record<string, unknown>,
	field: string,
	allowed: readonly string[],
	path: readonly string[],
): void {
	const candidate = value[field];
	if (typeof candidate !== "string" || !allowed.includes(candidate)) {
		fail(path, `${field} 只能是 ${allowed.join("、")}`);
	}
}

function requireObjectText(
	value: Record<string, unknown>,
	field: string,
	label: string,
): void {
	const candidate = value[field];
	if (typeof candidate !== "string" || candidate.trim().length === 0) {
		throw new Error(`${label}.${field} 必须是非空字符串`);
	}
}

function validateSource(
	path: readonly string[],
	source: string | undefined,
): void {
	if (source === undefined) return;
	if (!includes(LEDGER_SOURCES, source)) {
		fail(
			path,
			`source 只能是 ${LEDGER_SOURCES.join("、")}，收到 ${JSON.stringify(source)}`,
		);
	}
}

function validateStoryTime(
	path: readonly string[],
	storyTime: StoryTime | null | undefined,
): void {
	if (storyTime === undefined || storyTime === null) return;
	const label = `台账路径 ${pathLabel(path)} 的 storyTime`;
	const record = assertPlainObject(storyTime, label);
	rejectUnknownKeys(record, ["start", "end"], label);
	requireStoryTimeBound(path, record.start, "start");
	requireStoryTimeBound(path, record.end, "end");
}

function requireStoryTimeBound(
	path: readonly string[],
	value: unknown,
	field: "start" | "end",
): void {
	if (value === undefined || value === null) return;
	if (typeof value !== "string" || value.trim().length === 0) {
		fail(path, `storyTime.${field} 必须是非空字符串或 null`);
	}
}

function includes<T extends string>(
	values: readonly T[],
	value: string,
): value is T {
	return (values as readonly string[]).includes(value);
}

function fail(path: readonly string[] | undefined, message: string): never {
	throw new Error(`台账路径 ${pathLabel(path)} 无效：${message}`);
}

function pathLabel(path: readonly string[] | undefined): string {
	if (!Array.isArray(path)) return String(path);
	return path.map((segment) => JSON.stringify(segment)).join(".");
}
