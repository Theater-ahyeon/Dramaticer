import { findLockingPrefix } from "../domain/edits.js";
import { quoteMatches } from "../domain/quote.js";
import { SECRET_LEAK_REASON } from "../domain/scene-log.js";
import {
	type EntityKind,
	type NewEntityInput,
	normalizeEntityName,
} from "../entity.js";
import {
	type JsonObject,
	assertPlainObject,
	isJsonObject,
	rejectUnknownKeys,
} from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import {
	EXTERNAL_CARD_VAR_DROP_REASON,
	type GuardedLedgerProposal,
	bestEffortLedgerPath,
	diffVolatileFieldOverwrites,
	isExternalCardVariablePath,
	readLedgerPathArray,
	readOptionalStoryTime,
} from "./gateway.js";
import {
	CLUE_STATUSES,
	assertLedgerConfidence,
	validateLedgerDiff,
} from "./schema.js";
import {
	type FloorProposals,
	type SettlerProposal,
	type WindowFloor,
	readSettlementFloorProse,
} from "./settle-prompt.js";
import type { LedgerRepair } from "./settlement.js";

/** 线索状态的常见写法到允许取值的映射；只用于改写，不改写就无法通过校验。 */
const CLUE_STATUS_ALIASES: Readonly<Record<string, string>> = {
	opened: "open",
	开启: "open",
	未兑现: "open",
	progressing: "progress",
	推进: "progress",
	进行中: "progress",
	closed: "closed",
	兑现: "fulfilled",
	已兑现: "fulfilled",
	完成: "fulfilled",
};

const DIFF_FIELDS = [
	"path",
	"op",
	"value",
	"reason",
	"confidence",
	"storyTime",
	"sourceQuote",
];

/** 人物、地点、物品名称的规范写法；键是类别与规范化名称。 */
export type EntityCanonicalNames = ReadonlyMap<string, string>;

export interface EntityResolution {
	readonly canonical: EntityCanonicalNames;
	/** 本窗口出现两次以上或被正文模型直接写入的名称，立即建档。 */
	readonly promoted: readonly NewEntityInput[];
}

export interface ConflictFact {
	readonly path: readonly string[];
	readonly reason: string;
	readonly diff: SettlerProposal["diff"];
}

export interface SettledFloor {
	readonly nodeId: string;
	readonly diffs: readonly GuardedLedgerProposal[];
	/** 本楼层已有的不合格台账写入，写入前删除。 */
	readonly deleteIds: readonly number[];
	readonly repairs: readonly LedgerRepair[];
	/** 与最近原文冲突、没有写进台账的提案；逐条转成待审变更卡。 */
	readonly conflictFacts: readonly ConflictFact[];
	/** 本楼层整条被拒绝时不写拍状态。 */
	readonly rejected: boolean;
	/** 没有模型条目时为 null，此时也不写拍状态。 */
	readonly beatCompleted: boolean | null;
}

interface EntityOccurrence {
	readonly kind: EntityKind;
	readonly name: string;
	readonly nodeId: string;
	readonly modelDirect: boolean;
}

/**
 * 把窗口里人物、地点、物品的名称对照实体与别名表：已建档的名称换成实体
 * 的规范写法；没建档的名称只出现一次时记入候选，出现两次以上或被正文
 * 模型直接写入时立即建档。
 */
export function resolveWindowEntities(
	store: Pick<StoryStore, "resolveEntities">,
	storyId: string,
	floors: readonly WindowFloor[],
	proposals: ReadonlyMap<string, FloorProposals>,
): EntityResolution {
	const occurrences: EntityOccurrence[] = [];
	const pushRefs = (
		path: readonly string[],
		nodeId: string,
		modelDirect: boolean,
	) => {
		for (const ref of entityReferences(path)) {
			occurrences.push({
				kind: ref.kind,
				name: path[ref.index] as string,
				nodeId,
				modelDirect,
			});
		}
	};
	for (const floor of floors) {
		for (const covered of floor.covered) {
			if (covered.op === "set") pushRefs(covered.path, floor.nodeId, true);
		}
		for (const raw of proposals.get(floor.nodeId)?.diffs ?? []) {
			const path = proposalPathForResolution(raw);
			if (path !== null) pushRefs(path, floor.nodeId, false);
		}
	}
	const groups = new Map<string, EntityOccurrence[]>();
	for (const occ of occurrences) {
		if (normalizeEntityName(occ.name).length === 0) continue;
		const key = entityKey(occ.kind, occ.name);
		const group = groups.get(key);
		if (group === undefined) groups.set(key, [occ]);
		else group.push(occ);
	}
	const canonical = new Map<string, string>();
	const promoted: NewEntityInput[] = [];
	for (const [key, group] of groups) {
		const first = group[0] as EntityOccurrence;
		const known = store
			.resolveEntities(first.name, { storyId })
			.find((e) => e.kind === first.kind);
		if (known !== undefined) {
			canonical.set(key, known.name);
			continue;
		}
		canonical.set(key, first.name);
		const modelDirect = group.some((o) => o.modelDirect);
		if (modelDirect || group.length >= 2) {
			promoted.push({
				storyId,
				kind: first.kind,
				name: first.name,
				source: modelDirect ? "model" : "settler",
			});
		}
	}
	return { canonical, promoted };
}

function entityReferences(
	path: readonly string[],
): readonly { readonly kind: EntityKind; readonly index: number }[] {
	if (path[0] === "character" && path.length >= 2)
		return [{ kind: "character", index: 1 }];
	if (path[0] === "relation" && path.length >= 3) {
		return [
			{ kind: "character", index: 1 },
			{ kind: "character", index: 2 },
		];
	}
	if (path[0] === "item" && path.length >= 2)
		return [{ kind: "item", index: 1 }];
	if (path[0] === "scene" && path.length >= 3 && path[1] === "places") {
		return [{ kind: "location", index: 2 }];
	}
	return [];
}

function canonicalizePath(
	path: readonly string[],
	canonical: EntityCanonicalNames,
): string[] {
	const next = [...path];
	for (const ref of entityReferences(path)) {
		const name = canonical.get(entityKey(ref.kind, path[ref.index] as string));
		if (name !== undefined) next[ref.index] = name;
	}
	return next;
}

function entityKey(kind: EntityKind, name: string): string {
	return `${kind}\u0000${normalizeEntityName(name)}`;
}

function proposalPathForResolution(value: unknown): readonly string[] | null {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return null;
	const record = value as Record<string, unknown>;
	if (record.op !== "set") return null;
	const path = record.path;
	if (!Array.isArray(path) || path.length === 0) return null;
	return path.every((s) => typeof s === "string" && s.length > 0)
		? (path as readonly string[])
		: null;
}

/** 沿路径已经生效的知情条目，按知情者与 factId 去重。 */
export function collectKnowledgeFacts(snapshot: JsonObject): Set<string> {
	const facts = new Set<string>();
	const knowledge = snapshot.knowledge;
	if (!isJsonObject(knowledge)) return facts;
	for (const [knower, entries] of Object.entries(knowledge)) {
		if (!isJsonObject(entries)) continue;
		for (const entry of Object.values(entries)) {
			if (
				isJsonObject(entry) &&
				typeof entry.factId === "string" &&
				entry.factId.length > 0
			) {
				facts.add(`${knower}\u0000${entry.factId}`);
			}
		}
	}
	return facts;
}

function knowledgeFactKey(diff: SettlerProposal["diff"]): string | null {
	if (
		diff.op !== "set" ||
		diff.path[0] !== "knowledge" ||
		diff.path.length !== 3
	)
		return null;
	if (!isJsonObject(diff.value)) return null;
	const factId = diff.value.factId;
	return typeof factId === "string" && factId.length > 0
		? `${diff.path[1] as string}\u0000${factId}`
		: null;
}

/**
 * 把一个楼层的模型输出整理成待写入的 diff：本楼层已有的未锁写入跳过，
 * 祖先玩家锁交由统一受守结算网关按条拒绝并记录；该楼层任一条目格式非法时
 * 整条拒绝，其余楼层照常写入。冲突事实只记入修复。
 */
export function planFloor(
	floor: WindowFloor,
	proposals: FloorProposals | null,
	canonical: EntityCanonicalNames,
	knowledgeFacts: Set<string>,
	previousSnapshot: JsonObject,
	lockedPaths: readonly (readonly string[])[],
): SettledFloor {
	const diffs = proposals?.diffs ?? [];
	const covered = new Set(
		floor.covered.map((item) =>
			JSON.stringify(canonicalizePath(item.path, canonical)),
		),
	);
	const accepted = new Map<string, GuardedLedgerProposal>();
	const existingRepairs: LedgerRepair[] = floor.invalid.map((item) => ({
		path: item.path,
		action: "delete",
		reason: `本楼层已有的台账写入不合格：${item.reason}`,
	}));
	const conflictRepairs: LedgerRepair[] = (proposals?.conflicts ?? []).map(
		(conflict) => {
			const path = canonicalizePath(conflict.path, canonical);
			return {
				path,
				action: "conflict",
				reason: `最近楼层的原文与该事实冲突：${conflict.reason}`,
			};
		},
	);
	const conflictPaths = new Set(
		conflictRepairs.map((repair) => JSON.stringify(repair.path)),
	);
	const floorProse = readSettlementFloorProse(floor.raw);
	const conflicting = new Map<string, SettlerProposal["diff"]>();
	const droppedExternal: LedgerRepair[] = [];
	const rewrites: LedgerRepair[] = [];
	const rejections: LedgerRepair[] = [];
	if (proposals?.beatCompletedError != null) {
		rejections.push({
			path: ["-"],
			action: "delete",
			reason: proposals.beatCompletedError,
		});
	}
	for (const [index, raw] of diffs.entries()) {
		const label = `楼层 ${floor.nodeId} 的 diffs[${index}]`;
		let proposal: SettlerProposal;
		try {
			proposal = readProposal(raw, label);
		} catch (error) {
			rejections.push({
				path: bestEffortLedgerPath(raw),
				action: "delete",
				reason: error instanceof Error ? error.message : String(error),
			});
			continue;
		}
		const canonicalPath = canonicalizePath(proposal.diff.path, canonical);
		const expanded = diffVolatileFieldOverwrites(previousSnapshot, [
			{ ...proposal.diff, path: canonicalPath },
		]);
		for (const item of expanded) {
			const path = item.path;
			if (isExternalCardVariablePath(path)) {
				droppedExternal.push({
					path,
					action: "delete",
					reason: `${EXTERNAL_CARD_VAR_DROP_REASON}：${path.join(".")}`,
				});
				continue;
			}
			const key = JSON.stringify(path);
			const isLocked = findLockingPrefix(path, lockedPaths) !== null;
			if (!isLocked && covered.has(key)) continue;
			// 「谁得知了什么」必须在正文里有逐字出处，缺少或对不上即按泄密拒绝。
			if (
				path[0] === "knowledge" &&
				(item.sourceQuote === null ||
					!quoteMatches(floorProse, item.sourceQuote))
			) {
				rejections.push({
					path,
					action: "delete",
					reason: `${label}：${SECRET_LEAK_REASON}`,
				});
				continue;
			}
			try {
				const diff = rewriteClueStatus(item, rewrites);
				validateLedgerDiff({
					path: diff.path,
					op: diff.op,
					...(diff.op === "set" ? { value: diff.value } : {}),
					storyTime: diff.storyTime,
					source: "settler",
					confidence: diff.confidence,
				});
				if (conflictPaths.has(key)) {
					conflicting.set(key, diff);
					continue;
				}
				const knowledgeEntryKey = knowledgeFactKey(diff);
				if (knowledgeEntryKey !== null && !isLocked) {
					if (knowledgeFacts.has(knowledgeEntryKey)) continue;
					knowledgeFacts.add(knowledgeEntryKey);
				}
				const common = {
					nodeId: floor.nodeId,
					path: diff.path,
					reason: proposal.reason,
					source: "settler" as const,
					storyTime: diff.storyTime,
					confidence: diff.confidence,
				};
				accepted.set(
					key,
					diff.op === "set"
						? { ...common, op: "set", value: diff.value }
						: { ...common, op: "delete" },
				);
			} catch (error) {
				rejections.push({
					path,
					action: "delete",
					reason: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}
	const deleteIds = floor.invalid.map((item) => item.id);
	const conflictFacts: ConflictFact[] = conflictRepairs.flatMap((repair) => {
		const diff = conflicting.get(JSON.stringify(repair.path));
		if (diff === undefined) return [];
		return [{ path: repair.path, reason: repair.reason, diff }];
	});
	const beatCompleted = proposals === null ? null : proposals.beatCompleted;
	const rejected = rejections.length > 0;
	return {
		nodeId: floor.nodeId,
		diffs: rejected ? [] : [...accepted.values()],
		deleteIds,
		repairs: rejected
			? [
					...existingRepairs,
					...droppedExternal,
					...conflictRepairs,
					...rejections,
				]
			: [
					...existingRepairs,
					...droppedExternal,
					...rewrites,
					...conflictRepairs,
				],
		conflictFacts,
		rejected,
		beatCompleted,
	};
}

function readProposal(value: unknown, label: string): SettlerProposal {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, DIFF_FIELDS, label);
	const path = readLedgerPathArray(record.path, `${label}.path`);
	const op = record.op;
	if (op !== "set" && op !== "delete") {
		throw new Error(`${label}.op 只能是 set 或 delete，收到 ${String(op)}`);
	}
	if (op === "delete" && Object.hasOwn(record, "value"))
		throw new Error(`${label} 的 delete 不能带 value`);
	if (op === "set" && !Object.hasOwn(record, "value"))
		throw new Error(`${label} 的 set 必须带 value`);
	const confidence = assertLedgerConfidence(
		record.confidence,
		`${label}.confidence`,
	);
	if (confidence === null)
		throw new Error(`${label}.confidence 必须是 0 到 1 的数字`);
	return {
		diff: {
			path,
			op,
			value: op === "set" ? record.value : null,
			storyTime: readOptionalStoryTime(record.storyTime, `${label}.storyTime`),
			confidence,
			sourceQuote: readReason(record.sourceQuote, `${label}.sourceQuote`),
		},
		reason: readReason(record.reason, `${label}.reason`),
	};
}

function readReason(value: unknown, label: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || value.trim().length === 0)
		throw new Error(`${label} 必须是非空字符串`);
	return value;
}

/** 只把线索状态改写成允许取值；其他非法值留给校验拒绝。 */
function rewriteClueStatus(
	proposal: SettlerProposal["diff"],
	repairs: LedgerRepair[],
): SettlerProposal["diff"] {
	const { path, op, value } = proposal;
	if (
		op !== "set" ||
		path.length !== 3 ||
		path[0] !== "clue" ||
		path[2] !== "status"
	)
		return proposal;
	if (
		typeof value !== "string" ||
		(CLUE_STATUSES as readonly string[]).includes(value)
	)
		return proposal;
	const mapped = CLUE_STATUS_ALIASES[value];
	if (mapped === undefined) return proposal;
	repairs.push({
		path,
		action: "rewrite_status",
		reason: `线索状态 ${JSON.stringify(value)} 不在允许取值里，改写为 ${mapped}`,
	});
	return { ...proposal, value: mapped };
}
