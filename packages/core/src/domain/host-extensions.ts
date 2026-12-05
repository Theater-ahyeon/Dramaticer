import type { JsonObject } from "../json.js";
import type { CardDependencyReport } from "./card-dependencies.js";
import type { RegisteredFloorRenderer } from "./extensions.js";
import type { FloorBridgeCapability } from "./sandbox.js";
import type { WritingView } from "./writing.js";

/** 解析后的角色卡句柄；原始生态结构由编解码扩展包在内部维护（I15）。 */
export interface ParsedCardHandle {
	readonly name: string;
	readonly raw: JsonObject;
	readonly nativeExtension: unknown;
	readonly greetings: readonly string[];
	readonly hasEmbeddedWorld: boolean;
}

/** 解析后的外部设定集句柄；原始结构由编解码扩展包内部维护（I15）。 */
export interface ParsedWorldHandle {
	readonly name: string | null;
}

export interface CardParseInput {
	readonly format: "json" | "png";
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
	readonly card: ParsedCardHandle;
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
	exportChat(store: TStore, storyId: string): ChatContentExportResult;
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

export interface StoryPackSandboxStorageEntry {
	readonly scope: string;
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
		readonly kind: "story-media" | "node-image";
		readonly archivePath: string;
		readonly slot?: string;
		readonly name?: string;
		readonly nodeId?: string;
		readonly ordinal?: number;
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
		options: { readonly imagesMediaDir: string },
	): StoryPackExportOutput;
	importPack(
		store: TStore,
		zipBytes: Uint8Array,
		options: {
			readonly imagesMediaDir: string;
			readonly titleOverride?: string;
		},
	): StoryPackImportOutcome;
}

/** `content.codec` 统一注册表；未挂载的编解码器为 null/undefined。 */
export interface ContentCodecRegistry<TStore = unknown> {
	readonly card?: CardContentCodec<TStore> | null;
	readonly preset?: PresetContentCodec<TStore> | null;
	readonly chat?: ChatContentCodec<TStore> | null;
	readonly imageImport?: ImageImportContentCodec<TStore> | null;
	readonly storyPack?: StoryPackContentCodec<TStore> | null;
}

export interface FloorRendererSummary {
	readonly id: string;
	readonly plugin: string;
	readonly name: string;
	readonly permissions: readonly FloorBridgeCapability[];
	readonly enabled: boolean;
}

export interface FloorRendererWritePolicy {
	readonly permissions: readonly FloorBridgeCapability[];
	readonly allowedStatePrefixes?: readonly string[];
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

/** 宿主运行期注入的领域扩展组合；默认空扩展不依赖任何外部生态包。 */
export interface HostExtensions<TStore = unknown> {
	readonly content: ContentCodecRegistry<TStore>;
	readonly floorRenderers: FloorRendererProviderRegistry<TStore>;
}

export function emptyHostExtensions<
	TStore = unknown,
>(): HostExtensions<TStore> {
	return {
		content: {},
		floorRenderers: createFloorRendererProviderRegistry<TStore>([]),
	};
}
