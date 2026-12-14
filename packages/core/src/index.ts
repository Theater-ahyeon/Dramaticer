export * from "./assistant/index.js";
export * from "./background/index.js";
export * from "./blocks/index.js";
export * from "./chat/index.js";
export * from "./chat/clone-world.js";
export * from "./cli/index.js";
export * from "./context/index.js";
export * from "./direction/index.js";
export * from "./domain/index.js";
export * from "./edits/index.js";
export * from "./entity.js";
export * from "./env.js";
export * from "./env-ref.js";
export * from "./explain/index.js";
export * from "./export/index.js";
export * from "./json.js";
export * from "./ledger/index.js";
export {
	type ExternalLedgerPathGuideSnippet,
	FLOOR_FACTS_LEDGER_PATH_GUIDE,
	listLedgerPathGuideSnippets,
	readSettlementFloorProse,
	registerLedgerPathGuideSnippet,
	resetLedgerPathGuideSnippets,
	resolveFloorFactsLedgerPathGuide,
	unregisterLedgerPathGuideSnippet,
} from "./ledger/settle-prompt.js";
export * from "./llm/breakpoints.js";
export * from "./llm/channels.js";
export * from "./llm/configure.js";
export * from "./llm/embeddings.js";
export {
	type EndpointCapsEntry,
	type EndpointCapsPersistence,
	clearEndpointParamCaps,
	configureEndpointCapsPersistence,
	getEndpointParamCaps,
	isOpenRouterBaseUrl,
	updateEndpointParamCaps,
} from "./llm/endpoint-caps.js";
export * from "./llm/event-stream.js";
export * from "./llm/fallback.js";
export * from "./llm/pi-channel.js";
export * from "./llm/probe.js";
export * from "./llm/rerank.js";
export * from "./llm/router.js";
export * from "./llm/truncation.js";
export * from "./llm/types.js";
export * from "./llm/usage-client.js";
export * from "./memory/index.js";
export * from "./plugins/index.js";
export * from "./preferences/events.js";
export * from "./preferences/reroll.js";
export * from "./preferences/reroll-stats.js";
export * from "./preferences/stats-cli.js";
export * from "./retrieval/chunk-index.js";
export * from "./retrieval/chunk-text.js";
export * from "./retrieval/global-search.js";
export * from "./retrieval/hybrid.js";
export * from "./run-log.js";
export * from "./sandbox/index.js";
export * from "./serial/index.js";
export * from "./settings/index.js";
export * from "./state.js";
export { LATEST_SCHEMA_VERSION } from "./store/migrations.js";
export * from "./store/tenant-data.js";
export * from "./store/revisions.js";
export * from "./store/settings.js";
export * from "./store/story-media.js";
export {
	type ListStoriesOptions,
	type StoryArchiveFilter,
	StoryNotArchivedError,
	StoryNotFoundError,
} from "./store/repos/story-archive.js";
export type {
	AppendNodeInput,
	ChunkSearchMatch,
	ChunkVectorForNode,
	CreateNodeAttachmentInput,
	CreateStoryInput,
	ListEntitiesOptions,
	NodeAttachmentRecord,
	NodeFlagsRecord,
	RecordEventExtractionsInput,
	ResolveEntitiesOptions,
	SearchChunksOptions,
	SetNodeFlagsResult,
	UpdateNodeFlagsInput,
} from "./store/story-store.js";
export { SqliteLedgerDiffsPort } from "./store/ports/ledger-diffs-port.js";
export { SqliteNodesPort } from "./store/ports/nodes-port.js";
export { SqlitePlayerEditsPort } from "./store/ports/player-edits-port.js";
export {
	MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES,
	type ValidateSqliteBackupOptions,
	assertSafeArchiveEntryPath,
	createBackupArchive,
	prepareMigratedRestoreFile,
	readBackupArchive,
	unzipEntriesSync,
	validateSqliteBackupFile,
	zipEntriesSync,
} from "./store/backup.js";
export {
	type LightFactBackupManifest,
	type LightFactBackupOutput,
	type SqliteTableClass,
	exportLightFactBackup,
	loadSqliteTableClassification,
} from "./store/fact-snapshot-export.js";
export {
	STORY_TEMPLATE_FORMAT,
	STORY_TEMPLATE_VERSION,
	type ExportStoryTemplateOptions,
	type ExportStoryTemplateOutput,
	type StoryTemplatePayload,
	exportStoryTemplate,
	redactTemplateSecrets,
	scanTemplateForI2Poison,
} from "./store/story-template-export.js";
export { serializeJsonValue } from "./store/json-value.js";
export { readStoryCacheHistory } from "./store/repos/usage.js";
export * from "./store/encrypted-sync.js";
export { StoryStore } from "./store/story-store.js";
export { SqliteUnitOfWork } from "./store/uow.js";
export * from "./structured/index.js";
export * from "./timeline.js";
export * from "./tokens.js";
export * from "./tools/index.js";
export * from "./trace.js";

export interface EngineVersion {
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
}

export function getCoreVersion(): EngineVersion {
	return { major: 0, minor: 1, patch: 0 };
}
