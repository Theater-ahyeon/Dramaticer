import {
	findLockingPrefix,
	isPathAllowedByPrefixes,
	isPathPrefix,
} from "../domain/edits.js";
import {
	LEDGER_NUMERIC_BOUNDS_KV_KEY,
	type LedgerNumericBoundsMap,
	type LedgerNumericClampEvent,
	assertLedgerNumericBoundsMap,
	clampLedgerNumericValue,
	matchLedgerNumericBound,
	parseLedgerNumericBounds,
	serializeLedgerNumericBounds,
} from "../domain/ledger-bounds.js";
import {
	bestEffortLedgerPath,
	readLedgerPathArray,
	readOptionalStoryTime,
} from "../domain/ledger-records.js";
import {
	LEDGER_WRITE_PRIORITIES,
	type LedgerSource,
	type LedgerWritePriority,
	type LedgerWriteScope,
} from "../domain/ledger.js";

export { bestEffortLedgerPath, readLedgerPathArray, readOptionalStoryTime };
import type {
	LedgerDiffsPort,
	MemoryRejectionRecord,
	PlayerEditsPort,
} from "../domain/ports.js";
import {
	type JsonObject,
	type JsonValue,
	assertJsonValue,
	isJsonObject,
} from "../json.js";
import { readStateValue } from "../state.js";
import type {
	NewStateDiff,
	StateDiff,
	StateDiffOp,
	StoryTime,
} from "../timeline.js";
import {
	VOLATILE_CHARACTER_FIELDS,
	type VolatileCharacterField,
	isLedgerNamespace,
	validateLedgerDiff,
} from "./schema.js";

const CORE_NATIVE_LEDGER_NAMESPACES: ReadonlySet<string> = new Set([
	"character",
	"relation",
	"item",
	"scene",
	"time",
	"clue",
	"knowledge",
	"userWill",
	"rule",
]);
export const LLM_EXTRACTOR_LEDGER_WRITERS: ReadonlySet<string> = new Set([
	"settle",
	"scene_log",
	"gap_pass",
]);
export const DROPPED_EXTERNAL_NAMESPACE_WRITE_CODE =
	"dropped_external_namespace_write";
export const EXTERNAL_CARD_VAR_DROP_REASON =
	"dropped_external_namespace_write：外部卡片变量命名空间仅由确定性卡片插件写入，LLM 后台抽取器写入已丢弃";

export function isExternalCardVariablePath(path: readonly string[]): boolean {
	const ns = path[0];
	return (
		typeof ns === "string" &&
		isLedgerNamespace(ns) &&
		!CORE_NATIVE_LEDGER_NAMESPACES.has(ns)
	);
}

export function isLlmExtractorLedgerWriter(writer: string): boolean {
	return LLM_EXTRACTOR_LEDGER_WRITERS.has(writer);
}

export interface LedgerGatewayStore {
	readonly ports: {
		readonly ledgerDiffs: LedgerDiffsPort;
		readonly playerEdits: PlayerEditsPort;
	};
	recordMemoryRejection?(input: MemoryRejectionRecord): void;
}

export type GuardedLedgerRejectionCode =
	| "player_lock"
	| "scope_violation"
	| "priority_conflict"
	| "validation"
	| "dropped_external_namespace_write";

export interface GuardedLedgerProposal {
	readonly nodeId?: string;
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	readonly value?: unknown;
	readonly reason?: string | null;
	readonly storyTime?: StoryTime | null;
	readonly confidence?: number | null;
	readonly priority?: LedgerWritePriority;
	readonly source?: LedgerSource;
	readonly allowedPrefixes?: readonly string[];
	readonly writer?: string;
}

export interface GuardedLedgerRejection {
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	readonly value?: unknown;
	readonly priority: LedgerWritePriority;
	readonly source: LedgerSource;
	readonly writer: string;
	readonly code: GuardedLedgerRejectionCode;
	readonly reason: string;
	readonly lockingPrefix?: readonly string[];
	readonly winnerPriority?: LedgerWritePriority;
}

export interface GuardedLedgerCommitOptions extends LedgerWriteScope {
	readonly storyId: string;
	readonly nodeId?: string;
	readonly priority?: LedgerWritePriority;
	readonly source?: LedgerSource;
	readonly writer?: string;
	readonly proposals: readonly GuardedLedgerProposal[];
	readonly recordRejections?: boolean;
	readonly onRejection?: (rejection: GuardedLedgerRejection) => void;
	readonly numericBounds?: LedgerNumericBoundsMap;
	readonly previousSnapshots?: ReadonlyMap<string, JsonObject>;
	readonly onClamp?: (event: LedgerNumericClampEvent) => void;
}

export interface GuardedLedgerCommitResult {
	readonly accepted: readonly StateDiff[];
	readonly rejected: readonly GuardedLedgerRejection[];
	readonly clamped: readonly LedgerNumericClampEvent[];
}

export interface LedgerBoundsKvStore {
	getStoryValue(storyId: string, key: string): JsonValue | null;
	setStoryValue(storyId: string, key: string, value: JsonValue | null): void;
}

export function readStoryLedgerNumericBounds(
	store: Pick<LedgerBoundsKvStore, "getStoryValue">,
	storyId: string,
): LedgerNumericBoundsMap {
	return parseLedgerNumericBounds(
		store.getStoryValue(storyId, LEDGER_NUMERIC_BOUNDS_KV_KEY),
	);
}

export function writeStoryLedgerNumericBounds(
	store: Pick<LedgerBoundsKvStore, "setStoryValue">,
	storyId: string,
	bounds: LedgerNumericBoundsMap,
): LedgerNumericBoundsMap {
	const validated = assertLedgerNumericBoundsMap(bounds);
	const serialized = serializeLedgerNumericBounds(validated);
	store.setStoryValue(
		storyId,
		LEDGER_NUMERIC_BOUNDS_KV_KEY,
		Object.keys(serialized).length === 0 ? null : serialized,
	);
	return validated;
}

export interface VolatileFieldProposal {
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	readonly value?: unknown;
}

const PRIORITY_RANK: Readonly<Record<LedgerWritePriority, number>> = {
	player_lock: 0,
	player_edit: 1,
	rule_extension: 2,
	background_settler: 3,
};
const VOLATILE_FIELD_SET: ReadonlySet<string> = new Set(
	VOLATILE_CHARACTER_FIELDS,
);

export function ledgerPriorityRank(priority: LedgerWritePriority): number {
	return PRIORITY_RANK[priority];
}

export function isVolatileCharacterField(
	field: string,
): field is VolatileCharacterField {
	return VOLATILE_FIELD_SET.has(field);
}

interface ResolvedProposal {
	readonly index: number;
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	readonly value?: unknown;
	readonly reason: string | null;
	readonly storyTime: StoryTime | null;
	readonly confidence: number | null;
	readonly priority: LedgerWritePriority;
	readonly source: LedgerSource;
	readonly writer: string;
}

/** 唯一受守台账落盘网关（§2.2、I12、I16）：写域隔离、D10 外部命名空间拦截、schema 校验、玩家锁否决、优先级仲裁与数值护栏。 */
export function commitGuardedLedgerWrites(
	store: LedgerGatewayStore,
	options: GuardedLedgerCommitOptions,
): GuardedLedgerCommitResult {
	if (options.proposals.length === 0) {
		return { accepted: [], rejected: [], clamped: [] };
	}
	const lockedByNode = new Map<string, readonly (readonly string[])[]>();
	const playerPathsByNode = new Map<string, readonly (readonly string[])[]>();
	const rejected: GuardedLedgerRejection[] = [];
	const candidates: ResolvedProposal[] = [];

	const getLocked = (nodeId: string) => {
		let paths = lockedByNode.get(nodeId);
		if (paths === undefined) {
			paths = store.ports.playerEdits.listLockedStatePaths(
				options.storyId,
				nodeId,
			);
			lockedByNode.set(nodeId, paths);
		}
		return paths;
	};
	const getPlayerPaths = (nodeId: string) => {
		let paths = playerPathsByNode.get(nodeId);
		if (paths === undefined) {
			paths = store.ports.ledgerDiffs
				.getStateDiffs(nodeId)
				.filter((d) => d.source === "player")
				.map((d) => d.path);
			playerPathsByNode.set(nodeId, paths);
		}
		return paths;
	};

	for (const [index, proposal] of options.proposals.entries()) {
		const nodeId = proposal.nodeId ?? options.nodeId;
		if (typeof nodeId !== "string" || nodeId.trim().length === 0) {
			throw new Error(`受守台账写入[${index}] 缺少 nodeId`);
		}
		const priority = resolvePriority(
			proposal.priority ?? options.priority,
			proposal.source ?? options.source,
		);
		const source =
			proposal.source ?? options.source ?? defaultSourceForPriority(priority);
		const writer = proposal.writer ?? options.writer ?? source;
		const op: StateDiffOp = proposal.op === "delete" ? "delete" : "set";
		const baseMeta = {
			nodeId,
			op,
			...(op === "set" ? { value: proposal.value } : {}),
			priority,
			source,
			writer,
		};
		const reject = (
			path: readonly string[],
			code: GuardedLedgerRejectionCode,
			reason: string,
			extra?: Pick<GuardedLedgerRejection, "lockingPrefix" | "winnerPriority">,
		) => rejected.push({ ...baseMeta, ...extra, path, code, reason });

		let path: readonly string[];
		try {
			path = readLedgerPathArray(proposal.path, `写入[${index}].path`);
			if (proposal.op !== "set" && proposal.op !== "delete") {
				throw new Error(
					`写入[${index}].op 只能是 set 或 delete，收到 ${String(proposal.op)}`,
				);
			}
			if (proposal.op === "delete" && proposal.value !== undefined) {
				throw new Error(`写入[${index}] 的 delete 不能带 value`);
			}
			if (proposal.op === "set")
				assertJsonValue(proposal.value, `写入[${index}] 的值`);
		} catch (error) {
			reject(bestEffortLedgerPath(proposal), "validation", errorMessage(error));
			continue;
		}

		const scopeError = findScopeViolation(path, [
			options.allowedPrefixes,
			proposal.allowedPrefixes,
		]);
		if (scopeError !== null) {
			reject(
				path,
				"scope_violation",
				`写入路径 ${path.join(".")} 超出允许写域前缀 ${JSON.stringify(scopeError)}，${writer} 的写入被拒绝`,
			);
			continue;
		}
		if (
			isLlmExtractorLedgerWriter(writer) &&
			isExternalCardVariablePath(path)
		) {
			reject(
				path,
				DROPPED_EXTERNAL_NAMESPACE_WRITE_CODE,
				`${EXTERNAL_CARD_VAR_DROP_REASON}（writer=${writer}，path=${path.join(".")}）`,
			);
			continue;
		}

		try {
			validateLedgerDiff({
				path,
				op: proposal.op,
				...(proposal.op === "set" ? { value: proposal.value } : {}),
				storyTime: proposal.storyTime,
				source,
				confidence: proposal.confidence,
			});
		} catch (error) {
			reject(path, "validation", errorMessage(error));
			continue;
		}

		if (ledgerPriorityRank(priority) > PRIORITY_RANK.player_lock) {
			const lockingPrefix = findLockingPrefix(path, getLocked(nodeId));
			if (lockingPrefix !== null) {
				reject(
					path,
					"player_lock",
					`与玩家锁定的事实 ${lockingPrefix.join(".")} 冲突，${writer} 的写入被拒绝`,
					{ lockingPrefix },
				);
				continue;
			}
		}

		if (ledgerPriorityRank(priority) > PRIORITY_RANK.player_edit) {
			const editPrefix = findLockingPrefix(path, getPlayerPaths(nodeId));
			if (editPrefix !== null) {
				reject(
					path,
					"priority_conflict",
					`与本楼层玩家手动编辑 ${editPrefix.join(".")} 冲突（player_edit > ${priority}），${writer} 的写入被拒绝`,
					{ winnerPriority: "player_edit" },
				);
				continue;
			}
		}

		candidates.push({
			...baseMeta,
			index,
			path,
			reason: proposal.reason ?? null,
			storyTime: proposal.storyTime ?? null,
			confidence: proposal.confidence ?? null,
		});
	}

	const winners = arbitrateBatchPriority(candidates, rejected);
	const bounds =
		options.numericBounds ??
		store.ports.ledgerDiffs.getLedgerNumericBounds?.(options.storyId) ??
		{};
	const hasBounds = Object.keys(bounds).length > 0;
	const prevSnapshotCache = new Map<string, JsonObject>();
	const getPreviousSnapshot = (nodeId: string): JsonObject => {
		const cached = prevSnapshotCache.get(nodeId);
		if (cached !== undefined) return cached;
		const provided = options.previousSnapshots?.get(nodeId);
		const resolved =
			provided ??
			store.ports.ledgerDiffs.getPreviousStateSnapshot?.(nodeId)?.state ??
			{};
		prevSnapshotCache.set(nodeId, resolved);
		return resolved;
	};
	const clamped: LedgerNumericClampEvent[] = [];
	const recordClamp =
		options.recordRejections !== false &&
		store.recordMemoryRejection !== undefined
			? (rec: MemoryRejectionRecord) => store.recordMemoryRejection?.(rec)
			: undefined;
	const diffs: NewStateDiff[] = winners.map((item) => {
		const clampedResult =
			hasBounds &&
			item.op === "set" &&
			ledgerPriorityRank(item.priority) > PRIORITY_RANK.player_edit
				? applyNumericClampIfMatched({
						storyId: options.storyId,
						nodeId: item.nodeId,
						path: item.path,
						value: item.value,
						reason: item.reason,
						writer: item.writer,
						bounds,
						getPreviousSnapshot: () => getPreviousSnapshot(item.nodeId),
						recordMemoryRejection: recordClamp,
						onClamp: (ev) => {
							clamped.push(ev);
							options.onClamp?.(ev);
							store.ports.ledgerDiffs.notifyLedgerClamp?.(ev);
						},
					})
				: null;
		const common = {
			storyId: options.storyId,
			nodeId: item.nodeId,
			path: item.path,
			reason: clampedResult ? clampedResult.reason : item.reason,
			source: item.source,
			storyTime: item.storyTime,
			confidence: item.confidence,
		};
		return item.op === "set"
			? {
					...common,
					op: "set",
					value: clampedResult ? clampedResult.value : item.value,
				}
			: { ...common, op: "delete" };
	});
	for (const rejection of rejected) {
		options.onRejection?.(rejection);
		if (
			options.recordRejections !== false &&
			rejection.code !== "validation" &&
			store.recordMemoryRejection !== undefined
		) {
			store.recordMemoryRejection({
				storyId: options.storyId,
				nodeId: rejection.nodeId,
				kind:
					rejection.code === DROPPED_EXTERNAL_NAMESPACE_WRITE_CODE
						? DROPPED_EXTERNAL_NAMESPACE_WRITE_CODE
						: "state",
				text: `${rejection.path.join(".")} ← ${rejection.op === "set" ? formatRejectedValue(rejection.value) : "删除"}`,
				reason: rejection.reason,
			});
		}
	}
	const accepted =
		diffs.length === 0 ? [] : store.ports.ledgerDiffs.appendStateDiffs(diffs);
	return { accepted, rejected, clamped };
}

function applyNumericClampIfMatched(input: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly value: unknown;
	readonly reason: string | null | undefined;
	readonly writer: string;
	readonly bounds: LedgerNumericBoundsMap;
	readonly getPreviousSnapshot: () => JsonObject;
	readonly recordMemoryRejection?: (record: MemoryRejectionRecord) => void;
	readonly onClamp: (event: LedgerNumericClampEvent) => void;
}): { readonly value: number; readonly reason: string } | null {
	if (typeof input.value !== "number" || !Number.isFinite(input.value))
		return null;
	const matched = matchLedgerNumericBound(input.path, input.bounds);
	if (matched === null) return null;
	const prevRaw = readStateValue(input.getPreviousSnapshot(), input.path);
	const prevNumber =
		typeof prevRaw === "number" && Number.isFinite(prevRaw)
			? prevRaw
			: undefined;
	const outcome = clampLedgerNumericValue({
		path: input.path,
		proposedValue: input.value,
		previousValue: prevNumber,
		pattern: matched.pattern,
		bound: matched.bound,
	});
	if (!outcome.clamped || outcome.reason === null) return null;
	const event: LedgerNumericClampEvent = {
		nodeId: input.nodeId,
		path: input.path,
		pattern: matched.pattern,
		originalValue: input.value,
		clampedValue: outcome.value,
		previousValue: prevNumber ?? null,
		bound: matched.bound,
		writer: input.writer,
		reason: outcome.reason,
	};
	input.onClamp(event);
	input.recordMemoryRejection?.({
		storyId: input.storyId,
		nodeId: input.nodeId,
		kind: "state_clamp",
		text: `${input.path.join(".")} ← ${event.originalValue} → ${event.clampedValue}`,
		reason: outcome.reason,
	});
	const nextReason =
		input.reason === undefined || input.reason === null || input.reason === ""
			? outcome.reason
			: `${input.reason}；${outcome.reason}`;
	return { value: outcome.value, reason: nextReason };
}

/** 对单楼模型直接产出的 `NewStateDiff` 列表执行与结算网关一致的 0-LLM 数值护栏钳制。 */
export function clampStateDiffInputs(
	ledgerDiffs: Pick<
		LedgerDiffsPort,
		"getLedgerNumericBounds" | "getPreviousStateSnapshot"
	>,
	input: {
		readonly storyId: string;
		readonly nodeId: string;
		readonly writer: string;
		readonly diffs: readonly NewStateDiff[];
		readonly numericBounds?: LedgerNumericBoundsMap;
		readonly recordMemoryRejection?: (record: MemoryRejectionRecord) => void;
	},
): {
	readonly diffs: NewStateDiff[];
	readonly clamped: readonly LedgerNumericClampEvent[];
} {
	if (input.diffs.length === 0) return { diffs: [], clamped: [] };
	const bounds =
		input.numericBounds ??
		ledgerDiffs.getLedgerNumericBounds?.(input.storyId) ??
		{};
	if (Object.keys(bounds).length === 0) {
		return { diffs: [...input.diffs], clamped: [] };
	}
	let previousSnapshot: JsonObject | null = null;
	const getPreviousSnapshot = (): JsonObject => {
		previousSnapshot ??=
			ledgerDiffs.getPreviousStateSnapshot?.(input.nodeId)?.state ?? {};
		return previousSnapshot;
	};
	const clamped: LedgerNumericClampEvent[] = [];
	const out = input.diffs.map((diff) => {
		if (diff.source === "player" || diff.op !== "set") return diff;
		const res = applyNumericClampIfMatched({
			storyId: input.storyId,
			nodeId: diff.nodeId,
			path: diff.path,
			value: diff.value,
			reason: diff.reason,
			writer: input.writer,
			bounds,
			getPreviousSnapshot,
			recordMemoryRejection: input.recordMemoryRejection,
			onClamp: (ev) => clamped.push(ev),
		});
		return res === null
			? diff
			: { ...diff, value: res.value, reason: res.reason };
	});
	return { diffs: out, clamped };
}

export function diffVolatileFieldOverwrites<T extends VolatileFieldProposal>(
	previousSnapshot: JsonObject,
	proposals: readonly T[],
): T[] {
	const result: T[] = [];
	for (const p of proposals) {
		const { path, op } = p;
		const field = path[0] === "character" && path.length >= 3 ? path[2] : null;
		if (field === null || !isVolatileCharacterField(field)) {
			result.push(p);
			continue;
		}
		if (path.length === 3 && field === "injuries" && op === "set") {
			const prev = readStateValue(previousSnapshot, path);
			if (isNonEmptyStringMap(p.value))
				appendKeyedInjuriesDiff(result, prev, p, p.value);
			else if (!jsonDeepEqual(prev, p.value)) result.push(p);
			continue;
		}
		if (path.length === 3 || (path.length === 4 && field === "injuries")) {
			const prev = readStateValue(previousSnapshot, path);
			if (op === "delete" ? prev !== undefined : !jsonDeepEqual(prev, p.value))
				result.push(p);
			continue;
		}
		result.push(p);
	}
	return result;
}

function arbitrateBatchPriority(
	candidates: readonly ResolvedProposal[],
	rejected: GuardedLedgerRejection[],
): ResolvedProposal[] {
	const byNode = new Map<string, ResolvedProposal[]>();
	for (const c of candidates) {
		const list = byNode.get(c.nodeId);
		if (list === undefined) byNode.set(c.nodeId, [c]);
		else list.push(c);
	}
	const winners: ResolvedProposal[] = [];
	for (const list of byNode.values()) {
		for (const c of list) {
			const rank = ledgerPriorityRank(c.priority);
			let winner: ResolvedProposal | null = null;
			for (const o of list) {
				if (
					o === c ||
					(!isPathPrefix(c.path, o.path) && !isPathPrefix(o.path, c.path))
				)
					continue;
				const oRank = ledgerPriorityRank(o.priority);
				if (
					oRank < rank &&
					(winner === null || oRank < ledgerPriorityRank(winner.priority))
				) {
					winner = o;
				}
			}
			if (winner !== null) {
				rejected.push({
					nodeId: c.nodeId,
					path: c.path,
					op: c.op,
					...(c.op === "set" ? { value: c.value } : {}),
					priority: c.priority,
					source: c.source,
					writer: c.writer,
					code: "priority_conflict",
					winnerPriority: winner.priority,
					reason: `与同楼层更高优先级写入（${winner.priority} > ${c.priority}）冲突，${c.writer} 的写入被拒绝`,
				});
			} else {
				winners.push(c);
			}
		}
	}
	return winners.sort((l, r) => l.index - r.index);
}

function appendKeyedInjuriesDiff<T extends VolatileFieldProposal>(
	result: T[],
	prev: unknown,
	proposal: T,
	nextMap: Readonly<Record<string, string>>,
): void {
	const prevObj = isJsonObject(prev) ? prev : null;
	if (Array.isArray(prev)) {
		result.push({ ...proposal, op: "delete", value: undefined });
	} else if (prevObj !== null) {
		for (const slug of Object.keys(prevObj).sort()) {
			if (!Object.hasOwn(nextMap, slug)) {
				result.push({
					...proposal,
					path: [...proposal.path, slug],
					op: "delete",
					value: undefined,
				});
			}
		}
	}
	for (const slug of Object.keys(nextMap).sort()) {
		if (prevObj === null || prevObj[slug] !== nextMap[slug]) {
			result.push({
				...proposal,
				path: [...proposal.path, slug],
				op: "set",
				value: nextMap[slug],
			});
		}
	}
}

function findScopeViolation(
	path: readonly string[],
	scopes: readonly (readonly string[] | undefined)[],
): readonly string[] | null {
	return (
		scopes.find((s) => s !== undefined && !isPathAllowedByPrefixes(path, s)) ??
		null
	);
}

function resolvePriority(
	priority: LedgerWritePriority | undefined,
	source: LedgerSource | undefined,
): LedgerWritePriority {
	if (priority !== undefined) {
		if (!(LEDGER_WRITE_PRIORITIES as readonly string[]).includes(priority)) {
			throw new Error(`未知台账写入优先级：${String(priority)}`);
		}
		return priority;
	}
	return source === "player" ? "player_edit" : "background_settler";
}

function defaultSourceForPriority(priority: LedgerWritePriority): LedgerSource {
	return priority === "player_lock" || priority === "player_edit"
		? "player"
		: "settler";
}

function isNonEmptyStringMap(
	value: unknown,
): value is Readonly<Record<string, string>> {
	return (
		isJsonObject(value) &&
		Object.entries(value).every(
			([k, v]) =>
				k.trim().length > 0 && typeof v === "string" && v.trim().length > 0,
		)
	);
}

function jsonDeepEqual(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (typeof left !== typeof right || left === null || right === null)
		return false;
	if (Array.isArray(left) && Array.isArray(right)) {
		return (
			left.length === right.length &&
			left.every((item, i) => jsonDeepEqual(item, right[i]))
		);
	}
	if (isJsonObject(left) && isJsonObject(right)) {
		const keys = Object.keys(left);
		return (
			keys.length === Object.keys(right).length &&
			keys.every(
				(k) => Object.hasOwn(right, k) && jsonDeepEqual(left[k], right[k]),
			)
		);
	}
	return false;
}

function formatRejectedValue(value: unknown): string {
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}
function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
