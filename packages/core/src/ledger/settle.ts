import type { DomainBackgroundJobHandler } from "../domain/background.js";
import { resolveCurrentBeat } from "../domain/director-plan-resolve.js";
import type { LedgerWritePriority } from "../domain/ledger.js";
import { SECRET_LEAK_REASON } from "../domain/scene-log.js";
import { NO_CONTINUATION } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";
import { ledgerChangeCardId, readBeforeEntry } from "./cards.js";
import {
	DROPPED_EXTERNAL_NAMESPACE_WRITE_CODE,
	EXTERNAL_CARD_VAR_DROP_REASON,
	commitGuardedLedgerWrites,
} from "./gateway.js";
import type { LedgerSource } from "./schema.js";
import {
	collectKnowledgeFacts,
	planFloor,
	resolveWindowEntities,
} from "./settle-plan.js";
import {
	type FloorProposals,
	type SettleHandlerOptions,
	type SettlementWindow,
	buildSettlementMessages,
	isForbiddenPerFloorRelationPath,
	parseSettleResponse,
	prepareSettlement,
	resolveSettlementOptions,
} from "./settle-prompt.js";
import type { LedgerRepair } from "./settlement.js";

export {
	BASE_SYSTEM_PROMPT,
	type CoveredPath,
	type FloorProposals,
	type InvalidExistingDiff,
	LEDGER_PATH_GUIDE,
	PER_FLOOR_FORBIDDEN_RELATION_FIELDS,
	type PrepareSettlementOptions,
	SETTLEMENT_BEAT_PROMPT,
	SETTLE_CONFLICT_WINDOW_FLOORS,
	SETTLE_JOB_KIND,
	SETTLE_WINDOW_FLOORS,
	STATE_DEFINITION_ENTRY_CHAR_LIMIT,
	STATE_DEFINITION_TOTAL_CHAR_LIMIT,
	type SettleHandlerOptions,
	type SettlementStateDefinition,
	type SettlementWindow,
	type SettlerConflict,
	type WindowBeat,
	type WindowFloor,
	buildSettlementMessages,
	formatStateDefinitions,
	parseSettleResponse,
	prepareSettlement,
	prepareSettlementForNodes,
} from "./settle-prompt.js";

/** 生成台账结算的后台任务处理器。 */
export function createSettleHandler(
	options: SettleHandlerOptions = {},
): DomainBackgroundJobHandler<StoryStore> {
	const resolved = resolveSettlementOptions(options);
	return async ({ store, client, job, signal }) => {
		const window = prepareSettlement(store, job.storyId, resolved);
		if (window === null) return;
		const result = await client.complete(
			{
				messages: buildSettlementMessages(window),
				model: options.model,
				temperature: 0,
				signal,
			},
			NO_CONTINUATION,
		);
		applySettlementProposals(
			store,
			window,
			parseSettleResponse(result.text, window.nodeIds),
		);
	};
}

export interface ApplySettlementOptions {
	readonly priority?: LedgerWritePriority;
	readonly allowedPrefixes?: readonly string[];
	readonly writer?: string;
}

export type SettleStore = Pick<
	StoryStore,
	| "resolveEntities"
	| "uow"
	| "upsertEntity"
	| "getStateSnapshot"
	| "ports"
	| "recordMemoryRejection"
	| "deleteStateDiffs"
	| "recordLedgerSettlement"
	| "listDirectorPlanEntries"
	| "getNode"
	| "listDirectorBeatStatesAlongPath"
	| "saveDirectorBeatState"
	| "insertLedgerChangeCard"
>;

/**
 * 把整次结算输出写进台账：实体候选、实体建档、逐楼层的 diff（经统一受守结算网关）
 * 与变更卡在同一个事务里提交。
 */
export function applySettlementProposals(
	store: SettleStore,
	window: SettlementWindow,
	proposals: ReadonlyMap<string, FloorProposals>,
	options: ApplySettlementOptions = {},
): void {
	const resolution = resolveWindowEntities(
		store,
		window.storyId,
		window.floors,
		proposals,
	);
	const knowledgeFacts = collectKnowledgeFacts(window.snapshot);
	store.uow.run(() => {
		const beatByNode = new Map(
			(window.beats ?? []).map((beat) => [beat.nodeId, beat]),
		);
		for (const entity of resolution.promoted) {
			store.upsertEntity(entity);
		}
		for (const floor of window.floors) {
			const previousSnapshot =
				floor.parentId === null
					? {}
					: store.getStateSnapshot(floor.parentId).state;
			const lockedPaths = store.ports.playerEdits.listLockedStatePaths(
				window.storyId,
				floor.nodeId,
			);
			const plan = planFloor(
				floor,
				proposals.get(floor.nodeId) ?? null,
				resolution.canonical,
				knowledgeFacts,
				previousSnapshot,
				lockedPaths,
			);
			if (plan.deleteIds.length > 0)
				store.deleteStateDiffs(plan.nodeId, plan.deleteIds);
			const writer = options.writer ?? "settle";
			const perFloorAllowedDiffs = [];
			const forbiddenRelationRepairs: LedgerRepair[] = [];
			for (const diff of plan.diffs) {
				if (
					(writer === "settle" ||
						writer === "scene_log" ||
						writer === "gap_pass") &&
					isForbiddenPerFloorRelationPath(diff.path)
				) {
					forbiddenRelationRepairs.push({
						path: diff.path,
						action: "delete",
						reason: `每楼结算禁止写入关系情绪弧（由场末深线 scene_review 写入）：${diff.path.join(".")}`,
					});
					continue;
				}
				perFloorAllowedDiffs.push(diff);
			}
			const gateway =
				perFloorAllowedDiffs.length === 0
					? { accepted: [], rejected: [], clamped: [] }
					: commitGuardedLedgerWrites(store, {
							storyId: window.storyId,
							nodeId: plan.nodeId,
							priority: options.priority ?? "background_settler",
							source: "settler",
							allowedPrefixes: options.allowedPrefixes,
							writer,
							proposals: perFloorAllowedDiffs,
							previousSnapshots: new Map([[plan.nodeId, previousSnapshot]]),
						});
			const fills: LedgerRepair[] = gateway.accepted.map((d) => ({
				path: d.path,
				action: "fill",
				reason: d.reason ?? "结算器补齐了本楼层没有写入的事实",
			}));
			const clampRepairs: LedgerRepair[] = gateway.clamped.map((x) => ({
				path: x.path,
				action: "clamp",
				reason: x.reason,
			}));
			const guardRepairs: LedgerRepair[] = gateway.rejected.map((x) => ({
				path: x.path,
				action:
					x.code === "validation" ||
					x.code === DROPPED_EXTERNAL_NAMESPACE_WRITE_CODE
						? "delete"
						: "conflict",
				reason: x.reason,
			}));
			for (const r of plan.repairs) {
				const isExt = r.reason.startsWith(EXTERNAL_CARD_VAR_DROP_REASON);
				const isLeak = r.reason.includes(SECRET_LEAK_REASON);
				if (!isExt && !isLeak) continue;
				store.recordMemoryRejection({
					storyId: window.storyId,
					nodeId: plan.nodeId,
					kind: isExt ? DROPPED_EXTERNAL_NAMESPACE_WRITE_CODE : "state",
					text: r.path.join("."),
					reason: isExt ? r.reason : SECRET_LEAK_REASON,
				});
			}
			const source: LedgerSource =
				!plan.rejected &&
				gateway.accepted.length === 0 &&
				gateway.rejected.length === 0 &&
				gateway.clamped.length === 0 &&
				plan.repairs.length === 0 &&
				forbiddenRelationRepairs.length === 0
					? "model"
					: "settler";
			store.recordLedgerSettlement({
				nodeId: plan.nodeId,
				storyId: window.storyId,
				source,
				addedCount: gateway.accepted.length,
				repairs: [
					...plan.repairs,
					...forbiddenRelationRepairs,
					...fills,
					...clampRepairs,
					...guardRepairs,
				],
			});
			const beat = beatByNode.get(plan.nodeId);
			if (
				beat !== undefined &&
				floor.parentId !== null &&
				!plan.rejected &&
				plan.beatCompleted !== null
			) {
				// 结算窗口里的楼层按路径顺序处理；上一楼写下的完成记录会改变
				// 下一楼父节点处解析出的当前拍。
				const resolved = resolveCurrentBeat(
					store,
					window.storyId,
					floor.parentId,
				);
				if (resolved !== null && resolved.beat.id === beat.beatId) {
					store.saveDirectorBeatState({
						nodeId: plan.nodeId,
						storyId: window.storyId,
						beatId: beat.beatId,
						completed: plan.beatCompleted,
					});
				}
			}
			for (const fact of plan.conflictFacts) {
				store.insertLedgerChangeCard({
					id: ledgerChangeCardId([
						"settle",
						plan.nodeId,
						JSON.stringify(fact.path),
					]),
					storyId: window.storyId,
					source: "settler",
					sourceNodeId: plan.nodeId,
					text: fact.reason,
					diffs: [
						fact.diff.op === "set"
							? {
									path: fact.diff.path,
									op: "set",
									value: fact.diff.value,
								}
							: { path: fact.diff.path, op: "delete" },
					],
					before: [readBeforeEntry(window.snapshot, fact.path)],
					status: "pending",
				});
			}
		}
	});
}
