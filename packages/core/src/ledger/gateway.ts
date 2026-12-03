import {
	findLockingPrefix,
	isPathAllowedByPrefixes,
	isPathPrefix,
} from "../domain/edits.js";
import {
	LEDGER_WRITE_PRIORITIES,
	type LedgerSource,
	type LedgerWritePriority,
	type LedgerWriteScope,
} from "../domain/ledger.js";
import type {
	LedgerDiffsPort,
	MemoryRejectionRecord,
	PlayerEditsPort,
} from "../domain/ports.js";
import {
	type JsonObject,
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
}

export interface GuardedLedgerCommitResult {
	readonly accepted: readonly StateDiff[];
	readonly rejected: readonly GuardedLedgerRejection[];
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
	if (options.proposals.length === 0) return { accepted: [], rejected: [] };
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

	const diffs: NewStateDiff[] = winners.map((item) => {
		const common = {
			storyId: options.storyId,
			nodeId: item.nodeId,
			path: item.path,
			reason: item.reason,
			source: item.source,
			storyTime: item.storyTime,
			confidence: item.confidence,
		};
		return item.op === "set"
			? { ...common, op: "set", value: item.value }
			: { ...common, op: "delete" };
	});
	const accepted =
		diffs.length === 0 ? [] : store.ports.ledgerDiffs.appendStateDiffs(diffs);
	return { accepted, rejected };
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

function readStoryTimeBound(value: unknown, label: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串或 null`);
	}
	return value;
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
