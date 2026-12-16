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

type RepoDelegateMap = {
	readonly [K in keyof Repos]: readonly (keyof Repos[K])[];
};

/** 每个旧槽位在七域仓储中的唯一归属，门面委托与类型投影共用。 */
export const STORY_STORE_DOMAINS = {
	stories: "story",
	entities: "knowledge",
	nodesPort: "narrative",
	nodes: "narrative",
	ledgerDiffsPort: "narrative",
	playerEditsPort: "narrative",
	ledger: "narrative",
	scenes: "direction",
	"director-lines": "direction",
	outline: "direction",
	openings: "direction",
	"director-plan": "direction",
	memory: "knowledge",
	lore: "knowledge",
	turns: "runtime",
	assistant: "assistant",
	background: "runtime",
	replay: "runtime",
	sandbox: "runtime",
	worldCodex: "knowledge",
	personas: "authoringLibrary",
	characterProfiles: "authoringLibrary",
	loreLibraries: "knowledge",
	textTransforms: "authoringLibrary",
	storyCastMembers: "story",
	mediaBlobs: "story",
	nodeFlags: "narrative",
	nodeAttachments: "narrative",
	writingPresets: "authoringLibrary",
	syncOplog: "runtime",
	storyPurge: "runtime",
	usage: "runtime",
} as const satisfies Record<
	keyof Repos,
	| "story"
	| "narrative"
	| "direction"
	| "knowledge"
	| "runtime"
	| "assistant"
	| "authoringLibrary"
>;

/** StoryStore 对各领域仓储的唯一权威委托清单（类型签名与运行时委托均从此派生）。 */
export const STORY_STORE_DELEGATES = {
	stories: [
		"createStory",
		"getStory",
		"updateStoryTitle",
		"getStoryCardId",
		"updateStoryCardId",
		"listStoriesByCard",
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
		"getEditRevision",
		"bumpEditRevision",
		"getAppValue",
		"setAppValue",
	],
	entities: [
		"upsertEntity",
		"getEntity",
		"findEntityByName",
		"listEntities",
		"readEntityReferenceIndex",
		"resolveEntities",
		"addEntityAlias",
		"renameEntity",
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
		"searchVectorsAsync",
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
		"enqueueNodeBackgroundJobs",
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
	characterProfiles: [
		"listCharacterProfiles",
		"getCharacterProfile",
		"createCharacterProfile",
		"updateCharacterProfile",
		"deleteCharacterProfile",
	],
	loreLibraries: [
		"listLoreLibraries",
		"getLoreLibrary",
		"createLoreLibrary",
		"updateLoreLibrary",
		"deleteLoreLibrary",
		"listLoreLibraryLinks",
		"setLoreLibraryLink",
		"removeLoreLibraryLink",
	],
	textTransforms: [
		"listTextTransforms",
		"getTextTransform",
		"createTextTransform",
		"updateTextTransform",
		"deleteTextTransform",
	],
	storyCastMembers: [
		"listStoryCastMembers",
		"getStoryCastMember",
		"upsertStoryCastMember",
		"removeStoryCastMember",
	],
	mediaBlobs: [
		"putMediaBlob",
		"getMediaBlob",
		"getMediaBlobBySha256",
		"listMediaBlobsByIds",
		"deleteMediaBlob",
		"readMediaBlobContent",
	],
	nodeFlags: [
		"getNodeFlags",
		"listNodeFlagsForStory",
		"listHiddenNodeIdsForStory",
		"listAllHiddenNodeIds",
		"listNodeFlagsForNodes",
		"setNodeFlags",
	],
	nodeAttachments: [
		"addNodeAttachment",
		"listNodeAttachments",
		"listNodeAttachmentsForNodes",
		"listNodeAttachmentsForStory",
		"deleteNodeAttachment",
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
	syncOplog: [
		"getSyncDeviceId",
		"getSyncLatestHlc",
		"setSyncLatestHlc",
		"appendSyncOplogEntry",
		"listSyncOplogEntries",
		"getSyncOplogState",
	],
	storyPurge: ["purgeStoryPermanently", "retractNodeBranch"],
	usage: ["recordLlmUsage", "queryUsageStats"],
} as const satisfies RepoDelegateMap;

type DelegatePick<K extends keyof Repos> = Pick<
	Repos[K],
	Extract<(typeof STORY_STORE_DELEGATES)[K][number], keyof Repos[K]>
>;

export type StoryStoreMethods = DelegatePick<"stories"> &
	DelegatePick<"entities"> &
	DelegatePick<"nodesPort"> &
	DelegatePick<"nodes"> &
	DelegatePick<"ledgerDiffsPort"> &
	DelegatePick<"playerEditsPort"> &
	DelegatePick<"ledger"> &
	DelegatePick<"scenes"> &
	DelegatePick<"director-lines"> &
	DelegatePick<"outline"> &
	DelegatePick<"openings"> &
	DelegatePick<"memory"> &
	DelegatePick<"director-plan"> &
	DelegatePick<"lore"> &
	DelegatePick<"turns"> &
	DelegatePick<"assistant"> &
	DelegatePick<"background"> &
	DelegatePick<"replay"> &
	DelegatePick<"sandbox"> &
	DelegatePick<"worldCodex"> &
	DelegatePick<"personas"> &
	DelegatePick<"characterProfiles"> &
	DelegatePick<"loreLibraries"> &
	DelegatePick<"textTransforms"> &
	DelegatePick<"storyCastMembers"> &
	DelegatePick<"mediaBlobs"> &
	DelegatePick<"nodeFlags"> &
	DelegatePick<"nodeAttachments"> &
	DelegatePick<"writingPresets"> &
	DelegatePick<"syncOplog"> &
	DelegatePick<"storyPurge"> &
	DelegatePick<"usage">;

export type StoryStoreMethodName = keyof StoryStoreMethods;

// 编译期守卫：保证 STORY_STORE_DELEGATES 全部投影进 StoryStoreMethods 且覆盖核心端口契约。
type _AssertAllDelegatesProjected = Exclude<
	(typeof STORY_STORE_DELEGATES)[keyof Repos][number],
	StoryStoreMethodName
> extends never
	? true
	: never;
type _AssertCorePortsSatisfied = StoryStoreMethods extends NodesPort &
	LedgerDiffsPort &
	Pick<PlayerEditsPort, "savePlayerEdit" | "listPlayerEdits">
	? true
	: never;
const _storyStoreDelegatesCheck: readonly [
	_AssertAllDelegatesProjected,
	_AssertCorePortsSatisfied,
] = [true, true];
void _storyStoreDelegatesCheck;
