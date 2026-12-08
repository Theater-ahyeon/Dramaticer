import { randomUUID } from "node:crypto";
import {
	type CompiledChapterArchive,
	computeAncestorPathHash,
} from "../domain/compiled-turn.js";
import {
	type LlmClient,
	type LlmMessage,
	NO_CONTINUATION,
} from "../llm/types.js";
import type { TimelineNode } from "../timeline.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import {
	DEFAULT_ROLLING_HARD_CAP_RATIO,
	DEFAULT_ROLLING_H_MAX_TOKENS,
	DEFAULT_ROLLING_PREWARM_RATIO,
	DEFAULT_ROLLING_SLICE_RATIO,
	DEFAULT_ROLLING_SWAP_RATIO,
	PENDING_CHAPTER_ARCHIVE_KV_KEY,
	type PendingChapterArchive,
	ROLLING_ARCHIVES_KV_KEY,
	ROLLING_ARCHIVE_CONFIG_KV_KEY,
	ROLLING_ARCHIVE_JOB_KIND,
	type RollingArchiveConfig,
	type RollingArchiveRecord,
	type RollingArchiveStore,
	type RollingWindowOptions,
	bumpRollingRevisionInKv,
	defaultRollingArchiveConfig,
	readPendingChapterArchive,
	readRollingArchiveConfig,
	readRollingArchives,
	writePendingChapterArchive,
	writeRollingArchiveConfig,
	writeRollingArchives,
} from "./rolling-archive-state.js";
import { parseSummaryText } from "./summarize.js";
import { formatFloors } from "./window.js";

export {
	DEFAULT_ROLLING_HARD_CAP_RATIO,
	DEFAULT_ROLLING_H_MAX_TOKENS,
	DEFAULT_ROLLING_PREWARM_RATIO,
	DEFAULT_ROLLING_SLICE_RATIO,
	DEFAULT_ROLLING_SWAP_RATIO,
	PENDING_CHAPTER_ARCHIVE_KV_KEY,
	ROLLING_ARCHIVES_KV_KEY,
	ROLLING_ARCHIVE_CONFIG_KV_KEY,
	ROLLING_ARCHIVE_JOB_KIND,
	type PendingChapterArchive,
	type RollingArchiveConfig,
	type RollingArchiveRecord,
	type RollingArchiveStore,
	type RollingWindowOptions,
	defaultRollingArchiveConfig,
	readPendingChapterArchive,
	readRollingArchiveConfig,
	readRollingArchives,
	writeRollingArchiveConfig,
};

export interface ActiveRollingWindow {
	readonly config: RollingArchiveConfig;
	readonly path: readonly TimelineNode[];
	readonly maxEndIdx: number;
	readonly unarchivedStartNodeId: string | null;
	readonly chapterArchives: readonly CompiledChapterArchive[];
	readonly windowNodes: readonly TimelineNode[];
	readonly nodeTokens: readonly number[];
	readonly windowTokens: number;
}

export interface ReconcileRollingArchiveResult {
	readonly action: "noop" | "rejected_pending" | "swapped" | "truncated";
	readonly window: ActiveRollingWindow;
}

const ROLLING_CHAPTER_PROMPT = [
	"你是故事章摘要器。把给定的较早楼层压缩成一段连贯的前情章摘要。",
	"只输出摘要正文，不要输出标题、解释、列表符号或代码块标记。",
	"保留：关键事件、人物关系的变化、尚未解决的冲突、重要物品与地点的变化。",
	"不要编造楼层里没有出现的信息。使用与楼层一致的人称。",
].join("\n");

function buildActiveWindowFromPath(
	store: Pick<RollingArchiveStore, "getStoryValue">,
	storyId: string,
	path: readonly TimelineNode[],
	config: RollingArchiveConfig,
	options: RollingWindowOptions = {},
): ActiveRollingWindow {
	const indexById = new Map(
		path.map((node, index) => [node.id, index] as const),
	);
	const records = readRollingArchives(store, storyId);
	const validRecords: {
		readonly record: RollingArchiveRecord;
		readonly endIdx: number;
	}[] = [];
	const hashCache = new Map<number, string>();
	const hashAt = (endIdx: number): string => {
		const cached = hashCache.get(endIdx);
		if (cached !== undefined) return cached;
		const computed = computeAncestorPathHash(path.slice(0, endIdx + 1));
		hashCache.set(endIdx, computed);
		return computed;
	};
	for (const record of records) {
		const startIdx = indexById.get(record.startNodeId);
		const endIdx = indexById.get(record.endNodeId);
		if (
			startIdx === undefined ||
			endIdx === undefined ||
			startIdx < 0 ||
			startIdx > endIdx ||
			endIdx >= path.length - 1
		) {
			continue;
		}
		if (record.ancestorPathHash !== hashAt(endIdx)) continue;
		validRecords.push({ record, endIdx });
	}

	let maxEndIdx = -1;
	let furthestRecord: RollingArchiveRecord | null = null;
	for (const item of validRecords) {
		if (
			item.endIdx > maxEndIdx ||
			(item.endIdx === maxEndIdx &&
				(furthestRecord === null || item.record.seq > furthestRecord.seq))
		) {
			maxEndIdx = item.endIdx;
			furthestRecord = item.record;
		}
	}

	const unarchivedStartNodeId =
		furthestRecord?.kind === "truncated"
			? (furthestRecord.unarchivedStartNodeId ?? furthestRecord.startNodeId)
			: null;

	const supersededIds = new Set<string>();
	for (const { record } of validRecords) {
		if (record.supersedesId !== undefined) {
			supersededIds.add(record.supersedesId);
		}
	}

	const chapterArchives: CompiledChapterArchive[] = validRecords
		.map((item) => item.record)
		.filter(
			(record) => record.kind === "archive" && !supersededIds.has(record.id),
		)
		.sort((left, right) => left.seq - right.seq)
		.map((record) => ({
			id: record.id,
			startNodeId: record.startNodeId,
			endNodeId: record.endNodeId,
			ancestorPathHash: record.ancestorPathHash,
			content: record.content,
		}));

	const windowNodes = path.slice(maxEndIdx + 1);
	const estimator = options.estimator ?? createTokenEstimator();
	const estimateNode =
		options.estimateNodeTokens ??
		((node: TimelineNode): number =>
			node.raw.trim().length === 0 ? 0 : estimator(node.raw));
	const nodeTokens = windowNodes.map((node, index) =>
		estimateNode(node, index, windowNodes),
	);
	const windowTokens = nodeTokens.reduce((sum, count) => sum + count, 0);

	return {
		config,
		path,
		maxEndIdx,
		unarchivedStartNodeId,
		chapterArchives,
		windowNodes,
		nodeTokens,
		windowTokens,
	};
}

export function resolveActiveRollingWindow(
	store: Pick<RollingArchiveStore, "getStoryValue" | "getPathToNode">,
	storyId: string,
	nodeId: string,
	options: RollingWindowOptions = {},
): ActiveRollingWindow {
	const config = readRollingArchiveConfig(store, storyId, options);
	const path = store.getPathToNode(nodeId);
	return buildActiveWindowFromPath(store, storyId, path, config, options);
}

function validatePendingOnPath(
	pending: PendingChapterArchive,
	storyId: string,
	path: readonly TimelineNode[],
	maxEndIdx: number,
): boolean {
	if (pending.storyId !== storyId) return false;
	const indexById = new Map(
		path.map((node, index) => [node.id, index] as const),
	);
	const startIdx = indexById.get(pending.startNodeId);
	const endIdx = indexById.get(pending.endNodeId);
	if (
		startIdx === undefined ||
		endIdx === undefined ||
		startIdx < 0 ||
		startIdx > endIdx ||
		endIdx <= maxEndIdx ||
		endIdx >= path.length - 1
	) {
		return false;
	}
	if (pending.anchorNodeId !== null && !indexById.has(pending.anchorNodeId)) {
		return false;
	}
	const actualHash = computeAncestorPathHash(path.slice(0, endIdx + 1));
	return pending.ancestorPathHash === actualHash;
}

function computeSliceCutIndex(
	windowNodes: readonly TimelineNode[],
	nodeTokens: readonly number[],
	windowTokens: number,
	archiveSliceRatio: number,
): number | null {
	if (windowNodes.length < 3 || windowTokens <= 0) return null;
	const minKeep = Math.min(2, windowNodes.length - 1);
	const maxCutIdx = windowNodes.length - 1 - minKeep;
	if (maxCutIdx < 0) return null;
	const targetTokens = Math.max(
		1,
		Math.floor(windowTokens * archiveSliceRatio),
	);
	const maxExtendingTokens = Math.ceil(windowTokens * 0.42);
	let acc = 0;
	let cutIdx = 0;
	for (let i = 0; i <= maxCutIdx; i += 1) {
		acc += nodeTokens[i] ?? 0;
		cutIdx = i;
		if (acc >= targetTokens) break;
	}
	if (
		cutIdx + 1 <= maxCutIdx &&
		windowNodes[cutIdx]?.role === "user" &&
		windowNodes[cutIdx + 1]?.role === "assistant"
	) {
		const nextTokens = acc + (nodeTokens[cutIdx + 1] ?? 0);
		if (nextTokens <= maxExtendingTokens) {
			cutIdx += 1;
		}
	}
	return cutIdx;
}

/**
 * 判断故事当前活动路径是否达到预热水位（70%–75% H_max）且尚无有效的 `pending_chapter_archive`。
 */
export function rollingArchiveNeedsRun(
	store: Pick<RollingArchiveStore, "getStoryValue" | "getPathToHead">,
	storyId: string,
	options: RollingWindowOptions = {},
): boolean {
	const config = readRollingArchiveConfig(store, storyId, options);
	if (!config.enabled) return false;
	const path = store.getPathToHead(storyId);
	if (path.length < 3) return false;
	const active = buildActiveWindowFromPath(
		store,
		storyId,
		path,
		config,
		options,
	);
	const prewarmThreshold = Math.floor(config.hMaxTokens * config.prewarmRatio);
	if (active.windowTokens < prewarmThreshold) return false;
	const pending = readPendingChapterArchive(store, storyId);
	if (
		pending !== null &&
		validatePendingOnPath(pending, storyId, path, active.maxEndIdx)
	) {
		return false;
	}
	return (
		computeSliceCutIndex(
			active.windowNodes,
			active.nodeTokens,
			active.windowTokens,
			config.archiveSliceRatio,
		) !== null
	);
}

export interface PrewarmRollingArchiveInput {
	readonly store: RollingArchiveStore;
	readonly client: LlmClient;
	readonly storyId: string;
	readonly anchorNodeId?: string | null;
	readonly isStale?: () => boolean;
	readonly model?: string;
	readonly signal?: AbortSignal;
	readonly now?: () => number;
	readonly windowOptions?: RollingWindowOptions;
}

export type PrewarmRollingArchiveResult =
	| { readonly status: "skipped"; readonly reason: string }
	| {
			readonly status: "already_ready";
			readonly pending: PendingChapterArchive;
	  }
	| { readonly status: "stale_discarded"; readonly reason: string }
	| {
			readonly status: "prewarmed";
			readonly pending: PendingChapterArchive;
	  };

/**
 * 预热水位（70%–75% H_max）后台预生成：`pending_chapter_archive` 强制绑定
 * `(startNodeId, endNodeId, anchorNodeId, ancestorPathHash)`，写入后绝不改动冷前缀。
 */
export async function prewarmRollingArchive(
	input: PrewarmRollingArchiveInput,
): Promise<PrewarmRollingArchiveResult> {
	const { store, client, storyId } = input;
	const config = readRollingArchiveConfig(store, storyId, input.windowOptions);
	if (!config.enabled) {
		return { status: "skipped", reason: "rolling_disabled" };
	}
	const headState = store.getHeadState(storyId);
	const path = store.getPathToHead(storyId);
	if (path.length < 3) {
		return { status: "skipped", reason: "path_too_short" };
	}
	const active = buildActiveWindowFromPath(
		store,
		storyId,
		path,
		config,
		input.windowOptions,
	);
	const prewarmThreshold = Math.floor(config.hMaxTokens * config.prewarmRatio);
	if (active.windowTokens < prewarmThreshold) {
		return { status: "skipped", reason: "below_prewarm_watermark" };
	}
	const existing = readPendingChapterArchive(store, storyId);
	if (
		existing !== null &&
		validatePendingOnPath(existing, storyId, path, active.maxEndIdx)
	) {
		return { status: "already_ready", pending: existing };
	}
	const cutIdx = computeSliceCutIndex(
		active.windowNodes,
		active.nodeTokens,
		active.windowTokens,
		config.archiveSliceRatio,
	);
	if (cutIdx === null) {
		return { status: "skipped", reason: "slice_unavailable" };
	}

	const globalCutEndIdx = active.maxEndIdx + 1 + cutIdx;
	const endNode = path[globalCutEndIdx];
	const firstWindowNode = active.windowNodes[0];
	if (endNode === undefined || firstWindowNode === undefined) {
		return { status: "skipped", reason: "slice_unavailable" };
	}
	const startNodeId = active.unarchivedStartNodeId ?? firstWindowNode.id;
	const indexById = new Map(
		path.map((node, index) => [node.id, index] as const),
	);
	const startIdx = indexById.get(startNodeId) ?? active.maxEndIdx + 1;
	const sliceNodes = path.slice(startIdx, globalCutEndIdx + 1);
	const metaMap = store.listNodeMetadataForNodes?.(
		sliceNodes.map((node) => node.id),
	);
	const contentNodes = sliceNodes.filter(
		(node) => metaMap?.get(node.id)?.turnKind !== "director_cue",
	);
	if (contentNodes.length === 0) {
		return { status: "skipped", reason: "empty_slice" };
	}

	const ancestorPathHash = computeAncestorPathHash(
		path.slice(0, globalCutEndIdx + 1),
	);
	const anchorNodeId =
		input.anchorNodeId !== undefined
			? input.anchorNodeId
			: headState.headNodeId;

	const messages: LlmMessage[] = [
		{ role: "system", content: ROLLING_CHAPTER_PROMPT },
		{ role: "user", content: formatFloors(contentNodes) },
	];
	const result = await client.complete(
		{
			messages,
			model: input.model,
			temperature: 0,
			signal: input.signal,
		},
		NO_CONTINUATION,
	);
	const content = parseSummaryText(result.text);
	const estimator = input.windowOptions?.estimator ?? createTokenEstimator();
	const tokenCount = estimator(content);
	const nowIso = new Date((input.now ?? Date.now)()).toISOString();
	const candidate: PendingChapterArchive = {
		id: randomUUID(),
		storyId,
		startNodeId,
		endNodeId: endNode.id,
		...(active.unarchivedStartNodeId === null
			? {}
			: { unarchivedStartNodeId: active.unarchivedStartNodeId }),
		anchorNodeId,
		ancestorPathHash,
		content,
		tokenCount,
		createdAt: nowIso,
	};

	return store.uow.run(() => {
		if (input.isStale?.() === true) {
			return { status: "stale_discarded", reason: "job_marked_stale" };
		}
		const freshPath = store.getPathToHead(storyId);
		const freshActive = buildActiveWindowFromPath(
			store,
			storyId,
			freshPath,
			config,
			input.windowOptions,
		);
		if (
			!validatePendingOnPath(
				candidate,
				storyId,
				freshPath,
				freshActive.maxEndIdx,
			)
		) {
			return {
				status: "stale_discarded",
				reason: "ancestor_path_or_window_changed",
			};
		}
		writePendingChapterArchive(store, storyId, candidate);
		return { status: "prewarmed", pending: candidate };
	});
}

/** 后台任务适配器：达到 70%–75% 水位时预热章摘要；分支过期或已完成时静默丢弃。 */
export function createRollingArchiveHandler(
	windowOptions?: RollingWindowOptions,
): (ctx: {
	readonly store: RollingArchiveStore;
	readonly client: LlmClient;
	readonly job: {
		readonly storyId: string;
		readonly anchorNodeId?: string | null;
	};
	readonly isStale?: () => boolean;
	readonly signal?: AbortSignal;
}) => Promise<void> {
	return async ({ store, client, job, isStale, signal }) => {
		await prewarmRollingArchive({
			store,
			client,
			storyId: job.storyId,
			anchorNodeId: job.anchorNodeId ?? null,
			isStale,
			signal,
			windowOptions,
		});
	};
}

/**
 * 前台同步对账（必须幂等且包在 `store.uow.run` 内）：
 * - 在 `summary` 与 `history` 槽位以及 `contextPackFingerprint` 前调用，消除 `Promise.all` 并发竞态；
 * - 校对 `pending_chapter_archive` 的 `anchorNodeId` + `ancestorPathHash`：失配 100% 拒绝并丢弃；
 * - 达到 85%–90% 水位且 `pending` 合法：原子切换（追加档案 + 清空 pending + 递增 `context.rolling_revision`）；
 * - 达到 95% 硬顶且 `pending` 缺失/失配：仅追加 `"truncated"` 标记截断旧块，绝不中途插队。
 */
export function reconcileRollingArchiveForNode(
	store: RollingArchiveStore,
	storyId: string,
	nodeId: string,
	options: RollingWindowOptions & { readonly now?: () => number } = {},
): ReconcileRollingArchiveResult {
	return store.uow.run(() => {
		const config = readRollingArchiveConfig(store, storyId, options);
		const path = store.getPathToNode(nodeId);
		const active = buildActiveWindowFromPath(
			store,
			storyId,
			path,
			config,
			options,
		);
		if (!config.enabled || path.length === 0) {
			return { action: "noop", window: active };
		}

		let pending = readPendingChapterArchive(store, storyId);
		let rejectedPending = false;
		if (
			pending !== null &&
			!validatePendingOnPath(pending, storyId, path, active.maxEndIdx)
		) {
			writePendingChapterArchive(store, storyId, null);
			pending = null;
			rejectedPending = true;
		}

		const swapThreshold = Math.floor(config.hMaxTokens * config.swapRatio);
		const hardCapThreshold = Math.floor(
			config.hMaxTokens * config.hardCapRatio,
		);
		if (active.windowTokens < swapThreshold) {
			return {
				action: rejectedPending ? "rejected_pending" : "noop",
				window: active,
			};
		}

		const nowIso = new Date((options.now ?? Date.now)()).toISOString();
		const records = readRollingArchives(store, storyId);
		const nextSeq =
			records.reduce((max, item) => Math.max(max, item.seq), 0) + 1;

		if (pending !== null) {
			const record: RollingArchiveRecord = {
				seq: nextSeq,
				id: pending.id,
				kind: "archive",
				version: 1,
				startNodeId: pending.startNodeId,
				endNodeId: pending.endNodeId,
				ancestorPathHash: pending.ancestorPathHash,
				content: pending.content,
				tokenCount: pending.tokenCount,
				createdAt: nowIso,
			};
			writeRollingArchives(store, storyId, [...records, record]);
			writePendingChapterArchive(store, storyId, null);
			bumpRollingRevisionInKv(store, storyId);
			const nextActive = buildActiveWindowFromPath(
				store,
				storyId,
				path,
				config,
				options,
			);
			return { action: "swapped", window: nextActive };
		}

		if (active.windowTokens >= hardCapThreshold) {
			const cutIdx = computeSliceCutIndex(
				active.windowNodes,
				active.nodeTokens,
				active.windowTokens,
				config.archiveSliceRatio,
			);
			if (cutIdx !== null) {
				const globalCutEndIdx = active.maxEndIdx + 1 + cutIdx;
				const firstWindowNode = active.windowNodes[0];
				const endNode = path[globalCutEndIdx];
				if (firstWindowNode !== undefined && endNode !== undefined) {
					const record: RollingArchiveRecord = {
						seq: nextSeq,
						id: randomUUID(),
						kind: "truncated",
						version: 1,
						startNodeId: firstWindowNode.id,
						unarchivedStartNodeId:
							active.unarchivedStartNodeId ?? firstWindowNode.id,
						endNodeId: endNode.id,
						ancestorPathHash: computeAncestorPathHash(
							path.slice(0, globalCutEndIdx + 1),
						),
						content: "",
						tokenCount: 0,
						createdAt: nowIso,
					};
					writeRollingArchives(store, storyId, [...records, record]);
					writePendingChapterArchive(store, storyId, null);
					bumpRollingRevisionInKv(store, storyId);
					const nextActive = buildActiveWindowFromPath(
						store,
						storyId,
						path,
						config,
						options,
					);
					return { action: "truncated", window: nextActive };
				}
			}
		}

		return {
			action: rejectedPending ? "rejected_pending" : "noop",
			window: active,
		};
	});
}

export interface RecomputeRollingChapterArchiveInput {
	readonly store: RollingArchiveStore;
	readonly client: LlmClient;
	readonly storyId: string;
	readonly archiveId: string;
	readonly model?: string;
	readonly signal?: AbortSignal;
	readonly now?: () => number;
	readonly estimator?: TokenEstimator;
}

/**
 * 重算已定稿的旧档案：以新版本（`version + 1`, `supersedesId`）追加，
 * 绝不原地篡改或删除早前已冻结的归档记录。
 */
export async function recomputeRollingChapterArchive(
	input: RecomputeRollingChapterArchiveInput,
): Promise<{
	readonly previous: RollingArchiveRecord;
	readonly current: RollingArchiveRecord;
}> {
	const { store, client, storyId, archiveId } = input;
	const records = readRollingArchives(store, storyId);
	const target = records.find(
		(record) => record.id === archiveId && record.kind === "archive",
	);
	if (target === undefined) {
		throw new Error(`滚动章摘要不存在：${archiveId}`);
	}
	const path = store.getPathToHead(storyId);
	const indexById = new Map(
		path.map((node, index) => [node.id, index] as const),
	);
	const startIdx = indexById.get(target.startNodeId);
	const endIdx = indexById.get(target.endNodeId);
	if (
		startIdx === undefined ||
		endIdx === undefined ||
		startIdx > endIdx ||
		computeAncestorPathHash(path.slice(0, endIdx + 1)) !==
			target.ancestorPathHash
	) {
		throw new Error(`滚动章摘要 ${archiveId} 不在当前有效分支路径上`);
	}
	const sliceNodes = path.slice(startIdx, endIdx + 1);
	const metaMap = store.listNodeMetadataForNodes?.(
		sliceNodes.map((node) => node.id),
	);
	const contentNodes = sliceNodes.filter(
		(node) => metaMap?.get(node.id)?.turnKind !== "director_cue",
	);
	if (contentNodes.length === 0) {
		throw new Error(`滚动章摘要 ${archiveId} 区间没有可摘要的叙事楼层`);
	}
	const result = await client.complete(
		{
			messages: [
				{ role: "system", content: ROLLING_CHAPTER_PROMPT },
				{ role: "user", content: formatFloors(contentNodes) },
			],
			model: input.model,
			temperature: 0,
			signal: input.signal,
		},
		NO_CONTINUATION,
	);
	const content = parseSummaryText(result.text);
	const estimator = input.estimator ?? createTokenEstimator();
	const tokenCount = estimator(content);
	const nowIso = new Date((input.now ?? Date.now)()).toISOString();

	return store.uow.run(() => {
		const latest = readRollingArchives(store, storyId);
		const nextSeq =
			latest.reduce((max, item) => Math.max(max, item.seq), 0) + 1;
		const nextRecord: RollingArchiveRecord = {
			seq: nextSeq,
			id: randomUUID(),
			kind: "archive",
			version: target.version + 1,
			supersedesId: target.id,
			startNodeId: target.startNodeId,
			endNodeId: target.endNodeId,
			ancestorPathHash: target.ancestorPathHash,
			content,
			tokenCount,
			createdAt: nowIso,
		};
		writeRollingArchives(store, storyId, [...latest, nextRecord]);
		bumpRollingRevisionInKv(store, storyId);
		return { previous: target, current: nextRecord };
	});
}
