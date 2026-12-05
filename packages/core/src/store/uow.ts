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
	type ImagesUowPort,
	type LedgerDiffsPort,
	type LedgerUowPort,
	type MemoryEventsUowPort,
	type NodesPort,
	type PlayerEditsPort,
	type PreferencesUowPort,
	type ScenesUowPort,
	type StoriesUowPort,
	type TurnsUowPort,
	type UnitOfWork,
	type UnitOfWorkPorts,
} from "../domain/ports.js";
import type { ReplayUowPort } from "../domain/replay.js";
import type { ChunkStrategy } from "../domain/retrieval.js";
import type { StoreCrossRepoPorts, StoreRepoDeps } from "./repos/base.js";
import type { DirectorLinesRepo } from "./repos/director-lines.js";
import type { DirectorPlanRepo } from "./repos/director-plan.js";
import type { EntitiesRepo } from "./repos/entities.js";
import type { ImagesRepo } from "./repos/images.js";
import type { LedgerRepo } from "./repos/ledger.js";
import type { LoreRepo } from "./repos/lore.js";
import type { MemoryRepo } from "./repos/memory.js";
import type { NodesRepo } from "./repos/nodes.js";
import type { ReplayRepo } from "./repos/replay.js";
import type { ScenesRepo } from "./repos/scenes.js";
import type { StoriesRepo } from "./repos/stories.js";
import type { TurnsRepo } from "./repos/turns.js";
import type { WorldCodexRepo } from "./repos/world-codex.js";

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
	};
	return Object.freeze({
		nodes: input.nodes,
		playerEdits: input.playerEdits,
		embeddingDimensions: input.embeddingDimensions,
		chunkStrategy: input.chunkStrategy,
		cross: Object.freeze(cross),
	});
}

/** 构造发放给同步 UnitOfWork.run 的全领域窄端口集合（§1.2）。 */
export function createUnitOfWorkPorts(input: {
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
	readonly images: ImagesRepo;
	readonly preferences: NodesRepo;
	readonly replay: ReplayRepo;
	readonly worldCodex: WorldCodexRepo;
}): UnitOfWorkPorts {
	const stories: StoriesUowPort = {
		createStory: (value) => input.stories.createStory(value),
		updateStoryTitle: (id, title) => input.stories.updateStoryTitle(id, title),
		getStorySettings: (storyId) => input.stories.getStorySettings(storyId),
		updateStorySettings: (storyId, update) =>
			input.stories.updateStorySettings(storyId, update),
		getStoryValue: (storyId, key) => input.stories.getStoryValue(storyId, key),
		setStoryValue: (storyId, key, value) =>
			input.stories.setStoryValue(storyId, key, value),
	};
	const entities: EntitiesUowPort = {
		upsertEntity: (value) => input.entities.upsertEntity(value),
	};
	const ledger: LedgerUowPort = {
		getLedgerChangeCard: (id) => input.ledger.getLedgerChangeCard(id),
		upsertLedgerChangeCard: (value) =>
			input.ledger.upsertLedgerChangeCard(value),
		updateLedgerChangeCardStatus: (id, status, decidedAt) =>
			input.ledger.updateLedgerChangeCardStatus(id, status, decidedAt),
		recordLedgerSettlement: (value) =>
			input.ledger.recordLedgerSettlement(value),
		upsertLedgerSettlement: (value) =>
			input.ledger.upsertLedgerSettlement(value),
	};
	const scenes: ScenesUowPort = {
		saveSceneControl: (value) => input.scenes.saveSceneControl(value),
		saveSceneLog: (value) => input.scenes.saveSceneLog(value),
		recordMemoryRejection: (value) => input.scenes.recordMemoryRejection(value),
		saveMemoryEventQuotes: (storyId, items) =>
			input.scenes.saveMemoryEventQuotes(storyId, items),
		insertSummary: (value) => input.scenes.insertSummary(value),
		insertChapterCompression: (value) =>
			input.scenes.insertChapterCompression(value),
	};
	const directorLines: DirectorLinesUowPort = {
		saveDirectorNotes: (value) => input.directorLines.saveDirectorNotes(value),
		insertPlotNotes: (values) => input.directorLines.insertPlotNotes(values),
		saveDirectorChapterPlan: (value) =>
			input.directorLines.saveDirectorChapterPlan(value),
		muteDirectorLine: (storyId, lineId, nodeId) =>
			input.directorLines.muteDirectorLine(storyId, lineId, nodeId),
		replaceDirectorCandidateActions: (value) =>
			input.directorLines.replaceDirectorCandidateActions(value),
	};
	const directorPlan: DirectorPlanUowPort = {
		saveDirectorBeatState: (value) =>
			input.directorPlan.saveDirectorBeatState(value),
		insertPendingWorldBeats: (values) =>
			input.directorPlan.insertPendingWorldBeats(values),
		updatePendingWorldBeatStatus: (storyId, beatId, status, surfacedNodeId) =>
			input.directorPlan.updatePendingWorldBeatStatus(
				storyId,
				beatId,
				status,
				surfacedNodeId,
			),
	};
	const memory: MemoryEventsUowPort = {
		getEventsForPath: (nodeId, options) =>
			input.memory.getEventsForPath(nodeId, options),
		insertMemoryEvents: (inputs) => input.memory.insertMemoryEvents(inputs),
		upsertEventExtraction: (value) => input.memory.upsertEventExtraction(value),
	};
	const turns: TurnsUowPort = {
		saveTurnTrace: (trace) => input.turns.saveTurnTrace(trace),
		getTurnTrace: (nodeId) => input.turns.getTurnTrace(nodeId),
		finishTurnRun: (value) => input.turns.finishTurnRun(value),
		countTurnRunEvents: (runId) => input.turns.countTurnRunEvents(runId),
	};
	const images: ImagesUowPort = {
		getImageWorkflow: (id) => input.images.getImageWorkflow(id),
		countNodeImages: (nodeId) => input.images.countNodeImages(nodeId),
		listNodeImageNodeIds: (storyId) =>
			input.images.listNodeImageNodeIds(storyId),
		insertNodeImage: (value) => input.images.insertNodeImage(value),
	};
	const preferences: PreferencesUowPort = {
		recordPreference: (value) => input.preferences.recordPreference(value),
	};
	const replay: ReplayUowPort = {
		allocateNextGeneration: (storyId) =>
			input.replay.allocateNextGeneration(storyId),
		createReplayRun: (value) => input.replay.createReplayRun(value),
		getReplayRun: (id) => input.replay.getReplayRun(id),
		getActiveStagingReplay: (storyId) =>
			input.replay.getActiveStagingReplay(storyId),
		commitReplayRun: (value) => input.replay.commitReplayRun(value),
		failReplayRun: (value) => input.replay.failReplayRun(value),
		findSiblingLeafBranches: (startNodeId, currentPathIds) =>
			input.replay.findSiblingLeafBranches(startNodeId, currentPathIds),
		listReplayStaleBranches: (storyId) =>
			input.replay.listReplayStaleBranches(storyId),
		clearReplayStaleBranches: (storyId, branchHeadIds) =>
			input.replay.clearReplayStaleBranches(storyId, branchHeadIds),
	};
	const worldCodex: UnitOfWorkPorts["worldCodex"] = {
		listWorldAxioms: (storyId, options) =>
			input.worldCodex.listWorldAxioms(storyId, options),
		upsertWorldAxiom: (value) => input.worldCodex.upsertWorldAxiom(value),
		deleteWorldAxiom: (storyId, id) =>
			input.worldCodex.deleteWorldAxiom(storyId, id),
		getEntityProfile: (entityId) => input.worldCodex.getEntityProfile(entityId),
		listEntityProfiles: (storyId, options) =>
			input.worldCodex.listEntityProfiles(storyId, options),
		upsertEntityProfile: (value) => input.worldCodex.upsertEntityProfile(value),
		deleteEntityProfile: (entityId) =>
			input.worldCodex.deleteEntityProfile(entityId),
		listEntityRelations: (storyId, options) =>
			input.worldCodex.listEntityRelations(storyId, options),
		upsertEntityRelation: (value) =>
			input.worldCodex.upsertEntityRelation(value),
		deleteEntityRelation: (storyId, id) =>
			input.worldCodex.deleteEntityRelation(storyId, id),
		listOpenThreads: (storyId, options) =>
			input.worldCodex.listOpenThreads(storyId, options),
		upsertOpenThread: (value) => input.worldCodex.upsertOpenThread(value),
		deleteOpenThread: (storyId, id) =>
			input.worldCodex.deleteOpenThread(storyId, id),
	};
	return Object.freeze({
		nodes: input.nodes,
		ledgerDiffs: input.ledgerDiffs,
		playerEdits: input.playerEdits,
		stories: Object.freeze(stories),
		entities: Object.freeze(entities),
		ledger: Object.freeze(ledger),
		scenes: Object.freeze(scenes),
		directorLines: Object.freeze(directorLines),
		directorPlan: Object.freeze(directorPlan),
		memory: Object.freeze(memory),
		turns: Object.freeze(turns),
		images: Object.freeze(images),
		preferences: Object.freeze(preferences),
		replay: Object.freeze(replay),
		worldCodex: Object.freeze(worldCodex),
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
