import {
	type CardAfterImportOutcome,
	type CardContentCodec,
	type CardContentImportInput,
	type CardContentImportResult,
	type CardParseInput,
	type CardWorldEntryPreview,
	type ChatContentCodec,
	type ChatContentExportResult,
	type ChatContentImportOptions,
	type ChatContentImportResult,
	type FloorRendererProvider,
	type FloorRendererSummary,
	type FloorRendererWritePolicy,
	type HostExtensions,
	type ImageCharacterLibraryImportOutcome,
	type ImageImportContentCodec,
	type ImagePromptPresetImportOutcome,
	type ParsedCardHandle,
	type ParsedChatHandle,
	type ParsedWorldHandle,
	type PresetContentCodec,
	type PresetImportInput,
	type PresetImportResult,
	type RegisteredFloorRenderer,
	type StoryStore,
	createFloorRendererProviderRegistry,
	recordStorySandboxDetectedDomains,
	saveWritingPreset,
	writeWritingEntries,
} from "@dramaticer/core";
import {
	type StCharacterCard,
	parseCharacterCardJson,
	parseCharacterCardPng,
} from "./character-card.js";
import { exportChatDocument } from "./chat-export.js";
import { importChatToStore } from "./chat-import.js";
import {
	type StChatDocument,
	type StChatEntry,
	parseChatDocument,
	serializeChatJsonl,
} from "./chat-jsonl.js";
import { importCardContent } from "./chat/session.js";
import {
	importImageCharacterLibrary,
	importImagePromptPreset,
} from "./image-import/index.js";
import { importCharacterBookLore } from "./lore-import.js";
import { mapPresetToWritingDials } from "./preset-dials.js";
import { parsePresetJson } from "./preset.js";
import { listCharacterGreetings } from "./st-content/card.js";
import {
	importStCardUi,
	importStPresetRegexes,
	isStRendererId,
	readStCardUiConfig,
	setStRendererEnabled,
	stRendererAllowedStatePrefixes,
	stRendererPermissions,
	stRendererSummaries,
} from "./st-renderer/config.js";
import { createStCardFloorRenderer } from "./st-renderer/renderer.js";
import {
	type StWorldInfo,
	parseWorldInfoJson,
	worldInfoFromCharacterBook,
} from "./world-info.js";

const cardHandles = new WeakMap<ParsedCardHandle, StCharacterCard>();
const worldHandles = new WeakMap<ParsedWorldHandle, StWorldInfo>();
const chatHandles = new WeakMap<ParsedChatHandle, StChatDocument>();

function requireCard(handle: ParsedCardHandle): StCharacterCard {
	const card = cardHandles.get(handle);
	if (card === undefined) {
		throw new Error("无效的角色卡解析句柄");
	}
	return card;
}

function requireWorld(handle: ParsedWorldHandle): StWorldInfo {
	const world = worldHandles.get(handle);
	if (world === undefined) {
		throw new Error("无效的世界书解析句柄");
	}
	return world;
}

function requireChat(handle: ParsedChatHandle): StChatDocument {
	const chat = chatHandles.get(handle);
	if (chat === undefined) {
		throw new Error("无效的聊天记录解析句柄");
	}
	return chat;
}

const stCardContentCodec: CardContentCodec<StoryStore> = {
	parseCard(input: CardParseInput): ParsedCardHandle {
		let card: StCharacterCard;
		if (input.format === "png") {
			const bytes =
				typeof input.data === "string"
					? Buffer.from(input.data, "base64")
					: input.data;
			card = parseCharacterCardPng(bytes);
		} else {
			if (typeof input.data !== "string") {
				throw new Error("JSON 角色卡内容必须是字符串");
			}
			card = parseCharacterCardJson(input.data);
		}
		const handle: ParsedCardHandle = {
			name: card.name,
			raw: card.raw,
			nativeExtension: card.extensions.dramaticer,
			greetings: listCharacterGreetings(card).map((greeting) => greeting.text),
			hasEmbeddedWorld: card.characterBook !== null,
		};
		cardHandles.set(handle, card);
		return handle;
	},

	parseWorld(jsonText: string): ParsedWorldHandle {
		const world = parseWorldInfoJson(jsonText);
		const handle: ParsedWorldHandle = { name: world.name };
		worldHandles.set(handle, world);
		return handle;
	},

	listEmbeddedWorldEntries(
		cardHandle: ParsedCardHandle,
	): readonly CardWorldEntryPreview[] {
		const card = requireCard(cardHandle);
		if (card.characterBook === null) return [];
		return worldInfoFromCharacterBook(
			card.characterBook,
			card.name,
		).entries.map((entry) => ({
			sourceKey: entry.sourceKey,
			name: entry.comment || entry.keys[0] || entry.sourceKey,
			content: entry.content,
			constant: entry.constant,
			keywords: [...entry.keys],
			disabled: entry.disabled,
		}));
	},

	importEmbeddedWorld(
		store: StoryStore,
		storyId: string,
		cardHandle: ParsedCardHandle,
	): void {
		const card = requireCard(cardHandle);
		if (card.characterBook !== null) {
			importCharacterBookLore(store, storyId, card.characterBook, card.name);
		}
	},

	importContent(
		store: StoryStore,
		storyId: string,
		input: CardContentImportInput,
	): CardContentImportResult {
		const card = requireCard(input.card);
		const worlds = (input.worlds ?? []).map(requireWorld);
		const result = importCardContent(store, storyId, {
			card,
			worlds,
			...(input.skipCharacterEntity === undefined
				? {}
				: { skipCharacterEntity: input.skipCharacterEntity }),
		});
		return {
			characterPrompt: result.characterPrompt,
			cardName: result.cardName,
			entities: result.entities,
			lore: result.lore,
			events: result.events,
			npcAgendas: result.npcAgendas,
			bits: result.bits,
			rules: result.rules,
			dependencies: result.dependencies,
		};
	},

	afterImport(
		store: StoryStore,
		storyId: string,
		cardHandle: ParsedCardHandle,
	): CardAfterImportOutcome {
		const card = requireCard(cardHandle);
		const outcome = importStCardUi(store, storyId, card);
		return { detectedDomains: outcome.domains };
	},
};

const stPresetContentCodec: PresetContentCodec<StoryStore> = {
	importPreset(
		store: StoryStore,
		storyId: string,
		input: PresetImportInput,
	): PresetImportResult {
		const cardName = store.getStorySettings(storyId)?.cardName ?? null;
		const preset = parsePresetJson(input.preset);
		const result = mapPresetToWritingDials(
			preset,
			input.name ?? "预设",
			cardName === null ? {} : { char: cardName },
		);
		const stPreset = importStPresetRegexes(
			store,
			storyId,
			preset.regexScripts,
			cardName ?? "预设",
		);
		recordStorySandboxDetectedDomains(store, storyId, stPreset.domains);
		writeWritingEntries(store, storyId, result.entries);
		const view = saveWritingPreset(
			store,
			storyId,
			result.mapping,
			result.dials,
		);
		return { view, report: result.report };
	},
};

const stChatContentCodec: ChatContentCodec<StoryStore> = {
	async parseChat(content: string): Promise<ParsedChatHandle> {
		const doc = await parseChatDocument([content]);
		const handle: ParsedChatHandle = {
			characterName: doc.header.characterName,
		};
		chatHandles.set(handle, doc);
		return handle;
	},

	async importChat(
		store: StoryStore,
		chatHandle: ParsedChatHandle,
		options: ChatContentImportOptions,
	): Promise<ChatContentImportResult> {
		const doc = requireChat(chatHandle);
		const entries: StChatEntry[] = [
			{ kind: "header", header: doc.header },
			...doc.messages.map(
				(message): StChatEntry => ({ kind: "message", message }),
			),
		];
		const imported = await importChatToStore(store, entries, options);
		return {
			mainPathNodeIds: imported.mainPathNodeIds,
			nodeCount: imported.nodeCount,
			stateDiffCount: imported.stateDiffCount,
			authorNoteImported: imported.authorNoteImported,
		};
	},

	exportChat(store: StoryStore, storyId: string): ChatContentExportResult {
		const doc = exportChatDocument(store, { storyId });
		return {
			format: "jsonl",
			content: serializeChatJsonl(doc),
			messageCount: doc.messages.length,
		};
	},
};

const stImageImportCodec: ImageImportContentCodec<StoryStore> = {
	importCharacters(
		store: StoryStore,
		storyId: string,
		data: unknown,
	): ImageCharacterLibraryImportOutcome {
		return importImageCharacterLibrary(store, storyId, data);
	},
	importPreset(
		store: StoryStore,
		storyId: string,
		data: unknown,
	): ImagePromptPresetImportOutcome {
		return importImagePromptPreset(store, storyId, data);
	},
};

const stFloorRendererProvider: FloorRendererProvider<StoryStore> = {
	id: "st-card-ui",
	listSummaries(store: StoryStore, storyId: string): FloorRendererSummary[] {
		return stRendererSummaries(readStCardUiConfig(store, storyId));
	},
	ownsRendererId(id: string): boolean {
		return isStRendererId(id);
	},
	setEnabled(
		store: StoryStore,
		storyId: string,
		id: string,
		enabled: boolean,
	): void {
		if (!isStRendererId(id)) {
			throw new Error(`未知的楼层渲染器：${id}`);
		}
		setStRendererEnabled(store, storyId, id, enabled);
	},
	createFloorRenderer(
		store: StoryStore,
		storyId: string,
	): RegisteredFloorRenderer | null {
		const definition = createStCardFloorRenderer(
			readStCardUiConfig(store, storyId),
		);
		return definition === null ? null : { plugin: "st-card-ui", definition };
	},
	getWritePolicy(
		store: StoryStore,
		storyId: string,
		id: string,
	): FloorRendererWritePolicy | null {
		if (!isStRendererId(id)) return null;
		const permissions = stRendererPermissions(store, storyId, id);
		if (permissions === null) return null;
		const allowedStatePrefixes = stRendererAllowedStatePrefixes(
			store,
			storyId,
			id,
		);
		return {
			permissions,
			...(allowedStatePrefixes === null ? {} : { allowedStatePrefixes }),
		};
	},
};

/** 装配 SillyTavern 生态的编解码与楼层渲染适配扩展，仅由服务端组合根挂载（I15）。 */
export function createStCompatHostExtensions(): HostExtensions<StoryStore> {
	return {
		content: {
			card: stCardContentCodec,
			preset: stPresetContentCodec,
			chat: stChatContentCodec,
			imageImport: stImageImportCodec,
		},
		floorRenderers: createFloorRendererProviderRegistry([
			stFloorRendererProvider,
		]),
	};
}
