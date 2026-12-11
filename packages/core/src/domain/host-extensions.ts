import type { JsonObject, JsonValue } from "../json.js";
import type { TimelineNode } from "../timeline.js";
import type {
	BackgroundJobEnqueueCondition,
	BackgroundJobTier,
	DomainBackgroundJobHandler,
} from "./background.js";
import type { CardDependencyReport } from "./card-dependencies.js";
import type { TransportRewriter } from "./compiled-turn.js";
import type { ContextSlotContent } from "./context-trace.js";
import type { ContextSlotName } from "./context.js";
import type { DirectorPush } from "./director-lines.js";
import type {
	RegisteredFloorRenderer,
	SandboxBridgeCapability,
	TurnHookBudget,
	TurnHookOutcome,
} from "./extensions.js";
import type { FeatureSwitchOverrides } from "./features-catalog.js";
import type { LedgerWritePriority } from "./ledger.js";
import type { LlmToolCall } from "./llm.js";
import type { SqliteExtensionPort, UnitOfWorkPorts } from "./ports.js";
import type { SandboxStorageScope } from "./sandbox.js";
import type {
	DeepToolDefinition,
	StoryToolExecutor,
	ToolPermission,
	ToolPhase,
} from "./tools.js";
import type { WritingView } from "./writing.js";

/** 角色卡归档中提取出的内嵌二进制媒体或静态资源（如封面图与资产文件）。 */
export interface ParsedCardMediaAsset {
	readonly path: string;
	readonly type: string;
	readonly name: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
}
/** 解析后的角色卡句柄；原始生态结构由编解码扩展包在内部维护（I15）。 */
export interface ParsedCardHandle {
	readonly name: string;
	readonly raw: JsonObject;
	readonly nativeExtension: unknown;
	readonly greetings: readonly string[];
	readonly hasEmbeddedWorld: boolean;
	readonly coverMedia?: {
		readonly bytes: Uint8Array;
		readonly mediaType: string;
	} | null;
	readonly embeddedAssets?: readonly ParsedCardMediaAsset[];
}
/** 解析后的外部设定集句柄；原始结构由编解码扩展包内部维护（I15）。 */
export interface ParsedWorldHandle {
	readonly name: string | null;
}
export interface CardParseInput {
	readonly format: "json" | "png" | "charx";
	readonly data: string | Uint8Array;
}
export interface CardWorldEntryPreview {
	readonly sourceKey: string;
	readonly name: string;
	readonly content: string;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly disabled: boolean;
}
export interface CardContentImportInput {
	readonly card?: ParsedCardHandle;
	readonly worlds?: readonly ParsedWorldHandle[];
	readonly skipCharacterEntity?: boolean;
}
export interface CardContentImportResult {
	readonly characterPrompt: string;
	readonly cardName: string;
	readonly entities: {
		readonly created: number;
		readonly merged: number;
		readonly aliases: number;
		readonly skipped: number;
	};
	readonly lore: {
		readonly inserted: number;
		readonly existing: number;
		readonly skipped: number;
	};
	readonly events: { readonly inserted: number; readonly updated: number };
	readonly npcAgendas: { readonly inserted: number; readonly updated: number };
	readonly bits: { readonly replaced: number };
	readonly rules: { readonly replaced: number };
	readonly dependencies: CardDependencyReport;
}
export interface CardAfterImportOutcome {
	readonly detectedDomains: readonly string[];
}
export type CardExportFormat = "png" | "charx";
export interface CardExportMediaAsset {
	readonly name: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
}
export interface CardContentExportOptions {
	readonly format: CardExportFormat;
	readonly cover?: {
		readonly mediaType: string;
		readonly bytes: Uint8Array;
	} | null;
	readonly portraits?: readonly CardExportMediaAsset[];
}
export interface CardContentExportResult {
	readonly format: CardExportFormat;
	readonly fileName: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
}

/** `content.codec` 角色卡与世界设定编解码端口（I1/I15）。 */
export interface CardContentCodec<TStore = unknown> {
	parseCard(input: CardParseInput): ParsedCardHandle;
	parseWorld(jsonText: string): ParsedWorldHandle;
	listEmbeddedWorldEntries(
		card: ParsedCardHandle,
	): readonly CardWorldEntryPreview[];
	importEmbeddedWorld(
		store: TStore,
		storyId: string,
		card: ParsedCardHandle,
	): void;
	importContent(
		store: TStore,
		storyId: string,
		input: CardContentImportInput,
	): CardContentImportResult;
	afterImport(
		store: TStore,
		storyId: string,
		card: ParsedCardHandle,
	): CardAfterImportOutcome;
	exportCard?(
		store: TStore,
		storyId: string,
		options: CardContentExportOptions,
	): CardContentExportResult;
}

export interface PresetImportInput {
	readonly preset: string;
	readonly name?: string;
}
export interface PresetImportReport {
	readonly inHistory: number;
	readonly unresolvedMacros: number;
	readonly dropped: number;
}
export interface PresetImportResult {
	readonly view: WritingView;
	readonly report: PresetImportReport;
}
/** `content.codec` 写作预设编解码端口。 */
export interface PresetContentCodec<TStore = unknown> {
	importPreset(
		store: TStore,
		storyId: string,
		input: PresetImportInput,
	): PresetImportResult;
}
/** 解析后的对话记录句柄；原始生态结构由编解码扩展包内部维护（I15）。 */
export interface ParsedChatHandle {
	readonly characterName: string | null;
}
export interface ChatContentImportOptions {
	readonly storyId: string;
	readonly title?: string;
}
export interface ChatContentImportResult {
	readonly mainPathNodeIds: readonly string[];
	readonly nodeCount: number;
	readonly stateDiffCount: number;
	readonly authorNoteImported: boolean;
}
export interface ChatContentExportOptions {
	readonly excludeDirectorCues?: boolean;
}
export interface ChatContentExportResult {
	readonly format: string;
	readonly content: string;
	readonly messageCount: number;
}
/** `content.codec` 对话记录导入与导出编解码端口。 */
export interface ChatContentCodec<TStore = unknown> {
	parseChat(content: string): Promise<ParsedChatHandle>;
	importChat(
		store: TStore,
		chat: ParsedChatHandle,
		options: ChatContentImportOptions,
	): Promise<ChatContentImportResult>;
	exportChat(
		store: TStore,
		storyId: string,
		options?: ChatContentExportOptions,
	): ChatContentExportResult;
}
export interface ImageCharacterLibraryImportOutcome {
	readonly profiles: number;
	readonly outfits: number;
}
export interface ImagePromptPresetImportOutcome {
	readonly tagEntries: number;
	readonly writingEntries: number;
}
/** `content.codec` 画面资料库与生图提示词预设编解码端口。 */
export interface ImageImportContentCodec<TStore = unknown> {
	importCharacters(
		store: TStore,
		storyId: string,
		data: unknown,
	): ImageCharacterLibraryImportOutcome;
	importPreset(
		store: TStore,
		storyId: string,
		data: unknown,
	): ImagePromptPresetImportOutcome;
}
export interface ParsedPersonaBundleEntry {
	readonly name: string;
	readonly description: string;
	readonly isDefault?: boolean;
	readonly defaultRoleSlot?: string | null;
}
export interface ParsedPersonaBundle {
	readonly entries: readonly ParsedPersonaBundleEntry[];
	readonly skipped: number;
}
export interface PersonaExportItem {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly isDefault?: boolean;
	readonly defaultRoleSlot?: string | null;
}
/** `content.codec` 外部人设集编解码端口（I1/I15）。 */
export interface PersonaContentCodec {
	parsePersonaBundle(rawJson: string): ParsedPersonaBundle;
	exportPersonaBundle(entries: readonly PersonaExportItem[]): string;
}

export interface StoryPackSandboxStorageEntry {
	readonly scope: string;
	readonly scopeKind?: SandboxStorageScope;
	readonly nodeId?: string | null;
	readonly scriptId?: string | null;
	readonly key: string;
	readonly value: string;
	readonly updatedAt: string;
}

export interface StoryPackManifest {
	readonly format: "dramaticer-story-pack";
	readonly version: 1;
	readonly exportedAt: string;
	readonly schemaVersion: number;
	readonly story: {
		readonly originalId: string;
		readonly title: string;
		readonly createdAt: string;
		readonly headNodeId: string | null;
		readonly headRevision: number;
		readonly archivedAt: string | null;
		readonly cardId?: string;
	};
	readonly counts: {
		readonly nodes: number;
		readonly entities: number;
		readonly axioms: number;
		readonly relations: number;
		readonly openThreads: number;
		readonly rules: number;
		readonly loreEntries: number;
		readonly playerEdits: number;
		readonly mediaFiles: number;
	};
	readonly sandboxStorage: {
		readonly schemaReserved: true;
		readonly protocolVersion: "m5";
		readonly entries: readonly StoryPackSandboxStorageEntry[];
	};
	readonly media: readonly {
		readonly kind:
			| "story-media"
			| "node-image"
			| "background-asset"
			| "media-blob";
		readonly archivePath: string;
		readonly blobId?: string;
		readonly sha256?: string;
		readonly slot?: string;
		readonly name?: string;
		readonly nodeId?: string;
		readonly ordinal?: number;
		readonly sceneKey?: string;
		readonly location?: string;
		readonly moodTag?: string;
		readonly mediaType: string;
		readonly byteSize?: number;
		readonly width?: number | null;
		readonly height?: number | null;
		readonly prompt?: string;
		readonly status?: string;
		readonly createdAt: string;
	}[];
}

export interface StoryPackExportOutput {
	readonly fileName: string;
	readonly zipBytes: Uint8Array;
	readonly manifest: StoryPackManifest;
}

export interface StoryPackImportOutcome {
	readonly storyId: string;
	readonly title: string;
	readonly createdAt: string;
	readonly headNodeId: string | null;
	readonly headRevision: number;
	readonly counts: {
		readonly nodes: number;
		readonly entities: number;
		readonly axioms: number;
		readonly rules: number;
		readonly playerEdits: number;
		readonly mediaFiles: number;
	};
}

/** `content.codec` 原生无损 `.dramaticer.zip` 故事包编解码端口。 */
export interface StoryPackContentCodec<TStore = unknown> {
	exportPack(
		store: TStore,
		storyId: string,
		options: {
			readonly imagesMediaDir: string;
			readonly sections?: readonly StoryPackSectionCodec[];
		},
	): StoryPackExportOutput;
	importPack(
		store: TStore,
		zipBytes: Uint8Array,
		options: {
			readonly imagesMediaDir: string;
			readonly titleOverride?: string;
			readonly sections?: readonly StoryPackSectionCodec[];
		},
	): StoryPackImportOutcome;
}

/** `content.codec` 统一注册表；未挂载的编解码器为 null/undefined。 */
export interface ContentCodecRegistry<TStore = unknown> {
	readonly card?: CardContentCodec<TStore> | null;
	readonly preset?: PresetContentCodec<TStore> | null;
	readonly chat?: ChatContentCodec<TStore> | null;
	readonly imageImport?: ImageImportContentCodec<TStore> | null;
	readonly persona?: PersonaContentCodec | null;
	readonly storyPack?: StoryPackContentCodec<TStore> | null;
}

export interface FloorRendererSummary {
	readonly id: string;
	readonly plugin: string;
	readonly name: string;
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly enabled: boolean;
}

export interface FloorRendererWritePolicy {
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly allowedStatePrefixes?: readonly string[];
}

export interface StorySandboxHostScriptEntry {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly isModule: boolean;
}

export interface StorySandboxHostPayload {
	readonly renderer: string;
	readonly characterName: string;
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly allowedStatePrefixes?: readonly string[];
	readonly bootstrapScript: string;
	readonly scripts: readonly StorySandboxHostScriptEntry[];
	readonly events: Readonly<Record<string, string>>;
}

export interface StorySandboxHostPayloadInput {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly state: JsonValue;
	readonly nativeProjection: JsonValue;
	readonly floorsWindow: readonly JsonValue[];
	readonly loreEntries: readonly JsonValue[];
}

/** `view.stageAndBlock` 外部楼层渲染提供者端口。 */
export interface FloorRendererProvider<TStore = unknown> {
	readonly id: string;
	listSummaries(
		store: TStore,
		storyId: string,
	): readonly FloorRendererSummary[];
	ownsRendererId(id: string): boolean;
	setEnabled(
		store: TStore,
		storyId: string,
		id: string,
		enabled: boolean,
	): void;
	createFloorRenderer(
		store: TStore,
		storyId: string,
	): RegisteredFloorRenderer | null;
	getWritePolicy(
		store: TStore,
		storyId: string,
		id: string,
	): FloorRendererWritePolicy | null;
	createHostPayload?(
		store: TStore,
		storyId: string,
		input: StorySandboxHostPayloadInput,
	): StorySandboxHostPayload | null;
}

/** `view.stageAndBlock` 外部楼层渲染注册表。 */
export interface FloorRendererProviderRegistry<TStore = unknown> {
	readonly providers: readonly FloorRendererProvider<TStore>[];
	listSummaries(store: TStore, storyId: string): FloorRendererSummary[];
	ownsRendererId(id: string): boolean;
	setEnabled(
		store: TStore,
		storyId: string,
		id: string,
		enabled: boolean,
	): void;
	createFloorRenderers(
		store: TStore,
		storyId: string,
	): RegisteredFloorRenderer[];
	getWritePolicy(
		store: TStore,
		storyId: string,
		id: string,
	): FloorRendererWritePolicy | null;
}

export function createFloorRendererProviderRegistry<TStore = unknown>(
	providers: readonly FloorRendererProvider<TStore>[],
): FloorRendererProviderRegistry<TStore> {
	const list = [...providers];
	return {
		providers: list,
		listSummaries(store, storyId) {
			return list.flatMap((provider) => provider.listSummaries(store, storyId));
		},
		ownsRendererId(id) {
			return list.some((provider) => provider.ownsRendererId(id));
		},
		setEnabled(store, storyId, id, enabled) {
			const owner = list.find((provider) => provider.ownsRendererId(id));
			if (owner === undefined) {
				throw new Error(`未知的楼层渲染器：${id}`);
			}
			owner.setEnabled(store, storyId, id, enabled);
		},
		createFloorRenderers(store, storyId) {
			const result: RegisteredFloorRenderer[] = [];
			for (const provider of list) {
				const renderer = provider.createFloorRenderer(store, storyId);
				if (renderer !== null) result.push(renderer);
			}
			return result;
		},
		getWritePolicy(store, storyId, id) {
			for (const provider of list) {
				const policy = provider.getWritePolicy(store, storyId, id);
				if (policy !== null) return policy;
			}
			return null;
		},
	};
}

/** 故事扩展工厂提供的槽位请求（L0 领域边界，结构化兼容 `ContextSlotRequest`）。 */
export interface StorySlotRequest {
	readonly slot: ContextSlotName;
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly switches: Readonly<Record<string, boolean>>;
	readonly state: unknown;
	readonly budgetTokens?: number;
	readonly budget?: TurnHookBudget;
	readonly featureOverrides?: FeatureSwitchOverrides;
	readonly directorPush?: DirectorPush | null;
}

export interface StorySlotRegistrationOptions {
	/** 优先级越高越先执行；核心内置槽位默认为 0，扩展插件建议 >= 10。 */
	readonly priority?: number;
}

export interface StoryBackgroundJobRegistration<TStore = unknown> {
	readonly handler: DomainBackgroundJobHandler<TStore>;
	readonly enqueue?: BackgroundJobEnqueueCondition;
	readonly tier?: BackgroundJobTier;
	readonly budgetCategory?:
		| "regular"
		| "exempt_import"
		| "exempt_illustration"
		| "exempt_replay";
	readonly priority?: number;
	readonly needsRun?: (store: TStore, storyId: string) => boolean;
}

export interface DirectionPickContribution {
	readonly id: string;
	readonly text: string;
	readonly detail: string | null;
	readonly from: string;
	readonly priority?: number;
}

export interface StoryDirectionContribution {
	readonly picks?: readonly DirectionPickContribution[];
	readonly extensions?: Readonly<Record<string, unknown>>;
}

export interface StoryDirectionContributor<TStore = unknown> {
	readonly id: string;
	contribute(input: {
		readonly store: TStore;
		readonly storyId: string;
		readonly headNodeId: string | null;
	}): StoryDirectionContribution | null;
}

export interface FloorCommitHookInput<TPorts = UnitOfWorkPorts> {
	readonly storyId: string;
	readonly userNodeId: string;
	readonly assistantNodeId: string;
	readonly raw: string;
	readonly ports: TPorts;
	readonly toolCalls?: readonly LlmToolCall[];
	readonly writesLedger?: boolean;
}

export interface FloorCommitHookToolTrace {
	readonly name: string;
	readonly ok: boolean;
	readonly error: string | null;
	readonly permission: ToolPermission;
}

export interface FloorCommitHookResult {
	readonly handledToolNames?: readonly string[];
	readonly toolTraces?: readonly FloorCommitHookToolTrace[];
	readonly images?: {
		readonly accepted: number;
		readonly rejected: readonly string[];
	};
}

export interface SceneObservationSchemaField {
	readonly key: string;
	readonly exampleJson: string;
	readonly promptRule: string;
	readonly validate?: (value: unknown) => void;
}

export interface StoryReplayStagingBuffer {
	get<T>(namespace: string, key: string): T | undefined;
	set(namespace: string, key: string, value: unknown): void;
	entries<T>(namespace: string): readonly (readonly [string, T])[];
}

export interface SceneObservationStore {
	readonly extensionDb: SqliteExtensionPort;
	getHead(storyId: string): TimelineNode | null;
	getPathToNode(nodeId: string): readonly TimelineNode[];
	getPathToHead(storyId: string): readonly TimelineNode[];
	getStoryValue(storyId: string, key: string): JsonValue | null;
}

export interface SceneObservationContribution {
	readonly suppressZeroLlmSkip?: boolean;
	readonly fields?: readonly SceneObservationSchemaField[];
	readonly promptSections?: readonly string[];
	onCommit(input: {
		readonly store: SceneObservationStore;
		readonly storyId: string;
		readonly nodeId: string;
		readonly parsedExtra: Readonly<Record<string, unknown>>;
		readonly staging?: StoryReplayStagingBuffer;
	}): void;
}

export interface StoryTurnCommitHook<
	_TStore = unknown,
	TPorts = UnitOfWorkPorts,
> {
	readonly pluginId: string;
	/** 在回合提交的同步 `store.uow.run(ports => ...)` 内执行（G5 ACID）。 */
	onFloorCommit?(
		input: FloorCommitHookInput<TPorts>,
		// biome-ignore lint/suspicious/noConfusingVoidType: TypeScript 回调无返回值推断为 void，须保留与可选结果联合
	): FloorCommitHookResult | void;
	/** 准备每楼场景观察的额外 schema/提示词与落盘回调（兼顾实时与重放）。 */
	prepareSceneObservation?(input: {
		readonly store: SceneObservationStore;
		readonly storyId: string;
		readonly nodeId: string;
		readonly staging?: StoryReplayStagingBuffer;
	}): SceneObservationContribution | null;
	/** 在重放最终 `store.uow.run(ports => ...)` 内原子刷入暂存的扩展状态。 */
	flushReplayStage?(input: {
		readonly ports: TPorts;
		readonly storyId: string;
		readonly staging: StoryReplayStagingBuffer;
	}): void;
}

export interface StoryPackSectionExport {
	readonly worldEntries?: Readonly<Record<string, unknown>>;
	readonly files?: Readonly<Record<string, Uint8Array>>;
	readonly mediaEntries?: readonly StoryPackManifest["media"][number][];
	readonly entityFrontmatterByCharacter?: Readonly<
		Record<string, Readonly<Record<string, unknown>>>
	>;
	readonly timelineEntriesByNodeId?: Readonly<
		Record<string, Readonly<Record<string, unknown>>>
	>;
}

export interface StoryPackSectionImportOutcome {
	readonly importedMediaFiles?: number;
}

export interface StoryPackSectionCodec {
	readonly sectionId: string;
	exportSection(input: {
		readonly db: SqliteExtensionPort;
		readonly storyId: string;
		readonly imagesMediaDir?: string;
	}): StoryPackSectionExport | null;
	importSection(input: {
		readonly db: SqliteExtensionPort;
		readonly storyId: string;
		readonly worldData: Readonly<Record<string, unknown>>;
		readonly files: Readonly<Record<string, Uint8Array>>;
		readonly nodeIdMap: ReadonlyMap<string, string>;
		readonly entityIdMap: ReadonlyMap<string, string>;
		readonly imagesMediaDir?: string;
		readonly packMediaTag?: string;
		readonly trackCreatedFile?: (diskPath: string) => void;
		readonly entityVisualProfiles?: readonly Readonly<
			Record<string, unknown>
		>[];
		readonly timelineRecords?: readonly Readonly<Record<string, unknown>>[];
		readonly manifestMedia?: readonly StoryPackManifest["media"][number][];
		// biome-ignore lint/suspicious/noConfusingVoidType: TypeScript 回调无返回值推断为 void，须保留与可选结果联合
	}): StoryPackSectionImportOutcome | void;
}

/** 故事扩展工厂注册的槽位提供者。 */
export interface StorySlotProvider {
	readonly packKey?: string;
	readonly plugin?: string;
	provide(
		request: StorySlotRequest,
	): ContextSlotContent | null | PromiseLike<ContextSlotContent | null>;
}

/** 显式传输改写器贡献项：按 `order` 从小到大依次合成单一 `TRANSPORT_REWRITER`。 */
export interface StoryTransportRewriterContribution {
	readonly pluginId: string;
	readonly order: number;
	readonly rewriter: TransportRewriter;
}

export interface StoryAfterTurnInput {
	readonly storyId: string;
	readonly userNodeId: string;
	readonly assistantNodeId: string;
	readonly raw: string;
}

export interface StoryAfterTurnHook {
	readonly pluginId: string;
	onAfterTurn(input: StoryAfterTurnInput): void | PromiseLike<void>;
}

export interface WorldGuardTurnInput<TPorts = UnitOfWorkPorts> {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly raw: string;
	readonly ports: TPorts;
}

export interface WorldGuardTurnRejection {
	readonly path: string;
	readonly reason: string;
}

export interface WorldGuardTurnOutcome {
	readonly plugin: string;
	readonly durationMs: number;
	readonly outcome: TurnHookOutcome;
	readonly reason: string | null;
	readonly appliedCount?: number;
	readonly rejections?: readonly WorldGuardTurnRejection[];
}

/** 故事域结构化台账规则与写域守卫（在回合提交同一事务内运行）。 */
export interface WorldSchemaAndGuard<TPorts = UnitOfWorkPorts> {
	readonly pluginId: string;
	readonly allowedPrefixes: readonly string[];
	readonly priority: LedgerWritePriority;
	onAfterAssistantTurn(
		input: WorldGuardTurnInput<TPorts>,
	): WorldGuardTurnOutcome;
}

/** `StoryPluginAssembler` 向每个激活的故事子插件暴露的故事作用域装配上下文。 */
export interface StoryExtensionPluginContext<TStore = unknown> {
	readonly storyId: string;
	readonly store: TStore;
	readonly activePluginIds: ReadonlySet<string>;
	readonly characterPrompt: string | null;
	readonly persona: string | null;
	readonly pluginOptions: Readonly<
		Record<string, boolean | number | string | null>
	>;
	registerSlot(
		slot: ContextSlotName,
		provider: StorySlotProvider,
		options?: StorySlotRegistrationOptions,
	): void;
	registerTool(
		spec: DeepToolDefinition,
		executor: StoryToolExecutor,
		phases?: readonly ToolPhase[],
	): void;
	registerDisabledTool?(
		spec: DeepToolDefinition,
		phases?: readonly ToolPhase[],
	): void;
	registerBackgroundJob(
		kind: string,
		entry: StoryBackgroundJobRegistration<TStore>,
	): void;
	registerDirectionContributor(
		contributor: StoryDirectionContributor<TStore>,
	): void;
	registerTurnCommitHook(hook: StoryTurnCommitHook<TStore>): void;
	registerTransportRewriter(
		contribution: StoryTransportRewriterContribution,
	): void;
	registerAfterTurnHook(hook: StoryAfterTurnHook): void;
	registerWorldGuard(guard: WorldSchemaAndGuard): void;
	onDispose(cleanup: () => void | Promise<void>): void;
}

/** 由宿主注入的故事级子插件工厂（I1/I15：按 `pluginId` 与故事插件解析结果按需装配）。 */
export interface StoryExtensionPluginFactory<TStore = unknown> {
	readonly pluginId: string;
	apply(context: StoryExtensionPluginContext<TStore>): void | PromiseLike<void>;
}

/** 故事级文本替换规则只读测试作用范围（领域中性，I1/I15）。 */
export type TextTransformTestScope = "display" | "prompt" | "thinking";
export interface TextTransformTestInput {
	readonly scope: TextTransformTestScope;
	readonly text: string;
}

export interface TextTransformTestStep {
	readonly id: string;
	readonly name: string;
	readonly pattern: string;
	readonly source: "card" | "preset" | "global";
	readonly applicable: boolean;
	readonly skipReason: string | null;
	readonly matched: boolean;
	readonly changed: boolean;
	readonly durationMs: number;
	readonly error: string | null;
	readonly outputPreview: string;
}

export interface TextTransformTestResult {
	readonly storyId: string;
	readonly scope: TextTransformTestScope;
	readonly regexEnabled: boolean;
	readonly inputText: string;
	readonly finalText: string;
	readonly totalRules: number;
	readonly executedRules: number;
	readonly matchedRules: number;
	readonly errorRules: number;
	readonly totalDurationMs: number;
	readonly steps: readonly TextTransformTestStep[];
}

/** 只读文本替换规则诊断端口（0-LLM，绝不修改楼层原文，守 I1/I4/I8/I15）。 */
export interface TextTransformTester<TStore = unknown> {
	countStoryRules?(store: TStore, storyId: string): number;
	testStoryRules(
		store: TStore,
		storyId: string,
		input: TextTransformTestInput,
	): TextTransformTestResult;
}

/** 宿主运行期注入的领域扩展组合；默认空扩展不依赖任何外部生态包。 */
export interface HostExtensions<TStore = unknown> {
	readonly content: ContentCodecRegistry<TStore>;
	readonly floorRenderers: FloorRendererProviderRegistry<TStore>;
	readonly storyPlugins?: readonly StoryExtensionPluginFactory<TStore>[];
	readonly storyPackSections?: readonly StoryPackSectionCodec[];
	readonly validateImageConfig?: (value: unknown, label?: string) => JsonObject;
	readonly textTransformTester?: TextTransformTester<TStore> | null;
}

export function emptyHostExtensions<
	TStore = unknown,
>(): HostExtensions<TStore> {
	return {
		content: {},
		floorRenderers: createFloorRendererProviderRegistry<TStore>([]),
		storyPlugins: [],
		storyPackSections: [],
	};
}
