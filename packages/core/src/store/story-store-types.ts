import type {
	LedgerDiffsPort,
	NodesPort,
	PlayerEditsPort,
} from "../domain/ports.js";
import type { AssistantRepo } from "./repos/assistant.js";
import type { BackgroundRepo } from "./repos/background.js";
import type { CanonRepo } from "./repos/canon.js";
import type { DirectorLinesRepo } from "./repos/director-lines.js";
import type { DirectorPlanRepo } from "./repos/director-plan.js";
import type { EntitiesRepo } from "./repos/entities.js";
import type { ImagesRepo } from "./repos/images.js";
import type { LedgerRepo } from "./repos/ledger.js";
import type { LoreRepo } from "./repos/lore.js";
import type { MemoryRepo } from "./repos/memory.js";
import type { NodesRepo } from "./repos/nodes.js";
import type { OpeningsRepo } from "./repos/openings.js";
import type { OutlineRepo } from "./repos/outline.js";
import type { PersonasRepo } from "./repos/personas.js";
import type { ReplayRepo } from "./repos/replay.js";
import type { SandboxRepo } from "./repos/sandbox.js";
import type { ScenesRepo } from "./repos/scenes.js";
import type { StoriesRepo } from "./repos/stories.js";
import type { TurnsRepo } from "./repos/turns.js";
import type { WorldCodexRepo } from "./repos/world-codex.js";

export const REPOS = Symbol("StoryStore.repos");

export interface Repos {
	readonly stories: StoriesRepo;
	readonly canon: CanonRepo;
	readonly entities: EntitiesRepo;
	readonly nodesPort: NodesPort;
	readonly nodes: NodesRepo;
	readonly ledgerDiffsPort: LedgerDiffsPort;
	readonly playerEditsPort: PlayerEditsPort;
	readonly ledger: LedgerRepo;
	readonly scenes: ScenesRepo;
	readonly "director-lines": DirectorLinesRepo;
	readonly outline: OutlineRepo;
	readonly openings: OpeningsRepo;
	readonly images: ImagesRepo;
	readonly memory: MemoryRepo;
	readonly "director-plan": DirectorPlanRepo;
	readonly lore: LoreRepo;
	readonly turns: TurnsRepo;
	readonly assistant: AssistantRepo;
	readonly background: BackgroundRepo;
	readonly replay: ReplayRepo;
	readonly sandbox: SandboxRepo;
	readonly worldCodex: WorldCodexRepo;
	readonly personas: PersonasRepo;
}

export type StoryStoreMethods = Pick<
	StoriesRepo,
	| "createStory"
	| "getStory"
	| "updateStoryTitle"
	| "archiveStory"
	| "restoreStory"
	| "listStories"
	| "insertStoryMedia"
	| "clearStoryMedia"
	| "getStoryMedia"
	| "listStoryMedia"
	| "getCodePluginInstallation"
	| "listCodePluginInstallations"
	| "saveCodePluginInstallation"
	| "deleteCodePluginInstallation"
	| "getStorySettings"
	| "hasStorySettings"
	| "updateStorySettings"
	| "createContextTemplate"
	| "getContextTemplate"
	| "listContextTemplates"
	| "updateContextTemplate"
	| "deleteContextTemplate"
	| "findStoryUsingContextTemplate"
	| "getStoryValue"
	| "setStoryValue"
> &
	Pick<
		EntitiesRepo,
		| "upsertEntity"
		| "getEntity"
		| "findEntityByName"
		| "listEntities"
		| "resolveEntities"
		| "addEntityAlias"
		| "listCharacterVisualProfiles"
		| "getCharacterVisualProfile"
		| "saveCharacterVisualProfiles"
	> &
	NodesPort &
	Pick<NodesRepo, "recordPreference" | "listPreferenceEvents"> &
	LedgerDiffsPort &
	Pick<PlayerEditsPort, "savePlayerEdit" | "listPlayerEdits"> &
	Pick<
		LedgerRepo,
		| "recordLedgerSettlement"
		| "upsertLedgerSettlement"
		| "getLedgerSettlement"
		| "listLedgerSettlements"
		| "listUnsettledSettledAssistantNodes"
		| "insertLedgerChangeCard"
		| "upsertLedgerChangeCard"
		| "getLedgerChangeCard"
		| "listLedgerChangeCards"
		| "updateLedgerChangeCardStatus"
	> &
	Pick<
		ScenesRepo,
		| "saveSceneAnalysis"
		| "getSceneAnalysis"
		| "getLatestSceneAnalysisOnPath"
		| "saveMemoryEventQuotes"
		| "getMemoryEventQuotes"
		| "recordMemoryRejection"
		| "listMemoryRejections"
		| "saveGapPassRun"
		| "getGapPassRun"
		| "saveSceneLog"
		| "getSceneLog"
		| "getLatestSceneLogOnPath"
		| "listSceneEndNodeIdsOnPath"
		| "saveSceneArchive"
		| "getSceneArchive"
		| "listSceneArchivesAlongPath"
		| "saveSceneControl"
		| "getSceneControl"
		| "listSceneControlKindsOnPath"
		| "insertSummary"
		| "isSummaryValid"
		| "getValidSummaries"
		| "insertChapterCompression"
		| "isCompressionValid"
		| "getValidCompressions"
	> &
	Pick<
		DirectorLinesRepo,
		| "saveDirectorNotes"
		| "getDirectorNotes"
		| "readDirectorNoteEntries"
		| "saveDirectorLines"
		| "muteDirectorLine"
		| "unmuteDirectorLine"
		| "listMutedDirectorLines"
		| "getDirectorLines"
		| "readDirectorLineStates"
		| "listDirectorLinesAlongPath"
		| "saveDirectorChapterReview"
		| "saveDirectorChapterPlan"
		| "getDirectorChapterReview"
		| "listDirectorChapterReviewsAlongPath"
		| "insertPlotNotes"
		| "getOpenPlotNotes"
		| "fulfillPlotNote"
		| "countPlotNotesForNode"
		| "replaceDirectorCandidateActions"
		| "listDirectorCandidateActions"
		| "saveDirectorDecision"
		| "getDirectorDecision"
		| "getDirectorDecisionsAlongPath"
	> &
	Pick<
		OutlineRepo,
		| "saveStoryBlueprint"
		| "listStoryBlueprintRecords"
		| "saveStoryBlueprintBaseline"
		| "readStoryBlueprintBaseline"
		| "listBlueprintVersions"
		| "readBlueprintEntries"
		| "rollbackStoryBlueprint"
		| "createBlueprintSuggestionRequest"
		| "getBlueprintSuggestionRequest"
		| "findPendingBlueprintSuggestionRequest"
		| "saveBlueprintSuggestions"
		| "listBlueprintSuggestions"
		| "getBlueprintSuggestion"
		| "acceptBlueprintSuggestion"
		| "rejectBlueprintSuggestion"
	> &
	Pick<
		OpeningsRepo,
		| "saveOpeningPack"
		| "getOpeningPack"
		| "appendOpeningCandidates"
		| "listOpeningCandidates"
		| "getOpeningCandidate"
		| "chooseOpeningCandidate"
	> &
	Pick<
		ImagesRepo,
		| "listImageWorkflows"
		| "getImageWorkflow"
		| "saveImageWorkflow"
		| "deleteImageWorkflow"
		| "countNodeImagesForWorkflow"
		| "listNodeImages"
		| "listNodeImagesForNodes"
		| "listStoryNodeImages"
		| "listPendingNodeImages"
		| "getNodeImage"
		| "countNodeImages"
		| "listNodeImageNodeIds"
		| "insertNodeImage"
		| "startNodeImage"
		| "finishNodeImage"
		| "failNodeImage"
		| "requeueRunningNodeImages"
		| "retryNodeImage"
		| "redrawNodeImage"
		| "deleteNodeImage"
		| "listCharacterOutfits"
		| "replaceCharacterOutfits"
		| "upsertCharacterOutfit"
		| "deleteCharacterOutfit"
		| "listTagLibraryEntries"
		| "replaceTagLibraryEntries"
		| "upsertTagLibraryEntry"
	> &
	Pick<
		MemoryRepo,
		| "appendNotebookVersion"
		| "listNotebookVersions"
		| "insertMemoryEvents"
		| "listExtractedEventNodeIds"
		| "recordEventExtractions"
		| "upsertEventExtraction"
		| "getEventsForPath"
		| "getEventsForNode"
		| "countEventsForNode"
		| "countChunksForNode"
		| "countChunkParentsForNode"
		| "countChunkVectorsForNode"
		| "listChunksMissingVectors"
		| "listChunkVectorsForNode"
		| "insertChunkVectors"
		| "markStaleVectorsIfModelChanged"
		| "getStaleVectorStats"
		| "listNodeIdsWithStaleVectors"
		| "requeueStaleEmbeddingsJobs"
		| "saveEntitySummaryCache"
		| "listEntitySummaryCache"
		| "searchVectors"
		| "searchChunks"
	> &
	Pick<
		DirectorPlanRepo,
		| "listDirectorPlanEntries"
		| "replaceDirectorPlan"
		| "mergeDirectorPlan"
		| "getDirectorBeatState"
		| "saveDirectorBeatState"
		| "listDirectorBeatStatesAlongPath"
		| "upsertNpcAgendas"
		| "listNpcAgendas"
		| "advanceNpcAgendas"
		| "recordAgendaClockTick"
		| "insertPendingWorldBeats"
		| "listPendingWorldBeats"
		| "updatePendingWorldBeatStatus"
	> &
	Pick<
		LoreRepo,
		| "replaceStoryRules"
		| "listStoryRules"
		| "insertLoreEntries"
		| "updateLoreEntry"
		| "listLoreEntries"
		| "saveImportAuditEntries"
		| "listImportAuditEntries"
		| "setImportAuditEntryKind"
		| "listImportAuditInjectionRules"
		| "setImportAuditEntryMemory"
		| "convertImportAuditPluginResidueToMemory"
		| "saveLorePrefilter"
		| "getLorePrefilter"
	> &
	Pick<
		TurnsRepo,
		| "saveContextPack"
		| "getContextPack"
		| "clearContextPacks"
		| "saveTurnTrace"
		| "getTurnTrace"
		| "startTurnRun"
		| "getTurnRun"
		| "getTurnRunForNode"
		| "listTurnRuns"
		| "appendTurnRunEvent"
		| "listTurnRunEvents"
		| "countTurnRunEvents"
		| "finishTurnRun"
		| "markInterruptedTurnRuns"
	> &
	Pick<
		AssistantRepo,
		| "createAssistantConversation"
		| "getAssistantConversation"
		| "listAssistantConversations"
		| "searchAssistantConversations"
		| "getAssistantMessages"
		| "createAssistantCompaction"
		| "getAssistantCompaction"
		| "listAssistantCompactions"
		| "appendAssistantMessage"
		| "updateAssistantConversation"
		| "setAssistantConversationStatus"
		| "startAssistantConversationRun"
		| "finishAssistantConversationRun"
		| "markInterruptedAssistantConversations"
		| "deleteAssistantConversation"
		| "appendAssistantEvent"
		| "listAssistantEvents"
		| "countAssistantEvents"
		| "createAssistantAction"
		| "getAssistantAction"
		| "listAssistantActions"
		| "countPendingAssistantActions"
		| "setAssistantActionDecision"
	> &
	Pick<
		BackgroundRepo,
		| "enqueueMissingBackgroundJobs"
		| "enqueueStoryBackgroundJobs"
		| "countBackgroundJobs"
		| "getBackgroundJob"
		| "listBackgroundJobs"
		| "requeueRunningBackgroundJobs"
		| "startBackgroundJob"
		| "addBackgroundJobUsage"
		| "finishBackgroundJob"
		| "failBackgroundJob"
		| "deferBackgroundJob"
		| "discardBackgroundJob"
		| "markBackgroundJobStale"
	> &
	Pick<
		ReplayRepo,
		| "allocateNextGeneration"
		| "createReplayRun"
		| "getReplayRun"
		| "listReplayRuns"
		| "getActiveStagingReplay"
		| "getLatestUnresolvedFailedReplay"
		| "listCommittedReplayedNodes"
		| "commitReplayRun"
		| "failReplayRun"
		| "markInterruptedReplayRuns"
		| "listReplayStaleBranches"
		| "clearReplayStaleBranches"
		| "findSiblingLeafBranches"
	> &
	Pick<
		CanonRepo,
		| "createCanonBook"
		| "listCanonBooks"
		| "getCanonBook"
		| "listCanonChapters"
		| "listCanonChapterRecords"
		| "getCanonChapter"
		| "updateCanonChapter"
		| "mergeCanonChapterWithNext"
		| "splitCanonChapter"
		| "deleteCanonBook"
		| "getCanonExtraction"
		| "ensureCanonExtraction"
		| "markCanonExtractionRunning"
		| "pauseCanonExtraction"
		| "finishCanonExtraction"
		| "addCanonExtractionUsage"
		| "refreshCanonExtraction"
		| "markInterruptedCanonExtractions"
		| "getCanonChapterExtraction"
		| "listCanonChapterExtractions"
		| "setCanonChapterExtraction"
		| "resetCanonChapterExtraction"
		| "clearCanonChapterResults"
		| "insertCanonChunkResults"
		| "listCanonEntities"
		| "upsertCanonEntities"
		| "replaceCanonEntities"
		| "listCanonEvents"
		| "listCanonTimeline"
		| "listCanonVoices"
		| "listCanonFacts"
		| "getCanonCompilation"
		| "ensureCanonCompilation"
		| "markCanonCompilationRunning"
		| "addCanonCompilationUsage"
		| "finishCanonCompilation"
		| "markInterruptedCanonCompilations"
		| "listCanonCompiledEntities"
		| "replaceCanonCompiledEntities"
		| "applyCanonEntityMerges"
		| "applyCanonEventTimeline"
		| "importCanonPackage"
		| "saveStoryCanonBinding"
		| "getStoryCanonBinding"
		| "updateStoryCanonSettings"
		| "saveCanonCursor"
		| "getCanonCursor"
		| "getLatestCanonCursor"
		| "appendCanonEventEdit"
		| "listCanonEventEdits"
	> &
	Pick<
		SandboxRepo,
		| "recordSandboxRejection"
		| "listSandboxRejections"
		| "listSandboxStorage"
		| "getSandboxStorageUsageBytes"
		| "setSandboxStorageItem"
		| "removeSandboxStorageItem"
		| "clearSandboxStorage"
		| "purgeStorySandboxStorage"
	> &
	Pick<
		WorldCodexRepo,
		| "listWorldAxioms"
		| "upsertWorldAxiom"
		| "deleteWorldAxiom"
		| "getEntityProfile"
		| "listEntityProfiles"
		| "upsertEntityProfile"
		| "deleteEntityProfile"
		| "listEntityRelations"
		| "upsertEntityRelation"
		| "deleteEntityRelation"
		| "listOpenThreads"
		| "upsertOpenThread"
		| "deleteOpenThread"
	> &
	Pick<
		PersonasRepo,
		| "listPersonas"
		| "getPersona"
		| "createPersona"
		| "updatePersona"
		| "deletePersona"
	>;
