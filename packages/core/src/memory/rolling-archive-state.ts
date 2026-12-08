import { ROLLING_REVISION_KV_KEY } from "../domain/compiled-turn.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import type { TimelineNode } from "../timeline.js";
import type { TokenEstimator } from "../tokens.js";

export const ROLLING_ARCHIVE_JOB_KIND = "rolling_archive";
export const ROLLING_ARCHIVE_CONFIG_KV_KEY = "context.rolling_config";
export const ROLLING_ARCHIVES_KV_KEY = "memory.rolling_archives";
export const PENDING_CHAPTER_ARCHIVE_KV_KEY = "memory.pending_chapter_archive";

export const DEFAULT_ROLLING_H_MAX_TOKENS = 28_000;
export const DEFAULT_ROLLING_PREWARM_RATIO = 0.72;
export const DEFAULT_ROLLING_SWAP_RATIO = 0.85;
export const DEFAULT_ROLLING_HARD_CAP_RATIO = 0.95;
export const DEFAULT_ROLLING_SLICE_RATIO = 0.35;

export interface RollingArchiveConfig {
	readonly enabled: boolean;
	readonly hMaxTokens: number;
	readonly prewarmRatio: number;
	readonly swapRatio: number;
	readonly hardCapRatio: number;
	readonly archiveSliceRatio: number;
}

export interface RollingArchiveRecord {
	readonly seq: number;
	readonly id: string;
	readonly kind: "archive" | "truncated";
	readonly version: number;
	readonly supersedesId?: string;
	readonly startNodeId: string;
	readonly unarchivedStartNodeId?: string;
	readonly endNodeId: string;
	readonly ancestorPathHash: string;
	readonly content: string;
	readonly tokenCount: number;
	readonly createdAt: string;
}

export interface PendingChapterArchive {
	readonly id: string;
	readonly storyId: string;
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly unarchivedStartNodeId?: string;
	readonly anchorNodeId: string | null;
	readonly ancestorPathHash: string;
	readonly content: string;
	readonly tokenCount: number;
	readonly createdAt: string;
}

/** 窄存储端口：仅依赖故事 KV、路径读取与同步 UnitOfWork，避免引入 store/ 或 background/ 依赖。 */
export interface RollingArchiveStore {
	getStoryValue(storyId: string, key: string): JsonValue | null;
	setStoryValue(storyId: string, key: string, value: JsonValue | null): void;
	getPathToNode(nodeId: string): TimelineNode[];
	getPathToHead(storyId: string): TimelineNode[];
	getHeadState(storyId: string): {
		readonly storyId: string;
		readonly headNodeId: string | null;
		readonly headRevision: number;
	};
	listNodeMetadataForNodes?(
		nodeIds: readonly string[],
	): ReadonlyMap<string, { readonly turnKind?: string }>;
	readonly uow: {
		run<T>(fn: () => T): T;
	};
}

export interface RollingWindowOptions {
	readonly estimator?: TokenEstimator;
	/** 当前故事上下文总预算；未显式配置 `hMaxTokens` 时据此自动缩放到 65%，避免历史槽位整块超预算被丢弃。 */
	readonly budgetTokens?: number;
	/** 可选节点级 token 计量器（如调用方注入基于 prompt 视图缓存的计量）。 */
	readonly estimateNodeTokens?: (
		node: TimelineNode,
		index: number,
		windowNodes: readonly TimelineNode[],
	) => number;
}

export function defaultRollingArchiveConfig(
	budgetTokens?: number,
): RollingArchiveConfig {
	const hMaxTokens =
		typeof budgetTokens === "number" &&
		Number.isFinite(budgetTokens) &&
		budgetTokens > 0
			? Math.max(
					100,
					Math.min(
						DEFAULT_ROLLING_H_MAX_TOKENS,
						Math.floor(budgetTokens * 0.65),
					),
				)
			: DEFAULT_ROLLING_H_MAX_TOKENS;
	return {
		enabled: true,
		hMaxTokens,
		prewarmRatio: DEFAULT_ROLLING_PREWARM_RATIO,
		swapRatio: DEFAULT_ROLLING_SWAP_RATIO,
		hardCapRatio: DEFAULT_ROLLING_HARD_CAP_RATIO,
		archiveSliceRatio: DEFAULT_ROLLING_SLICE_RATIO,
	};
}

export function readRollingArchiveConfig(
	store: Pick<RollingArchiveStore, "getStoryValue">,
	storyId: string,
	options?: { readonly budgetTokens?: number },
): RollingArchiveConfig {
	const raw = store.getStoryValue(storyId, ROLLING_ARCHIVE_CONFIG_KV_KEY);
	const base = defaultRollingArchiveConfig(options?.budgetTokens);
	if (!isJsonObject(raw)) return base;
	const enabled = typeof raw.enabled === "boolean" ? raw.enabled : base.enabled;
	const hMaxTokens =
		typeof raw.hMaxTokens === "number" &&
		Number.isInteger(raw.hMaxTokens) &&
		raw.hMaxTokens >= 100
			? raw.hMaxTokens
			: base.hMaxTokens;
	const prewarmRatio =
		typeof raw.prewarmRatio === "number" &&
		Number.isFinite(raw.prewarmRatio) &&
		raw.prewarmRatio >= 0.5 &&
		raw.prewarmRatio < 0.85
			? raw.prewarmRatio
			: base.prewarmRatio;
	const swapRatio =
		typeof raw.swapRatio === "number" &&
		Number.isFinite(raw.swapRatio) &&
		raw.swapRatio > prewarmRatio &&
		raw.swapRatio < 0.95
			? raw.swapRatio
			: Math.max(base.swapRatio, prewarmRatio + 0.05);
	const hardCapRatio =
		typeof raw.hardCapRatio === "number" &&
		Number.isFinite(raw.hardCapRatio) &&
		raw.hardCapRatio > swapRatio &&
		raw.hardCapRatio <= 1
			? raw.hardCapRatio
			: Math.max(base.hardCapRatio, swapRatio + 0.05);
	const archiveSliceRatio =
		typeof raw.archiveSliceRatio === "number" &&
		Number.isFinite(raw.archiveSliceRatio) &&
		raw.archiveSliceRatio >= 0.1 &&
		raw.archiveSliceRatio <= 0.6
			? raw.archiveSliceRatio
			: base.archiveSliceRatio;
	return {
		enabled,
		hMaxTokens,
		prewarmRatio,
		swapRatio,
		hardCapRatio,
		archiveSliceRatio,
	};
}

export function writeRollingArchiveConfig(
	store: Pick<RollingArchiveStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	patch: Partial<RollingArchiveConfig>,
): RollingArchiveConfig {
	const current = readRollingArchiveConfig(store, storyId);
	const next: RollingArchiveConfig = {
		enabled: patch.enabled ?? current.enabled,
		hMaxTokens: patch.hMaxTokens ?? current.hMaxTokens,
		prewarmRatio: patch.prewarmRatio ?? current.prewarmRatio,
		swapRatio: patch.swapRatio ?? current.swapRatio,
		hardCapRatio: patch.hardCapRatio ?? current.hardCapRatio,
		archiveSliceRatio: patch.archiveSliceRatio ?? current.archiveSliceRatio,
	};
	if (!Number.isInteger(next.hMaxTokens) || next.hMaxTokens < 100) {
		throw new Error("rolling hMaxTokens 必须是不小于 100 的整数");
	}
	if (
		!(
			next.prewarmRatio >= 0.5 &&
			next.prewarmRatio < next.swapRatio &&
			next.swapRatio < next.hardCapRatio &&
			next.hardCapRatio <= 1
		)
	) {
		throw new Error("rolling 水位比例必须满足 prewarm < swap < hardCap <= 1");
	}
	if (!(next.archiveSliceRatio >= 0.1 && next.archiveSliceRatio <= 0.6)) {
		throw new Error("rolling archiveSliceRatio 必须在 0.1 到 0.6 之间");
	}
	const json: JsonObject = {
		enabled: next.enabled,
		hMaxTokens: next.hMaxTokens,
		prewarmRatio: next.prewarmRatio,
		swapRatio: next.swapRatio,
		hardCapRatio: next.hardCapRatio,
		archiveSliceRatio: next.archiveSliceRatio,
	};
	store.setStoryValue(storyId, ROLLING_ARCHIVE_CONFIG_KV_KEY, json);
	return next;
}

export function readRollingArchives(
	store: Pick<RollingArchiveStore, "getStoryValue">,
	storyId: string,
): RollingArchiveRecord[] {
	const raw = store.getStoryValue(storyId, ROLLING_ARCHIVES_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const out: RollingArchiveRecord[] = [];
	for (const item of raw) {
		if (!isJsonObject(item)) continue;
		if (
			typeof item.seq !== "number" ||
			!Number.isInteger(item.seq) ||
			typeof item.id !== "string" ||
			(item.kind !== "archive" && item.kind !== "truncated") ||
			typeof item.version !== "number" ||
			typeof item.startNodeId !== "string" ||
			typeof item.endNodeId !== "string" ||
			typeof item.ancestorPathHash !== "string" ||
			typeof item.content !== "string" ||
			typeof item.tokenCount !== "number" ||
			typeof item.createdAt !== "string"
		) {
			continue;
		}
		out.push({
			seq: item.seq,
			id: item.id,
			kind: item.kind,
			version: item.version,
			...(typeof item.supersedesId === "string"
				? { supersedesId: item.supersedesId }
				: {}),
			startNodeId: item.startNodeId,
			...(typeof item.unarchivedStartNodeId === "string"
				? { unarchivedStartNodeId: item.unarchivedStartNodeId }
				: {}),
			endNodeId: item.endNodeId,
			ancestorPathHash: item.ancestorPathHash,
			content: item.content,
			tokenCount: item.tokenCount,
			createdAt: item.createdAt,
		});
	}
	return out;
}

export function readPendingChapterArchive(
	store: Pick<RollingArchiveStore, "getStoryValue">,
	storyId: string,
): PendingChapterArchive | null {
	const raw = store.getStoryValue(storyId, PENDING_CHAPTER_ARCHIVE_KV_KEY);
	if (!isJsonObject(raw)) return null;
	if (
		typeof raw.id !== "string" ||
		typeof raw.storyId !== "string" ||
		typeof raw.startNodeId !== "string" ||
		typeof raw.endNodeId !== "string" ||
		typeof raw.ancestorPathHash !== "string" ||
		typeof raw.content !== "string" ||
		typeof raw.tokenCount !== "number" ||
		typeof raw.createdAt !== "string"
	) {
		return null;
	}
	const anchorNodeId =
		typeof raw.anchorNodeId === "string" ? raw.anchorNodeId : null;
	return {
		id: raw.id,
		storyId: raw.storyId,
		startNodeId: raw.startNodeId,
		endNodeId: raw.endNodeId,
		...(typeof raw.unarchivedStartNodeId === "string"
			? { unarchivedStartNodeId: raw.unarchivedStartNodeId }
			: {}),
		anchorNodeId,
		ancestorPathHash: raw.ancestorPathHash,
		content: raw.content,
		tokenCount: raw.tokenCount,
		createdAt: raw.createdAt,
	};
}

function recordToJson(record: RollingArchiveRecord): JsonObject {
	return {
		seq: record.seq,
		id: record.id,
		kind: record.kind,
		version: record.version,
		...(record.supersedesId === undefined
			? {}
			: { supersedesId: record.supersedesId }),
		startNodeId: record.startNodeId,
		...(record.unarchivedStartNodeId === undefined
			? {}
			: { unarchivedStartNodeId: record.unarchivedStartNodeId }),
		endNodeId: record.endNodeId,
		ancestorPathHash: record.ancestorPathHash,
		content: record.content,
		tokenCount: record.tokenCount,
		createdAt: record.createdAt,
	};
}

export function writeRollingArchives(
	store: Pick<RollingArchiveStore, "setStoryValue">,
	storyId: string,
	records: readonly RollingArchiveRecord[],
): void {
	store.setStoryValue(
		storyId,
		ROLLING_ARCHIVES_KV_KEY,
		records.map(recordToJson),
	);
}

export function writePendingChapterArchive(
	store: Pick<RollingArchiveStore, "setStoryValue">,
	storyId: string,
	pending: PendingChapterArchive | null,
): void {
	if (pending === null) {
		store.setStoryValue(storyId, PENDING_CHAPTER_ARCHIVE_KV_KEY, null);
		return;
	}
	const json: JsonObject = {
		id: pending.id,
		storyId: pending.storyId,
		startNodeId: pending.startNodeId,
		endNodeId: pending.endNodeId,
		...(pending.unarchivedStartNodeId === undefined
			? {}
			: { unarchivedStartNodeId: pending.unarchivedStartNodeId }),
		anchorNodeId: pending.anchorNodeId,
		ancestorPathHash: pending.ancestorPathHash,
		content: pending.content,
		tokenCount: pending.tokenCount,
		createdAt: pending.createdAt,
	};
	store.setStoryValue(storyId, PENDING_CHAPTER_ARCHIVE_KV_KEY, json);
}

export function bumpRollingRevisionInKv(
	store: Pick<RollingArchiveStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
): number {
	const raw = store.getStoryValue(storyId, ROLLING_REVISION_KV_KEY);
	const current =
		typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
	const next = current + 1;
	store.setStoryValue(storyId, ROLLING_REVISION_KV_KEY, next);
	return next;
}
