import {
	type ActiveTurnStatusView,
	BACKGROUND_REPLAY_SSE_EVENT_NAMES,
	type BackgroundReplayAbortResultView,
	type BackgroundReplayRequest,
	type BackgroundReplaySseEvent,
	type BackgroundReplaySseEventName,
	type BackgroundReplayStatusView,
	type ContextReinjectQueueView,
	type ContextReinjectRequest,
	type CreateDemoStoryResponse,
	type CreateStoryFromCardRequest,
	type CreateStoryRequest,
	type ExportChatResult,
	type HealthView,
	type ImportAuditEntryKindUpdateRequest,
	type ImportAuditEntryKindUpdateResult,
	type ImportAuditEntryMemoryUpdateRequest,
	type ImportAuditEntryMemoryUpdateResult,
	type ImportAuditMemoryConvertResult,
	type ImportAuditReportView,
	type ImportChatRequest,
	type ImportChatResult,
	type ImportStoryRequest,
	type ImportStoryResult,
	NODE_CORRECT_SSE_EVENT_NAMES,
	type NodeActionResult,
	type NodeCandidatesView,
	type NodeChoiceRequest,
	type NodeChoiceResult,
	type NodeContextDetailView,
	type NodeCorrectAbortResultView,
	type NodeCorrectRequest,
	type NodeCorrectResult,
	type NodeCorrectSseEvent,
	type NodeCorrectSseEventName,
	type NodeCorrectStatusView,
	type NodeRegenerateRequest,
	type NodeRetryRequest,
	type NodeRunView,
	type NodeTextRequest,
	SSE_EVENT_NAMES,
	type SceneControlRequest,
	type SceneControlResult,
	type SetHeadRequest,
	type StoryArchivedView,
	type StoryBootstrapView,
	type StoryCacheHistoryView,
	type StoryJobsView,
	type StoryMetaView,
	type StoryPath,
	type StoryTree,
	type StoryView,
	type TurnAbortResultView,
	type TurnCompletedPayload,
	type TurnRequest,
	type TurnSteeringAcceptedView,
	type TurnSteeringRequest,
	type UpdateStoryMetaRequest,
	type UpdateStoryRequest,
	type VectorRequeueResult,
} from "@dramaticer/protocol";
import { type AssetsApi, createAssetsApi } from "./assets";
import { type CanonApi, createCanonApi } from "./canon";
import { type CodexApi, createCodexApi } from "./codex";
import {
	type ApiClientOptions,
	ApiError,
	type FetchLike,
	HttpTransport,
	isCasConflictApiError,
	nodePath,
	queryText,
	readApiError,
	storyPath,
} from "./http";
import { type ImagesApi, createImagesApi } from "./images";
import { type LanApi, createLanApi } from "./lan";
import {
	type MemoryApi,
	type NodeEventsOptions,
	createMemoryApi,
} from "./memory";
import { type PresetsApi, createPresetsApi } from "./presets";
import {
	type GlobalSearchOptions,
	type SearchApi,
	createSearchApi,
} from "./search";
import { type SettingsApi, createSettingsApi } from "./settings";
import { type SseEvent, parseNamedSseStream, parseSseStream } from "./sse";
import { type SyncApi, createSyncApi } from "./sync";
import { type WorldsmithApi, createWorldsmithApi } from "./worldsmith";

const KNOWN_CORRECT_EVENTS: ReadonlySet<string> = new Set(
	Object.values(NODE_CORRECT_SSE_EVENT_NAMES),
);
const KNOWN_REPLAY_EVENTS: ReadonlySet<string> = new Set(
	Object.values(BACKGROUND_REPLAY_SSE_EVENT_NAMES),
);

export {
	ApiError,
	isCasConflictApiError,
	readApiError,
	type ApiClientOptions,
	type FetchLike,
	type GlobalSearchOptions,
	type HealthView,
	type NodeEventsOptions,
};

export interface StoryPathOptions {
	readonly nodeId?: string;
	readonly limit?: number;
	readonly before?: string;
	readonly around?: string;
}

export interface NodeCandidatesOptions {
	readonly offset?: number;
	readonly limit?: number;
	readonly includeContent?: boolean;
}

export interface CreateDemoStoryOptions {
	readonly title?: string;
}

export interface StoryCacheHistoryOptions {
	readonly limit?: number;
}

export class ApiClient {
	private readonly http: HttpTransport;

	readonly listCanonBooks: CanonApi["listCanonBooks"];
	readonly importCanonBook: CanonApi["importCanonBook"];
	readonly getCanonBook: CanonApi["getCanonBook"];
	readonly getCanonChapter: CanonApi["getCanonChapter"];
	readonly updateCanonChapter: CanonApi["updateCanonChapter"];
	readonly mergeCanonChapter: CanonApi["mergeCanonChapter"];
	readonly splitCanonChapter: CanonApi["splitCanonChapter"];
	readonly deleteCanonBook: CanonApi["deleteCanonBook"];
	readonly getCanonEstimate: CanonApi["getCanonEstimate"];
	readonly getCanonExtraction: CanonApi["getCanonExtraction"];
	readonly startCanonExtraction: CanonApi["startCanonExtraction"];
	readonly pauseCanonExtraction: CanonApi["pauseCanonExtraction"];
	readonly reextractCanonChapter: CanonApi["reextractCanonChapter"];
	readonly getCanonExtractionOverview: CanonApi["getCanonExtractionOverview"];
	readonly compileCanonBook: CanonApi["compileCanonBook"];
	readonly getCanonCompiled: CanonApi["getCanonCompiled"];
	readonly exportCanonPackage: CanonApi["exportCanonPackage"];
	readonly importCanonPackage: CanonApi["importCanonPackage"];
	readonly startCanonStory: CanonApi["startCanonStory"];
	readonly getStoryCanon: CanonApi["getStoryCanon"];
	readonly getStoryCanonPage: CanonApi["getStoryCanonPage"];
	readonly editCanonEvent: CanonApi["editCanonEvent"];
	readonly rollbackCanonEvent: CanonApi["rollbackCanonEvent"];
	readonly updateStoryCanonSettings: CanonApi["updateStoryCanonSettings"];
	readonly startCanonFromHere: CanonApi["startCanonFromHere"];
	readonly advanceCanon: CanonApi["advanceCanon"];

	readonly getNodeImages: ImagesApi["getNodeImages"];
	readonly retryImage: ImagesApi["retryImage"];
	readonly redrawImage: ImagesApi["redrawImage"];
	readonly deleteImage: ImagesApi["deleteImage"];
	readonly getImageProviders: ImagesApi["getImageProviders"];
	readonly getImageWorkflows: ImagesApi["getImageWorkflows"];
	readonly detectImageWorkflow: ImagesApi["detectImageWorkflow"];
	readonly importImageWorkflow: ImagesApi["importImageWorkflow"];
	readonly deleteImageWorkflow: ImagesApi["deleteImageWorkflow"];
	readonly getVisualProfiles: ImagesApi["getVisualProfiles"];
	readonly generateVisualProfiles: ImagesApi["generateVisualProfiles"];
	readonly saveVisualProfiles: ImagesApi["saveVisualProfiles"];
	readonly getCharacterOutfits: ImagesApi["getCharacterOutfits"];
	readonly saveCharacterOutfits: ImagesApi["saveCharacterOutfits"];
	readonly getStoryTagLibrary: ImagesApi["getStoryTagLibrary"];
	readonly saveStoryTagLibrary: ImagesApi["saveStoryTagLibrary"];
	readonly getImageOrganizerEntries: ImagesApi["getImageOrganizerEntries"];
	readonly importStoryImage: ImagesApi["importStoryImage"];
	readonly getImageOrganizerRules: ImagesApi["getImageOrganizerRules"];
	readonly saveImageOrganizerRules: ImagesApi["saveImageOrganizerRules"];
	readonly organizeNodeImages: ImagesApi["organizeNodeImages"];
	readonly getStoryStage: ImagesApi["getStoryStage"];
	readonly saveStoryStageBackground: ImagesApi["saveStoryStageBackground"];
	readonly getStoryTts: ImagesApi["getStoryTts"];
	readonly saveStoryTts: ImagesApi["saveStoryTts"];
	readonly attributeStoryTts: ImagesApi["attributeStoryTts"];
	readonly speakStoryTts: ImagesApi["speakStoryTts"];

	readonly getClues: MemoryApi["getClues"];
	readonly getSerial: MemoryApi["getSerial"];
	readonly exportBook: MemoryApi["exportBook"];
	readonly requestBlueprintSuggestions: MemoryApi["requestBlueprintSuggestions"];
	readonly getBlueprintSuggestions: MemoryApi["getBlueprintSuggestions"];
	readonly getBlueprintDeviation: MemoryApi["getBlueprintDeviation"];
	readonly getStoryBlueprint: MemoryApi["getStoryBlueprint"];
	readonly getDirection: MemoryApi["getDirection"];
	readonly editDirection: MemoryApi["editDirection"];
	readonly editStoryBlueprint: MemoryApi["editStoryBlueprint"];
	readonly getBlueprintVersions: MemoryApi["getBlueprintVersions"];
	readonly acceptBlueprintSuggestion: MemoryApi["acceptBlueprintSuggestion"];
	readonly rejectBlueprintSuggestion: MemoryApi["rejectBlueprintSuggestion"];
	readonly fulfillClue: MemoryApi["fulfillClue"];
	readonly getEntities: MemoryApi["getEntities"];
	readonly getLore: MemoryApi["getLore"];
	readonly simulateStoryLore: MemoryApi["simulateStoryLore"];
	readonly testStoryRegex: MemoryApi["testStoryRegex"];
	readonly getProposals: MemoryApi["getProposals"];
	readonly createProposal: MemoryApi["createProposal"];
	readonly decideProposal: MemoryApi["decideProposal"];
	readonly getDirectorPlan: MemoryApi["getDirectorPlan"];
	readonly updateDirectorPlan: MemoryApi["updateDirectorPlan"];
	readonly getLedger: MemoryApi["getLedger"];
	readonly getEvents: MemoryApi["getEvents"];
	readonly getCompressions: MemoryApi["getCompressions"];
	readonly getDirector: MemoryApi["getDirector"];
	readonly getActions: MemoryApi["getActions"];
	readonly getBackgroundHealth: MemoryApi["getBackgroundHealth"];
	readonly replayBackground: MemoryApi["replayBackground"];
	readonly listBackgroundReplayRuns: MemoryApi["listBackgroundReplayRuns"];
	readonly getLivingWorld: MemoryApi["getLivingWorld"];
	readonly updateWorldBeat: MemoryApi["updateWorldBeat"];
	readonly setLivingWorldPaused: MemoryApi["setLivingWorldPaused"];
	readonly forkStoryAtNode: MemoryApi["forkStoryAtNode"];
	readonly getStoryCheckpoints: MemoryApi["getStoryCheckpoints"];
	readonly upsertStoryCheckpoint: MemoryApi["upsertStoryCheckpoint"];
	readonly deleteStoryCheckpoint: MemoryApi["deleteStoryCheckpoint"];
	readonly getStoryLedgerBounds: MemoryApi["getStoryLedgerBounds"];
	readonly updateStoryLedgerBounds: MemoryApi["updateStoryLedgerBounds"];
	readonly getKnowledge: MemoryApi["getKnowledge"];
	readonly getEvidence: MemoryApi["getEvidence"];
	readonly getRelationHistory: MemoryApi["getRelationHistory"];
	readonly getStructuralCompare: MemoryApi["getStructuralCompare"];
	readonly getStoryMemory: MemoryApi["getStoryMemory"];
	readonly updateMemoryState: MemoryApi["updateMemoryState"];
	readonly rollbackMemoryEdit: MemoryApi["rollbackMemoryEdit"];
	readonly editMemoryEntry: MemoryApi["editMemoryEntry"];
	readonly updateKnowledge: MemoryApi["updateKnowledge"];
	readonly editDirectorLine: MemoryApi["editDirectorLine"];

	readonly getSettings: SettingsApi["getSettings"];
	readonly updateSettings: SettingsApi["updateSettings"];
	readonly getStorySandbox: SettingsApi["getStorySandbox"];
	readonly updateSandboxDomain: SettingsApi["updateSandboxDomain"];
	readonly trustSandboxPublicAssets: SettingsApi["trustSandboxPublicAssets"];
	readonly updateSandboxCapability: SettingsApi["updateSandboxCapability"];
	readonly updateSandboxDynamicEval: SettingsApi["updateSandboxDynamicEval"];
	readonly getStorySandboxHost: SettingsApi["getStorySandboxHost"];
	readonly getSandboxStorage: SettingsApi["getSandboxStorage"];
	readonly mutateSandboxStorage: SettingsApi["mutateSandboxStorage"];
	readonly getSandboxFloors: SettingsApi["getSandboxFloors"];
	readonly mutateSandboxFloors: SettingsApi["mutateSandboxFloors"];
	readonly getSandboxLore: SettingsApi["getSandboxLore"];
	readonly mutateSandboxLore: SettingsApi["mutateSandboxLore"];
	readonly getSandboxPrompts: SettingsApi["getSandboxPrompts"];
	readonly injectSandboxPrompts: SettingsApi["injectSandboxPrompts"];
	readonly uninjectSandboxPrompts: SettingsApi["uninjectSandboxPrompts"];
	readonly generateSandboxBackground: SettingsApi["generateSandboxBackground"];
	readonly setFloorRendererEnabled: SettingsApi["setFloorRendererEnabled"];
	readonly installFloorRenderer: SettingsApi["installFloorRenderer"];
	readonly renderFloors: SettingsApi["renderFloors"];
	readonly getSandboxRejections: SettingsApi["getSandboxRejections"];
	readonly recordSandboxRejection: SettingsApi["recordSandboxRejection"];
	readonly readSandboxState: SettingsApi["readSandboxState"];
	readonly writeSandboxState: SettingsApi["writeSandboxState"];
	readonly getStoryTemplate: SettingsApi["getStoryTemplate"];
	readonly listTemplates: SettingsApi["listTemplates"];
	readonly createTemplate: SettingsApi["createTemplate"];
	readonly getTemplate: SettingsApi["getTemplate"];
	readonly updateTemplate: SettingsApi["updateTemplate"];
	readonly deleteTemplate: SettingsApi["deleteTemplate"];
	readonly getStoryFeatures: SettingsApi["getStoryFeatures"];
	readonly getStoryPlugins: SettingsApi["getStoryPlugins"];
	readonly updateStoryPlugins: SettingsApi["updateStoryPlugins"];
	readonly migrateStoryLore: SettingsApi["migrateStoryLore"];
	readonly getCodex: CodexApi["getCodex"];
	readonly createCodexAxiom: CodexApi["createCodexAxiom"];
	readonly updateCodexAxiom: CodexApi["updateCodexAxiom"];
	readonly deleteCodexAxiom: CodexApi["deleteCodexAxiom"];
	readonly createCodexEntity: CodexApi["createCodexEntity"];
	readonly updateCodexEntityProfile: CodexApi["updateCodexEntityProfile"];
	readonly createCodexRelation: CodexApi["createCodexRelation"];
	readonly deleteCodexRelation: CodexApi["deleteCodexRelation"];
	readonly createCodexThread: CodexApi["createCodexThread"];
	readonly updateCodexThread: CodexApi["updateCodexThread"];
	readonly deleteCodexThread: CodexApi["deleteCodexThread"];
	readonly migrateCodexLore: CodexApi["migrateCodexLore"];
	readonly getOpenings: SettingsApi["getOpenings"];
	readonly generateOpenings: SettingsApi["generateOpenings"];
	readonly getGreetings: SettingsApi["getGreetings"];
	readonly chooseGreeting: SettingsApi["chooseGreeting"];
	readonly pickOpening: SettingsApi["pickOpening"];
	readonly getChannels: SettingsApi["getChannels"];
	readonly updateChannels: SettingsApi["updateChannels"];
	readonly saveChannelKey: SettingsApi["saveChannelKey"];
	readonly listChannelModels: SettingsApi["listChannelModels"];
	readonly probeChannel: SettingsApi["probeChannel"];
	readonly probeReranker: SettingsApi["probeReranker"];
	readonly updateWritingExemplars: SettingsApi["updateWritingExemplars"];
	readonly getSessionZero: SettingsApi["getSessionZero"];
	readonly updateSessionZero: SettingsApi["updateSessionZero"];
	readonly getPresetCompatReport: SettingsApi["getPresetCompatReport"];
	readonly getGlobalPlugins: SettingsApi["getGlobalPlugins"];
	readonly updateGlobalPlugins: SettingsApi["updateGlobalPlugins"];

	readonly getStoryStagePanel: AssetsApi["getStoryStagePanel"];
	readonly applyStoryPreset: AssetsApi["applyStoryPreset"];
	readonly listQuickReplies: AssetsApi["listQuickReplies"];
	readonly updateQuickReplySet: AssetsApi["updateQuickReplySet"];
	readonly listPersonas: AssetsApi["listPersonas"];
	readonly createPersona: AssetsApi["createPersona"];
	readonly updatePersona: AssetsApi["updatePersona"];
	readonly deletePersona: AssetsApi["deletePersona"];
	readonly listPresets: PresetsApi["listPresets"];
	readonly getPreset: PresetsApi["getPreset"];
	readonly createPreset: PresetsApi["createPreset"];
	readonly updatePreset: PresetsApi["updatePreset"];
	readonly setDefaultPreset: PresetsApi["setDefaultPreset"];
	readonly deletePreset: PresetsApi["deletePreset"];
	readonly getBackupStatus: AssetsApi["getBackupStatus"];
	readonly downloadBackup: AssetsApi["downloadBackup"];
	readonly restoreBackup: AssetsApi["restoreBackup"];
	readonly exportStoryPack: AssetsApi["exportStoryPack"];
	readonly exportStoryCard: AssetsApi["exportStoryCard"];
	readonly importStoryPack: AssetsApi["importStoryPack"];
	readonly importStArchive: AssetsApi["importStArchive"];
	readonly uploadMediaBlob: AssetsApi["uploadMediaBlob"];
	readonly mediaBlobUrl: AssetsApi["mediaBlobUrl"];

	readonly listWorldsmithSessions: WorldsmithApi["listWorldsmithSessions"];
	readonly createWorldsmithSession: WorldsmithApi["createWorldsmithSession"];
	readonly getWorldsmithSession: WorldsmithApi["getWorldsmithSession"];
	readonly updateWorldsmithSession: WorldsmithApi["updateWorldsmithSession"];
	readonly deleteWorldsmithSession: WorldsmithApi["deleteWorldsmithSession"];
	readonly streamWorldsmithTurn: WorldsmithApi["streamWorldsmithTurn"];
	readonly getActiveWorldsmithTurn: WorldsmithApi["getActiveWorldsmithTurn"];
	readonly streamActiveWorldsmithTurn: WorldsmithApi["streamActiveWorldsmithTurn"];
	readonly abortWorldsmithTurn: WorldsmithApi["abortWorldsmithTurn"];
	readonly cancelWorldsmithTurn: WorldsmithApi["cancelWorldsmithTurn"];
	readonly finalizeWorldsmithSession: WorldsmithApi["finalizeWorldsmithSession"];
	readonly exportWorldsmithPack: WorldsmithApi["exportWorldsmithPack"];
	readonly parseSkillMarkdown: WorldsmithApi["parseSkillMarkdown"];
	readonly listStorySkills: WorldsmithApi["listStorySkills"];
	readonly installStorySkill: WorldsmithApi["installStorySkill"];
	readonly updateStorySkill: WorldsmithApi["updateStorySkill"];
	readonly deleteStorySkill: WorldsmithApi["deleteStorySkill"];
	readonly globalSearch: SearchApi["globalSearch"];
	readonly cloneStoryWorld: SearchApi["cloneStoryWorld"];
	readonly getSyncOplog: SyncApi["getSyncOplog"];
	readonly exportSyncDelta: SyncApi["exportSyncDelta"];
	readonly applySyncDelta: SyncApi["applySyncDelta"];
	readonly deleteStoryPermanently: SyncApi["deleteStoryPermanently"];
	readonly retractNode: SyncApi["retractNode"];
	readonly lan: LanApi;
	readonly #treeCache = new Map<string, Promise<StoryTree>>();

	constructor(options: ApiClientOptions = {}) {
		this.http = new HttpTransport(options);
		const canon = createCanonApi(this.http);
		this.listCanonBooks = canon.listCanonBooks;
		this.importCanonBook = canon.importCanonBook;
		this.getCanonBook = canon.getCanonBook;
		this.getCanonChapter = canon.getCanonChapter;
		this.updateCanonChapter = canon.updateCanonChapter;
		this.mergeCanonChapter = canon.mergeCanonChapter;
		this.splitCanonChapter = canon.splitCanonChapter;
		this.deleteCanonBook = canon.deleteCanonBook;
		this.getCanonEstimate = canon.getCanonEstimate;
		this.getCanonExtraction = canon.getCanonExtraction;
		this.startCanonExtraction = canon.startCanonExtraction;
		this.pauseCanonExtraction = canon.pauseCanonExtraction;
		this.reextractCanonChapter = canon.reextractCanonChapter;
		this.getCanonExtractionOverview = canon.getCanonExtractionOverview;
		this.compileCanonBook = canon.compileCanonBook;
		this.getCanonCompiled = canon.getCanonCompiled;
		this.exportCanonPackage = canon.exportCanonPackage;
		this.importCanonPackage = canon.importCanonPackage;
		this.startCanonStory = canon.startCanonStory;
		this.getStoryCanon = canon.getStoryCanon;
		this.getStoryCanonPage = canon.getStoryCanonPage;
		this.editCanonEvent = canon.editCanonEvent;
		this.rollbackCanonEvent = canon.rollbackCanonEvent;
		this.updateStoryCanonSettings = canon.updateStoryCanonSettings;
		this.startCanonFromHere = canon.startCanonFromHere;
		this.advanceCanon = canon.advanceCanon;

		const images = createImagesApi(this.http);
		this.getNodeImages = images.getNodeImages;
		this.retryImage = images.retryImage;
		this.redrawImage = images.redrawImage;
		this.deleteImage = images.deleteImage;
		this.getImageProviders = images.getImageProviders;
		this.getImageWorkflows = images.getImageWorkflows;
		this.detectImageWorkflow = images.detectImageWorkflow;
		this.importImageWorkflow = images.importImageWorkflow;
		this.deleteImageWorkflow = images.deleteImageWorkflow;
		this.getVisualProfiles = images.getVisualProfiles;
		this.generateVisualProfiles = images.generateVisualProfiles;
		this.saveVisualProfiles = images.saveVisualProfiles;
		this.getCharacterOutfits = images.getCharacterOutfits;
		this.saveCharacterOutfits = images.saveCharacterOutfits;
		this.getStoryTagLibrary = images.getStoryTagLibrary;
		this.saveStoryTagLibrary = images.saveStoryTagLibrary;
		this.getImageOrganizerEntries = images.getImageOrganizerEntries;
		this.importStoryImage = images.importStoryImage;
		this.getImageOrganizerRules = images.getImageOrganizerRules;
		this.saveImageOrganizerRules = images.saveImageOrganizerRules;
		this.organizeNodeImages = images.organizeNodeImages;
		this.getStoryStage = images.getStoryStage;
		this.saveStoryStageBackground = images.saveStoryStageBackground;
		this.getStoryTts = images.getStoryTts;
		this.saveStoryTts = images.saveStoryTts;
		this.attributeStoryTts = images.attributeStoryTts;
		this.speakStoryTts = images.speakStoryTts;

		const memory = createMemoryApi(this.http);
		this.getClues = memory.getClues;
		this.getSerial = memory.getSerial;
		this.exportBook = memory.exportBook;
		this.requestBlueprintSuggestions = memory.requestBlueprintSuggestions;
		this.getBlueprintSuggestions = memory.getBlueprintSuggestions;
		this.getBlueprintDeviation = memory.getBlueprintDeviation;
		this.getStoryBlueprint = memory.getStoryBlueprint;
		this.getDirection = memory.getDirection;
		this.editDirection = memory.editDirection;
		this.editStoryBlueprint = memory.editStoryBlueprint;
		this.getBlueprintVersions = memory.getBlueprintVersions;
		this.acceptBlueprintSuggestion = memory.acceptBlueprintSuggestion;
		this.rejectBlueprintSuggestion = memory.rejectBlueprintSuggestion;
		this.fulfillClue = memory.fulfillClue;
		this.getEntities = memory.getEntities;
		this.getLore = memory.getLore;
		this.simulateStoryLore = memory.simulateStoryLore;
		this.testStoryRegex = memory.testStoryRegex;
		this.getProposals = memory.getProposals;
		this.createProposal = memory.createProposal;
		this.decideProposal = memory.decideProposal;
		this.getDirectorPlan = memory.getDirectorPlan;
		this.updateDirectorPlan = memory.updateDirectorPlan;
		this.getLedger = memory.getLedger;
		this.getEvents = memory.getEvents;
		this.getCompressions = memory.getCompressions;
		this.getDirector = memory.getDirector;
		this.getActions = memory.getActions;
		this.getBackgroundHealth = memory.getBackgroundHealth;
		this.replayBackground = memory.replayBackground;
		this.listBackgroundReplayRuns = memory.listBackgroundReplayRuns;
		this.getLivingWorld = memory.getLivingWorld;
		this.updateWorldBeat = memory.updateWorldBeat;
		this.setLivingWorldPaused = memory.setLivingWorldPaused;
		this.forkStoryAtNode = memory.forkStoryAtNode;
		this.getStoryCheckpoints = memory.getStoryCheckpoints;
		this.upsertStoryCheckpoint = memory.upsertStoryCheckpoint;
		this.deleteStoryCheckpoint = memory.deleteStoryCheckpoint;
		this.getStoryLedgerBounds = memory.getStoryLedgerBounds;
		this.updateStoryLedgerBounds = memory.updateStoryLedgerBounds;
		this.getKnowledge = memory.getKnowledge;
		this.getEvidence = memory.getEvidence;
		this.getRelationHistory = memory.getRelationHistory;
		this.getStructuralCompare = memory.getStructuralCompare;
		this.getStoryMemory = memory.getStoryMemory;
		this.updateMemoryState = memory.updateMemoryState;
		this.rollbackMemoryEdit = memory.rollbackMemoryEdit;
		this.editMemoryEntry = memory.editMemoryEntry;
		this.updateKnowledge = memory.updateKnowledge;
		this.editDirectorLine = memory.editDirectorLine;

		const settings = createSettingsApi(this.http);
		this.getSettings = settings.getSettings;
		this.updateSettings = settings.updateSettings;
		this.getStorySandbox = settings.getStorySandbox;
		this.updateSandboxDomain = settings.updateSandboxDomain;
		this.trustSandboxPublicAssets = settings.trustSandboxPublicAssets;
		this.updateSandboxCapability = settings.updateSandboxCapability;
		this.updateSandboxDynamicEval = settings.updateSandboxDynamicEval;
		this.getStorySandboxHost = settings.getStorySandboxHost;
		this.getSandboxStorage = settings.getSandboxStorage;
		this.mutateSandboxStorage = settings.mutateSandboxStorage;
		this.getSandboxFloors = settings.getSandboxFloors;
		this.mutateSandboxFloors = settings.mutateSandboxFloors;
		this.getSandboxLore = settings.getSandboxLore;
		this.mutateSandboxLore = settings.mutateSandboxLore;
		this.getSandboxPrompts = settings.getSandboxPrompts;
		this.injectSandboxPrompts = settings.injectSandboxPrompts;
		this.uninjectSandboxPrompts = settings.uninjectSandboxPrompts;
		this.generateSandboxBackground = settings.generateSandboxBackground;
		this.setFloorRendererEnabled = settings.setFloorRendererEnabled;
		this.installFloorRenderer = settings.installFloorRenderer;
		this.renderFloors = settings.renderFloors;
		this.getSandboxRejections = settings.getSandboxRejections;
		this.recordSandboxRejection = settings.recordSandboxRejection;
		this.readSandboxState = settings.readSandboxState;
		this.writeSandboxState = settings.writeSandboxState;
		this.getStoryTemplate = settings.getStoryTemplate;
		this.listTemplates = settings.listTemplates;
		this.createTemplate = settings.createTemplate;
		this.getTemplate = settings.getTemplate;
		this.updateTemplate = settings.updateTemplate;
		this.deleteTemplate = settings.deleteTemplate;
		this.getStoryFeatures = settings.getStoryFeatures;
		this.getStoryPlugins = settings.getStoryPlugins;
		this.updateStoryPlugins = settings.updateStoryPlugins;
		this.migrateStoryLore = settings.migrateStoryLore;
		const codex = createCodexApi(this.http);
		this.getCodex = codex.getCodex;
		this.createCodexAxiom = codex.createCodexAxiom;
		this.updateCodexAxiom = codex.updateCodexAxiom;
		this.deleteCodexAxiom = codex.deleteCodexAxiom;
		this.createCodexEntity = codex.createCodexEntity;
		this.updateCodexEntityProfile = codex.updateCodexEntityProfile;
		this.createCodexRelation = codex.createCodexRelation;
		this.deleteCodexRelation = codex.deleteCodexRelation;
		this.createCodexThread = codex.createCodexThread;
		this.updateCodexThread = codex.updateCodexThread;
		this.deleteCodexThread = codex.deleteCodexThread;
		this.migrateCodexLore = codex.migrateCodexLore;
		this.getOpenings = settings.getOpenings;
		this.generateOpenings = settings.generateOpenings;
		this.getGreetings = settings.getGreetings;
		this.chooseGreeting = settings.chooseGreeting;
		this.pickOpening = settings.pickOpening;
		this.getChannels = settings.getChannels;
		this.updateChannels = settings.updateChannels;
		this.saveChannelKey = settings.saveChannelKey;
		this.listChannelModels = settings.listChannelModels;
		this.probeChannel = settings.probeChannel;
		this.probeReranker = settings.probeReranker;
		this.updateWritingExemplars = settings.updateWritingExemplars;
		this.getSessionZero = settings.getSessionZero;
		this.updateSessionZero = settings.updateSessionZero;
		this.getPresetCompatReport = settings.getPresetCompatReport;
		this.getGlobalPlugins = settings.getGlobalPlugins;
		this.updateGlobalPlugins = settings.updateGlobalPlugins;

		const assets = createAssetsApi(this.http);
		this.getStoryStagePanel = assets.getStoryStagePanel;
		this.applyStoryPreset = assets.applyStoryPreset;
		this.listQuickReplies = assets.listQuickReplies;
		this.updateQuickReplySet = assets.updateQuickReplySet;
		this.listPersonas = assets.listPersonas;
		this.createPersona = assets.createPersona;
		this.updatePersona = assets.updatePersona;
		this.deletePersona = assets.deletePersona;
		this.getBackupStatus = assets.getBackupStatus;
		this.downloadBackup = assets.downloadBackup;
		this.restoreBackup = assets.restoreBackup;
		this.exportStoryPack = assets.exportStoryPack;
		this.exportStoryCard = assets.exportStoryCard;
		this.importStoryPack = assets.importStoryPack;
		this.importStArchive = assets.importStArchive;
		this.uploadMediaBlob = assets.uploadMediaBlob;
		this.mediaBlobUrl = assets.mediaBlobUrl;

		const presets = createPresetsApi(this.http);
		this.listPresets = presets.listPresets;
		this.getPreset = presets.getPreset;
		this.createPreset = presets.createPreset;
		this.updatePreset = presets.updatePreset;
		this.setDefaultPreset = presets.setDefaultPreset;
		this.deletePreset = presets.deletePreset;

		const worldsmith = createWorldsmithApi(this.http);
		this.listWorldsmithSessions = worldsmith.listWorldsmithSessions;
		this.createWorldsmithSession = worldsmith.createWorldsmithSession;
		this.getWorldsmithSession = worldsmith.getWorldsmithSession;
		this.updateWorldsmithSession = worldsmith.updateWorldsmithSession;
		this.deleteWorldsmithSession = worldsmith.deleteWorldsmithSession;
		this.streamWorldsmithTurn = worldsmith.streamWorldsmithTurn;
		this.getActiveWorldsmithTurn = worldsmith.getActiveWorldsmithTurn;
		this.streamActiveWorldsmithTurn = worldsmith.streamActiveWorldsmithTurn;
		this.abortWorldsmithTurn = worldsmith.abortWorldsmithTurn;
		this.cancelWorldsmithTurn = worldsmith.cancelWorldsmithTurn;
		this.finalizeWorldsmithSession = worldsmith.finalizeWorldsmithSession;
		this.exportWorldsmithPack = worldsmith.exportWorldsmithPack;
		this.parseSkillMarkdown = worldsmith.parseSkillMarkdown;
		this.listStorySkills = worldsmith.listStorySkills;
		this.installStorySkill = worldsmith.installStorySkill;
		this.updateStorySkill = worldsmith.updateStorySkill;
		this.deleteStorySkill = worldsmith.deleteStorySkill;

		const search = createSearchApi(this.http);
		this.globalSearch = search.globalSearch;
		this.cloneStoryWorld = search.cloneStoryWorld;
		const sync = createSyncApi(this.http);
		this.getSyncOplog = sync.getSyncOplog;
		this.exportSyncDelta = sync.exportSyncDelta;
		this.applySyncDelta = sync.applySyncDelta;
		this.deleteStoryPermanently = sync.deleteStoryPermanently;
		this.retractNode = sync.retractNode;
		this.lan = createLanApi(this.http);
	}

	async health(): Promise<HealthView> {
		return this.http.json<HealthView>("GET", "/api/health");
	}

	async login(password: string): Promise<void> {
		await this.http.send("POST", "/api/login", { password });
	}

	async listStories(options?: {
		readonly archived?: "active" | "archived" | "all";
	}): Promise<readonly StoryView[]> {
		const query = new URLSearchParams();
		if (options?.archived !== undefined) {
			query.set("archived", options.archived);
		}
		return this.http.json<readonly StoryView[]>(
			"GET",
			`/api/stories${queryText(query)}`,
		);
	}

	async createStory(request: CreateStoryRequest): Promise<StoryView> {
		return this.http.json<StoryView>("POST", "/api/stories", request);
	}

	async createDemoStory(
		request?: CreateDemoStoryOptions,
	): Promise<CreateDemoStoryResponse> {
		return this.http.json<CreateDemoStoryResponse>(
			"POST",
			"/api/stories/demo",
			request,
		);
	}

	async getStoryCacheHistory(
		storyId: string,
		options?: StoryCacheHistoryOptions,
	): Promise<StoryCacheHistoryView> {
		const query = new URLSearchParams();
		if (options?.limit !== undefined) {
			query.set("limit", String(options.limit));
		}
		return this.http.json<StoryCacheHistoryView>(
			"GET",
			`${storyPath(storyId)}/cache-history${queryText(query)}`,
		);
	}

	async createStoryFromCard(
		request: CreateStoryFromCardRequest,
	): Promise<ImportStoryResult> {
		return this.http.json<ImportStoryResult>(
			"POST",
			"/api/stories/from-card",
			request,
		);
	}

	async importChat(request: ImportChatRequest): Promise<ImportChatResult> {
		return this.http.json<ImportChatResult>(
			"POST",
			"/api/stories/from-chat",
			request,
		);
	}

	async exportChat(storyId: string): Promise<ExportChatResult> {
		return this.http.json<ExportChatResult>(
			"GET",
			`${storyPath(storyId)}/export-chat`,
		);
	}

	async restoreStory(storyId: string): Promise<StoryView> {
		return this.http.json<StoryView>("POST", `${storyPath(storyId)}/restore`);
	}

	async getStory(storyId: string): Promise<StoryView> {
		return this.http.json<StoryView>("GET", storyPath(storyId));
	}

	async getStoryBootstrap(
		storyId: string,
		options?: { readonly limit?: number },
	): Promise<StoryBootstrapView> {
		const query = new URLSearchParams();
		if (options?.limit !== undefined) {
			query.set("limit", String(options.limit));
		}
		return this.http.json<StoryBootstrapView>(
			"GET",
			`${storyPath(storyId)}/bootstrap${queryText(query)}`,
		);
	}

	eventsUrl(storyId?: string | null): string {
		const query = new URLSearchParams();
		if (storyId !== undefined && storyId !== null && storyId.length > 0) {
			query.set("storyId", storyId);
		}
		return `${this.http.baseUrl}/api/events${queryText(query)}`;
	}

	/** 封面图地址；没有卡面图时服务端返回按标题生成的占位图。 */
	storyCoverUrl(storyId: string): string {
		return `${this.http.baseUrl}/api/stories/${encodeURIComponent(storyId)}/media/cover`;
	}

	/** 人物立绘地址；没有立绘时返回 404，调用方按加载失败处理。 */
	storyPortraitUrl(storyId: string, name: string): string {
		return `${this.http.baseUrl}/api/stories/${encodeURIComponent(storyId)}/media/portrait/${encodeURIComponent(name)}`;
	}

	async updateStory(
		storyId: string,
		request: UpdateStoryRequest,
	): Promise<StoryView> {
		return this.http.json<StoryView>("PATCH", storyPath(storyId), request);
	}

	async updateStoryMeta(
		storyId: string,
		request: UpdateStoryMetaRequest,
	): Promise<StoryMetaView> {
		return this.http.json<StoryMetaView>(
			"PATCH",
			`${storyPath(storyId)}/meta`,
			request,
		);
	}

	async deleteStory(storyId: string): Promise<StoryArchivedView> {
		return this.http.json<StoryArchivedView>("DELETE", storyPath(storyId));
	}

	async importCard(
		storyId: string,
		request: ImportStoryRequest,
	): Promise<ImportStoryResult> {
		return this.http.json<ImportStoryResult>(
			"POST",
			`${storyPath(storyId)}/import`,
			request,
		);
	}

	async getImportAudit(storyId: string): Promise<ImportAuditReportView> {
		return this.http.json<ImportAuditReportView>(
			"GET",
			`${storyPath(storyId)}/import-audit`,
		);
	}

	async updateImportAuditEntry(
		storyId: string,
		source: string,
		request: ImportAuditEntryKindUpdateRequest,
	): Promise<ImportAuditEntryKindUpdateResult> {
		return this.http.json<ImportAuditEntryKindUpdateResult>(
			"PATCH",
			`${storyPath(storyId)}/import-audit/entries/${encodeURIComponent(source)}`,
			request,
		);
	}

	async updateImportAuditEntryMemory(
		storyId: string,
		source: string,
		request: ImportAuditEntryMemoryUpdateRequest,
	): Promise<ImportAuditEntryMemoryUpdateResult> {
		return this.http.json<ImportAuditEntryMemoryUpdateResult>(
			"PUT",
			`${storyPath(storyId)}/import-audit/entries/${encodeURIComponent(source)}/memory`,
			request,
		);
	}

	async convertImportAuditMemory(
		storyId: string,
	): Promise<ImportAuditMemoryConvertResult> {
		return this.http.json<ImportAuditMemoryConvertResult>(
			"POST",
			`${storyPath(storyId)}/import-audit/memory`,
		);
	}

	async getJobs(storyId: string): Promise<StoryJobsView> {
		return this.http.json<StoryJobsView>("GET", `${storyPath(storyId)}/jobs`);
	}

	async rebuildEmbeddings(storyId: string): Promise<VectorRequeueResult> {
		return this.http.json<VectorRequeueResult>(
			"POST",
			`${storyPath(storyId)}/embeddings/rebuild`,
		);
	}

	async getTree(storyId: string): Promise<StoryTree> {
		return this.http.json<StoryTree>("GET", `${storyPath(storyId)}/tree`);
	}

	/** 抽屉打开时才懒加载分支树并缓存，避免 `/play` 首屏加载大树。 */
	async getTreeLazy(
		storyId: string,
		options?: { readonly force?: boolean },
	): Promise<StoryTree> {
		if (options?.force !== true) {
			const cached = this.#treeCache.get(storyId);
			if (cached !== undefined) return cached;
		}
		const promise = this.getTree(storyId).catch((error) => {
			if (this.#treeCache.get(storyId) === promise) {
				this.#treeCache.delete(storyId);
			}
			throw error;
		});
		this.#treeCache.set(storyId, promise);
		return promise;
	}

	invalidateTreeCache(storyId?: string): void {
		if (storyId === undefined) {
			this.#treeCache.clear();
		} else {
			this.#treeCache.delete(storyId);
		}
	}

	async getPath(
		storyId: string,
		options: StoryPathOptions = {},
	): Promise<StoryPath> {
		const query = new URLSearchParams();
		if (options.nodeId !== undefined) query.set("nodeId", options.nodeId);
		if (options.limit !== undefined) query.set("limit", String(options.limit));
		if (options.before !== undefined) query.set("before", options.before);
		if (options.around !== undefined) query.set("around", options.around);
		return this.http.json<StoryPath>(
			"GET",
			`${storyPath(storyId)}/path${queryText(query)}`,
		);
	}

	async setHead(
		storyId: string,
		nodeId: string,
		cas?: {
			readonly expectedHeadId?: string | null;
			readonly expectedRevision?: number;
		},
	): Promise<StoryPath> {
		const request: SetHeadRequest = { nodeId, ...cas };
		return this.http.json<StoryPath>(
			"POST",
			`${storyPath(storyId)}/head`,
			request,
		);
	}

	async swipeNode(
		nodeId: string,
		request: NodeTextRequest,
	): Promise<NodeActionResult> {
		return this.http.json<NodeActionResult>(
			"POST",
			`${nodePath(nodeId)}/swipe`,
			request,
		);
	}

	async getNodeCandidates(
		nodeId: string,
		options: NodeCandidatesOptions = {},
	): Promise<NodeCandidatesView> {
		const query = new URLSearchParams();
		if (options.offset !== undefined) {
			query.set("offset", String(options.offset));
		}
		if (options.limit !== undefined) query.set("limit", String(options.limit));
		if (options.includeContent !== undefined) {
			query.set("includeContent", options.includeContent ? "1" : "0");
		}
		return this.http.json<NodeCandidatesView>(
			"GET",
			`${nodePath(nodeId)}/candidates${queryText(query)}`,
		);
	}

	async editNode(
		nodeId: string,
		request: NodeTextRequest,
	): Promise<NodeActionResult> {
		return this.http.json<NodeActionResult>(
			"POST",
			`${nodePath(nodeId)}/edit`,
			request,
		);
	}

	async recordChoice(
		nodeId: string,
		request: NodeChoiceRequest,
	): Promise<NodeChoiceResult> {
		return this.http.json<NodeChoiceResult>(
			"POST",
			`${nodePath(nodeId)}/choice`,
			request,
		);
	}

	/** 就地纠正：只重写选中的片段，写成旧楼层的兄弟节点。 */
	async correctNode(
		nodeId: string,
		request: NodeCorrectRequest,
	): Promise<NodeCorrectResult> {
		return this.http.json<NodeCorrectResult>(
			"POST",
			`${nodePath(nodeId)}/correct`,
			request,
		);
	}

	/** 流式发起选区重写（后端 DetachedStreamHub 脱离运行，支持断线重连与中止）。 */
	async *streamCorrectNode(
		nodeId: string,
		request: NodeCorrectRequest,
		signal?: AbortSignal,
	): AsyncGenerator<NodeCorrectSseEvent> {
		const response = await this.http.send(
			"POST",
			`${nodePath(nodeId)}/correct?stream=1`,
			request,
			signal,
			{ Accept: "text/event-stream" },
		);
		if (response.body === null) {
			throw new ApiError(0, {
				code: "internal",
				message: "服务端没有返回事件流",
			});
		}
		for await (const raw of parseNamedSseStream(
			response.body,
			KNOWN_CORRECT_EVENTS,
		)) {
			yield {
				event: raw.event as NodeCorrectSseEventName,
				data: raw.data,
			} as NodeCorrectSseEvent;
		}
	}

	async getActiveCorrect(storyId: string): Promise<NodeCorrectStatusView> {
		return this.http.json<NodeCorrectStatusView>(
			"GET",
			`${storyPath(storyId)}/correct/active`,
		);
	}

	async *streamActiveCorrect(
		storyId: string,
		fromSeq = 0,
		signal?: AbortSignal,
	): AsyncGenerator<NodeCorrectSseEvent> {
		const seq = Math.max(0, Math.floor(fromSeq));
		const response = await this.http.send(
			"GET",
			`${storyPath(storyId)}/correct/active?from=${seq}`,
			undefined,
			signal,
			{ Accept: "text/event-stream" },
		);
		if (response.body === null) {
			throw new ApiError(0, {
				code: "internal",
				message: "服务端没有返回事件流",
			});
		}
		for await (const raw of parseNamedSseStream(
			response.body,
			KNOWN_CORRECT_EVENTS,
		)) {
			yield {
				event: raw.event as NodeCorrectSseEventName,
				data: raw.data,
			} as NodeCorrectSseEvent;
		}
	}

	async abortCorrect(
		storyId: string,
		runId = "active",
	): Promise<NodeCorrectAbortResultView> {
		return this.http.json<NodeCorrectAbortResultView>(
			"POST",
			`${storyPath(storyId)}/correct/${encodeURIComponent(runId)}/abort`,
		);
	}

	async *streamReplayBackground(
		storyId: string,
		request: BackgroundReplayRequest,
		signal?: AbortSignal,
	): AsyncGenerator<BackgroundReplaySseEvent> {
		const response = await this.http.send(
			"POST",
			`${storyPath(storyId)}/background/replay?stream=1`,
			request,
			signal,
			{ Accept: "text/event-stream" },
		);
		if (response.body === null) {
			throw new ApiError(0, {
				code: "internal",
				message: "服务端没有返回事件流",
			});
		}
		for await (const raw of parseNamedSseStream(
			response.body,
			KNOWN_REPLAY_EVENTS,
		)) {
			yield {
				event: raw.event as BackgroundReplaySseEventName,
				data: raw.data,
			} as BackgroundReplaySseEvent;
		}
	}

	async getActiveReplay(storyId: string): Promise<BackgroundReplayStatusView> {
		return this.http.json<BackgroundReplayStatusView>(
			"GET",
			`${storyPath(storyId)}/background/replay/active`,
		);
	}

	async *streamActiveReplay(
		storyId: string,
		fromSeq = 0,
		signal?: AbortSignal,
	): AsyncGenerator<BackgroundReplaySseEvent> {
		const seq = Math.max(0, Math.floor(fromSeq));
		const response = await this.http.send(
			"GET",
			`${storyPath(storyId)}/background/replay/active?from=${seq}`,
			undefined,
			signal,
			{ Accept: "text/event-stream" },
		);
		if (response.body === null) {
			throw new ApiError(0, {
				code: "internal",
				message: "服务端没有返回事件流",
			});
		}
		for await (const raw of parseNamedSseStream(
			response.body,
			KNOWN_REPLAY_EVENTS,
		)) {
			yield {
				event: raw.event as BackgroundReplaySseEventName,
				data: raw.data,
			} as BackgroundReplaySseEvent;
		}
	}

	async abortReplay(
		storyId: string,
		runId = "active",
	): Promise<BackgroundReplayAbortResultView> {
		return this.http.json<BackgroundReplayAbortResultView>(
			"POST",
			`${storyPath(storyId)}/background/replay/${encodeURIComponent(runId)}/abort`,
		);
	}

	/** 场面控制：结束这一场、跳到某个时间或调整节奏。 */
	async sceneControl(
		nodeId: string,
		request: SceneControlRequest,
	): Promise<SceneControlResult> {
		return this.http.json<SceneControlResult>(
			"POST",
			`${nodePath(nodeId)}/scene-control`,
			request,
		);
	}

	async getNodeRun(nodeId: string): Promise<NodeRunView> {
		return this.http.json<NodeRunView>("GET", `${nodePath(nodeId)}/run`);
	}

	async steerTurn(
		storyId: string,
		runId: string,
		request: TurnSteeringRequest,
	): Promise<void> {
		await this.http.json<TurnSteeringAcceptedView>(
			"POST",
			`${storyPath(storyId)}/turns/${encodeURIComponent(runId)}/steering`,
			request,
		);
	}

	async getTrace(nodeId: string): Promise<TurnCompletedPayload["trace"]> {
		return this.http.json<TurnCompletedPayload["trace"]>(
			"GET",
			`${nodePath(nodeId)}/trace`,
		);
	}

	async getNodeContextDetail(nodeId: string): Promise<NodeContextDetailView> {
		return this.http.json<NodeContextDetailView>(
			"GET",
			`${nodePath(nodeId)}/context-detail`,
		);
	}

	async listContextReinjects(
		storyId: string,
	): Promise<ContextReinjectQueueView> {
		return this.http.json<ContextReinjectQueueView>(
			"GET",
			`${storyPath(storyId)}/context/reinject`,
		);
	}

	async reinjectContext(
		storyId: string,
		request: ContextReinjectRequest,
	): Promise<ContextReinjectQueueView> {
		return this.http.json<ContextReinjectQueueView>(
			"POST",
			`${storyPath(storyId)}/context/reinject`,
			request,
		);
	}

	async cancelContextReinject(
		storyId: string,
		id?: string,
	): Promise<ContextReinjectQueueView> {
		const query = new URLSearchParams();
		if (id !== undefined && id.length > 0) query.set("id", id);
		return this.http.json<ContextReinjectQueueView>(
			"DELETE",
			`${storyPath(storyId)}/context/reinject${queryText(query)}`,
		);
	}

	async *streamTurn(
		storyId: string,
		request: TurnRequest,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		yield* this.http.stream(`${storyPath(storyId)}/turns`, request, signal);
	}

	/** 查询故事当前是否存在进行中（或短窗口可回放）的生成流。 */
	async getActiveTurn(storyId: string): Promise<ActiveTurnStatusView> {
		return this.http.json<ActiveTurnStatusView>(
			"GET",
			`${storyPath(storyId)}/turns/active`,
		);
	}

	/** 从指定序号 `fromSeq` 之后续接故事当前生成流的 SSE 事件。 */
	async *streamActiveTurn(
		storyId: string,
		fromSeq = 0,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		const query = new URLSearchParams();
		query.set("from", String(Math.max(0, Math.floor(fromSeq))));
		const response = await this.http.send(
			"GET",
			`${storyPath(storyId)}/turns/active${queryText(query)}`,
			undefined,
			signal,
		);
		if (response.body === null) {
			throw new ApiError(0, {
				code: "internal",
				message: "服务端没有返回事件流",
			});
		}
		for await (const event of parseSseStream(response.body)) {
			if (event.event === SSE_EVENT_NAMES.turnError) {
				throw new ApiError(0, event.data);
			}
			yield event;
		}
	}

	/** 显式中止指定故事正在运行的生成流（点击「停下」或按 Esc 时调用）。 */
	async abortTurn(
		storyId: string,
		runId: string,
	): Promise<TurnAbortResultView> {
		return this.http.json<TurnAbortResultView>(
			"POST",
			`${storyPath(storyId)}/turns/${encodeURIComponent(runId)}/abort`,
		);
	}

	async *streamRegenerate(
		nodeId: string,
		request?: NodeRegenerateRequest,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		const payload: NodeRegenerateRequest | undefined =
			request === undefined ||
			(request.reason === undefined &&
				request.expectedHeadId === undefined &&
				request.expectedRevision === undefined)
				? undefined
				: request;
		yield* this.http.stream(`${nodePath(nodeId)}/regenerate`, payload, signal);
	}

	/** 以已有的用户楼层重试这一轮；不追加新的用户楼层。 */
	async *streamRetry(
		nodeId: string,
		request: NodeRetryRequest,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		yield* this.http.stream(`${nodePath(nodeId)}/retry`, request, signal);
	}

	/** v4 界面用的通用读写；路径以 `/api/` 开头。 */
	async get<T>(path: string): Promise<T> {
		return this.http.json<T>("GET", path);
	}

	async call<T>(method: string, path: string, body?: unknown): Promise<T> {
		return this.http.json<T>(method, path, body);
	}
}
