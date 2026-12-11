import { randomUUID } from "node:crypto";
import {
	type BlueprintEntry,
	type CharacterProfileFormat,
	type GuardedLedgerProposal,
	type JsonObject,
	type LoreLibraryEntry,
	type LoreLibraryKeywordLogic,
	type LoreLibraryPosition,
	type LoreLibraryRole,
	type StoryStore,
	commitGuardedLedgerWrites,
	isJsonObject,
} from "@dramaticer/core";
import { importChatToStore } from "../chat-import.js";
import type { StChatDocument, StChatEntry } from "../chat-jsonl.js";
import { messageNodeId } from "../node-id.js";
import { diffSnapshots } from "../state-diff.js";
import type { StWorldInfoEntry } from "../world-info.js";
import {
	type ScanStArchiveOptions,
	type StArchiveDryRunManifest,
	type StArchiveSkippedItem,
	scanStArchive,
} from "./archive-scanner.js";
import type { StTierBOutlineNote } from "./tier-b-adapters.js";

const QUICK_REPLY_APP_KV_KEY = "quick_reply_sets";
const ST_ARCHIVE_BATCH_KV_KEY = "compat.st.import_batch_id";
const ST_TIER_B_MEDIA_KV_KEY = "compat.st.tier_b.media";
const ST_TIER_B_NOTES_KV_KEY = "compat.st.tier_b.notes";
const ST_ARCHIVE_MVU_PREFIXES: readonly string[] = ["mvu"];
const ST_ARCHIVE_WRITER_ID = "compat.st-backup";

export interface ImportStArchiveOptions extends ScanStArchiveOptions {
	readonly dryRun?: boolean;
	readonly importBatchId?: string;
}

export interface StArchiveCommittedSummary {
	readonly characterProfileIds: readonly string[];
	readonly storyIds: readonly string[];
	readonly loreLibraryIds: readonly string[];
	readonly writingPresetIds: readonly string[];
	readonly personaIds: readonly string[];
	readonly textTransformIds: readonly string[];
	readonly quickReplySetIds: readonly string[];
	readonly rescuedAcuStories: number;
	readonly preservedReasoningFloors: number;
	readonly rescuedOutlineStories: number;
	readonly rescuedMediaRecords: number;
}

export interface StArchiveImportResult {
	readonly dryRun: boolean;
	readonly importBatchId: string;
	readonly manifest: StArchiveDryRunManifest;
	readonly imported: StArchiveCommittedSummary | null;
}

function* entriesFromChatDocument(doc: StChatDocument): Iterable<StChatEntry> {
	yield { kind: "header", header: doc.header };
	for (const message of doc.messages) {
		yield { kind: "message", message };
	}
}

function mapWorldInfoEntry(
	entry: StWorldInfoEntry,
	index: number,
): LoreLibraryEntry {
	const logicMap: Record<number, LoreLibraryKeywordLogic> = {
		0: "and",
		1: "not_all",
		2: "not",
		3: "any",
	};
	const roleMap: Record<number, LoreLibraryRole> = {
		0: "system",
		1: "user",
		2: "assistant",
	};
	const position: LoreLibraryPosition =
		entry.position === 0 || entry.position === 2 ? "before" : "after";
	return {
		id:
			entry.uid !== null
				? String(entry.uid)
				: entry.sourceKey || `entry_${index + 1}`,
		name: entry.comment.trim() || entry.keys[0]?.trim() || `条目 ${index + 1}`,
		enabled: !entry.disabled,
		keywords: entry.keys,
		secondaryKeywords: entry.secondaryKeys,
		keywordLogic: logicMap[entry.selectiveLogic ?? 0] ?? "and",
		content: entry.content,
		position,
		depth: entry.depth,
		role: roleMap[entry.role ?? 0] ?? "system",
		probability: entry.probability ?? 100,
		scanDepth: entry.scanDepth,
		caseSensitive: entry.caseSensitive === true,
		wholeWord: entry.matchWholeWords === true,
		useRecursion: entry.excludeRecursion !== true,
		preventRecursion: entry.preventRecursion === true,
		delayScanRecursion: Boolean(entry.delayUntilRecursion),
		sticky: entry.sticky,
		cooldown: entry.cooldown ?? 0,
		delay: entry.delay ?? 0,
		inclusionGroup: entry.group,
		groupWeight: entry.groupWeight ?? 100,
		priority: entry.insertionOrder ?? 100,
		characterFilter: [],
		vectorized: entry.vectorized === true,
		ext: {
			stConstant: entry.constant,
			stSelective: entry.selective,
			stPosition: entry.position,
		},
	};
}

function mapRegexPlacement(placement: readonly number[]): string[] {
	const names: Record<number, string> = {
		1: "user_input",
		2: "ai_output",
		3: "slash_command",
		5: "world_info",
		6: "reasoning",
	};
	const mapped = placement.map((code) => names[code] ?? String(code));
	return mapped.length > 0 ? mapped : ["ai_output"];
}

function mapPersonaPosition(pos: number): string {
	switch (pos) {
		case 0:
		case 1:
			return "in-prompt";
		case 2:
			return "author-note-top";
		case 3:
			return "author-note-bottom";
		case 4:
			return "in-chat";
		case 9:
			return "disabled";
		default:
			return "in-prompt";
	}
}

function mapPersonaRole(role: number): string {
	if (role === 1) return "user";
	if (role === 2) return "assistant";
	return "system";
}

function buildBlueprintFromOutlineNotes(
	notes: readonly StTierBOutlineNote[],
): BlueprintEntry[] {
	if (notes.length === 0) return [];
	const first = notes[0] as StTierBOutlineNote;
	const entries: BlueprintEntry[] = [
		{
			id: "qrf-premise",
			kind: "premise",
			source: "player",
			locked: false,
			coreQuestion: first.content.slice(0, 480),
			tone: first.title.slice(0, 120) || "导入剧情走向",
			endings: [],
			redLines: [],
		},
	];
	if (notes.length > 1) {
		entries.push({
			id: "qrf-vol-1",
			kind: "volume",
			source: "player",
			locked: false,
			title: "导入剧情脉络（qrf_plot）",
			coreQuestion: first.content.slice(0, 480),
			startState: "导入起点",
			endState: "待续写推进",
		});
		for (const [idx, note] of notes.slice(1, 10).entries()) {
			entries.push({
				id: `qrf-ms-${idx + 1}`,
				kind: "milestone",
				source: "player",
				locked: false,
				volumeId: "qrf-vol-1",
				want: `${note.title}：${note.content}`.slice(0, 480),
				prerequisites: [],
				after: idx > 0 ? [`qrf-ms-${idx}`] : [],
				hardness: "soft",
			});
		}
	}
	return entries;
}

/**
 * 扫描并（在非 dryRun 模式下）将 SillyTavern / TauriTavern 备份 ZIP 导入 D7 中性资产表与故事库：
 * - 角色卡原件写入 `media_blobs` 并建立 `character_profiles`；
 * - 聊天记录写入 `stories` 并通过 `cardId` 关联匹配角色卡；
 * - 助手楼层 `extra.reasoning` 保留于 `node_metadata`（守 I4）；
 * - ACU 记忆表与 Tier B（`LWB_*` / `qrf_plot` / `st-chatu8`）经静态抢救落入初始台账/大纲/媒体元数据；
 * - 世界书、预设、人设、文本变换、快捷指令分别落入 D7 中性表与 `app_kv`。
 */
export async function importStArchive(
	store: StoryStore,
	zipBytes: Uint8Array,
	options: ImportStArchiveOptions = {},
): Promise<StArchiveImportResult> {
	const importBatchId = options.importBatchId ?? randomUUID();
	const scanned = await scanStArchive(zipBytes, options);
	if (options.dryRun === true) {
		return {
			dryRun: true,
			importBatchId,
			manifest: scanned.manifest,
			imported: null,
		};
	}

	const characterProfileIds: string[] = [];
	const storyIds: string[] = [];
	const loreLibraryIds: string[] = [];
	const writingPresetIds: string[] = [];
	const personaIds: string[] = [];
	const textTransformIds: string[] = [];
	const quickReplySetIds: string[] = [];
	const extraSkipped: StArchiveSkippedItem[] = [];

	let rescuedAcuStories = 0;
	let preservedReasoningFloors = 0;
	let rescuedOutlineStories = 0;
	let rescuedMediaRecords = 0;

	const profileIdByStem = new Map<string, string>();

	// 1. 角色卡 → media_blobs（原件）+ character_profiles
	for (const cardEntry of scanned.cards) {
		const blob = store.putMediaBlob({
			content: cardEntry.rawBytes,
			mimeType: cardEntry.mimeType,
			kind: "source_archive",
			filename: cardEntry.fileName,
		});
		const format: CharacterProfileFormat =
			cardEntry.card.spec === "chara_card_v3" ? "ext-card-v3" : "ext-card-v2";
		const profile = store.createCharacterProfile({
			name: cardEntry.card.name.trim() || cardEntry.stem,
			sourceBlobId: blob.id,
			format,
			payloadJson: JSON.stringify(cardEntry.card.raw),
			ext: {
				importBatchId,
				stSourcePath: cardEntry.path,
				stSpec: cardEntry.card.spec,
			},
			tags: cardEntry.card.tags,
			creatorNotes: cardEntry.card.creatorNotes,
		});
		characterProfileIds.push(profile.id);
		profileIdByStem.set(cardEntry.stem, profile.id);
	}

	// 2. 世界书 → lore_libraries
	for (const wb of scanned.worldbooks) {
		const created = store.createLoreLibrary({
			name: wb.name,
			description: `导入自 ST 备份（${wb.path}）`,
			entries: wb.worldInfo.entries.map(mapWorldInfoEntry),
			ext: { importBatchId, stSourcePath: wb.path },
		});
		loreLibraryIds.push(created.id);
	}

	// 3. 预设 → writing_presets
	for (const preset of scanned.presets) {
		try {
			const created = store.createWritingPreset({
				name: preset.name,
				rawJson: preset.rawJson,
			});
			writingPresetIds.push(created.id);
		} catch (error) {
			extraSkipped.push({
				path: preset.path,
				kind: "preset",
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}

	// 4. 人设 → personas
	for (const persona of scanned.personas) {
		try {
			const created = store.createPersona({
				name: persona.name,
				description: persona.description,
				defaultRoleSlot: persona.defaultRoleSlot,
				injectPosition: mapPersonaPosition(persona.position),
				injectDepth: persona.depth,
				injectRole: mapPersonaRole(persona.role),
			});
			personaIds.push(created.id);
		} catch (error) {
			extraSkipped.push({
				path: "personas.json",
				kind: "persona",
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}

	// 5. 正则脚本 → text_transforms（高风险 ReDoS 强制禁用）
	for (const [idx, regexEntry] of scanned.regexScripts.entries()) {
		try {
			const created = store.createTextTransform({
				name: regexEntry.script.scriptName,
				findRegex: regexEntry.script.findRegex,
				replaceString: regexEntry.script.replaceString,
				trimStrings: regexEntry.script.trimStrings,
				placement: mapRegexPlacement(regexEntry.script.placement),
				disabled: regexEntry.script.disabled || regexEntry.redosSuspected,
				displayOnly: regexEntry.script.markdownOnly,
				promptOnly: regexEntry.script.promptOnly,
				minDepth: regexEntry.script.minDepth,
				maxDepth: regexEntry.script.maxDepth,
				macroMode: regexEntry.script.substituteRegex ?? 0,
				sortOrder: idx,
				ext: {
					importBatchId,
					stSourcePath: regexEntry.path,
					...(regexEntry.redosSuspected
						? { disabledReason: "potential_redos" }
						: {}),
				},
			});
			textTransformIds.push(created.id);
		} catch (error) {
			extraSkipped.push({
				path: regexEntry.path,
				kind: "regex",
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}

	// 6. 快捷指令 → app_kv["quick_reply_sets"]
	if (scanned.quickReplies.length > 0) {
		const existingRaw = store.getAppValue(QUICK_REPLY_APP_KV_KEY);
		const existingList: JsonObject[] = Array.isArray(existingRaw)
			? existingRaw.filter(isJsonObject)
			: [];
		const now = new Date().toISOString();
		for (const qr of scanned.quickReplies) {
			const id = randomUUID();
			quickReplySetIds.push(id);
			existingList.push({
				id,
				name: qr.name,
				scope: "global",
				scopeId: null,
				description: `导入自 ST 备份（${qr.path}）`,
				enabled: true,
				items: qr.items.map((item) => ({
					id: item.id ?? randomUUID(),
					label: item.label,
					message: item.message,
					order: item.order,
					...(item.title !== undefined ? { title: item.title } : {}),
					...(item.preventAutoExecute !== undefined
						? { preventAutoExecute: item.preventAutoExecute }
						: {}),
				})),
				createdAt: now,
				updatedAt: now,
			});
		}
		store.setAppValue(QUICK_REPLY_APP_KV_KEY, existingList);
	}

	// 7. 聊天记录 → stories（关联 cardId）+ reasoning + ACU + Tier B 静态抢救
	for (const chat of scanned.chats) {
		const storyId = randomUUID();
		const title =
			chat.document.header.characterName?.trim() ||
			chat.characterFolder?.trim() ||
			"导入的 ST 聊天";
		const importedChat = await importChatToStore(
			store,
			entriesFromChatDocument(chat.document),
			{ storyId, title },
		);
		storyIds.push(storyId);

		const matchedProfileId =
			chat.matchedCardStem !== null
				? (profileIdByStem.get(chat.matchedCardStem) ?? null)
				: null;
		if (matchedProfileId !== null) {
			store.updateStoryCardId(storyId, matchedProfileId);
		}
		store.setStoryValue(storyId, ST_ARCHIVE_BATCH_KV_KEY, importBatchId);

		// 7a. 保留助手楼层 extra.reasoning（不修改 nodes.raw，守 I4）
		for (const item of chat.reasonings) {
			const msg = chat.document.messages.find(
				(m) => m.index === item.messageIndex,
			);
			if (msg === undefined) continue;
			const nodeId = messageNodeId(storyId, msg);
			if (store.getNode(nodeId) === null) continue;
			store.saveNodeMetadata({
				nodeId,
				storyId,
				reasoningSignature: "st-archive-import",
				native: {
					content: [{ type: "thinking", thinking: item.reasoning }],
				},
			});
			preservedReasoningFloors += 1;
		}

		// 7b. ACU 记忆表与 Tier B LWB_* → 通过 commitGuardedLedgerWrites 落入 mvu.* 初始台账（守 I12/I16）
		const headNodeId =
			importedChat.mainPathNodeIds[importedChat.mainPathNodeIds.length - 1] ??
			null;
		const rescueRoot: JsonObject = {};
		if (chat.acu.applicable) {
			rescueRoot.acu = chat.acu.ledgerPatch;
			rescuedAcuStories += 1;
		}
		if (Object.keys(chat.tierB.ledgerEntries).length > 0) {
			rescueRoot.tierB = chat.tierB.ledgerEntries;
		}
		if (headNodeId !== null && Object.keys(rescueRoot).length > 0) {
			const diffs = diffSnapshots({}, rescueRoot);
			const proposals: GuardedLedgerProposal[] = diffs.map((diff) => ({
				nodeId: headNodeId,
				path: ["mvu", ...diff.path],
				op: diff.op,
				...(diff.op === "set" ? { value: diff.value } : {}),
				priority: "rule_extension",
				source: "import",
				writer: ST_ARCHIVE_WRITER_ID,
				allowedPrefixes: ST_ARCHIVE_MVU_PREFIXES,
			}));
			if (proposals.length > 0) {
				store.uow.run((ports) => {
					commitGuardedLedgerWrites(
						{
							ports: {
								ledgerDiffs: ports.ledgerDiffs,
								playerEdits: ports.playerEdits,
							},
							recordMemoryRejection: (rec) =>
								ports.scenes.recordMemoryRejection(rec),
						},
						{
							storyId,
							nodeId: headNodeId,
							priority: "rule_extension",
							source: "import",
							writer: ST_ARCHIVE_WRITER_ID,
							allowedPrefixes: ST_ARCHIVE_MVU_PREFIXES,
							proposals,
							recordRejections: true,
						},
					);
				});
			}
		}

		// 7c. Tier B qrf_plot → 剧情蓝图基线
		if (chat.tierB.outlineNotes.length > 0) {
			const baseline = buildBlueprintFromOutlineNotes(chat.tierB.outlineNotes);
			if (baseline.length > 0) {
				store.saveStoryBlueprintBaseline(storyId, baseline);
				rescuedOutlineStories += 1;
			}
		}

		// 7d. Tier B st-chatu8 → 媒体元数据 & 抢救笔记
		if (chat.tierB.mediaMetadata.length > 0) {
			store.setStoryValue(
				storyId,
				ST_TIER_B_MEDIA_KV_KEY,
				chat.tierB.mediaMetadata.map((item) => ({
					messageIndex: item.messageIndex,
					source: item.source,
					url: item.url,
					caption: item.caption,
					kind: item.kind,
				})),
			);
			rescuedMediaRecords += chat.tierB.mediaMetadata.length;
		}
		const allNotes = [...chat.acu.notes, ...chat.tierB.notes];
		if (allNotes.length > 0) {
			store.setStoryValue(storyId, ST_TIER_B_NOTES_KV_KEY, allNotes);
		}
	}

	const manifest: StArchiveDryRunManifest =
		extraSkipped.length === 0
			? scanned.manifest
			: {
					...scanned.manifest,
					skippedOrDowngraded: [
						...scanned.manifest.skippedOrDowngraded,
						...extraSkipped,
					],
				};

	return {
		dryRun: false,
		importBatchId,
		manifest,
		imported: {
			characterProfileIds,
			storyIds,
			loreLibraryIds,
			writingPresetIds,
			personaIds,
			textTransformIds,
			quickReplySetIds,
			rescuedAcuStories,
			preservedReasoningFloors,
			rescuedOutlineStories,
			rescuedMediaRecords,
		},
	};
}

/** I15 跨包注册槽：由 st-compat 入口注册，server 路由按协议契约调用而不直接导入 st-compat。 */
export const ST_ARCHIVE_IMPORTER_SYMBOL = Symbol.for(
	"dramaticer.archiveImporter.st",
);

export function registerStArchiveImporterHook(): void {
	const reg = globalThis as Record<symbol, unknown>;
	reg[ST_ARCHIVE_IMPORTER_SYMBOL] = importStArchive;
}
