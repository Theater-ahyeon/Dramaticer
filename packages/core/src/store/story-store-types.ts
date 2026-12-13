import type {
	LedgerDiffsPort,
	NodesPort,
	PlayerEditsPort,
} from "../domain/ports.js";
import type { SqliteLedgerDiffsPort } from "./ports/ledger-diffs-port.js";
import type { SqliteNodesPort } from "./ports/nodes-port.js";
import type { AssistantRepo } from "./repos/assistant.js";
import type { BackgroundRepo } from "./repos/background.js";
import type { CharacterProfilesRepo } from "./repos/character-profiles.js";
import type { DirectorLinesRepo } from "./repos/director-lines.js";
import type { DirectorPlanRepo } from "./repos/director-plan.js";
import type { EntitiesRepo } from "./repos/entities.js";
import type { LedgerRepo } from "./repos/ledger.js";
import type { LoreLibrariesRepo } from "./repos/lore-libraries.js";
import type { LoreRepo } from "./repos/lore.js";
import type { MediaBlobsRepo } from "./repos/media-blobs.js";
import type { MemoryRepo } from "./repos/memory.js";
import type { NodeAttachmentsRepo } from "./repos/node-attachments.js";
import type { NodeFlagsRepo } from "./repos/node-flags.js";
import type { NodesRepo } from "./repos/nodes.js";
import type { OpeningsRepo } from "./repos/openings.js";
import type { OutlineRepo } from "./repos/outline.js";
import type { PersonasRepo } from "./repos/personas.js";
import type { ReplayRepo } from "./repos/replay.js";
import type { SandboxRepo } from "./repos/sandbox.js";
import type { ScenesRepo } from "./repos/scenes.js";
import type { StoriesRepo } from "./repos/stories.js";
import type { StoryCastMembersRepo } from "./repos/story-cast-members.js";
import type { StoryPurgeRepo } from "./repos/story-purge.js";
import type { SyncOplogRepo } from "./repos/sync-oplog.js";
import type { TextTransformsRepo } from "./repos/text-transforms.js";
import type { TurnsRepo } from "./repos/turns.js";
import type { UsageRepo } from "./repos/usage.js";
import type { WorldCodexRepo } from "./repos/world-codex.js";
import type { WritingPresetsRepo } from "./repos/writing-presets.js";

export const REPOS = Symbol("StoryStore.repos");

export interface Repos {
	readonly stories: StoriesRepo;
	readonly entities: EntitiesRepo;
	readonly nodesPort: SqliteNodesPort;
	readonly nodes: NodesRepo;
	readonly ledgerDiffsPort: SqliteLedgerDiffsPort;
	readonly playerEditsPort: PlayerEditsPort;
	readonly ledger: LedgerRepo;
	readonly scenes: ScenesRepo;
	readonly "director-lines": DirectorLinesRepo;
	readonly outline: OutlineRepo;
	readonly openings: OpeningsRepo;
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
	readonly characterProfiles: CharacterProfilesRepo;
	readonly loreLibraries: LoreLibrariesRepo;
	readonly textTransforms: TextTransformsRepo;
	readonly storyCastMembers: StoryCastMembersRepo;
	readonly storyPurge: StoryPurgeRepo;
	readonly mediaBlobs: MediaBlobsRepo;
	readonly nodeFlags: NodeFlagsRepo;
	readonly nodeAttachments: NodeAttachmentsRepo;
	readonly writingPresets: WritingPresetsRepo;
	readonly syncOplog: SyncOplogRepo;
	readonly usage: UsageRepo;
}

export type StoryStoreMethods = Pick<
	StoriesRepo,
	| "createStory"
	| "getStory"
	| "updateStoryTitle"
	| "getStoryCardId"
	| "updateStoryCardId"
	| "listStoriesByCard"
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
	| "getEditRevision"
	| "bumpEditRevision"
	| "getAppValue"
	| "setAppValue"
> &
	Pick<
		EntitiesRepo,
		| "upsertEntity"
		| "getEntity"
		| "findEntityByName"
		| "listEntities"
		| "resolveEntities"
		| "addEntityAlias"
		| "renameEntity"
	> &
	NodesPort &
	Pick<
		SqliteNodesPort,
		"getPathMetaToNode" | "getPathPage" | "countStoryNodesByRole"
	> &
	Pick<NodesRepo, "recordPreference" | "listPreferenceEvents"> &
	LedgerDiffsPort &
	Pick<SqliteLedgerDiffsPort, "hasCommittedReplay" | "listStateDiffsForNodes"> &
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
		| "listSceneLogsForNodes"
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
		| "listDirectorDecisionsForNodes"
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
		| "searchVectorsAsync"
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
		| "listTurnTracesForNodes"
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
		| "enqueueNodeBackgroundJobs"
		| "countBackgroundJobs"
		| "getBackgroundJob"
		| "listBackgroundJobs"
		| "summarizeBackgroundJobUsageByKind"
		| "listRecentBackgroundJobErrors"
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
	> &
	Pick<
		WritingPresetsRepo,
		| "listWritingPresets"
		| "getWritingPreset"
		| "getDefaultWritingPreset"
		| "createWritingPreset"
		| "updateWritingPreset"
		| "setDefaultWritingPreset"
		| "deleteWritingPreset"
	> &
	Pick<
		CharacterProfilesRepo,
		| "listCharacterProfiles"
		| "getCharacterProfile"
		| "createCharacterProfile"
		| "updateCharacterProfile"
		| "deleteCharacterProfile"
	> &
	Pick<
		LoreLibrariesRepo,
		| "listLoreLibraries"
		| "getLoreLibrary"
		| "createLoreLibrary"
		| "updateLoreLibrary"
		| "deleteLoreLibrary"
		| "listLoreLibraryLinks"
		| "setLoreLibraryLink"
		| "removeLoreLibraryLink"
	> &
	Pick<
		TextTransformsRepo,
		| "listTextTransforms"
		| "getTextTransform"
		| "createTextTransform"
		| "updateTextTransform"
		| "deleteTextTransform"
	> &
	Pick<
		StoryCastMembersRepo,
		| "listStoryCastMembers"
		| "getStoryCastMember"
		| "upsertStoryCastMember"
		| "removeStoryCastMember"
	> &
	Pick<
		MediaBlobsRepo,
		| "putMediaBlob"
		| "getMediaBlob"
		| "getMediaBlobBySha256"
		| "listMediaBlobsByIds"
		| "deleteMediaBlob"
		| "readMediaBlobContent"
	> &
	Pick<
		NodeFlagsRepo,
		| "getNodeFlags"
		| "listNodeFlagsForStory"
		| "listHiddenNodeIdsForStory"
		| "listAllHiddenNodeIds"
		| "listNodeFlagsForNodes"
		| "setNodeFlags"
	> &
	Pick<
		NodeAttachmentsRepo,
		| "addNodeAttachment"
		| "listNodeAttachments"
		| "listNodeAttachmentsForNodes"
		| "listNodeAttachmentsForStory"
		| "deleteNodeAttachment"
	> &
	Pick<
		SyncOplogRepo,
		| "getSyncDeviceId"
		| "getSyncLatestHlc"
		| "setSyncLatestHlc"
		| "appendSyncOplogEntry"
		| "listSyncOplogEntries"
		| "getSyncOplogState"
	> &
	Pick<StoryPurgeRepo, "purgeStoryPermanently" | "retractNodeBranch"> &
	Pick<UsageRepo, "recordLlmUsage" | "queryUsageStats">;
