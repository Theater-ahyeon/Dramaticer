import {
	type JsonObject,
	assertPlainObject,
	isJsonObject,
	rejectUnknownKeys,
} from "../json.js";

/** 故事级数值台账 0-LLM 护栏配置在 `story_kv` 中的键名（零 DDL 迁移，随故事包备份导出）。 */
export const LEDGER_NUMERIC_BOUNDS_KV_KEY = "ledger.numeric_bounds";

/**
 * 单个数值台账路径的可选确定性护栏约束（0-LLM）：
 * - `min` / `max`：硬性允许区间；
 * - `maxDeltaPerTurn`：相对上一楼层快照的单轮最大绝对变动幅（`>= 0`）。
 */
export interface LedgerNumericBound {
	readonly min?: number;
	readonly max?: number;
	readonly maxDeltaPerTurn?: number;
}

/**
 * 路径模式到数值护栏约束的映射。
 * 键使用点分隔路径，支持精确路径（如 `character.林雪.affection`、`mvu.hp`）
 * 或单段通配符 `*`（如 `character.*.hp`、`mvu.*.affection`）。
 */
export type LedgerNumericBoundsMap = Readonly<
	Record<string, LedgerNumericBound>
>;

/** 一次被 0-LLM 数值护栏自动钳制的记录，供结算记录、Trace 与审计日志消费。 */
export interface LedgerNumericClampEvent {
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly pattern: string;
	readonly originalValue: number;
	readonly clampedValue: number;
	readonly previousValue: number | null;
	readonly bound: LedgerNumericBound;
	readonly writer: string;
	readonly reason: string;
}

export interface MatchedLedgerNumericBound {
	readonly pattern: string;
	readonly bound: LedgerNumericBound;
}

export interface ClampLedgerNumericInput {
	readonly path: readonly string[];
	readonly proposedValue: number;
	readonly previousValue: number | undefined;
	readonly pattern: string;
	readonly bound: LedgerNumericBound;
}

export interface ClampLedgerNumericResult {
	readonly clamped: boolean;
	readonly value: number;
	readonly reason: string | null;
}

const BOUND_KEYS = ["min", "max", "maxDeltaPerTurn"] as const;

/** 校验单条数值护栏约束；要求至少包含 min、max 或 maxDeltaPerTurn 之一且区间合法。 */
export function assertLedgerNumericBound(
	value: unknown,
	label = "数值护栏规则",
): LedgerNumericBound {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, BOUND_KEYS, label);
	const min = readOptionalFiniteNumber(record.min, `${label}.min`);
	const max = readOptionalFiniteNumber(record.max, `${label}.max`);
	const maxDeltaPerTurn = readOptionalFiniteNumber(
		record.maxDeltaPerTurn,
		`${label}.maxDeltaPerTurn`,
	);
	if (min === undefined && max === undefined && maxDeltaPerTurn === undefined) {
		throw new Error(`${label} 至少需要设置 min、max 或 maxDeltaPerTurn 之一`);
	}
	if (min !== undefined && max !== undefined && min > max) {
		throw new Error(`${label} 的 min（${min}）不能大于 max（${max}）`);
	}
	if (maxDeltaPerTurn !== undefined && maxDeltaPerTurn < 0) {
		throw new Error(`${label}.maxDeltaPerTurn 不能为负数`);
	}
	return {
		...(min === undefined ? {} : { min }),
		...(max === undefined ? {} : { max }),
		...(maxDeltaPerTurn === undefined ? {} : { maxDeltaPerTurn }),
	};
}

/** 校验故事级数值护栏规则表；非法路径模式或非法边界直接抛错。 */
export function assertLedgerNumericBoundsMap(
	value: unknown,
	label = "数值护栏规则表",
): LedgerNumericBoundsMap {
	const record = assertPlainObject(value, label);
	const out: Record<string, LedgerNumericBound> = {};
	for (const [pattern, rawBound] of Object.entries(record)) {
		const trimmed = assertNumericBoundPattern(pattern, `${label} 的键`);
		out[trimmed] = assertLedgerNumericBound(rawBound, `${label}[${trimmed}]`);
	}
	return out;
}

/** 容错解析持久化的数值护栏规则表；忽略损坏或空条目，不阻断结算运行。 */
export function parseLedgerNumericBounds(
	value: unknown,
): LedgerNumericBoundsMap {
	if (!isJsonObject(value)) return {};
	const out: Record<string, LedgerNumericBound> = {};
	for (const [pattern, rawBound] of Object.entries(value)) {
		try {
			const trimmed = assertNumericBoundPattern(pattern, "数值护栏路径");
			out[trimmed] = assertLedgerNumericBound(rawBound, `数值护栏[${trimmed}]`);
		} catch {
			// 忽略历史或手工编辑损坏的单条规则，其余有效规则照常生效。
		}
	}
	return out;
}

/** 将数值护栏规则表转为可直接写入 `story_kv` 的纯 JSON 对象。 */
export function serializeLedgerNumericBounds(
	bounds: LedgerNumericBoundsMap,
): JsonObject {
	const out: Record<string, JsonObject> = {};
	for (const [pattern, bound] of Object.entries(bounds)) {
		const entry: Record<string, number> = {};
		if (bound.min !== undefined) entry.min = bound.min;
		if (bound.max !== undefined) entry.max = bound.max;
		if (bound.maxDeltaPerTurn !== undefined) {
			entry.maxDeltaPerTurn = bound.maxDeltaPerTurn;
		}
		out[pattern] = entry;
	}
	return out;
}

/**
 * 为一条台账路径匹配最具体的数值护栏规则：
 * 精确路径优先于通配 `*`；同段数通配按字面段数多者优先，再按模式字典序确定性决胜。
 */
export function matchLedgerNumericBound(
	path: readonly string[],
	bounds: LedgerNumericBoundsMap,
): MatchedLedgerNumericBound | null {
	let best: MatchedLedgerNumericBound | null = null;
	let bestLiterals = -1;
	for (const [pattern, bound] of Object.entries(bounds)) {
		const segments = pattern.split(".");
		if (segments.length !== path.length) continue;
		let literals = 0;
		let matched = true;
		for (let i = 0; i < segments.length; i += 1) {
			const seg = segments[i];
			if (seg === "*") continue;
			if (seg !== path[i]) {
				matched = false;
				break;
			}
			literals += 1;
		}
		if (!matched) continue;
		if (
			best === null ||
			literals > bestLiterals ||
			(literals === bestLiterals && pattern < best.pattern)
		) {
			best = { pattern, bound };
			bestLiterals = literals;
		}
	}
	return best;
}

/**
 * 确定性 0-LLM 数值钳制：
 * 先按 `maxDeltaPerTurn` 限制相对上一楼层的单轮变动幅，再按 `[min, max]` 裁剪硬边界，
 * 确保最终值绝不越过声明的硬上下限。
 */
export function clampLedgerNumericValue(
	input: ClampLedgerNumericInput,
): ClampLedgerNumericResult {
	const { path, proposedValue, previousValue, pattern, bound } = input;
	let next = proposedValue;
	const reasons: string[] = [];

	if (
		bound.maxDeltaPerTurn !== undefined &&
		typeof previousValue === "number" &&
		Number.isFinite(previousValue)
	) {
		const delta = next - previousValue;
		if (delta > bound.maxDeltaPerTurn) {
			next = previousValue + bound.maxDeltaPerTurn;
			reasons.push(
				`单轮增幅 ${formatDelta(delta)} 超过上限 ${bound.maxDeltaPerTurn}（上一楼为 ${previousValue}）`,
			);
		} else if (delta < -bound.maxDeltaPerTurn) {
			next = previousValue - bound.maxDeltaPerTurn;
			reasons.push(
				`单轮降幅 ${formatDelta(delta)} 超过上限 ${bound.maxDeltaPerTurn}（上一楼为 ${previousValue}）`,
			);
		}
	}

	if (bound.min !== undefined && next < bound.min) {
		next = bound.min;
		reasons.push(`低于下限 ${bound.min}`);
	}
	if (bound.max !== undefined && next > bound.max) {
		next = bound.max;
		reasons.push(`超过上限 ${bound.max}`);
	}

	if (Object.is(next, -0)) next = 0;

	if (reasons.length === 0 || next === proposedValue) {
		return { clamped: false, value: proposedValue, reason: null };
	}
	return {
		clamped: true,
		value: next,
		reason: `已按数值护栏规则（${pattern}）将 ${path.join(".")} 从 ${proposedValue} 钳制为 ${next}（${reasons.join("；")}）`,
	};
}

function assertNumericBoundPattern(pattern: string, label: string): string {
	const trimmed = pattern.trim();
	if (trimmed.length === 0) {
		throw new Error(`${label}不能为空`);
	}
	const segments = trimmed.split(".");
	for (const segment of segments) {
		if (segment.length === 0) {
			throw new Error(`${label} "${pattern}" 包含空路径段`);
		}
	}
	return trimmed;
}

function readOptionalFiniteNumber(
	value: unknown,
	label: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`${label} 必须是有限数字`);
	}
	return value;
}

function formatDelta(delta: number): string {
	const rounded = Math.round(delta * 1e6) / 1e6;
	return rounded > 0 ? `+${rounded}` : String(rounded);
}
