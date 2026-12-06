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
	assertPlainObject,
	isJsonObject,
	rejectUnknownKeys,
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
	validateLedgerDiff,
} from "./schema.js";

/**
 * 统一受守结算网关依赖的最小窄端口集合（零 StoryStore 依赖，避免引入环边）。
 * `StoryStore` 与事务作用域包装对象天然在结构上满足此契约。
 */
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
	| "validation";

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
	/** 可选显式传入的数值护栏规则；缺省时从当前故事配置自动读取。 */
	readonly numericBounds?: LedgerNumericBoundsMap;
	/** 可选预加载的父楼层快照（键为待写入的 nodeId），用于单轮最大变动幅校验。 */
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

/** 读取故事级 0-LLM 数值台账护栏规则表；未配置时返回空对象。 */
export function readStoryLedgerNumericBounds(
	store: Pick<LedgerBoundsKvStore, "getStoryValue">,
	storyId: string,
): LedgerNumericBoundsMap {
	return parseLedgerNumericBounds(
		store.getStoryValue(storyId, LEDGER_NUMERIC_BOUNDS_KV_KEY),
	);
}

/** 校验并保存故事级 0-LLM 数值台账护栏规则表；空对象表示清除全部约束。 */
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

/** 返回四级静态优先级序号（数值越小优先级越高）。 */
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

/**
 * 唯一受守台账落盘网关（§2.2、I12、I16）：
 * 1. 领域中性的前缀写域隔离（allowedPrefixes，零特定生态概念）；
 * 2. 统一 schema 校验（validateLedgerDiff）；
 * 3. 当前分支祖先路径 `player_edits` 玩家锁前缀含子树绝对否决；
 * 4. 四级静态优先级仲裁（player_lock > player_edit > rule_extension > background_settler）；
 * 5. 拒绝条目写入 `memory_rejections` 并返回结构化 `{ accepted, rejected }` 供 Trace 与修复记录消费。
 */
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
				.filter((diff) => diff.source === "player")
				.map((diff) => diff.path);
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
			if (proposal.op === "set") {
				assertJsonValue(proposal.value, `写入[${index}] 的值`);
			}
		} catch (error) {
			rejected.push({
				...baseMeta,
				path: bestEffortLedgerPath(proposal),
				code: "validation",
				reason: errorMessage(error),
			});
			continue;
		}

		const scopeError = findScopeViolation(path, [
			options.allowedPrefixes,
			proposal.allowedPrefixes,
		]);
		if (scopeError !== null) {
			rejected.push({
				...baseMeta,
				path,
				code: "scope_violation",
				reason: `写入路径 ${path.join(".")} 超出允许写域前缀 ${JSON.stringify(scopeError)}，${writer} 的写入被拒绝`,
			});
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
			rejected.push({
				...baseMeta,
				path,
				code: "validation",
				reason: errorMessage(error),
			});
			continue;
		}

		// 1 级：祖先路径玩家锁（路径前缀含子树与反向整对象覆写一律否决）。
		if (ledgerPriorityRank(priority) > PRIORITY_RANK.player_lock) {
			const lockingPrefix = findLockingPrefix(path, getLocked(nodeId));
			if (lockingPrefix !== null) {
				rejected.push({
					...baseMeta,
					path,
					code: "player_lock",
					lockingPrefix,
					reason: `与玩家锁定的事实 ${lockingPrefix.join(".")} 冲突，${writer} 的写入被拒绝`,
				});
				continue;
			}
		}

		// 2 级：同楼层已落盘的玩家手动编辑优先于规则扩展与后台结算器。
		if (ledgerPriorityRank(priority) > PRIORITY_RANK.player_edit) {
			const editPrefix = findLockingPrefix(path, getPlayerPaths(nodeId));
			if (editPrefix !== null) {
				rejected.push({
					...baseMeta,
					path,
					code: "priority_conflict",
					winnerPriority: "player_edit",
					reason: `与本楼层玩家手动编辑 ${editPrefix.join(".")} 冲突（player_edit > ${priority}），${writer} 的写入被拒绝`,
				});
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
	const diffs: NewStateDiff[] = winners.map((item) => {
		let value = item.value;
		let reason = item.reason;
		if (
			hasBounds &&
			item.op === "set" &&
			typeof value === "number" &&
			Number.isFinite(value) &&
			ledgerPriorityRank(item.priority) > PRIORITY_RANK.player_edit
		) {
			const matched = matchLedgerNumericBound(item.path, bounds);
			if (matched !== null) {
				const prevRaw = readStateValue(
					getPreviousSnapshot(item.nodeId),
					item.path,
				);
				const prevNumber =
					typeof prevRaw === "number" && Number.isFinite(prevRaw)
						? prevRaw
						: undefined;
				const outcome = clampLedgerNumericValue({
					path: item.path,
					proposedValue: value,
					previousValue: prevNumber,
					pattern: matched.pattern,
					bound: matched.bound,
				});
				if (outcome.clamped && outcome.reason !== null) {
					const clampEvent: LedgerNumericClampEvent = {
						nodeId: item.nodeId,
						path: item.path,
						pattern: matched.pattern,
						originalValue: value,
						clampedValue: outcome.value,
						previousValue: prevNumber ?? null,
						bound: matched.bound,
						writer: item.writer,
						reason: outcome.reason,
					};
					value = outcome.value;
					reason =
						reason === null || reason.length === 0
							? outcome.reason
							: `${reason}；${outcome.reason}`;
					clamped.push(clampEvent);
					options.onClamp?.(clampEvent);
					store.ports.ledgerDiffs.notifyLedgerClamp?.(clampEvent);
					if (
						options.recordRejections !== false &&
						store.recordMemoryRejection !== undefined
					) {
						store.recordMemoryRejection({
							storyId: options.storyId,
							nodeId: item.nodeId,
							kind: "state_clamp",
							text: `${item.path.join(".")} ← ${clampEvent.originalValue} → ${clampEvent.clampedValue}`,
							reason: outcome.reason,
						});
					}
				}
			}
		}
		const common = {
			storyId: options.storyId,
			nodeId: item.nodeId,
			path: item.path,
			reason,
			source: item.source,
			storyTime: item.storyTime,
			confidence: item.confidence,
		};
		return item.op === "set"
			? { ...common, op: "set", value }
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
				kind: "state",
				text: `${rejection.path.join(".")} ← ${rejection.op === "set" ? formatRejectedValue(rejection.value) : "删除"}`,
				reason: rejection.reason,
			});
		}
	}
	const accepted =
		diffs.length === 0 ? [] : store.ports.ledgerDiffs.appendStateDiffs(diffs);
	return { accepted, rejected, clamped };
}

/**
 * 对单楼模型直接产出的 `NewStateDiff` 列表执行与结算网关一致的 0-LLM 数值护栏钳制，
 * 供回合提交路径使用并产出结构化 `LedgerNumericClampEvent` 写入 Trace 与审计日志。
 */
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
	const getPrevious = (): JsonObject => {
		if (previousSnapshot === null) {
			previousSnapshot =
				ledgerDiffs.getPreviousStateSnapshot?.(input.nodeId)?.state ?? {};
		}
		return previousSnapshot;
	};
	const clamped: LedgerNumericClampEvent[] = [];
	const out: NewStateDiff[] = input.diffs.map((diff) => {
		if (
			diff.source === "player" ||
			diff.op !== "set" ||
			typeof diff.value !== "number" ||
			!Number.isFinite(diff.value)
		) {
			return diff;
		}
		const matched = matchLedgerNumericBound(diff.path, bounds);
		if (matched === null) return diff;
		const prevRaw = readStateValue(getPrevious(), diff.path);
		const prevNumber =
			typeof prevRaw === "number" && Number.isFinite(prevRaw)
				? prevRaw
				: undefined;
		const outcome = clampLedgerNumericValue({
			path: diff.path,
			proposedValue: diff.value,
			previousValue: prevNumber,
			pattern: matched.pattern,
			bound: matched.bound,
		});
		if (!outcome.clamped || outcome.reason === null) return diff;
		const event: LedgerNumericClampEvent = {
			nodeId: diff.nodeId,
			path: diff.path,
			pattern: matched.pattern,
			originalValue: diff.value,
			clampedValue: outcome.value,
			previousValue: prevNumber ?? null,
			bound: matched.bound,
			writer: input.writer,
			reason: outcome.reason,
		};
		clamped.push(event);
		input.recordMemoryRejection?.({
			storyId: input.storyId,
			nodeId: diff.nodeId,
			kind: "state_clamp",
			text: `${diff.path.join(".")} ← ${event.originalValue} → ${event.clampedValue}`,
			reason: outcome.reason,
		});
		const nextReason =
			diff.reason === undefined || diff.reason === null || diff.reason === ""
				? outcome.reason
				: `${diff.reason}；${outcome.reason}`;
		return { ...diff, value: outcome.value, reason: nextReason };
	});
	return { diffs: out, clamped };
}

/**
 * 后台易变角色状态域全量覆写差分器（§2.2）：
 * 对比后台结算器/场记给出的易变字段完整新值与上一楼快照，自动去重无变化写入，
 * 并将 `character.<id>.injuries` 的稳定键字典展开为精准叶字段 `set`/`delete`，
 * 防止旧伤势、旧衣着等易变字段叠加残留，同时保持单条 `injuries.<slug>` 独立锁粒度。
 */
export function diffVolatileFieldOverwrites<T extends VolatileFieldProposal>(
	previousSnapshot: JsonObject,
	proposals: readonly T[],
): T[] {
	const result: T[] = [];
	for (const proposal of proposals) {
		const { path, op } = proposal;
		const field = path[0] === "character" && path.length >= 3 ? path[2] : null;
		if (field === null || !isVolatileCharacterField(field)) {
			result.push(proposal);
			continue;
		}
		if (path.length === 3 && field === "injuries" && op === "set") {
			const prev = readStateValue(previousSnapshot, path);
			if (isNonEmptyStringMap(proposal.value)) {
				appendKeyedInjuriesDiff(result, prev, proposal, proposal.value);
				continue;
			}
			if (!jsonDeepEqual(prev, proposal.value)) result.push(proposal);
			continue;
		}
		if (path.length === 3 || (path.length === 4 && field === "injuries")) {
			const prev = readStateValue(previousSnapshot, path);
			if (
				op === "delete"
					? prev !== undefined
					: !jsonDeepEqual(prev, proposal.value)
			) {
				result.push(proposal);
			}
			continue;
		}
		result.push(proposal);
	}
	return result;
}

function arbitrateBatchPriority(
	candidates: readonly ResolvedProposal[],
	rejected: GuardedLedgerRejection[],
): ResolvedProposal[] {
	const byNode = new Map<string, ResolvedProposal[]>();
	for (const candidate of candidates) {
		const list = byNode.get(candidate.nodeId);
		if (list === undefined) byNode.set(candidate.nodeId, [candidate]);
		else list.push(candidate);
	}
	const winners: ResolvedProposal[] = [];
	for (const list of byNode.values()) {
		for (const candidate of list) {
			const rank = ledgerPriorityRank(candidate.priority);
			let winner: ResolvedProposal | null = null;
			for (const other of list) {
				if (other === candidate || !pathsOverlap(candidate.path, other.path)) {
					continue;
				}
				const otherRank = ledgerPriorityRank(other.priority);
				if (
					otherRank < rank &&
					(winner === null || otherRank < ledgerPriorityRank(winner.priority))
				) {
					winner = other;
				}
			}
			if (winner !== null) {
				rejected.push({
					nodeId: candidate.nodeId,
					path: candidate.path,
					op: candidate.op,
					...(candidate.op === "set" ? { value: candidate.value } : {}),
					priority: candidate.priority,
					source: candidate.source,
					writer: candidate.writer,
					code: "priority_conflict",
					winnerPriority: winner.priority,
					reason: `与同楼层更高优先级写入（${winner.priority} > ${candidate.priority}）冲突，${candidate.writer} 的写入被拒绝`,
				});
			} else {
				winners.push(candidate);
			}
		}
	}
	return winners.sort((left, right) => left.index - right.index);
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
	for (const scope of scopes) {
		if (scope !== undefined && !isPathAllowedByPrefixes(path, scope)) {
			return scope;
		}
	}
	return null;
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

function pathsOverlap(a: readonly string[], b: readonly string[]): boolean {
	return isPathPrefix(a, b) || isPathPrefix(b, a);
}

function isNonEmptyStringMap(
	value: unknown,
): value is Readonly<Record<string, string>> {
	if (!isJsonObject(value)) return false;
	for (const [key, entry] of Object.entries(value)) {
		if (key.trim().length === 0) return false;
		if (typeof entry !== "string" || entry.trim().length === 0) return false;
	}
	return true;
}

function jsonDeepEqual(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (typeof left !== typeof right || left === null || right === null) {
		return false;
	}
	if (Array.isArray(left) && Array.isArray(right)) {
		return (
			left.length === right.length &&
			left.every((item, idx) => jsonDeepEqual(item, right[idx]))
		);
	}
	if (isJsonObject(left) && isJsonObject(right)) {
		const keys = Object.keys(left);
		return (
			keys.length === Object.keys(right).length &&
			keys.every(
				(key) =>
					Object.hasOwn(right, key) && jsonDeepEqual(left[key], right[key]),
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
