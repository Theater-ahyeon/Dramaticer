import { AsyncLocalStorage } from "node:async_hooks";
import {
	REPOS,
	type Repos,
	type StoryStoreMethods,
} from "./story-store-types.js";

export {
	REPOS,
	type Repos,
	type StoryStoreMethods,
} from "./story-store-types.js";

interface ReadScopeEntry {
	readonly store: object;
	readonly cache: Map<string, unknown>;
}

const READ_SCOPE_STORAGE = new AsyncLocalStorage<ReadScopeEntry>();

const CACHED_READ_METHODS: ReadonlySet<string> = new Set([
	"getPathToNode",
	"getPathToHead",
	"getStorySettings",
	"getStory",
	"listEntities",
	"listEntityProfiles",
	"listWorldAxioms",
	"listOpenThreads",
	"listLoreEntries",
	"getLatestSceneLogOnPath",
	"listSceneArchivesAlongPath",
	"getEventsForPath",
	"getStateDiffsAlongPath",
	"getStateSnapshot",
	"getStoryValue",
]);

const MUTATING_METHOD_RE =
	/^(?:set|append|save|upsert|update|delete|create|insert|clear|replace|record|edit|swipe|archive|restore|invalidate|mark|enqueue|start|finish|fail|defer|commit|bump)/;

function buildReadCacheKey(
	name: string,
	args: readonly unknown[],
): string | null {
	if (args.length === 0) return name;
	if (args.length === 1) {
		const a0 = args[0];
		if (typeof a0 === "string") return `${name}\u0000${a0}`;
		return null;
	}
	if (args.length === 2) {
		const [a0, a1] = args;
		if (typeof a0 !== "string") return null;
		if (a1 === undefined) return `${name}\u0000${a0}`;
		if (
			typeof a1 === "string" ||
			typeof a1 === "number" ||
			typeof a1 === "boolean"
		) {
			return `${name}\u0000${a0}\u0000${String(a1)}`;
		}
		if (a1 !== null && typeof a1 === "object" && !Array.isArray(a1)) {
			const keys = Object.keys(a1 as Record<string, unknown>).sort();
			const parts = keys.map(
				(k) => `${k}=${String((a1 as Record<string, unknown>)[k])}`,
			);
			return `${name}\u0000${a0}\u0000{${parts.join(",")}}`;
		}
	}
	return null;
}

export function runWithStoreReadScope<T>(store: object, fn: () => T): T {
	const active = READ_SCOPE_STORAGE.getStore();
	if (active !== undefined && active.store === store) {
		return fn();
	}
	return READ_SCOPE_STORAGE.run({ store, cache: new Map() }, fn);
}

export function invalidateActiveStoreReadScope(store: object): void {
	const active = READ_SCOPE_STORAGE.getStore();
	if (active !== undefined && active.store === store) {
		active.cache.clear();
	}
}

const DELEGATES: Readonly<Record<keyof Repos, readonly string[]>> = {
	stories: [
		"createStory",
		"getStory",
		"updateStoryTitle",
		"archiveStory",
		"restoreStory",
		"listStories",
		"insertStoryMedia",
		"clearStoryMedia",
		"getStoryMedia",
		"listStoryMedia",
		"getCodePluginInstallation",
		"listCodePluginInstallations",
		"saveCodePluginInstallation",
		"deleteCodePluginInstallation",
		"getStorySettings",
		"hasStorySettings",
		"updateStorySettings",
		"createContextTemplate",
		"getContextTemplate",
		"listContextTemplates",
		"updateContextTemplate",
		"deleteContextTemplate",
		"findStoryUsingContextTemplate",
		"getStoryValue",
		"setStoryValue",
		"getAppValue",
		"setAppValue",
	],
	entities: [
		"upsertEntity",
		"getEntity",
		"findEntityByName",
		"listEntities",
		"resolveEntities",
		"addEntityAlias",
	],
	nodesPort: [
		"appendNode",
		"getNode",
		"listStoryNodes",
		"listStoryNodeSummaries",
		"countSiblingsForNodes",
		"listNodeCandidates",
		"getPathToNode",
		"getPathMetaToNode",
		"getPathPage",
		"countStoryNodesByRole",
		"getHead",
		"getHeadState",
		"setHead",
		"getPathToHead",
		"swipeNode",
		"appendReplyVariant",
		"editNode",
		"isNodeConfirmed",
		"countConfirmedAssistantNodesOnPath",
		"saveNodeMetadata",
		"getNodeMetadata",
		"listNodeMetadataForNodes",
	],
	nodes: ["recordPreference", "listPreferenceEvents"],
	ledgerDiffsPort: [
		"appendStateDiff",
		"appendStateDiffs",
		"hasCommittedReplay",
		"getStateDiffs",
		"listStateDiffsForNodes",
		"getStateDiffsAtGeneration",
		"deleteStateDiffs",
		"getStateDiffsAlongPath",
		"countStateDiffsAlongPath",
		"getStateSnapshot",
		"getStateSnapshotAtHead",
		"invalidateStateSnapshots",
		"saveStateSnapshot",
	],
	playerEditsPort: ["savePlayerEdit", "listPlayerEdits"],
	ledger: [
		"recordLedgerSettlement",
		"upsertLedgerSettlement",
		"getLedgerSettlement",
		"listLedgerSettlements",
		"listUnsettledSettledAssistantNodes",
		"insertLedgerChangeCard",
		"upsertLedgerChangeCard",
		"getLedgerChangeCard",
		"listLedgerChangeCards",
		"updateLedgerChangeCardStatus",
	],
	scenes: [
		"saveSceneAnalysis",
		"getSceneAnalysis",
		"getLatestSceneAnalysisOnPath",
		"saveMemoryEventQuotes",
		"getMemoryEventQuotes",
		"recordMemoryRejection",
		"listMemoryRejections",
		"saveGapPassRun",
		"getGapPassRun",
		"saveSceneLog",
		"getSceneLog",
		"listSceneLogsForNodes",
		"getLatestSceneLogOnPath",
		"listSceneEndNodeIdsOnPath",
		"saveSceneArchive",
		"getSceneArchive",
		"listSceneArchivesAlongPath",
		"saveSceneControl",
		"getSceneControl",
		"listSceneControlKindsOnPath",
		"insertSummary",
		"isSummaryValid",
		"getValidSummaries",
		"insertChapterCompression",
		"isCompressionValid",
		"getValidCompressions",
	],
	"director-lines": [
		"saveDirectorNotes",
		"getDirectorNotes",
		"readDirectorNoteEntries",
		"saveDirectorLines",
		"muteDirectorLine",
		"unmuteDirectorLine",
		"listMutedDirectorLines",
		"getDirectorLines",
		"readDirectorLineStates",
		"listDirectorLinesAlongPath",
		"saveDirectorChapterReview",
		"saveDirectorChapterPlan",
		"getDirectorChapterReview",
		"listDirectorChapterReviewsAlongPath",
		"insertPlotNotes",
		"getOpenPlotNotes",
		"fulfillPlotNote",
		"countPlotNotesForNode",
		"replaceDirectorCandidateActions",
		"listDirectorCandidateActions",
		"saveDirectorDecision",
		"getDirectorDecision",
		"listDirectorDecisionsForNodes",
		"getDirectorDecisionsAlongPath",
	],
	outline: [
		"saveStoryBlueprint",
		"listStoryBlueprintRecords",
		"saveStoryBlueprintBaseline",
		"readStoryBlueprintBaseline",
		"listBlueprintVersions",
		"readBlueprintEntries",
		"rollbackStoryBlueprint",
		"createBlueprintSuggestionRequest",
		"getBlueprintSuggestionRequest",
		"findPendingBlueprintSuggestionRequest",
		"saveBlueprintSuggestions",
		"listBlueprintSuggestions",
		"getBlueprintSuggestion",
		"acceptBlueprintSuggestion",
		"rejectBlueprintSuggestion",
	],
	openings: [
		"saveOpeningPack",
		"getOpeningPack",
		"appendOpeningCandidates",
		"listOpeningCandidates",
		"getOpeningCandidate",
		"chooseOpeningCandidate",
	],
	memory: [
		"appendNotebookVersion",
		"listNotebookVersions",
		"insertMemoryEvents",
		"listExtractedEventNodeIds",
		"recordEventExtractions",
		"upsertEventExtraction",
		"getEventsForPath",
		"getEventsForNode",
		"countEventsForNode",
		"countChunksForNode",
		"countChunkParentsForNode",
		"countChunkVectorsForNode",
		"listChunksMissingVectors",
		"listChunkVectorsForNode",
		"insertChunkVectors",
		"markStaleVectorsIfModelChanged",
		"getStaleVectorStats",
		"listNodeIdsWithStaleVectors",
		"requeueStaleEmbeddingsJobs",
		"saveEntitySummaryCache",
		"listEntitySummaryCache",
		"searchVectors",
		"searchChunks",
	],
	"director-plan": [
		"listDirectorPlanEntries",
		"replaceDirectorPlan",
		"mergeDirectorPlan",
		"getDirectorBeatState",
		"saveDirectorBeatState",
		"listDirectorBeatStatesAlongPath",
		"upsertNpcAgendas",
		"listNpcAgendas",
		"advanceNpcAgendas",
		"recordAgendaClockTick",
		"insertPendingWorldBeats",
		"listPendingWorldBeats",
		"updatePendingWorldBeatStatus",
	],
	lore: [
		"replaceStoryRules",
		"listStoryRules",
		"insertLoreEntries",
		"updateLoreEntry",
		"listLoreEntries",
		"saveImportAuditEntries",
		"listImportAuditEntries",
		"setImportAuditEntryKind",
		"listImportAuditInjectionRules",
		"setImportAuditEntryMemory",
		"convertImportAuditPluginResidueToMemory",
		"saveLorePrefilter",
		"getLorePrefilter",
	],
	turns: [
		"saveContextPack",
		"getContextPack",
		"clearContextPacks",
		"saveTurnTrace",
		"getTurnTrace",
		"listTurnTracesForNodes",
		"startTurnRun",
		"getTurnRun",
		"getTurnRunForNode",
		"listTurnRuns",
		"appendTurnRunEvent",
		"listTurnRunEvents",
		"countTurnRunEvents",
		"finishTurnRun",
		"markInterruptedTurnRuns",
	],
	assistant: [
		"createAssistantConversation",
		"getAssistantConversation",
		"listAssistantConversations",
		"searchAssistantConversations",
		"getAssistantMessages",
		"createAssistantCompaction",
		"getAssistantCompaction",
		"listAssistantCompactions",
		"appendAssistantMessage",
		"updateAssistantConversation",
		"setAssistantConversationStatus",
		"startAssistantConversationRun",
		"finishAssistantConversationRun",
		"markInterruptedAssistantConversations",
		"deleteAssistantConversation",
		"appendAssistantEvent",
		"listAssistantEvents",
		"countAssistantEvents",
		"createAssistantAction",
		"getAssistantAction",
		"listAssistantActions",
		"countPendingAssistantActions",
		"setAssistantActionDecision",
	],
	background: [
		"enqueueMissingBackgroundJobs",
		"enqueueStoryBackgroundJobs",
		"countBackgroundJobs",
		"getBackgroundJob",
		"listBackgroundJobs",
		"summarizeBackgroundJobUsageByKind",
		"listRecentBackgroundJobErrors",
		"requeueRunningBackgroundJobs",
		"startBackgroundJob",
		"addBackgroundJobUsage",
		"finishBackgroundJob",
		"failBackgroundJob",
		"deferBackgroundJob",
		"discardBackgroundJob",
		"markBackgroundJobStale",
	],
	replay: [
		"allocateNextGeneration",
		"createReplayRun",
		"getReplayRun",
		"listReplayRuns",
		"getActiveStagingReplay",
		"getLatestUnresolvedFailedReplay",
		"listCommittedReplayedNodes",
		"commitReplayRun",
		"failReplayRun",
		"markInterruptedReplayRuns",
		"listReplayStaleBranches",
		"clearReplayStaleBranches",
		"findSiblingLeafBranches",
	],
	sandbox: [
		"recordSandboxRejection",
		"listSandboxRejections",
		"listSandboxStorage",
		"getSandboxStorageUsageBytes",
		"setSandboxStorageItem",
		"removeSandboxStorageItem",
		"clearSandboxStorage",
		"purgeStorySandboxStorage",
	],
	worldCodex: [
		"listWorldAxioms",
		"upsertWorldAxiom",
		"deleteWorldAxiom",
		"getEntityProfile",
		"listEntityProfiles",
		"upsertEntityProfile",
		"deleteEntityProfile",
		"listEntityRelations",
		"upsertEntityRelation",
		"deleteEntityRelation",
		"listOpenThreads",
		"upsertOpenThread",
		"deleteOpenThread",
	],
	personas: [
		"listPersonas",
		"getPersona",
		"createPersona",
		"updatePersona",
		"deletePersona",
	],
	writingPresets: [
		"listWritingPresets",
		"getWritingPreset",
		"getDefaultWritingPreset",
		"createWritingPreset",
		"updateWritingPreset",
		"setDefaultWritingPreset",
		"deleteWritingPreset",
	],
	usage: ["recordLlmUsage", "queryUsageStats"],
};

export function attachStoryStoreDelegates<
	T extends Record<typeof REPOS, Repos>,
>(proto: object): void {
	for (const [repo, names] of Object.entries(DELEGATES) as [
		keyof Repos,
		readonly string[],
	][]) {
		for (const name of names) {
			Object.defineProperty(proto, name, {
				configurable: true,
				writable: true,
				value(this: T, ...args: unknown[]): unknown {
					const target = this[REPOS][repo];
					const method: unknown = Reflect.get(target, name);
					if (typeof method !== "function") {
						throw new Error(`StoryStore 没有方法 ${name}`);
					}
					const scope = READ_SCOPE_STORAGE.getStore();
					if (
						scope !== undefined &&
						scope.store === (this as unknown as object)
					) {
						if (CACHED_READ_METHODS.has(name)) {
							const cacheKey = buildReadCacheKey(name, args);
							if (cacheKey !== null && scope.cache.has(cacheKey)) {
								const hit = scope.cache.get(cacheKey);
								return Array.isArray(hit) ? [...hit] : hit;
							}
							const value = Reflect.apply(method, target, args);
							if (cacheKey !== null) {
								scope.cache.set(
									cacheKey,
									Array.isArray(value) ? [...value] : value,
								);
							}
							return value;
						}
						if (MUTATING_METHOD_RE.test(name)) {
							scope.cache.clear();
						}
					}
					return Reflect.apply(method, target, args);
				},
			});
		}
	}
}
