import { type ImportAuditWarning, isJsonObject } from "@dramaticer/core";
import {
	type StCharacterCard,
	parseCharacterCardCharx,
	parseCharacterCardJson,
	parseCharacterCardPng,
} from "../character-card.js";
import {
	type StChatDocument,
	type StChatHeader,
	type StChatMessage,
	parseChatJsonl,
} from "../chat-jsonl.js";
import { parsePresetJson } from "../preset.js";
import {
	type ParsedStPersonaBundle,
	parseStPersonasJson,
} from "../st-content/persona-bundle.js";
import { detectXiaobaixTasks } from "../st-content/xiaobaix.js";
import { type StWorldInfo, parseWorldInfoJson } from "../world-info.js";
import {
	type AcuRescueResult,
	extractAcuMemoryFromChat,
} from "./acu-extract.js";
import { extractTarGzStArchiveSafely, isGzipArchive } from "./archive-tar.js";
import {
	type ScannedQuickReplySetEntry,
	type ScannedRegexEntry,
	type StArchiveSkippedEntry,
	type UnzipArchiveCapOptions,
	parseQuickReplyFile,
	parseRegexScriptsArray,
	unzipStArchiveSafely,
} from "./archive-unzip.js";
import {
	type AssistantFloorReasoning,
	DEFAULT_ST_TIER_B_ADAPTERS,
	type StTierBAdapter,
	type StTierBRescueAggregate,
	extractAssistantFloorReasonings,
	runTierBAdapters,
} from "./tier-b-adapters.js";

export {
	DEFAULT_ST_ARCHIVE_MAX_ENTRIES,
	DEFAULT_ST_ARCHIVE_MAX_ENTRY_BYTES,
	DEFAULT_ST_ARCHIVE_MAX_TOTAL_BYTES,
	type ScannedQuickReplySetEntry,
	type ScannedRegexEntry,
	StArchiveSecurityError,
} from "./archive-unzip.js";

export type StArchiveSkippedItem = StArchiveSkippedEntry;

export interface ScanStArchiveOptions extends UnzipArchiveCapOptions {
	readonly tierBAdapters?: readonly StTierBAdapter[];
}

export interface StArchiveRiskSummary {
	readonly highRiskScripts: readonly string[];
	readonly externalDomains: readonly string[];
	readonly xiaobaixTaskCards: readonly string[];
	readonly redosRegexScripts: readonly string[];
}

export interface StArchiveCounts {
	readonly characterCards: number;
	readonly chats: number;
	readonly matchedChats: number;
	readonly unmatchedChats: number;
	readonly worldbooks: number;
	readonly presets: number;
	readonly personas: number;
	readonly quickReplies: number;
	readonly regexScripts: number;
}

export interface StArchiveTierBPreview {
	readonly acuChats: number;
	readonly reasoningFloors: number;
	readonly lwbChats: number;
	readonly qrfPlotChats: number;
	readonly chatu8Chats: number;
}

export interface StArchiveDryRunManifest {
	readonly format: "sillytavern-archive";
	readonly counts: StArchiveCounts;
	readonly skippedOrDowngraded: readonly StArchiveSkippedItem[];
	readonly riskSummary: StArchiveRiskSummary;
	readonly tierBPreview: StArchiveTierBPreview;
	readonly warnings: readonly ImportAuditWarning[];
}

export interface ScannedCardEntry {
	readonly path: string;
	readonly fileName: string;
	readonly stem: string;
	readonly mimeType: string;
	readonly rawBytes: Uint8Array;
	readonly card: StCharacterCard;
}

export interface ScannedChatEntry {
	readonly path: string;
	readonly characterFolder: string | null;
	readonly matchedCardStem: string | null;
	readonly document: StChatDocument;
	readonly acu: AcuRescueResult;
	readonly reasonings: readonly AssistantFloorReasoning[];
	readonly tierB: StTierBRescueAggregate;
}

export interface ScannedWorldbookEntry {
	readonly path: string;
	readonly name: string;
	readonly worldInfo: StWorldInfo;
}

export interface ScannedPresetEntry {
	readonly path: string;
	readonly name: string;
	readonly rawJson: string;
}

export interface StArchiveScanResult {
	readonly manifest: StArchiveDryRunManifest;
	readonly cards: readonly ScannedCardEntry[];
	readonly chats: readonly ScannedChatEntry[];
	readonly worldbooks: readonly ScannedWorldbookEntry[];
	readonly presets: readonly ScannedPresetEntry[];
	readonly personas: readonly ParsedStPersonaBundle["entries"][number][];
	readonly quickReplies: readonly ScannedQuickReplySetEntry[];
	readonly regexScripts: readonly ScannedRegexEntry[];
}

const HIGH_RISK_SCRIPT_RE =
	/<script\b|\beval\s*\(|\bnew\s+Function\b|\bparent\.document\b|\btop\.document\b/i;
const EXTERNAL_URL_RE = /https?:\/\/([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(?::\d+)?/g;

function normalizeMatchKey(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/\.(png|json|charx|jsonl)$/i, "")
		.replace(/[\s_-]+/g, "");
}

function stripArchiveRootPrefix(entryPath: string): string {
	const parts = entryPath.split("/").filter((p) => p.length > 0);
	const knownDirs = new Set([
		"characters",
		"chats",
		"worlds",
		"lorebooks",
		"presets",
		"openai settings",
		"textgen settings",
		"chat completion",
		"quickreplies",
		"quick-replies",
		"quick_replies",
		"regex",
	]);
	for (let i = 0; i < parts.length; i += 1) {
		const lower = (parts[i] as string).toLowerCase();
		if (
			knownDirs.has(lower) ||
			lower === "settings.json" ||
			lower === "personas.json"
		) {
			return parts.slice(i).join("/");
		}
	}
	return parts.join("/");
}

function extractDomainsFromText(text: string, target: Set<string>): void {
	for (const match of text.matchAll(EXTERNAL_URL_RE)) {
		const host = match[1]?.toLowerCase();
		if (host && host !== "localhost" && !host.startsWith("127.")) {
			target.add(host);
		}
	}
}

async function collectChatDocument(text: string): Promise<StChatDocument> {
	let header: StChatHeader | null = null;
	const messages: StChatMessage[] = [];
	for await (const entry of parseChatJsonl(text)) {
		if (entry.kind === "header") {
			if (header !== null) throw new Error("聊天记录包含重复头部");
			header = entry.header;
		} else {
			messages.push(entry.message);
		}
	}
	if (header === null) throw new Error("聊天记录缺少头部");
	return { header, messages };
}

/**
 * 流式/限额/防 Zip-Slip 扫描 SillyTavern 或 TauriTavern 整包 ZIP / TAR.GZ 归档（`?dryRun=1` 预览底座）。
 * 不修改任何数据库表，输出完整分类清单、高风险脚本/外链摘要与 Tier B 静态抢救预览。
 */
export async function scanStArchive(
	archiveBytes: Uint8Array,
	options: ScanStArchiveOptions = {},
): Promise<StArchiveScanResult> {
	const files = isGzipArchive(archiveBytes)
		? extractTarGzStArchiveSafely(archiveBytes, options)
		: unzipStArchiveSafely(archiveBytes, options);
	const adapters = options.tierBAdapters ?? DEFAULT_ST_TIER_B_ADAPTERS;
	const decoder = new TextDecoder("utf-8", { fatal: false });

	const cards: ScannedCardEntry[] = [];
	const rawChats: { path: string; folder: string | null; text: string }[] = [];
	const worldbooks: ScannedWorldbookEntry[] = [];
	const presets: ScannedPresetEntry[] = [];
	const personas: ParsedStPersonaBundle["entries"][number][] = [];
	const quickReplies: ScannedQuickReplySetEntry[] = [];
	const regexScripts: ScannedRegexEntry[] = [];
	const skippedOrDowngraded: StArchiveSkippedItem[] = [];

	const highRiskScripts = new Set<string>();
	const externalDomains = new Set<string>();
	const xiaobaixTaskCards = new Set<string>();
	const warnings: ImportAuditWarning[] = [];

	for (const [entryPath, bytes] of files.entries()) {
		const norm = stripArchiveRootPrefix(entryPath);
		const lower = norm.toLowerCase();
		const baseName = norm.split("/").pop() ?? norm;
		const stem = baseName.replace(/\.[^.]+$/, "");

		try {
			if (
				lower.startsWith("characters/") &&
				(lower.endsWith(".png") ||
					lower.endsWith(".json") ||
					lower.endsWith(".charx"))
			) {
				let card: StCharacterCard;
				let mimeType = "application/json";
				if (lower.endsWith(".png")) {
					card = parseCharacterCardPng(bytes);
					mimeType = "image/png";
				} else if (lower.endsWith(".charx")) {
					card = parseCharacterCardCharx(bytes).card;
					mimeType = "application/zip";
				} else {
					card = parseCharacterCardJson(decoder.decode(bytes));
				}
				cards.push({
					path: entryPath,
					fileName: baseName,
					stem,
					mimeType,
					rawBytes: bytes,
					card,
				});
				const cardText = JSON.stringify(card.raw);
				if (HIGH_RISK_SCRIPT_RE.test(cardText)) highRiskScripts.add(entryPath);
				extractDomainsFromText(cardText, externalDomains);
				const xbWarn = detectXiaobaixTasks(card);
				if (xbWarn !== null) {
					xiaobaixTaskCards.add(card.name || stem);
					warnings.push(xbWarn);
				}
				continue;
			}
			if (lower.startsWith("chats/") && lower.endsWith(".jsonl")) {
				const segs = norm.split("/");
				const folder = segs.length >= 3 ? (segs[1] ?? null) : null;
				rawChats.push({ path: entryPath, folder, text: decoder.decode(bytes) });
				continue;
			}
			if (
				(lower.startsWith("worlds/") || lower.startsWith("lorebooks/")) &&
				lower.endsWith(".json")
			) {
				const text = decoder.decode(bytes);
				const worldInfo = parseWorldInfoJson(text);
				worldbooks.push({
					path: entryPath,
					name: worldInfo.name ?? stem,
					worldInfo,
				});
				if (HIGH_RISK_SCRIPT_RE.test(text)) highRiskScripts.add(entryPath);
				extractDomainsFromText(text, externalDomains);
				continue;
			}
			if (
				(lower.startsWith("openai settings/") ||
					lower.startsWith("textgen settings/") ||
					lower.startsWith("chat completion/") ||
					lower.startsWith("presets/")) &&
				lower.endsWith(".json")
			) {
				const text = decoder.decode(bytes);
				parsePresetJson(text);
				presets.push({ path: entryPath, name: stem, rawJson: text });
				continue;
			}
			if (
				(lower.startsWith("quickreplies/") ||
					lower.startsWith("quick-replies/") ||
					lower.startsWith("quick_replies/")) &&
				lower.endsWith(".json")
			) {
				const parsedQr = parseQuickReplyFile(
					entryPath,
					decoder.decode(bytes),
					stem,
				);
				if (parsedQr !== null) {
					quickReplies.push(parsedQr);
				} else {
					skippedOrDowngraded.push({
						path: entryPath,
						kind: "quick_reply",
						reason: "未包含可识别的 qrList / items 列表",
					});
				}
				continue;
			}
			if (lower.startsWith("regex/") && lower.endsWith(".json")) {
				const parsed: unknown = JSON.parse(decoder.decode(bytes));
				const list = Array.isArray(parsed) ? parsed : [parsed];
				parseRegexScriptsArray(
					list,
					entryPath,
					regexScripts,
					skippedOrDowngraded,
				);
				continue;
			}
			if (lower === "personas.json" || lower === "settings.json") {
				const text = decoder.decode(bytes);
				const parsed: unknown = JSON.parse(text);
				if (isJsonObject(parsed)) {
					try {
						const bundle = parseStPersonasJson(text);
						personas.push(...bundle.entries);
					} catch {
						// settings.json 不一定含人设字段
					}
					const ext = isJsonObject(parsed.extensions)
						? parsed.extensions
						: null;
					const extRegex =
						ext?.regex ??
						(isJsonObject(parsed.extension_settings)
							? parsed.extension_settings.regex
							: undefined);
					if (Array.isArray(extRegex)) {
						parseRegexScriptsArray(
							extRegex,
							entryPath,
							regexScripts,
							skippedOrDowngraded,
						);
					}
				}
				continue;
			}
			skippedOrDowngraded.push({
				path: entryPath,
				kind: "unknown",
				reason: "非核心叙事资产目录，已按安全策略跳过",
			});
		} catch (error) {
			skippedOrDowngraded.push({
				path: entryPath,
				kind: "parse_error",
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}

	const cardByKey = new Map<string, ScannedCardEntry>();
	for (const card of cards) {
		cardByKey.set(normalizeMatchKey(card.stem), card);
		if (card.card.name.trim().length > 0) {
			cardByKey.set(normalizeMatchKey(card.card.name), card);
		}
	}

	const chats: ScannedChatEntry[] = [];
	let matchedChats = 0;
	let acuChats = 0;
	let reasoningFloors = 0;
	let lwbChats = 0;
	let qrfPlotChats = 0;
	let chatu8Chats = 0;

	for (const rawChat of rawChats) {
		try {
			const document = await collectChatDocument(rawChat.text);
			const candidateKeys = [
				rawChat.folder,
				document.header.characterName,
			].filter(
				(v): v is string => typeof v === "string" && v.trim().length > 0,
			);
			let matchedCard: ScannedCardEntry | undefined;
			for (const candidate of candidateKeys) {
				matchedCard = cardByKey.get(normalizeMatchKey(candidate));
				if (matchedCard !== undefined) break;
			}
			if (matchedCard !== undefined) matchedChats += 1;
			const acu = extractAcuMemoryFromChat(document);
			const reasonings = extractAssistantFloorReasonings(document);
			const tierB = runTierBAdapters(document, adapters);
			if (acu.applicable) acuChats += 1;
			reasoningFloors += reasonings.length;
			if (tierB.contributions.some((c) => c.adapterId === "lwb-vars"))
				lwbChats += 1;
			if (tierB.contributions.some((c) => c.adapterId === "qrf-plot"))
				qrfPlotChats += 1;
			if (tierB.contributions.some((c) => c.adapterId === "st-chatu8"))
				chatu8Chats += 1;
			chats.push({
				path: rawChat.path,
				characterFolder: rawChat.folder,
				matchedCardStem: matchedCard?.stem ?? null,
				document,
				acu,
				reasonings,
				tierB,
			});
		} catch (error) {
			skippedOrDowngraded.push({
				path: rawChat.path,
				kind: "chat",
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}

	const redosRegexScripts = regexScripts
		.filter((r) => r.redosSuspected)
		.map((r) => `${r.path}:${r.script.scriptName}`);
	for (const r of regexScripts) {
		if (r.redosSuspected) {
			skippedOrDowngraded.push({
				path: r.path,
				kind: "regex_downgraded",
				reason: `正则「${r.script.scriptName}」存在潜在 ReDoS 回溯风险，导入时将强制禁用`,
			});
		}
	}

	if (highRiskScripts.size > 0 || redosRegexScripts.length > 0) {
		warnings.push({
			code: "st-archive-high-risk-content",
			severity: "warning",
			title: "归档包含高风险脚本或潜在 ReDoS 正则",
			message: `检测到 ${highRiskScripts.size} 处内嵌脚本与 ${redosRegexScripts.length} 条高风险正则；导入后默认以安全模式打开，ReDoS 正则已自动降级禁用。`,
			itemNames: [...highRiskScripts, ...redosRegexScripts],
		});
	}

	return {
		manifest: {
			format: "sillytavern-archive",
			counts: {
				characterCards: cards.length,
				chats: chats.length,
				matchedChats,
				unmatchedChats: chats.length - matchedChats,
				worldbooks: worldbooks.length,
				presets: presets.length,
				personas: personas.length,
				quickReplies: quickReplies.length,
				regexScripts: regexScripts.length,
			},
			skippedOrDowngraded,
			riskSummary: {
				highRiskScripts: [...highRiskScripts],
				externalDomains: [...externalDomains],
				xiaobaixTaskCards: [...xiaobaixTaskCards],
				redosRegexScripts,
			},
			tierBPreview: {
				acuChats,
				reasoningFloors,
				lwbChats,
				qrfPlotChats,
				chatu8Chats,
			},
			warnings,
		},
		cards,
		chats,
		worldbooks,
		presets,
		personas,
		quickReplies,
		regexScripts,
	};
}
