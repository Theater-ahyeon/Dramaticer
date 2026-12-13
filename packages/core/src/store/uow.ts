import type Database from "better-sqlite3";
import {
	computeStoryFeatureCapabilities,
	computeStoryPromiseLimit,
} from "../domain/features.js";
import {
	AsyncUnitOfWorkError,
	type DirectorLinesUowPort,
	type DirectorPlanUowPort,
	type EntitiesUowPort,
	type LedgerDiffsPort,
	type LedgerUowPort,
	type MemoryEventsUowPort,
	type NodesPort,
	type PersonasUowPort,
	type PlayerEditsPort,
	type PreferencesUowPort,
	type ScenesUowPort,
	type SqliteExtensionPort,
	type StoriesUowPort,
	type TurnsUowPort,
	type UnitOfWork,
	type UnitOfWorkPorts,
	type UsageUowPort,
	type WritingPresetsUowPort,
} from "../domain/ports.js";
import type { ReplayUowPort } from "../domain/replay.js";
import type { ChunkStrategy } from "../domain/retrieval.js";
import type { StoreCrossRepoPorts, StoreRepoDeps } from "./repos/base.js";
import type { DirectorLinesRepo } from "./repos/director-lines.js";
import type { DirectorPlanRepo } from "./repos/director-plan.js";
import type { EntitiesRepo } from "./repos/entities.js";
import type { LedgerRepo } from "./repos/ledger.js";
import type { LoreRepo } from "./repos/lore.js";
import type { MemoryRepo } from "./repos/memory.js";
import type { NodesRepo } from "./repos/nodes.js";
import type { PersonasRepo } from "./repos/personas.js";
import type { ReplayRepo } from "./repos/replay.js";
import type { ScenesRepo } from "./repos/scenes.js";
import type { StoriesRepo } from "./repos/stories.js";
import type { TurnsRepo } from "./repos/turns.js";
import type { UsageRepo } from "./repos/usage.js";
import type { WorldCodexRepo } from "./repos/world-codex.js";
import type { WritingPresetsRepo } from "./repos/writing-presets.js";

function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		value !== null &&
		(typeof value === "object" || typeof value === "function") &&
		typeof (value as { readonly then?: unknown }).then === "function"
	);
}

/** 构造所有领域仓储共用的窄依赖包；跨仓储回调延迟读取组合根里的仓储实例。 */
export function buildStoreRepoDeps(input: {
	readonly nodes: NodesPort;
	readonly playerEdits: PlayerEditsPort;
	readonly embeddingDimensions: number;
	readonly chunkStrategy: ChunkStrategy;
	readonly onBeforeDestructiveOp?: (reason: string) => void;
	readonly getRepos: () => {
		readonly stories: StoriesRepo;
		readonly entities: EntitiesRepo;
		readonly memory: MemoryRepo;
		readonly turns: TurnsRepo;
		readonly assistant: {
			readonly getAssistantConversation: (
				id: string,
			) => ReturnType<
				import("./repos/assistant.js").AssistantRepo["getAssistantConversation"]
			>;
		};
		readonly nodes: NodesRepo;
		readonly ledger: LedgerRepo;
		readonly lore: LoreRepo;
		readonly replay: ReplayRepo;
	};
}): StoreRepoDeps {
	const cross: StoreCrossRepoPorts = {
		getEntity: (entityId) => input.getRepos().entities.getEntity(entityId),
		insertMemoryEvents: (events) =>
			input.getRepos().memory.insertMemoryEvents(events),
		clearContextPacks: (storyId) =>
			input.getRepos().turns.clearContextPacks(storyId),
		getAssistantConversation: (id) =>
			input.getRepos().assistant.getAssistantConversation(id),
		recordPreference: (pref) => input.getRepos().nodes.recordPreference(pref),
		getLedgerChangeCard: (cardId) =>
			input.getRepos().ledger.getLedgerChangeCard(cardId),
		readPromiseLimit: (storyId) => {
			const repos = input.getRepos();
			const settings = repos.stories.getStorySettings(storyId);
			const capabilities = computeStoryFeatureCapabilities({
				auditEntries: repos.lore.listImportAuditEntries(storyId),
				loreCount: repos.lore.listLoreEntries(storyId).length,
				entityCount: repos.entities.listEntities(storyId).length,
				ruleCount: repos.lore.listStoryRules(storyId).length,
			});
			return computeStoryPromiseLimit({
				tier: settings.featureTier,
				overrides: settings.featureSwitches,
				capabilities,
			});
		},
		getActiveStagingReplay: (storyId) =>
			input.getRepos().replay.getActiveStagingReplay(storyId),
	};
	return Object.freeze({
		nodes: input.nodes,
		playerEdits: input.playerEdits,
		embeddingDimensions: input.embeddingDimensions,
		chunkStrategy: input.chunkStrategy,
		cross: Object.freeze(cross),
		...(input.onBeforeDestructiveOp === undefined
			? {}
			: { onBeforeDestructiveOp: input.onBeforeDestructiveOp }),
	});
}

export function createSqliteExtensionPort(
	getDb: () => Database.Database,
): SqliteExtensionPort {
	return {
		prepare(sql: string) {
			const stmt = getDb().prepare(sql);
			return {
				run: (...params: unknown[]) => stmt.run(...params),
				get: (...params: unknown[]) => stmt.get(...params),
				all: (...params: unknown[]) => stmt.all(...params),
			};
		},
		exec(sql: string) {
			getDb().exec(sql);
		},
		transaction<T>(fn: () => T): () => T {
			return getDb().transaction(fn);
		},
	};
}

export interface UnitOfWorkPortsSource {
	readonly sqlite: SqliteExtensionPort;
	readonly nodes: NodesPort;
	readonly ledgerDiffs: LedgerDiffsPort;
	readonly playerEdits: PlayerEditsPort;
	readonly stories: StoriesRepo;
	readonly entities: EntitiesRepo;
	readonly ledger: LedgerRepo;
	readonly scenes: ScenesRepo;
	readonly directorLines: DirectorLinesRepo;
	readonly directorPlan: DirectorPlanRepo;
	readonly memory: MemoryRepo;
	readonly turns: TurnsRepo;
	readonly preferences: NodesRepo;
	readonly personas: PersonasRepo;
	readonly writingPresets: WritingPresetsRepo;
	readonly replay: ReplayRepo;
	readonly worldCodex: WorldCodexRepo;
	readonly usage: UsageRepo;
}

/** 构造发放给同步 UnitOfWork.run 与 StoryStore.ports 的动态委托端口集合（§1.2）。 */
export function createUnitOfWorkPorts(
	inputOrGetter: UnitOfWorkPortsSource | (() => UnitOfWorkPortsSource),
): UnitOfWorkPorts {
	const getInput =
		typeof inputOrGetter === "function" ? inputOrGetter : () => inputOrGetter;
	const nodes: NodesPort = {
		appendNode: (value) => getInput().nodes.appendNode(value),
		getNode: (id) => getInput().nodes.getNode(id),
		listStoryNodes: (storyId) => getInput().nodes.listStoryNodes(storyId),
		listStoryNodeSummaries: (storyId) =>
			getInput().nodes.listStoryNodeSummaries(storyId),
		countSiblingsForNodes: (storyId, nodeIds) =>
			getInput().nodes.countSiblingsForNodes(storyId, nodeIds),
		listNodeCandidates: (nodeId, options) =>
			getInput().nodes.listNodeCandidates(nodeId, options),
		getPathToNode: (nodeId) => getInput().nodes.getPathToNode(nodeId),
		getHead: (storyId) => getInput().nodes.getHead(storyId),
		getHeadState: (storyId) => getInput().nodes.getHeadState(storyId),
		setHead: (storyId, nodeId, cas) =>
			getInput().nodes.setHead(storyId, nodeId, cas),
		getPathToHead: (storyId) => getInput().nodes.getPathToHead(storyId),
		swipeNode: (nodeId, raw, cas) =>
			getInput().nodes.swipeNode(nodeId, raw, cas),
		appendReplyVariant: (nodeId, raw) =>
			getInput().nodes.appendReplyVariant(nodeId, raw),
		editNode: (nodeId, raw, cas) => getInput().nodes.editNode(nodeId, raw, cas),
		isNodeConfirmed: (nodeId) => getInput().nodes.isNodeConfirmed(nodeId),
		countConfirmedAssistantNodesOnPath: (nodeId) =>
			getInput().nodes.countConfirmedAssistantNodesOnPath(nodeId),
		saveNodeMetadata: (value) => getInput().nodes.saveNodeMetadata(value),
		getNodeMetadata: (nodeId) => getInput().nodes.getNodeMetadata(nodeId),
		listNodeMetadataForNodes: (nodeIds) =>
			getInput().nodes.listNodeMetadataForNodes(nodeIds),
	};
	const ledgerDiffs: LedgerDiffsPort = {
		appendStateDiff: (value) => getInput().ledgerDiffs.appendStateDiff(value),
		appendStateDiffs: (values) =>
			getInput().ledgerDiffs.appendStateDiffs(values),
		getStateDiffs: (nodeId) => getInput().ledgerDiffs.getStateDiffs(nodeId),
		getStateDiffsAtGeneration: (nodeId, replayGeneration) =>
			getInput().ledgerDiffs.getStateDiffsAtGeneration(
				nodeId,
				replayGeneration,
			),
		deleteStateDiffs: (nodeId, ids) =>
			getInput().ledgerDiffs.deleteStateDiffs(nodeId, ids),
		getStateDiffsAlongPath: (nodeId) =>
			getInput().ledgerDiffs.getStateDiffsAlongPath(nodeId),
		countStateDiffsAlongPath: (nodeId) =>
			getInput().ledgerDiffs.countStateDiffsAlongPath(nodeId),
		getStateSnapshot: (nodeId) =>
			getInput().ledgerDiffs.getStateSnapshot(nodeId),
		getStateSnapshotAtHead: (storyId) =>
			getInput().ledgerDiffs.getStateSnapshotAtHead(storyId),
		getPreviousStateSnapshot: (nodeId) =>
			getInput().ledgerDiffs.getPreviousStateSnapshot?.(nodeId) ?? null,
		getLedgerNumericBounds: (storyId) =>
			getInput().ledgerDiffs.getLedgerNumericBounds?.(storyId) ?? {},
		invalidateStateSnapshots: (nodeIds) =>
			getInput().ledgerDiffs.invalidateStateSnapshots(nodeIds),
		saveStateSnapshot: (nodeId, storyId, state, computedAt) =>
			getInput().ledgerDiffs.saveStateSnapshot(
				nodeId,
				storyId,
				state,
				computedAt,
			),
	};
	const playerEdits: PlayerEditsPort = {
		savePlayerEdit: (value) => getInput().playerEdits.savePlayerEdit(value),
		listPlayerEdits: (storyId, filter) =>
			getInput().playerEdits.listPlayerEdits(storyId, filter),
		getLockedEditValue: (storyId, kind, target, nodeId) =>
			getInput().playerEdits.getLockedEditValue(storyId, kind, target, nodeId),
		listLockedStatePaths: (storyId, nodeId) =>
			getInput().playerEdits.listLockedStatePaths(storyId, nodeId),
	};
	const stories: StoriesUowPort = {
		createStory: (value) => getInput().stories.createStory(value),
		updateStoryTitle: (id, title) =>
			getInput().stories.updateStoryTitle(id, title),
		getStorySettings: (storyId) => getInput().stories.getStorySettings(storyId),
		updateStorySettings: (storyId, update) =>
			getInput().stories.updateStorySettings(storyId, update),
		getStoryValue: (storyId, key) =>
			getInput().stories.getStoryValue(storyId, key),
		setStoryValue: (storyId, key, value) =>
			getInput().stories.setStoryValue(storyId, key, value),
	};
	const entities: EntitiesUowPort = {
		upsertEntity: (value) => getInput().entities.upsertEntity(value),
	};
	const ledger: LedgerUowPort = {
		getLedgerChangeCard: (id) => getInput().ledger.getLedgerChangeCard(id),
		upsertLedgerChangeCard: (value) =>
			getInput().ledger.upsertLedgerChangeCard(value),
		updateLedgerChangeCardStatus: (id, status, decidedAt) =>
			getInput().ledger.updateLedgerChangeCardStatus(id, status, decidedAt),
		recordLedgerSettlement: (value) =>
			getInput().ledger.recordLedgerSettlement(value),
		upsertLedgerSettlement: (value) =>
			getInput().ledger.upsertLedgerSettlement(value),
	};
	const scenes: ScenesUowPort = {
		saveSceneControl: (value) => getInput().scenes.saveSceneControl(value),
		saveSceneLog: (value) => getInput().scenes.saveSceneLog(value),
		recordMemoryRejection: (value) =>
			getInput().scenes.recordMemoryRejection(value),
		saveMemoryEventQuotes: (storyId, items) =>
			getInput().scenes.saveMemoryEventQuotes(storyId, items),
		insertSummary: (value) => getInput().scenes.insertSummary(value),
		insertChapterCompression: (value) =>
			getInput().scenes.insertChapterCompression(value),
	};
	const directorLines: DirectorLinesUowPort = {
		saveDirectorNotes: (value) =>
			getInput().directorLines.saveDirectorNotes(value),
		insertPlotNotes: (values) =>
			getInput().directorLines.insertPlotNotes(values),
		saveDirectorChapterPlan: (value) =>
			getInput().directorLines.saveDirectorChapterPlan(value),
		muteDirectorLine: (storyId, lineId, nodeId) =>
			getInput().directorLines.muteDirectorLine(storyId, lineId, nodeId),
		replaceDirectorCandidateActions: (value) =>
			getInput().directorLines.replaceDirectorCandidateActions(value),
	};
	const directorPlan: DirectorPlanUowPort = {
		saveDirectorBeatState: (value) =>
			getInput().directorPlan.saveDirectorBeatState(value),
		insertPendingWorldBeats: (values) =>
			getInput().directorPlan.insertPendingWorldBeats(values),
		updatePendingWorldBeatStatus: (storyId, beatId, status, surfacedNodeId) =>
			getInput().directorPlan.updatePendingWorldBeatStatus(
				storyId,
				beatId,
				status,
				surfacedNodeId,
			),
	};
	const memory: MemoryEventsUowPort = {
		getEventsForPath: (nodeId, options) =>
			getInput().memory.getEventsForPath(nodeId, options),
		insertMemoryEvents: (inputs) =>
			getInput().memory.insertMemoryEvents(inputs),
		upsertEventExtraction: (value) =>
			getInput().memory.upsertEventExtraction(value),
	};
	const turns: TurnsUowPort = {
		saveTurnTrace: (trace) => getInput().turns.saveTurnTrace(trace),
		getTurnTrace: (nodeId) => getInput().turns.getTurnTrace(nodeId),
		finishTurnRun: (value) => getInput().turns.finishTurnRun(value),
		countTurnRunEvents: (runId) => getInput().turns.countTurnRunEvents(runId),
	};
	const preferences: PreferencesUowPort = {
		recordPreference: (value) => getInput().preferences.recordPreference(value),
	};
	const personas: PersonasUowPort = {
		listPersonas: () => getInput().personas.listPersonas(),
		getPersona: (id) => getInput().personas.getPersona(id),
		createPersona: (value) => getInput().personas.createPersona(value),
		updatePersona: (id, patch) => getInput().personas.updatePersona(id, patch),
		deletePersona: (id) => getInput().personas.deletePersona(id),
	};
	const writingPresets: WritingPresetsUowPort = {
		listWritingPresets: () => getInput().writingPresets.listWritingPresets(),
		getWritingPreset: (id) => getInput().writingPresets.getWritingPreset(id),
		getDefaultWritingPreset: () =>
			getInput().writingPresets.getDefaultWritingPreset(),
		createWritingPreset: (value) =>
			getInput().writingPresets.createWritingPreset(value),
		updateWritingPreset: (id, patch) =>
			getInput().writingPresets.updateWritingPreset(id, patch),
		setDefaultWritingPreset: (id) =>
			getInput().writingPresets.setDefaultWritingPreset(id),
		deleteWritingPreset: (id) =>
			getInput().writingPresets.deleteWritingPreset(id),
	};
	const replay: ReplayUowPort = {
		allocateNextGeneration: (storyId) =>
			getInput().replay.allocateNextGeneration(storyId),
		createReplayRun: (value) => getInput().replay.createReplayRun(value),
		getReplayRun: (id) => getInput().replay.getReplayRun(id),
		getActiveStagingReplay: (storyId) =>
			getInput().replay.getActiveStagingReplay(storyId),
		commitReplayRun: (value) => getInput().replay.commitReplayRun(value),
		failReplayRun: (value) => getInput().replay.failReplayRun(value),
		findSiblingLeafBranches: (startNodeId, currentPathIds) =>
			getInput().replay.findSiblingLeafBranches(startNodeId, currentPathIds),
		listReplayStaleBranches: (storyId) =>
			getInput().replay.listReplayStaleBranches(storyId),
		clearReplayStaleBranches: (storyId, branchHeadIds) =>
			getInput().replay.clearReplayStaleBranches(storyId, branchHeadIds),
	};
	const worldCodex: UnitOfWorkPorts["worldCodex"] = {
		listWorldAxioms: (storyId, options) =>
			getInput().worldCodex.listWorldAxioms(storyId, options),
		upsertWorldAxiom: (value) => getInput().worldCodex.upsertWorldAxiom(value),
		deleteWorldAxiom: (storyId, id) =>
			getInput().worldCodex.deleteWorldAxiom(storyId, id),
		getEntityProfile: (entityId) =>
			getInput().worldCodex.getEntityProfile(entityId),
		listEntityProfiles: (storyId, options) =>
			getInput().worldCodex.listEntityProfiles(storyId, options),
		upsertEntityProfile: (value) =>
			getInput().worldCodex.upsertEntityProfile(value),
		deleteEntityProfile: (entityId) =>
			getInput().worldCodex.deleteEntityProfile(entityId),
		listEntityRelations: (storyId, options) =>
			getInput().worldCodex.listEntityRelations(storyId, options),
		upsertEntityRelation: (value) =>
			getInput().worldCodex.upsertEntityRelation(value),
		deleteEntityRelation: (storyId, id) =>
			getInput().worldCodex.deleteEntityRelation(storyId, id),
		listOpenThreads: (storyId, options) =>
			getInput().worldCodex.listOpenThreads(storyId, options),
		upsertOpenThread: (value) => getInput().worldCodex.upsertOpenThread(value),
		deleteOpenThread: (storyId, id) =>
			getInput().worldCodex.deleteOpenThread(storyId, id),
	};
	const usage: UsageUowPort = {
		recordLlmUsage: (value) => getInput().usage.recordLlmUsage(value),
	};
	const sqlite: SqliteExtensionPort = {
		prepare: (sql) => getInput().sqlite.prepare(sql),
		exec: (sql) => getInput().sqlite.exec(sql),
		transaction: (fn) => getInput().sqlite.transaction(fn),
	};
	return Object.freeze({
		sqlite: Object.freeze(sqlite),
		nodes: Object.freeze(nodes),
		ledgerDiffs: Object.freeze(ledgerDiffs),
		playerEdits: Object.freeze(playerEdits),
		stories: Object.freeze(stories),
		entities: Object.freeze(entities),
		ledger: Object.freeze(ledger),
		scenes: Object.freeze(scenes),
		directorLines: Object.freeze(directorLines),
		directorPlan: Object.freeze(directorPlan),
		memory: Object.freeze(memory),
		turns: Object.freeze(turns),
		preferences: Object.freeze(preferences),
		personas: Object.freeze(personas),
		writingPresets: Object.freeze(writingPresets),
		replay: Object.freeze(replay),
		worldCodex: Object.freeze(worldCodex),
		usage: Object.freeze(usage),
	});
}

/**
 * 同步 SQLite 单事务工作单元（§1.2）：
 * - 外层开启 `BEGIN IMMEDIATE`，嵌套调用使用独立 `SAVEPOINT`；
 * - 运行时检测回调返回值：若为 Promise 或任意 Thenable，立即回滚释放写锁并同步抛出 AsyncUnitOfWorkError。
 */
export class SqliteUnitOfWork implements UnitOfWork {
	readonly #db: Database.Database;
	readonly #ports: UnitOfWorkPorts;
	#savepointSeq = 0;

	constructor(db: Database.Database, ports: UnitOfWorkPorts) {
		this.#db = db;
		this.#ports = ports;
	}

	run<T>(fn: (ports: UnitOfWorkPorts) => T): T {
		const nested = this.#db.inTransaction;
		const savepoint = nested ? `uow_sp_${++this.#savepointSeq}` : null;
		if (savepoint !== null) {
			this.#db.exec(`SAVEPOINT ${savepoint}`);
		} else {
			this.#db.exec("BEGIN IMMEDIATE");
		}
		const rollback = (): void => {
			if (savepoint !== null) {
				if (this.#db.inTransaction) {
					this.#db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
					this.#db.exec(`RELEASE SAVEPOINT ${savepoint}`);
				}
			} else if (this.#db.inTransaction) {
				this.#db.exec("ROLLBACK");
			}
		};
		let result: T;
		try {
			result = fn(this.#ports);
		} catch (error) {
			rollback();
			throw error;
		}
		if (isThenable(result)) {
			rollback();
			// 挂空处理防止被抛弃的 async 回调在微任务里二次触发 UnhandledPromiseRejection。
			result.then(
				() => {},
				() => {},
			);
			throw new AsyncUnitOfWorkError();
		}
		if (savepoint !== null) {
			this.#db.exec(`RELEASE SAVEPOINT ${savepoint}`);
		} else {
			this.#db.exec("COMMIT");
		}
		return result;
	}
}
