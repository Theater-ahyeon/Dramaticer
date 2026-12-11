import { randomUUID } from "node:crypto";
import { CasConflictError, isCasConflictError } from "../domain/cas.js";
import { computeAncestorPathHash } from "../domain/compiled-turn.js";
import { findLockingPrefix } from "../domain/edits.js";
import type { StoryTurnCommitHook } from "../domain/host-extensions.js";
import {
	type BackgroundReplayResult,
	ReplayConflictError,
	isReplayConflictError,
} from "../domain/replay.js";
import type { LlmUsageEventInput } from "../domain/usage-stats.js";
import type { JsonObject } from "../json.js";
import {
	buildSettlementMessages,
	parseSettleResponse,
	prepareSettlementForNodes,
} from "../ledger/settle-prompt.js";
import { applySettlementProposals } from "../ledger/settle.js";
import { type LlmClient, NO_CONTINUATION } from "../llm/types.js";
import {
	EVENT_EXTRACTION_SYSTEM_PROMPT,
	type EventWindow,
	formatEventWindow,
	parseEventBatchExtraction,
	recordExtractedEvents,
} from "../memory/extract.js";
import { applyStateDiffsTo } from "../state.js";
import type { StoryStore } from "../store/story-store.js";
import type { StateDiff, TimelineNode } from "../timeline.js";
import { readStoryBackgroundSwitches } from "./defaults.js";
import { summarizeBackgroundError } from "./health.js";
import {
	createReplayStagingBuffer,
	createReplayStagingStore,
	createStagingMutations,
	flushReplayStagingMutations,
} from "./replay-staging.js";
import { createSceneLogHandler } from "./scene-log-job.js";
import { readSituationParts } from "./scene-log-parse.js";
import { createBackgroundUsageClient } from "./usage-client.js";

export interface RunDeterministicReplayOptions {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly startNodeId: string;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

export interface RunLlmReplayOptions extends RunDeterministicReplayOptions {
	readonly client: LlmClient;
	readonly signal?: AbortSignal;
	readonly model?: string;
	readonly turnCommitHooks?: readonly StoryTurnCommitHook<StoryStore>[];
}

export interface RunBackgroundReplayOptions
	extends RunDeterministicReplayOptions {
	readonly mode: "deterministic" | "llm";
	readonly client?: LlmClient | null;
	readonly signal?: AbortSignal;
	readonly model?: string;
	readonly turnCommitHooks?: readonly StoryTurnCommitHook<StoryStore>[];
}

const STALE_BRANCH_REASON = "共享祖先楼层已重放，请按需重放本分支";

function assertReplayCas(
	store: StoryStore,
	storyId: string,
	expectedHeadId?: string | null,
	expectedRevision?: number,
): void {
	if (expectedHeadId === undefined && expectedRevision === undefined) return;
	const current = store.ports.nodes.getHeadState(storyId);
	const headMismatch =
		expectedHeadId !== undefined && expectedHeadId !== current.headNodeId;
	const revisionMismatch =
		expectedRevision !== undefined && expectedRevision !== current.headRevision;
	if (headMismatch || revisionMismatch) {
		throw new CasConflictError({
			code: "CAS_CONFLICT",
			storyId,
			...(expectedHeadId === undefined ? {} : { expectedHeadId }),
			actualHeadId: current.headNodeId,
			...(expectedRevision === undefined ? {} : { expectedRevision }),
			actualRevision: current.headRevision,
		});
	}
}

function validateReplayTarget(
	store: StoryStore,
	storyId: string,
	startNodeId: string,
	expectedHeadId?: string | null,
	expectedRevision?: number,
): {
	readonly head: TimelineNode;
	readonly path: readonly TimelineNode[];
	readonly startIdx: number;
	readonly branchPathHash: string;
} {
	if (store.getStory(storyId) === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	assertReplayCas(store, storyId, expectedHeadId, expectedRevision);
	const head = store.getHead(storyId);
	if (head === null) {
		throw new Error(`故事 ${storyId} 还没有楼层，无法重放`);
	}
	const path = store.getPathToHead(storyId);
	const startIdx = path.findIndex((node) => node.id === startNodeId);
	if (startIdx < 0) {
		throw new Error(`起始楼层 ${startNodeId} 不在当前分支路径上`);
	}
	return {
		head,
		path,
		startIdx,
		branchPathHash: computeAncestorPathHash(path),
	};
}

/** 0-LLM 确定性重算：失效并重建 `N..head` 快照，严格尊重祖先 `player_edits` 锁。 */
export function recomputeBackgroundFromNode(
	options: RunDeterministicReplayOptions,
): BackgroundReplayResult {
	const { store, storyId, startNodeId } = options;
	const initial = validateReplayTarget(
		store,
		storyId,
		startNodeId,
		options.expectedHeadId,
		options.expectedRevision,
	);
	const range = initial.path.slice(initial.startIdx);
	const runId = randomUUID();
	const now = new Date().toISOString();

	store.uow.run((ports) => {
		assertReplayCas(
			store,
			storyId,
			options.expectedHeadId,
			options.expectedRevision,
		);
		ports.ledgerDiffs.invalidateStateSnapshots([startNodeId]);
		for (const node of range) {
			const lockedPaths = ports.playerEdits.listLockedStatePaths(
				storyId,
				node.id,
			);
			const diffs = ports.ledgerDiffs.getStateDiffs(node.id);
			const violating = diffs.filter(
				(diff) =>
					diff.source !== "player" &&
					findLockingPrefix(diff.path, lockedPaths) !== null,
			);
			if (violating.length > 0) {
				ports.ledgerDiffs.deleteStateDiffs(
					node.id,
					violating.map((diff) => diff.id),
				);
				for (const diff of violating) {
					ports.scenes.recordMemoryRejection({
						storyId,
						nodeId: node.id,
						kind: "state",
						text: `${diff.path.join(".")} ← ${diff.op === "set" ? JSON.stringify(diff.value) : "删除"}`,
						reason: `确定性重算拦截了与玩家锁定冲突的 ${diff.source} 写入`,
					});
				}
			}
			ports.ledgerDiffs.getStateSnapshot(node.id);
		}
		ports.replay.createReplayRun({
			id: runId,
			storyId,
			mode: "deterministic",
			status: "committed",
			branchPathHash: initial.branchPathHash,
			startNodeId,
			endNodeId: initial.head.id,
			replayGeneration: 0,
			createdAt: now,
			committedAt: now,
		});
	});

	return {
		runId,
		status: "committed",
		mode: "deterministic",
		replayGeneration: 0,
		recomputedNodes: range.length,
		staleBranchHeadIds: [],
	};
}

function filterUnlockedDiffs(
	diffs: readonly StateDiff[],
	lockedPaths: readonly (readonly string[])[],
): StateDiff[] {
	if (lockedPaths.length === 0) return [...diffs];
	return diffs.filter(
		(diff) =>
			diff.source === "player" ||
			findLockingPrefix(diff.path, lockedPaths) === null,
	);
}

/**
 * N-LLM 从指定楼层重放后台结算（`exempt_replay` 独立预算）：
 * 先在 `'staging'` 代次写入不污染已提交读取，区间全部成功再单 `uow.run` 原子转正；
 * 中途失败或 CAS 冲突则标 `'failed'`，保持旧代次完整可用。
 */
export async function replayBackgroundFromNode(
	options: RunLlmReplayOptions,
): Promise<BackgroundReplayResult> {
	const { store, storyId, startNodeId } = options;
	const initial = validateReplayTarget(
		store,
		storyId,
		startNodeId,
		options.expectedHeadId,
		options.expectedRevision,
	);
	const initialHead = store.ports.nodes.getHeadState(storyId);
	const range = initial.path.slice(initial.startIdx);
	const switches = readStoryBackgroundSwitches(store, storyId);
	const replayJobKind = switches.sceneLogEnabled
		? "replay_scene_log"
		: "replay_settle";
	const runId = randomUUID();

	const readPlayerStateWatermark = (
		listEdits: () => readonly { readonly id: number }[],
	) => {
		const maxEditId = listEdits().reduce((m, e) => Math.max(m, e.id), 0);
		let maxDiffId = 0;
		for (const n of range) {
			for (const d of store.getStateDiffs(n.id)) {
				if (d.source === "player" && d.id > maxDiffId) maxDiffId = d.id;
			}
		}
		return { maxEditId, maxDiffId };
	};
	const { generation, runningJobId, runningAttempts, initialWatermark } =
		store.uow.run((ports) => {
			assertReplayCas(
				store,
				storyId,
				options.expectedHeadId,
				options.expectedRevision,
			);
			if (ports.replay.getActiveStagingReplay(storyId) !== null) {
				throw new ReplayConflictError();
			}
			const nextGen = ports.replay.allocateNextGeneration(storyId);
			ports.replay.createReplayRun({
				id: runId,
				storyId,
				mode: "llm",
				status: "staging",
				branchPathHash: initial.branchPathHash,
				startNodeId,
				endNodeId: initial.head.id,
				replayGeneration: nextGen,
			});
			for (const existing of store.listBackgroundJobs({
				storyId,
				kinds: [replayJobKind],
			})) {
				if (existing.nodeId === null && existing.status === "running") {
					store.deferBackgroundJob(existing.id);
				}
			}
			const [job] = store.enqueueStoryBackgroundJobs({
				storyId,
				kinds: [replayJobKind],
			});
			if (job === undefined) {
				throw new Error(`重放任务 ${replayJobKind} 入队失败`);
			}
			const started = store.startBackgroundJob(job.id);
			return {
				generation: nextGen,
				runningJobId: started.id,
				runningAttempts: started.attempts,
				initialWatermark: readPlayerStateWatermark(() =>
					ports.playerEdits.listPlayerEdits(storyId, { kind: "state" }),
				),
			};
		});

	const startNode = range[0] as TimelineNode;
	let runningSnapshot: JsonObject =
		startNode.parentId === null
			? {}
			: store.getStateSnapshot(startNode.parentId).state;
	const stagedSnapshots = new Map<string, JsonObject>();
	const stagedNodeIds = new Set(range.map((node) => node.id));
	const mutations = createStagingMutations();
	const stagingBuffer = createReplayStagingBuffer(mutations);
	let currentNodeId: string | null = null;
	let currentParentSnapshot: JsonObject = runningSnapshot;

	const stagingStore = createReplayStagingStore({
		store,
		storyId,
		replayGeneration: generation,
		stagedNodeIds,
		stagedSnapshots,
		getCurrentParentSnapshot: () => currentParentSnapshot,
		getCurrentNodeId: () => currentNodeId,
		mutations,
	});
	const usage = { calls: 0, tokens: 0 };
	const usageEvents: LlmUsageEventInput[] = [];
	const countingClient = createBackgroundUsageClient(options.client, {
		usage,
		usageEvents,
		jobId: runningJobId,
		jobKind: replayJobKind,
		regularBudget: null,
		role: "settler",
	});
	const sceneLogHandler = switches.sceneLogEnabled
		? createSceneLogHandler({
				parts: readSituationParts,
				model: options.model,
				turnCommitHooks: options.turnCommitHooks,
				staging: stagingBuffer,
			})
		: null;
	const replayedNodes: {
		readonly nodeId: string;
		readonly diffsReplayed: boolean;
		readonly eventsReplayed: boolean;
	}[] = [];

	try {
		for (let offset = 0; offset < range.length; offset += 1) {
			const node = range[offset] as TimelineNode;
			currentNodeId = node.id;
			currentParentSnapshot = runningSnapshot;
			if (options.signal?.aborted === true) {
				throw new Error("后台重放已被取消");
			}
			assertReplayCas(
				store,
				storyId,
				initialHead.headNodeId,
				initialHead.headRevision,
			);
			const lockedPaths = store.ports.playerEdits.listLockedStatePaths(
				storyId,
				node.id,
			);
			const existingDiffs = store.getStateDiffs(node.id);
			const trace = store.getTurnTrace(node.id);
			const skipLlm =
				node.role !== "assistant" ||
				trace?.llm?.stopReason === "aborted" ||
				trace?.profile === "naive";
			if (skipLlm) {
				const valid = filterUnlockedDiffs(existingDiffs, lockedPaths);
				runningSnapshot = applyStateDiffsTo(runningSnapshot, valid);
				stagedSnapshots.set(node.id, runningSnapshot);
				replayedNodes.push({
					nodeId: node.id,
					diffsReplayed: false,
					eventsReplayed: false,
				});
				continue;
			}
			const carried = filterUnlockedDiffs(
				existingDiffs.filter((diff) => diff.source !== "settler"),
				lockedPaths,
			);
			if (carried.length > 0) {
				stagingStore.appendStateDiffs(
					carried.map((diff) => {
						const common = {
							storyId,
							nodeId: node.id,
							path: diff.path,
							reason: diff.reason,
							source: diff.source,
							storyTime: diff.storyTime,
							confidence: diff.confidence,
						};
						return diff.op === "set"
							? { ...common, op: "set" as const, value: diff.value }
							: { ...common, op: "delete" as const };
					}),
				);
			}
			let eventsRan = false;
			if (sceneLogHandler !== null) {
				await sceneLogHandler({
					store: stagingStore,
					client: countingClient,
					job: {
						id: runningJobId,
						storyId,
						nodeId: node.id,
						kind: replayJobKind,
						status: "running",
						attempts: runningAttempts,
						lastError: null,
						createdAt: new Date().toISOString(),
						startedAt: new Date().toISOString(),
						finishedAt: null,
					},
					signal: options.signal,
				});
				eventsRan = true;
			} else {
				const window = prepareSettlementForNodes(stagingStore, storyId, [
					node.id,
				]);
				if (window !== null) {
					const settleResult = await countingClient.complete(
						{
							messages: buildSettlementMessages(window),
							model: options.model,
							temperature: 0,
							signal: options.signal,
						},
						NO_CONTINUATION,
					);
					applySettlementProposals(
						stagingStore,
						window,
						parseSettleResponse(settleResult.text, window.nodeIds),
					);
				}
				const pathIdx = initial.startIdx + offset;
				const eventWindow: EventWindow = {
					floors: [node],
					span: [node],
					before: pathIdx > 0 ? (initial.path[pathIdx - 1] ?? null) : null,
					after:
						pathIdx + 1 < initial.path.length
							? (initial.path[pathIdx + 1] ?? null)
							: null,
				};
				const eventResult = await countingClient.complete(
					{
						messages: [
							{ role: "system", content: EVENT_EXTRACTION_SYSTEM_PROMPT },
							{ role: "user", content: formatEventWindow(eventWindow) },
						],
						model: options.model,
						temperature: 0,
						signal: options.signal,
					},
					NO_CONTINUATION,
				);
				recordExtractedEvents(
					stagingStore,
					storyId,
					eventWindow,
					parseEventBatchExtraction(eventResult.text, [node.id]),
				);
				eventsRan = true;
			}
			runningSnapshot = applyStateDiffsTo(
				runningSnapshot,
				store.getStateDiffsAtGeneration(node.id, generation),
			);
			stagedSnapshots.set(node.id, runningSnapshot);
			replayedNodes.push({
				nodeId: node.id,
				diffsReplayed: true,
				eventsReplayed: eventsRan,
			});
		}

		const pathIds = new Set(initial.path.map((node) => node.id));
		const now = new Date().toISOString();
		const staleBranchHeadIds = store.uow.run((ports) => {
			if (options.signal?.aborted === true) {
				throw new Error("后台重放已被取消");
			}
			assertReplayCas(
				store,
				storyId,
				initialHead.headNodeId,
				initialHead.headRevision,
			);
			const commitWatermark = readPlayerStateWatermark(() =>
				ports.playerEdits.listPlayerEdits(storyId, { kind: "state" }),
			);
			if (
				commitWatermark.maxEditId > initialWatermark.maxEditId ||
				commitWatermark.maxDiffId > initialWatermark.maxDiffId
			) {
				throw new ReplayConflictError(
					"重放期间检测到新的玩家台账修改或锁定，已中止提交以保护玩家状态",
				);
			}
			const latestPath = store.getPathToHead(storyId);
			if (computeAncestorPathHash(latestPath) !== initial.branchPathHash) {
				throw new CasConflictError({
					code: "CAS_CONFLICT",
					storyId,
					expectedHeadId: initialHead.headNodeId,
					actualHeadId: latestPath.at(-1)?.id ?? null,
					expectedRevision: initialHead.headRevision,
					actualRevision: store.getHeadState(storyId).headRevision,
				});
			}
			flushReplayStagingMutations(store, ports, storyId, mutations);
			for (const hook of options.turnCommitHooks ?? []) {
				hook.flushReplayStage?.({
					ports,
					storyId,
					staging: stagingBuffer,
				});
			}
			const siblingHeads = ports.replay.findSiblingLeafBranches(
				startNodeId,
				pathIds,
			);
			const clearStaleBranchHeadIds = ports.replay
				.listReplayStaleBranches(storyId)
				.filter((item) => {
					if (!pathIds.has(item.branchHeadId)) return false;
					const staleStartIdx = initial.path.findIndex(
						(node) => node.id === item.startNodeId,
					);
					if (staleStartIdx < 0) return false;
					if (initial.startIdx <= staleStartIdx + 1) return true;
					return initial.path
						.slice(staleStartIdx + 1, initial.startIdx)
						.every((node) => node.role !== "assistant");
				})
				.map((item) => item.branchHeadId);
			ports.replay.commitReplayRun({
				runId,
				committedAt: now,
				nodes: replayedNodes,
				staleBranches: siblingHeads.map((branchHeadId) => ({
					branchHeadId,
					startNodeId,
					reason: STALE_BRANCH_REASON,
				})),
				clearStaleBranchHeadIds,
			});
			ports.ledgerDiffs.invalidateStateSnapshots([startNodeId]);
			for (const [nodeId, state] of stagedSnapshots) {
				ports.ledgerDiffs.saveStateSnapshot(nodeId, storyId, state, now);
			}
			store.addBackgroundJobUsage(runningJobId, usage);
			for (const event of usageEvents) {
				ports.usage.recordLlmUsage(event);
			}
			store.finishBackgroundJob(runningJobId, now);
			return siblingHeads;
		});

		return {
			runId,
			status: "committed",
			mode: "llm",
			replayGeneration: generation,
			recomputedNodes: range.length,
			staleBranchHeadIds,
		};
	} catch (error) {
		const rawMessage = error instanceof Error ? error.message : String(error);
		const summary = summarizeBackgroundError(rawMessage) || "后台重放失败";
		store.uow.run((ports) => {
			store.addBackgroundJobUsage(runningJobId, usage);
			for (const event of usageEvents) {
				ports.usage.recordLlmUsage(event);
			}
			ports.replay.failReplayRun({
				runId,
				failedNodeId: currentNodeId,
				error: summary,
			});
			store.failBackgroundJob(runningJobId, {
				error: summary,
				maxAttempts: Math.max(1, runningAttempts),
			});
		});
		if (isCasConflictError(error) || isReplayConflictError(error)) {
			throw error;
		}
		return {
			runId,
			status: "failed",
			mode: "llm",
			replayGeneration: generation,
			recomputedNodes: 0,
			staleBranchHeadIds: [],
			failedNodeId: currentNodeId,
			error: summary,
		};
	}
}

export async function runBackgroundReplay(
	options: RunBackgroundReplayOptions,
): Promise<BackgroundReplayResult> {
	if (options.mode === "deterministic") {
		return recomputeBackgroundFromNode(options);
	}
	if (options.client === undefined || options.client === null) {
		throw new Error("重放后台结算需要可用的后台模型客户端");
	}
	return replayBackgroundFromNode({
		...options,
		client: options.client,
	});
}
