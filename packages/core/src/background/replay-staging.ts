import type {
	DirectorCandidateAction,
	ReplaceDirectorCandidateActionsOptions,
} from "../domain/director-notes.js";
import type {
	DirectorBeatState,
	NewDirectorBeatStateInput,
} from "../domain/director-plan.js";
import type { NewPlayerEdit, PlayerEdit } from "../domain/edits.js";
import type { Entity, NewEntityInput } from "../domain/entity.js";
import type {
	LedgerChangeCard,
	LedgerSettlement,
	NewLedgerChangeCardInput,
	NewLedgerSettlement,
} from "../domain/ledger-records.js";
import type { MemoryEvent, NewMemoryEventInput } from "../domain/memory.js";
import type {
	LedgerDiffsPort,
	MemoryRejectionRecord,
	PlayerEditsPort,
	UnitOfWork,
	UnitOfWorkPorts,
	UpsertEventExtractionInput,
} from "../domain/ports.js";
import type { NewSceneLog, SceneLog } from "../domain/scene-log.js";
import type { JsonObject } from "../json.js";
import { applyStateDiffsTo } from "../state.js";
import type { RecordEventExtractionsInput } from "../store/repos/memory.js";
import type { StoryStore } from "../store/story-store.js";
import type { NewStateDiff, StateDiff, StateSnapshot } from "../timeline.js";
import type { SceneLogStore } from "./scene-log-job.js";

export type StagedCanonCursorInput = Parameters<
	StoryStore["saveCanonCursor"]
>[0];

export interface ReplayStagingMutations {
	readonly entities: NewEntityInput[];
	readonly playerEdits: NewPlayerEdit[];
	readonly settlements: Map<string, NewLedgerSettlement>;
	readonly sceneLogs: Map<string, NewSceneLog>;
	readonly eventExtractions: Map<string, UpsertEventExtractionInput>;
	readonly eventQuotes: { eventId: string; quote: string }[];
	readonly rejections: MemoryRejectionRecord[];
	readonly candidateActions: Map<
		string,
		ReplaceDirectorCandidateActionsOptions
	>;
	readonly beatStates: Map<string, NewDirectorBeatStateInput>;
	readonly changeCards: Map<string, NewLedgerChangeCardInput>;
	readonly canonCursors: Map<string, StagedCanonCursorInput>;
}

export function createStagingMutations(): ReplayStagingMutations {
	return {
		entities: [],
		playerEdits: [],
		settlements: new Map(),
		sceneLogs: new Map(),
		eventExtractions: new Map(),
		eventQuotes: [],
		rejections: [],
		candidateActions: new Map(),
		beatStates: new Map(),
		changeCards: new Map(),
		canonCursors: new Map(),
	};
}

export interface ReplayStagingContext {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly replayGeneration: number;
	readonly stagedNodeIds: ReadonlySet<string>;
	readonly stagedSnapshots: ReadonlyMap<string, JsonObject>;
	readonly getCurrentParentSnapshot: () => JsonObject;
	readonly getCurrentNodeId: () => string | null;
	readonly mutations: ReplayStagingMutations;
}

/**
 * 重放 staging 阶段的存储适配器：
 * - state_diffs 与 memory_events 直接带 `replayGeneration` 落库（不触动快照、不污染已提交读）；
 * - 覆盖写表（scene_logs、ledger_settlements、entities 等）全部暂存在内存，仅在单次 `uow.run` 原子转正时落盘。
 */
export function createReplayStagingStore(
	ctx: ReplayStagingContext,
): SceneLogStore {
	const { store, storyId, replayGeneration, mutations } = ctx;
	const nowIso = (): string => new Date().toISOString();

	const snapshotOf = (nodeId: string): StateSnapshot => {
		const cached = ctx.stagedSnapshots.get(nodeId);
		if (cached !== undefined) {
			return {
				nodeId,
				storyId,
				state: cached,
				computedAt: nowIso(),
			};
		}
		if (ctx.getCurrentNodeId() === nodeId) {
			const stagedDiffs = store.getStateDiffsAtGeneration(
				nodeId,
				replayGeneration,
			);
			return {
				nodeId,
				storyId,
				state: applyStateDiffsTo(ctx.getCurrentParentSnapshot(), stagedDiffs),
				computedAt: nowIso(),
			};
		}
		return store.getStateSnapshot(nodeId);
	};

	const stateDiffsOf = (nodeId: string): StateDiff[] => {
		if (ctx.stagedNodeIds.has(nodeId)) {
			return store.getStateDiffsAtGeneration(nodeId, replayGeneration);
		}
		return store.getStateDiffs(nodeId);
	};

	const appendDiffs = (inputs: readonly NewStateDiff[]): StateDiff[] =>
		store.ports.ledgerDiffs.appendStateDiffs(
			inputs.map((item) => ({ ...item, replayGeneration })),
		);

	const stagingLedgerDiffs: LedgerDiffsPort = {
		appendStateDiff(input) {
			const [stored] = appendDiffs([input]);
			if (stored === undefined) {
				throw new Error("重放状态 diff 写入失败");
			}
			return stored;
		},
		appendStateDiffs: appendDiffs,
		getStateDiffs: stateDiffsOf,
		getStateDiffsAtGeneration: (nodeId, gen) =>
			store.getStateDiffsAtGeneration(nodeId, gen),
		deleteStateDiffs(nodeId, ids) {
			if (!ctx.stagedNodeIds.has(nodeId) || ids.length === 0) return 0;
			const stagedIds = new Set(
				store
					.getStateDiffsAtGeneration(nodeId, replayGeneration)
					.map((d) => d.id),
			);
			const safeIds = ids.filter((id) => stagedIds.has(id));
			return safeIds.length === 0
				? 0
				: store.ports.ledgerDiffs.deleteStateDiffs(nodeId, safeIds);
		},
		getStateDiffsAlongPath: (nodeId) => {
			const path = store.getPathToNode(nodeId);
			const result: StateDiff[] = [];
			for (const node of path) {
				result.push(...stateDiffsOf(node.id));
			}
			return result;
		},
		countStateDiffsAlongPath: (nodeId) => {
			const path = store.getPathToNode(nodeId);
			let count = 0;
			for (const node of path) {
				count += stateDiffsOf(node.id).length;
			}
			return count;
		},
		getStateSnapshot: snapshotOf,
		getStateSnapshotAtHead: (targetStoryId) => {
			const head = store.getHead(targetStoryId);
			return head === null ? null : snapshotOf(head.id);
		},
		invalidateStateSnapshots: () => {},
		saveStateSnapshot: (nodeId, targetStoryId, state, computedAt) => ({
			nodeId,
			storyId: targetStoryId,
			state,
			computedAt: computedAt ?? nowIso(),
		}),
	};

	const stagingPlayerEdits: PlayerEditsPort = {
		savePlayerEdit: (input: NewPlayerEdit): PlayerEdit => {
			mutations.playerEdits.push(input);
			return {
				id: -mutations.playerEdits.length,
				storyId: input.storyId,
				nodeId: input.nodeId ?? null,
				kind: input.kind,
				target: input.target,
				value: input.value ?? null,
				locked: input.locked === true,
				disabled: input.disabled === true,
				source: input.source ?? "player",
				note: input.note ?? null,
				createdAt: nowIso(),
			};
		},
		listPlayerEdits: (targetStoryId, filter) =>
			store.listPlayerEdits(targetStoryId, filter),
		getLockedEditValue: (targetStoryId, kind, target, nodeId) =>
			store.ports.playerEdits.getLockedEditValue(
				targetStoryId,
				kind,
				target,
				nodeId,
			),
		listLockedStatePaths: (targetStoryId, nodeId) =>
			store.ports.playerEdits.listLockedStatePaths(targetStoryId, nodeId),
	};

	const stagingPorts: UnitOfWorkPorts = {
		nodes: store.ports.nodes,
		ledgerDiffs: stagingLedgerDiffs,
		playerEdits: stagingPlayerEdits,
		stories: store.ports.stories,
		entities: {
			upsertEntity: (input) => upsertStagedEntity(store, mutations, input),
		},
		ledger: {
			getLedgerChangeCard: (id) => store.getLedgerChangeCard(id),
			upsertLedgerChangeCard: (input) =>
				upsertStagedChangeCard(mutations, input),
			updateLedgerChangeCardStatus: (id, status, decidedAt) =>
				store.ports.ledger.updateLedgerChangeCardStatus(id, status, decidedAt),
			recordLedgerSettlement: (input) =>
				stageSettlement(mutations, input, false),
			upsertLedgerSettlement: (input) =>
				stageSettlement(mutations, input, true),
		},
		scenes: {
			saveSceneControl: (input) => store.ports.scenes.saveSceneControl(input),
			saveSceneLog: (input) => stageSceneLog(mutations, input),
			recordMemoryRejection: (input) => {
				mutations.rejections.push(input);
			},
			saveMemoryEventQuotes: (_targetStoryId, items) => {
				mutations.eventQuotes.push(...items);
			},
			insertSummary: (input) => store.ports.scenes.insertSummary(input),
			insertChapterCompression: (input) =>
				store.ports.scenes.insertChapterCompression(input),
		},
		directorLines: {
			saveDirectorNotes: (input) =>
				store.ports.directorLines.saveDirectorNotes(input),
			insertPlotNotes: (inputs) =>
				store.ports.directorLines.insertPlotNotes(inputs),
			saveDirectorChapterPlan: (input) =>
				store.ports.directorLines.saveDirectorChapterPlan(input),
			muteDirectorLine: (targetStoryId, lineId, nodeId) =>
				store.ports.directorLines.muteDirectorLine(
					targetStoryId,
					lineId,
					nodeId,
				),
			replaceDirectorCandidateActions: (input) =>
				stageCandidateActions(mutations, input),
		},
		directorPlan: {
			saveDirectorBeatState: (input) => stageBeatState(mutations, input),
			insertPendingWorldBeats: (inputs) =>
				store.ports.directorPlan.insertPendingWorldBeats(inputs),
			updatePendingWorldBeatStatus: (storyId, beatId, status, surfacedNodeId) =>
				store.ports.directorPlan.updatePendingWorldBeatStatus(
					storyId,
					beatId,
					status,
					surfacedNodeId,
				),
		},
		memory: {
			getEventsForPath: (nodeId, options) =>
				store.getEventsForPath(nodeId, options),
			insertMemoryEvents: (
				inputs: readonly NewMemoryEventInput[],
			): MemoryEvent[] =>
				store.insertMemoryEvents(
					inputs.map((item) => ({ ...item, replayGeneration })),
				),
			upsertEventExtraction: (input) => {
				mutations.eventExtractions.set(input.nodeId, input);
			},
		},
		turns: store.ports.turns,
		images: store.ports.images,
		preferences: store.ports.preferences,
		personas: store.ports.personas,
		replay: store.ports.replay,
		worldCodex: store.ports.worldCodex,
	};

	const stagingUow: UnitOfWork = {
		run<T>(fn: (ports: UnitOfWorkPorts) => T): T {
			return fn(stagingPorts);
		},
	};

	return {
		ports: stagingPorts,
		uow: stagingUow,
		getNode: (id) => store.getNode(id),
		getPathToNode: (nodeId) => store.getPathToNode(nodeId),
		getPathToHead: (targetStoryId) => store.getPathToHead(targetStoryId),
		getHead: (targetStoryId) => store.getHead(targetStoryId),
		getSceneLog: (nodeId) => {
			const staged = mutations.sceneLogs.get(nodeId);
			if (staged !== undefined) {
				return toSceneLog(staged);
			}
			return store.getSceneLog(nodeId);
		},
		listSceneControlKindsOnPath: (nodeId, kind) =>
			store.listSceneControlKindsOnPath(nodeId, kind),
		getStateSnapshot: snapshotOf,
		getStateDiffs: stateDiffsOf,
		getStateDiffsAlongPath: stagingLedgerDiffs.getStateDiffsAlongPath,
		appendStateDiffs: appendDiffs,
		deleteStateDiffs: stagingLedgerDiffs.deleteStateDiffs,
		resolveEntities: (alias, options) => store.resolveEntities(alias, options),
		upsertEntity: stagingPorts.entities.upsertEntity,
		getLedgerSettlement: (nodeId) => {
			const staged = mutations.settlements.get(nodeId);
			if (staged !== undefined) {
				return {
					nodeId: staged.nodeId,
					storyId: staged.storyId,
					source: staged.source,
					addedCount: staged.addedCount,
					repairs: [...staged.repairs],
					createdAt: staged.createdAt ?? nowIso(),
				};
			}
			// 正在重放的楼层在 staging 中一律视为未结算，避免 scene-log-job 跳过写入。
			return ctx.stagedNodeIds.has(nodeId)
				? null
				: store.getLedgerSettlement(nodeId);
		},
		recordLedgerSettlement: stagingPorts.ledger.recordLedgerSettlement,
		insertLedgerChangeCard: stagingPorts.ledger.upsertLedgerChangeCard,
		recordMemoryRejection: stagingPorts.scenes.recordMemoryRejection,
		saveSceneLog: stagingPorts.scenes.saveSceneLog,
		replaceDirectorCandidateActions:
			stagingPorts.directorLines.replaceDirectorCandidateActions,
		listDirectorPlanEntries: (targetStoryId) =>
			store.listDirectorPlanEntries(targetStoryId),
		listDirectorBeatStatesAlongPath: (nodeId) => {
			const base = store.listDirectorBeatStatesAlongPath(nodeId);
			if (mutations.beatStates.size === 0) return base;
			const pathIds = new Set(store.getPathToNode(nodeId).map((n) => n.id));
			const merged = base.map((item) => {
				const staged = mutations.beatStates.get(item.nodeId);
				return staged === undefined ? item : toBeatState(staged);
			});
			const seen = new Set(merged.map((item) => item.nodeId));
			const extra: DirectorBeatState[] = [];
			for (const [nId, staged] of mutations.beatStates) {
				if (!seen.has(nId) && pathIds.has(nId)) {
					extra.push(toBeatState(staged));
				}
			}
			return [...extra, ...merged];
		},
		saveDirectorBeatState: stagingPorts.directorPlan.saveDirectorBeatState,
		listImportAuditEntries: (targetStoryId) =>
			store.listImportAuditEntries(targetStoryId),
		listLoreEntries: (targetStoryId) => store.listLoreEntries(targetStoryId),
		listEntities: (targetStoryId, options) =>
			store.listEntities(targetStoryId, options),
		listStoryRules: (targetStoryId) => store.listStoryRules(targetStoryId),
		getStorySettings: (targetStoryId) => store.getStorySettings(targetStoryId),
		getLatestSceneLogOnPath: (nodeId) => store.getLatestSceneLogOnPath(nodeId),
		listEntityProfiles: (targetStoryId, options) =>
			store.listEntityProfiles(targetStoryId, options),
		getStoryValue: (targetStoryId, key) =>
			store.getStoryValue(targetStoryId, key),
		setStoryValue: () => undefined,
		listBackgroundJobs: (options) => store.listBackgroundJobs(options),
		listSceneArchivesAlongPath: (nodeId) =>
			store.listSceneArchivesAlongPath(nodeId),
		getMemoryEventQuotes: (targetStoryId) =>
			store.getMemoryEventQuotes(targetStoryId),
		getEventsForPath: (nodeId, options) =>
			store.getEventsForPath(nodeId, options),
		listPlayerEdits: stagingPlayerEdits.listPlayerEdits,
		savePlayerEdit: stagingPlayerEdits.savePlayerEdit,
		recordEventExtractions: (input: RecordEventExtractionsInput) => {
			store.recordEventExtractions({
				...input,
				replayGeneration,
			});
			const counts = new Map<string, number>(
				input.nodeIds.map((id) => [id, 0]),
			);
			for (const event of input.events) {
				counts.set(
					event.sourceNodeId,
					(counts.get(event.sourceNodeId) ?? 0) + 1,
				);
			}
			for (const nodeId of input.nodeIds) {
				mutations.eventExtractions.set(nodeId, {
					nodeId,
					storyId: input.storyId,
					eventCount: counts.get(nodeId) ?? 0,
					createdAt: input.createdAt,
				});
			}
		},
		saveMemoryEventQuotes: stagingPorts.scenes.saveMemoryEventQuotes,
		getStoryCanonBinding: (targetStoryId) =>
			store.getStoryCanonBinding(targetStoryId),
		listCanonEvents: (bookId) => store.listCanonEvents(bookId),
		getCanonCursor: (targetStoryId, nodeId) => {
			const staged = mutations.canonCursors.get(nodeId);
			if (staged !== undefined && staged.storyId === targetStoryId) {
				return {
					storyId: staged.storyId,
					nodeId: staged.nodeId,
					eventId: staged.eventId,
					eventOrdinal: staged.eventOrdinal,
					chapterOrdinal: staged.chapterOrdinal,
					fromHere: staged.fromHere === true,
					createdAt: staged.createdAt ?? nowIso(),
				};
			}
			return store.getCanonCursor(targetStoryId, nodeId);
		},
		saveCanonCursor: (input) => {
			mutations.canonCursors.set(input.nodeId, input);
			return {
				storyId: input.storyId,
				nodeId: input.nodeId,
				eventId: input.eventId,
				eventOrdinal: input.eventOrdinal,
				chapterOrdinal: input.chapterOrdinal,
				fromHere: input.fromHere === true,
				createdAt: input.createdAt ?? nowIso(),
			};
		},
		listCanonEventEdits: (targetStoryId, eventId) =>
			store.listCanonEventEdits(targetStoryId, eventId),
		getCanonBook: (bookId) => store.getCanonBook(bookId),
		getCanonChapter: (bookId, chapterId) =>
			store.getCanonChapter(bookId, chapterId),
		listCanonVoices: (bookId, options) =>
			store.listCanonVoices(bookId, options),
	};
}

export function flushReplayStagingMutations(
	store: StoryStore,
	ports: UnitOfWorkPorts,
	storyId: string,
	mutations: ReplayStagingMutations,
): void {
	for (const entity of mutations.entities) {
		ports.entities.upsertEntity(entity);
	}
	for (const edit of mutations.playerEdits) {
		ports.playerEdits.savePlayerEdit(edit);
	}
	for (const settlement of mutations.settlements.values()) {
		ports.ledger.upsertLedgerSettlement(settlement);
	}
	for (const card of mutations.changeCards.values()) {
		ports.ledger.upsertLedgerChangeCard(card);
	}
	for (const sceneLog of mutations.sceneLogs.values()) {
		ports.scenes.saveSceneLog(sceneLog);
	}
	for (const rejection of mutations.rejections) {
		ports.scenes.recordMemoryRejection(rejection);
	}
	for (const extraction of mutations.eventExtractions.values()) {
		ports.memory.upsertEventExtraction(extraction);
	}
	if (mutations.eventQuotes.length > 0) {
		ports.scenes.saveMemoryEventQuotes(storyId, mutations.eventQuotes);
	}
	for (const actions of mutations.candidateActions.values()) {
		ports.directorLines.replaceDirectorCandidateActions(actions);
	}
	for (const beatState of mutations.beatStates.values()) {
		ports.directorPlan.saveDirectorBeatState(beatState);
	}
	for (const cursor of mutations.canonCursors.values()) {
		store.saveCanonCursor(cursor);
	}
}

function upsertStagedEntity(
	store: StoryStore,
	mutations: ReplayStagingMutations,
	input: NewEntityInput,
): Entity {
	mutations.entities.push(input);
	const existing = store.findEntityByName(input.storyId, input.name);
	if (existing !== null) return existing;
	return {
		id: input.id ?? `staged-entity-${mutations.entities.length}`,
		storyId: input.storyId,
		kind: input.kind,
		name: input.name,
		description: input.description ?? "",
		source: input.source,
		createdAt: input.createdAt ?? new Date().toISOString(),
		aliases: [...(input.aliases ?? [])],
	};
}

function upsertStagedChangeCard(
	mutations: ReplayStagingMutations,
	input: NewLedgerChangeCardInput,
): LedgerChangeCard {
	mutations.changeCards.set(input.id, input);
	return {
		id: input.id,
		storyId: input.storyId,
		source: input.source,
		assistantConversationId: input.assistantConversationId ?? null,
		sourceNodeId: input.sourceNodeId,
		text: input.text,
		diffs: [...input.diffs],
		before: [...input.before],
		status: input.status,
		rejectionReason: input.rejectionReason ?? null,
		createdAt: input.createdAt ?? new Date().toISOString(),
		decidedAt: input.decidedAt ?? null,
	};
}

function stageSettlement(
	mutations: ReplayStagingMutations,
	input: NewLedgerSettlement,
	allowOverwrite: boolean,
): LedgerSettlement {
	if (!allowOverwrite && mutations.settlements.has(input.nodeId)) {
		throw new Error(`楼层 ${input.nodeId} 已经结算过`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	mutations.settlements.set(input.nodeId, { ...input, createdAt });
	return {
		nodeId: input.nodeId,
		storyId: input.storyId,
		source: input.source,
		addedCount: input.addedCount,
		repairs: [...input.repairs],
		createdAt,
	};
}

function stageSceneLog(
	mutations: ReplayStagingMutations,
	input: NewSceneLog,
): SceneLog {
	const createdAt = input.createdAt ?? new Date().toISOString();
	mutations.sceneLogs.set(input.nodeId, { ...input, createdAt });
	return toSceneLog({ ...input, createdAt });
}

function stageCandidateActions(
	mutations: ReplayStagingMutations,
	input: ReplaceDirectorCandidateActionsOptions,
): DirectorCandidateAction[] {
	const createdAt = input.createdAt ?? new Date().toISOString();
	mutations.candidateActions.set(input.nodeId, { ...input, createdAt });
	return input.actions.map((action, ordinal) => ({
		id: `staged-action-${input.nodeId}-${ordinal}`,
		storyId: input.storyId,
		nodeId: input.nodeId,
		ordinal,
		kind: action.kind,
		text: action.text.trim(),
		createdAt,
	}));
}

function stageBeatState(
	mutations: ReplayStagingMutations,
	input: NewDirectorBeatStateInput,
): DirectorBeatState {
	const createdAt = input.createdAt ?? new Date().toISOString();
	mutations.beatStates.set(input.nodeId, { ...input, createdAt });
	return toBeatState({ ...input, createdAt });
}

function toSceneLog(input: NewSceneLog): SceneLog {
	return {
		nodeId: input.nodeId,
		storyId: input.storyId,
		beat: input.beat,
		present: [...input.present],
		sceneEnds: input.sceneEnds,
		sceneCard: input.sceneCard ?? null,
		bits: [...(input.bits ?? [])],
		conditions: [...(input.conditions ?? [])],
		states: [...(input.states ?? [])],
		quotes: input.quotes ?? { submitted: 0, verified: 0 },
		repairs: [...(input.repairs ?? [])],
		...(input.hints === undefined ? {} : { hints: [...input.hints] }),
		createdAt: input.createdAt ?? new Date().toISOString(),
	};
}

function toBeatState(input: NewDirectorBeatStateInput): DirectorBeatState {
	return {
		nodeId: input.nodeId,
		storyId: input.storyId,
		beatId: input.beatId,
		completed: input.completed,
		createdAt: input.createdAt ?? new Date().toISOString(),
	};
}
