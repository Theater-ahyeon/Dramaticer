import { createHash } from "node:crypto";
import {
	type CardAfterImportOutcome,
	type CardContentCodec,
	type CardContentExportOptions,
	type CardContentExportResult,
	type CardContentImportInput,
	type CardContentImportResult,
	type CardParseInput,
	type CardWorldEntryPreview,
	type ChatContentCodec,
	type ChatContentExportResult,
	type ChatContentImportOptions,
	type ChatContentImportResult,
	type ImageCharacterLibraryImportOutcome,
	type ImageImportContentCodec,
	type ImagePromptPresetImportOutcome,
	type JsonObject,
	type JsonValue,
	type LlmReasoningLevel,
	MAX_STYLE_EXEMPLARS,
	MAX_STYLE_EXEMPLAR_CHARS,
	type ParsedCardHandle,
	type ParsedChatHandle,
	type ParsedWorldHandle,
	type PresetContentCodec,
	type PresetImportInput,
	type PresetImportResult,
	type SandboxDomainGroup,
	type StoryExtensionPluginFactory,
	type StoryStore,
	type TextTransformTestInput,
	type TextTransformTestResult,
	type TextTransformTester,
	WRITING_PRESET_SOURCE_DIGEST_KV_KEY,
	classifySandboxDomainHint,
	isGlobalPluginEnabled,
	isJsonObject,
	mergeImportAuditWarnings,
	mergeSandboxDomainHint,
	migrateLoreEntriesToNative,
	recordStorySandboxDetectedDomainHints,
	recordStorySandboxDetectedDomains,
	saveWritingPreset,
	scanSandboxDomains,
	writeAssistantPrefill,
	writeStyleExemplars,
	writeWritingEntries,
	writingPresetSourceDigest,
} from "@dramaticer/core";
import { archiveEmbeddedBook } from "../card-book.js";
import { exportStoryCharacterCard } from "../card-export.js";
import {
	type StCharacterCard,
	parseCharacterCardCharx,
	parseCharacterCardJson,
	parseCharacterCardPng,
} from "../character-card.js";
import { exportChatDocument } from "../chat-export.js";
import { importChatToStore } from "../chat-import.js";
import {
	type StChatDocument,
	type StChatEntry,
	parseChatForImport,
	serializeChatJsonl,
} from "../chat-jsonl.js";
import { applyCardRegexesToCharacterPrompt } from "../chat/card-prompt.js";
import { importCardContent } from "../chat/session.js";
import {
	importImageCharacterLibrary,
	importImagePromptPreset,
} from "../image-import/index.js";
import {
	importCharacterBookLore,
	importWorldInfoLore,
} from "../lore-import.js";
import { mapPresetToWritingDials, matchDial } from "../preset-dials.js";
import {
	type StPreset,
	type StRegexScript,
	parsePresetJson,
	selectStPromptOrderGroup,
} from "../preset.js";
import { listCharacterGreetings } from "../st-content/card.js";
import { createStMacroEngine } from "../st-content/macros.js";
import {
	type StPresetMappingIssue,
	mapSampling,
} from "../st-content/preset-mapping.js";
import {
	type StRegexTestRuleInput,
	parseStRegexScript,
	testStRegexScripts,
} from "../st-content/regex.js";
import {
	type StPresetCompatReport,
	buildPresetCompatReport,
	parseSPresetConfig,
} from "../st-content/spreset.js";
import { detectXiaobaixTasks } from "../st-content/xiaobaix.js";
import {
	importStCardUi,
	importStPresetRegexes,
	readStCardUiConfig,
} from "../st-renderer/config.js";
import { toDisplayRegexScript } from "../st-renderer/display.js";
import { extractGzipDecodedTexts } from "../st-renderer/gzip-scan.js";
import {
	type StHelperScript,
	discoverStHelperScripts,
} from "../st-renderer/helper-scripts.js";
import {
	type StWorldInfo,
	parseWorldInfoJson,
	worldInfoFromCharacterBook,
} from "../world-info.js";
import { seedMvuInitVarsForStory } from "./mvu.js";
import { resolveStoryUserName } from "./persona-name.js";

export const ST_IMPORTER_PLUGIN_ID = "compat.st-importer";
export const ST_WORLDBOOKS_ARCHIVE_KV_KEY = "compat.st.worldbooks";
export const ST_CARD_ASSETS_KV_KEY = "compat.st.cardAssets";
export const ST_PRESET_RAW_KV_KEY = "st.preset.raw.v1";
export const ST_PRESET_COMPAT_REPORT_KV_KEY = "st.preset.compatReport.v1";

const cardHandles = new WeakMap<ParsedCardHandle, StCharacterCard>();
const worldHandles = new WeakMap<ParsedWorldHandle, StWorldInfo>();
const chatHandles = new WeakMap<ParsedChatHandle, StChatDocument>();
const archivedWorldBooksCache = new WeakMap<
	object,
	Map<string, { readonly rawJson: string; readonly worlds: StWorldInfo[] }>
>();

function assertGlobalImporterEnabled(store: StoryStore): void {
	if (!isGlobalPluginEnabled(store, ST_IMPORTER_PLUGIN_ID)) {
		throw new Error(
			"全局插件「经典卡与预设导入」（compat.st-importer）已停用，无法执行经典导入",
		);
	}
}

export function requireParsedCard(handle: ParsedCardHandle): StCharacterCard {
	const card = cardHandles.get(handle);
	if (card === undefined) {
		throw new Error("无效的角色卡解析句柄");
	}
	return card;
}

export function requireParsedWorld(handle: ParsedWorldHandle): StWorldInfo {
	const world = worldHandles.get(handle);
	if (world === undefined) {
		throw new Error("无效的世界书解析句柄");
	}
	return world;
}

export function requireParsedChat(handle: ParsedChatHandle): StChatDocument {
	const chat = chatHandles.get(handle);
	if (chat === undefined) {
		throw new Error("无效的聊天记录解析句柄");
	}
	return chat;
}

function serializeWorldBooksArchive(books: readonly StWorldInfo[]): JsonValue {
	return books.map((book) => ({
		name: book.name,
		raw: book.raw,
	}));
}

export function readArchivedCardRegexScripts(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StRegexScript[] {
	const raw = store.getStoryValue(storyId, ST_CARD_ASSETS_KV_KEY);
	if (!isJsonObject(raw) || !Array.isArray(raw.regexScripts)) return [];
	return raw.regexScripts
		.map((item) => parseStRegexScript(item))
		.filter((item): item is StRegexScript => item !== null);
}

export function readArchivedWorldBooks(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StWorldInfo[] {
	const raw = store.getStoryValue(storyId, ST_WORLDBOOKS_ARCHIVE_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const rawJson = JSON.stringify(raw);
	let byStory = archivedWorldBooksCache.get(store);
	if (byStory === undefined) {
		byStory = new Map();
		archivedWorldBooksCache.set(store, byStory);
	}
	const cached = byStory.get(storyId);
	if (cached !== undefined && cached.rawJson === rawJson) {
		return cached.worlds;
	}
	const worlds: StWorldInfo[] = [];
	for (const item of raw) {
		if (!isJsonObject(item) || !isJsonObject(item.raw)) continue;
		const parsed = parseWorldInfoJson(JSON.stringify(item.raw));
		const name =
			typeof item.name === "string" && item.name.trim().length > 0
				? item.name.trim()
				: parsed.name;
		worlds.push({
			...parsed,
			name,
		});
	}
	if (byStory.size >= 64) {
		const oldest = byStory.keys().next().value;
		if (oldest !== undefined) byStory.delete(oldest);
	}
	byStory.set(storyId, { rawJson, worlds });
	return worlds;
}

/** 文本导入没有文件名。旧库首本匿名书的来源是 world，按内容复用它，后续书独立编号。 */
function resolveAttachedBooks(
	store: StoryStore,
	storyId: string,
	handles: readonly ParsedWorldHandle[],
): StWorldInfo[] {
	if (!handles.length) return [];
	const legacy = readArchivedWorldBooks(store, storyId).find(
		(book) => book.name === null,
	);
	const legacyJson = legacy && JSON.stringify(legacy.raw);
	return handles.map((handle) => {
		const book = requireParsedWorld(handle);
		if (book.name !== null) return book;
		const json = JSON.stringify(book.raw);
		if (json === legacyJson) return book;
		const digest = createHash("sha256").update(json).digest("hex");
		return { ...book, name: `world-${digest}` };
	});
}

function archiveCardWorldBooks(
	store: StoryStore,
	storyId: string,
	card: StCharacterCard | null,
	attachedWorlds: readonly StWorldInfo[],
): void {
	const incoming: StWorldInfo[] = [];
	if (card !== null && card.characterBook !== null) {
		incoming.push(worldInfoFromCharacterBook(card.characterBook, card.name));
	}
	for (const world of attachedWorlds) {
		incoming.push(world);
	}
	if (incoming.length === 0) return;

	const existing = readArchivedWorldBooks(store, storyId);
	const byName = new Map<string, StWorldInfo>();
	for (const book of [...existing, ...incoming]) {
		const key = book.name ?? JSON.stringify(book.raw);
		byName.set(key, book);
	}
	store.setStoryValue(
		storyId,
		ST_WORLDBOOKS_ARCHIVE_KV_KEY,
		serializeWorldBooksArchive([...byName.values()]),
	);
}

function serializeCardAssets(
	scripts: readonly StHelperScript[],
	regexScripts: readonly JsonValue[],
): JsonObject {
	return {
		version: 1,
		scripts: scripts.map((script) => ({
			id: script.id,
			name: script.name,
			content: script.content,
			enabled: script.enabled,
			type: script.type,
			info: script.info,
			button: script.button,
			data: script.data,
			source: script.source,
		})),
		regexScripts: [...regexScripts],
	};
}

function archiveLosslessCardAssets(
	store: StoryStore,
	storyId: string,
	card: StCharacterCard,
): void {
	let scripts: readonly StHelperScript[] = [];
	try {
		scripts = discoverStHelperScripts(card);
	} catch {
		scripts = [];
	}
	const rawRegexes = Array.isArray(card.extensions.regex_scripts)
		? card.extensions.regex_scripts
		: [];
	if (scripts.length === 0 && rawRegexes.length === 0) return;
	store.setStoryValue(
		storyId,
		ST_CARD_ASSETS_KV_KEY,
		serializeCardAssets(scripts, rawRegexes),
	);
}

function extractPresetStyleExemplars(preset: StPreset): string[] {
	const group = selectStPromptOrderGroup(preset);
	const orderMap =
		group === undefined
			? null
			: new Map(group.order.map((item) => [item.identifier, item.enabled]));
	const candidates: string[] = [];
	for (const prompt of preset.prompts) {
		if (prompt.marker || prompt.content.trim().length === 0) continue;
		const enabled =
			orderMap === null
				? prompt.enabled
				: orderMap.get(prompt.identifier) === true;
		if (!enabled) continue;
		const label = `${prompt.name}\n${prompt.identifier}`;
		if (
			/(示例|样例|exemplar|dialogue.?example|writing.?sample)/i.test(label) &&
			matchDial(prompt.name, prompt.content) === null
		) {
			const trimmed = prompt.content.trim().slice(0, MAX_STYLE_EXEMPLAR_CHARS);
			if (trimmed.length > 0 && !candidates.includes(trimmed)) {
				candidates.push(trimmed);
			}
			if (candidates.length >= MAX_STYLE_EXEMPLARS) break;
		}
	}
	return candidates;
}

function serializePresetCompatReport(report: StPresetCompatReport): JsonObject {
	return {
		presetName: report.presetName,
		importedAt: report.importedAt,
		totalEntries: report.totalEntries,
		enabledEntries: report.enabledEntries,
		nativeMappedEntries: report.nativeMappedEntries,
		keptInHistoryEntries: report.keptInHistoryEntries,
		macroFallbackCount: report.macroFallbackCount,
		regexRulesCount: report.regexRulesCount,
		spresetDetected: report.spresetDetected,
		directives: {
			chatSquash: report.directives.chatSquash,
			macroNest: report.directives.macroNest,
			messageInjections: report.directives.messageInjections,
			regexBindings: report.directives.regexBindings,
			outputPreprocessing: report.directives.outputPreprocessing,
		},
		conflicts: [...report.conflicts],
		unresolvedMacros: [...report.unresolvedMacros],
		diagnostics: report.diagnostics.map((item) => ({
			identifier: item.identifier,
			name: item.name,
			status: item.status,
			reason: item.reason,
			...(item.target === undefined ? {} : { target: item.target }),
		})),
		...(report.macroRecursionLimitHits === undefined
			? {}
			: { macroRecursionLimitHits: report.macroRecursionLimitHits }),
		...(report.macroExpansionLimitHits === undefined
			? {}
			: { macroExpansionLimitHits: report.macroExpansionLimitHits }),
	};
}

export function createStCardContentCodec(): CardContentCodec<StoryStore> {
	return {
		parseCard(input: CardParseInput): ParsedCardHandle {
			let card: StCharacterCard;
			let coverMedia: ParsedCardHandle["coverMedia"];
			let embeddedAssets: ParsedCardHandle["embeddedAssets"];
			if (input.format === "png") {
				const bytes =
					typeof input.data === "string"
						? Buffer.from(input.data, "base64")
						: input.data;
				card = parseCharacterCardPng(bytes);
			} else if (input.format === "charx") {
				const bytes =
					typeof input.data === "string"
						? Buffer.from(input.data, "base64")
						: input.data;
				const parsed = parseCharacterCardCharx(bytes);
				card = parsed.card;
				coverMedia =
					parsed.cover === null
						? null
						: {
								bytes: parsed.cover.bytes,
								mediaType: parsed.cover.mediaType,
							};
				embeddedAssets = parsed.assets.map((asset) => ({
					path: asset.path,
					type: asset.type,
					name: asset.name,
					mediaType: asset.mediaType,
					bytes: asset.bytes,
				}));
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
				greetings: listCharacterGreetings(card).map(
					(greeting) => greeting.text,
				),
				hasEmbeddedWorld: card.characterBook !== null,
				...(coverMedia === undefined ? {} : { coverMedia }),
				...(embeddedAssets === undefined ? {} : { embeddedAssets }),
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
			const card = requireParsedCard(cardHandle);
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
			assertGlobalImporterEnabled(store);
			const card = requireParsedCard(cardHandle);
			if (card.characterBook !== null) {
				importCharacterBookLore(store, storyId, card.characterBook, card.name, {
					entitiesMode: "classified",
				});
				archiveCardWorldBooks(store, storyId, card, []);
				archiveEmbeddedBook(store, storyId, card);
				migrateLoreEntriesToNative(store, storyId);
			}
		},

		importContent(
			store: StoryStore,
			storyId: string,
			input: CardContentImportInput,
		): CardContentImportResult {
			assertGlobalImporterEnabled(store);
			const worlds = resolveAttachedBooks(store, storyId, input.worlds ?? []);
			if (input.card === undefined) {
				if (worlds.length === 0) {
					throw new Error("需要提供角色卡或至少一本世界书");
				}
				let entities = { created: 0, merged: 0, aliases: 0, skipped: 0 };
				let lore = { inserted: 0, existing: 0, skipped: 0 };
				for (const worldInfo of worlds) {
					const importedWorld = importWorldInfoLore(store, storyId, worldInfo, {
						entitiesMode: "classified",
					});
					entities = {
						created: entities.created + importedWorld.entities.created,
						merged: entities.merged + importedWorld.entities.merged,
						aliases: entities.aliases + importedWorld.entities.aliases,
						skipped: entities.skipped + importedWorld.entities.skipped,
					};
					lore = {
						inserted: lore.inserted + importedWorld.inserted,
						existing: lore.existing + importedWorld.existing,
						skipped: lore.skipped + importedWorld.skipped,
					};
				}
				archiveCardWorldBooks(store, storyId, null, worlds);
				migrateLoreEntriesToNative(store, storyId);
				return {
					characterPrompt: "",
					cardName: "",
					entities,
					lore,
					events: { inserted: 0, updated: 0 },
					npcAgendas: { inserted: 0, updated: 0 },
					bits: { replaced: 0 },
					rules: { replaced: 0 },
					dependencies: { satisfied: true, issues: [] },
				};
			}
			const card = requireParsedCard(input.card);
			const result = importCardContent(store, storyId, {
				card,
				worlds,
				entitiesMode: "classified",
				...(input.skipCharacterEntity === undefined
					? {}
					: { skipCharacterEntity: input.skipCharacterEntity }),
			});
			archiveCardWorldBooks(store, storyId, card, worlds);
			archiveLosslessCardAssets(store, storyId, card);
			const characterPrompt = applyCardRegexesToCharacterPrompt(
				card,
				result.characterPrompt,
				{ store, storyId },
			);
			migrateLoreEntriesToNative(store, storyId);
			const xiaobaixWarning = detectXiaobaixTasks(card);
			if (xiaobaixWarning !== null) {
				mergeImportAuditWarnings(store, storyId, [xiaobaixWarning]);
			}
			if (store.getHead(storyId) !== null) {
				seedMvuInitVarsForStory(store, storyId);
			}
			return {
				characterPrompt,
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
			assertGlobalImporterEnabled(store);
			const card = requireParsedCard(cardHandle);
			const outcome = importStCardUi(store, storyId, card);
			const rawText = JSON.stringify(card.raw);
			const decodedTexts = extractGzipDecodedTexts(rawText);
			const contextTexts = [rawText, ...decodedTexts];
			const domains = new Set<string>(outcome.domains);
			for (const decoded of decodedTexts) {
				for (const domain of scanSandboxDomains(decoded)) {
					domains.add(domain);
				}
			}
			const hints: Record<string, SandboxDomainGroup> = {
				...(outcome.domainHints ?? {}),
			};
			for (const domain of domains) {
				hints[domain] = mergeSandboxDomainHint(
					hints[domain],
					classifySandboxDomainHint(domain, contextTexts),
				);
			}
			if (Object.keys(hints).length > 0) {
				recordStorySandboxDetectedDomainHints(store, storyId, hints);
			}
			if (store.getHead(storyId) !== null) {
				seedMvuInitVarsForStory(store, storyId);
			}
			return { detectedDomains: [...domains].sort() };
		},

		exportCard(
			store: StoryStore,
			storyId: string,
			options: CardContentExportOptions,
		): CardContentExportResult {
			return exportStoryCharacterCard(store, storyId, options);
		},
	};
}

export function createStPresetContentCodec(): PresetContentCodec<StoryStore> {
	return {
		importPreset(
			store: StoryStore,
			storyId: string,
			input: PresetImportInput,
		): PresetImportResult {
			assertGlobalImporterEnabled(store);
			const settings = store.getStorySettings(storyId);
			const cardName = settings?.cardName ?? null;
			const preset = parsePresetJson(input.preset);
			const spreset = parseSPresetConfig(preset);
			const result = mapPresetToWritingDials(
				preset,
				input.name ?? "预设",
				cardName === null ? {} : { char: cardName },
			);

			// 采样参数与思维档位同步映射进 story_settings（仅覆盖预设明确声明的非空项）。
			const samplingIssues: StPresetMappingIssue[] = [];
			const sampling = mapSampling(preset, samplingIssues);
			const samplingPatch: {
				temperature?: number;
				maxTokens?: number;
				reasoning?: LlmReasoningLevel;
			} = {};
			if (
				sampling.temperature !== null &&
				Number.isFinite(sampling.temperature)
			) {
				samplingPatch.temperature = sampling.temperature;
			}
			if (
				sampling.maxTokens !== null &&
				Number.isInteger(sampling.maxTokens) &&
				sampling.maxTokens > 0
			) {
				samplingPatch.maxTokens = sampling.maxTokens;
			}
			if (sampling.reasoning !== null) {
				samplingPatch.reasoning = sampling.reasoning;
			}
			if (Object.keys(samplingPatch).length > 0) {
				store.updateStorySettings(storyId, samplingPatch);
			}

			// 提取文风示例写入 KV_EXEMPLARS
			const exemplars = extractPresetStyleExemplars(preset);
			if (exemplars.length > 0) {
				writeStyleExemplars(store, storyId, exemplars);
			}

			// 冲突收敛：CoT 提示词、台账冲突正则与重复正则脚本处理
			const conflicts: string[] = [];
			const hasCotPrompt = preset.prompts.some(
				(p) =>
					!p.marker &&
					p.enabled &&
					/思维链|<thinking>|chain of thought/i.test(`${p.name}\n${p.content}`),
			);
			if (hasCotPrompt && result.dials.thinking !== undefined) {
				conflicts.push(
					"预设同时包含思维链提示条目与思考强度设置：已按 thinking 档位收口，并标记兼容提示词条目",
				);
			}
			const existingCardUi = readStCardUiConfig(store, storyId);
			if (
				existingCardUi !== null &&
				existingCardUi.regexes.length > 0 &&
				preset.regexScripts.length > 0
			) {
				conflicts.push(
					`检测到角色卡已含 ${existingCardUi.regexes.length} 条显示正则，导入的 ${preset.regexScripts.length} 条预设正则已按 ID 去重合并`,
				);
			}
			for (const issue of samplingIssues) {
				conflicts.push(
					`采样参数 ${issue.code}=${issue.detail} 原生不支持，已跳过`,
				);
			}

			const matchedIdentifiers = new Map<string, string>();
			for (const prompt of preset.prompts) {
				if (prompt.marker || !prompt.enabled) continue;
				const matched = matchDial(prompt.name, prompt.content);
				if (matched !== null) {
					matchedIdentifiers.set(
						prompt.identifier,
						Object.keys(matched).join(","),
					);
				}
			}

			const macroEngine = createStMacroEngine({
				char: cardName ?? "角色",
				user: resolveStoryUserName(store, storyId, "玩家"),
			});
			const unresolvedSet = new Set<string>();
			for (const prompt of preset.prompts) {
				if (prompt.marker || !prompt.enabled) continue;
				const expanded = macroEngine.substitute(prompt.content);
				for (const name of macroEngine.unresolved(expanded)) {
					unresolvedSet.add(name);
				}
			}

			const compatReport = buildPresetCompatReport({
				preset,
				mappingResult: result,
				spreset,
				unresolvedMacros: [...unresolvedSet],
				conflicts,
				importedAt: new Date().toISOString(),
				matchedIdentifiers,
			});

			store.setStoryValue(storyId, ST_PRESET_RAW_KV_KEY, preset.raw);
			writeAssistantPrefill(store, storyId, preset.assistantPrefill);
			store.setStoryValue(
				storyId,
				ST_PRESET_COMPAT_REPORT_KV_KEY,
				serializePresetCompatReport(compatReport),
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
			store.setStoryValue(
				storyId,
				WRITING_PRESET_SOURCE_DIGEST_KV_KEY,
				writingPresetSourceDigest(preset.raw),
			);
			return { view, report: result.report };
		},
	};
}

export function createStChatContentCodec(): ChatContentCodec<StoryStore> {
	return {
		async parseChat(content: string): Promise<ParsedChatHandle> {
			const doc = await parseChatForImport(content);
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
			assertGlobalImporterEnabled(store);
			const doc = requireParsedChat(chatHandle);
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

		exportChat(
			store: StoryStore,
			storyId: string,
			options?: { readonly excludeDirectorCues?: boolean },
		): ChatContentExportResult {
			const doc = exportChatDocument(store, {
				storyId,
				...(options?.excludeDirectorCues === undefined
					? {}
					: { excludeDirectorCues: options.excludeDirectorCues }),
			});
			return {
				format: "jsonl",
				content: serializeChatJsonl(doc),
				messageCount: doc.messages.length,
			};
		},
	};
}

export function createStImageImportCodec(): ImageImportContentCodec<StoryStore> {
	return {
		importCharacters(
			store: StoryStore,
			storyId: string,
			data: unknown,
		): ImageCharacterLibraryImportOutcome {
			assertGlobalImporterEnabled(store);
			return importImageCharacterLibrary(store, storyId, data);
		},
		importPreset(
			store: StoryStore,
			storyId: string,
			data: unknown,
		): ImagePromptPresetImportOutcome {
			assertGlobalImporterEnabled(store);
			return importImagePromptPreset(store, storyId, data);
		},
	};
}

export function createStImporterPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: ST_IMPORTER_PLUGIN_ID,
		apply() {
			// 全局编解码入口通过 ContentCodecRegistry + isGlobalPluginEnabled(store, "compat.st-importer") 门控。
		},
	};
}

/** 收集故事下全部已归档的卡片、预设与显示正则脚本（纯只读，绝不改库守 I4/I8）。 */
function collectStoryRegexRules(
	store: StoryStore,
	storyId: string,
): {
	readonly rules: readonly StRegexTestRuleInput[];
	readonly regexEnabled: boolean;
	readonly characterName: string;
} {
	const settings = store.getStorySettings(storyId);
	let cardUi = null;
	try {
		cardUi = readStCardUiConfig(store, storyId);
	} catch {
		cardUi = null;
	}
	const characterName = cardUi?.characterName ?? settings?.cardName ?? "角色";
	const regexEnabled = cardUi?.regexEnabled ?? true;

	const rules: StRegexTestRuleInput[] = [];
	const seenKeys = new Set<string>();
	const pushScript = (
		script: StRegexScript | null,
		source: "card" | "preset" | "global",
	) => {
		if (script === null) return;
		const key =
			script.id.length > 0
				? `id:${script.id}`
				: `sig:${script.scriptName}\0${script.findRegex}\0${script.replaceString}`;
		if (seenKeys.has(key)) return;
		seenKeys.add(key);
		rules.push({ script, source });
	};

	const cardAssets = store.getStoryValue(storyId, ST_CARD_ASSETS_KV_KEY);
	if (isJsonObject(cardAssets) && Array.isArray(cardAssets.regexScripts)) {
		for (const item of cardAssets.regexScripts) {
			pushScript(parseStRegexScript(item), "card");
		}
	}

	const rawPreset = store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY);
	if (isJsonObject(rawPreset)) {
		try {
			const preset = parsePresetJson(JSON.stringify(rawPreset));
			for (const script of preset.regexScripts) {
				pushScript(script, "preset");
			}
			const spreset = parseSPresetConfig(preset);
			for (const script of spreset.regexBindings) {
				pushScript(script, "preset");
			}
		} catch {
			// 旧版或损坏预设快照不阻断已有卡片规则测试。
		}
	}

	if (cardUi !== null) {
		for (const entry of cardUi.regexes) {
			pushScript(toDisplayRegexScript(entry), "card");
		}
	}

	return { rules, regexEnabled, characterName };
}

/** 暴露给宿主的 0-LLM 只读正则测试端口（I1/I15）。 */
export function createStTextTransformTester(): TextTransformTester<StoryStore> {
	return {
		countStoryRules(store: StoryStore, storyId: string): number {
			return collectStoryRegexRules(store, storyId).rules.length;
		},
		testStoryRules(
			store: StoryStore,
			storyId: string,
			input: TextTransformTestInput,
		): TextTransformTestResult {
			const { rules, regexEnabled, characterName } = collectStoryRegexRules(
				store,
				storyId,
			);
			const macroEngine = createStMacroEngine({
				char: characterName,
				user: resolveStoryUserName(store, storyId, "玩家"),
			});
			const report = testStRegexScripts(input.text, input.scope, rules, {
				characterName,
				substitute: macroEngine.substitute,
			});
			return {
				storyId,
				regexEnabled,
				...report,
			};
		},
	};
}
