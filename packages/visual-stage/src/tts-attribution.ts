import {
	type Entity,
	normalizeEntityName,
	parseBlocks,
} from "@dramaticer/core";
import {
	type DisplayedBlock,
	type DisplayedContent,
	type TtsAttributedParagraph,
	toDisplayedBlocks,
} from "@dramaticer/protocol";

export interface SpeakableParagraph {
	readonly paragraphIndex: number;
	readonly text: string;
}

interface CharacterAliasEntry {
	readonly entityId: string;
	readonly characterName: string;
	readonly rawTerm: string;
	readonly normTerm: string;
}

interface MatchedSpeaker {
	readonly entityId: string;
	readonly characterName: string;
}

const DIALOGUE_OPENERS = ["「", "『", "“", '"', "‘", "——", "—"] as const;
const DIALOGUE_QUOTE_CHAR_RE = /[「『“"‘]/;
const PRONOUN_PREFIX_RE = /^(?:他|她|它|我|你|对方|众人)/;
const SPEECH_PREFIX_COLON_RE = /^([^「『“"‘\n]{1,28}?)\s*[：:]\s*[「『“"‘]/;
const SPEECH_PREFIX_VERB_RE =
	/^([^\n]{1,40}?)(?:说道|问道|喊道|叫道|笑道|叹道|答道|冷笑|轻笑|低声|轻声|嘟囔|开口|附和|喃喃|补了一句|[道说问喊叫笑叹答])[^「『“"‘\n]{0,10}[：:,，]?\s*[「『“"‘]/;

const NARRATIVE_HIDDEN_COMPONENTS = new Set([
	"options",
	"status",
	"analysis",
	"background",
	"header",
	"whisper",
	"memo",
]);

function isRecursableBlock(block: DisplayedBlock): boolean {
	if (!block.complete) return true;
	if (block.name === "thinking") return false;
	const display = block.display;
	if (display === null) return true;
	if (display.kind === "hidden" || display.kind === "html") return false;
	if (display.component === "narration") return true;
	return !NARRATIVE_HIDDEN_COMPONENTS.has(display.component);
}

function collectParagraphsFromItems(
	items: readonly DisplayedContent[],
	state: { count: number },
	out: SpeakableParagraph[],
): void {
	for (const item of items) {
		if (item.kind === "text") {
			for (const match of item.text.matchAll(/[^\n]+/g)) {
				const trimmed = match[0].trim();
				if (trimmed.length === 0) continue;
				state.count += 1;
				out.push({
					paragraphIndex: state.count,
					text: trimmed,
				});
			}
			continue;
		}
		if (isRecursableBlock(item)) {
			collectParagraphsFromItems(item.content, state, out);
		}
	}
}

/**
 * 与 `FloorProse.tsx` 保持严格 1:1 一致的 1-based 段落提取器：
 * 跳过 `thinking`/`status`/`options`/`background`/`hidden` 等非正文块，
 * 仅对裸文本、`narration` 与未完成/原样块计数。
 */
export function extractSpeakableParagraphs(
	raw: string,
): readonly SpeakableParagraph[] {
	const displayed = toDisplayedBlocks(parseBlocks(raw));
	const out: SpeakableParagraph[] = [];
	collectParagraphsFromItems(displayed, { count: 0 }, out);
	return out;
}

function buildCharacterAliasIndex(
	entities: readonly Entity[],
): readonly CharacterAliasEntry[] {
	const entries: CharacterAliasEntry[] = [];
	const seen = new Set<string>();
	for (const entity of entities) {
		if (entity.kind !== "character") continue;
		const candidates = [entity.name, ...entity.aliases];
		for (const candidate of candidates) {
			const rawTerm = candidate.trim();
			const normTerm = normalizeEntityName(rawTerm);
			if (rawTerm.length === 0 || normTerm.length === 0) continue;
			const dedupeKey = `${entity.id}\u0000${normTerm}`;
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
			entries.push({
				entityId: entity.id,
				characterName: entity.name,
				rawTerm,
				normTerm,
			});
		}
	}
	entries.sort((left, right) => {
		if (right.rawTerm.length !== left.rawTerm.length) {
			return right.rawTerm.length - left.rawTerm.length;
		}
		return right.normTerm.length - left.normTerm.length;
	});
	return entries;
}

function findEarliestEntityInClause(
	clause: string,
	index: readonly CharacterAliasEntry[],
): MatchedSpeaker | null {
	const trimmed = clause.trim();
	if (trimmed.length === 0) return null;
	const normClause = normalizeEntityName(trimmed);
	let bestPos = Number.POSITIVE_INFINITY;
	let bestLen = -1;
	let bestMatch: MatchedSpeaker | null = null;

	for (const entry of index) {
		const rawPos = trimmed.indexOf(entry.rawTerm);
		if (rawPos >= 0) {
			if (
				rawPos < bestPos ||
				(rawPos === bestPos && entry.rawTerm.length > bestLen)
			) {
				bestPos = rawPos;
				bestLen = entry.rawTerm.length;
				bestMatch = {
					entityId: entry.entityId,
					characterName: entry.characterName,
				};
			}
			continue;
		}
		if (entry.normTerm.length >= 2 && normClause.includes(entry.normTerm)) {
			const normPos = normClause.indexOf(entry.normTerm);
			if (
				normPos < bestPos ||
				(normPos === bestPos && entry.normTerm.length > bestLen)
			) {
				bestPos = normPos;
				bestLen = entry.normTerm.length;
				bestMatch = {
					entityId: entry.entityId,
					characterName: entry.characterName,
				};
			}
		}
	}
	return bestMatch;
}

function matchSpeakerInFragment(
	fragment: string,
	index: readonly CharacterAliasEntry[],
): MatchedSpeaker | null {
	const clauses = fragment
		.split(/[，,；;。！？!?]+/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	for (let i = clauses.length - 1; i >= 0; i -= 1) {
		const clause = clauses[i];
		if (clause === undefined) continue;
		const hit = findEarliestEntityInClause(clause, index);
		if (hit !== null) return hit;
		if (PRONOUN_PREFIX_RE.test(clause)) {
			return null;
		}
	}
	return null;
}

function findDistinctMentionedEntities(
	text: string,
	index: readonly CharacterAliasEntry[],
): readonly MatchedSpeaker[] {
	const normText = normalizeEntityName(text);
	const found = new Map<string, MatchedSpeaker>();
	for (const entry of index) {
		if (found.has(entry.entityId)) continue;
		if (
			text.includes(entry.rawTerm) ||
			(entry.normTerm.length >= 2 && normText.includes(entry.normTerm))
		) {
			found.set(entry.entityId, {
				entityId: entry.entityId,
				characterName: entry.characterName,
			});
		}
	}
	return [...found.values()];
}

function isDialogueOpener(text: string): boolean {
	const trimmed = text.trimStart();
	return DIALOGUE_OPENERS.some((opener) => trimmed.startsWith(opener));
}

function hasDialogueContent(text: string): boolean {
	return isDialogueOpener(text) || DIALOGUE_QUOTE_CHAR_RE.test(text);
}

function detectExplicitPrefixSpeaker(
	text: string,
	index: readonly CharacterAliasEntry[],
): MatchedSpeaker | null {
	const colonMatch = SPEECH_PREFIX_COLON_RE.exec(text);
	if (colonMatch?.[1] !== undefined) {
		const hit = matchSpeakerInFragment(colonMatch[1], index);
		if (hit !== null) return hit;
	}
	const verbMatch = SPEECH_PREFIX_VERB_RE.exec(text);
	if (verbMatch?.[1] !== undefined) {
		const hit = matchSpeakerInFragment(verbMatch[1], index);
		if (hit !== null) return hit;
	}
	return null;
}

function detectTrailingQuoteSpeaker(
	text: string,
	index: readonly CharacterAliasEntry[],
): MatchedSpeaker | null {
	const closeMatch = /[」』”"’]/.exec(text);
	if (closeMatch === null) return null;
	const afterClose = text.slice(closeMatch.index + 1);
	const nextQuoteIndex = afterClose.search(/[「『“"‘]/);
	const segment =
		nextQuoteIndex >= 0 ? afterClose.slice(0, nextQuoteIndex) : afterClose;
	const trimmed = segment.trim();
	if (trimmed.length === 0) return null;
	return matchSpeakerInFragment(trimmed.slice(0, 40), index);
}

function recordRecentSpeaker(
	recentTwo: MatchedSpeaker[],
	speaker: MatchedSpeaker,
): void {
	const filtered = recentTwo.filter(
		(item) => item.entityId !== speaker.entityId,
	);
	filtered.push(speaker);
	recentTwo.splice(0, recentTwo.length, ...filtered.slice(-2));
}

/**
 * 零主模型开销的确定性段落发言归因器：
 * 结合角色实体/别名（`normalizeEntityName`）、中英文引号前缀/后置话语标签与邻近对话轮替推断。
 */
export function attributeFloorParagraphs(
	raw: string,
	entities: readonly Entity[],
): readonly TtsAttributedParagraph[] {
	const paragraphs = extractSpeakableParagraphs(raw);
	const index = buildCharacterAliasIndex(entities);

	let lastDialogueSpeaker: MatchedSpeaker | null = null;
	let lastDialogueParagraph = -10;
	let lastNarratorMentionedEntity: MatchedSpeaker | null = null;
	let consecutiveUnattributedQuotes = 0;
	const recentTwoSpeakers: MatchedSpeaker[] = [];

	return paragraphs.map((paragraph) => {
		const { paragraphIndex, text } = paragraph;
		const isDialogue = hasDialogueContent(text);

		if (!isDialogue) {
			consecutiveUnattributedQuotes = 0;
			const mentioned = findDistinctMentionedEntities(text, index);
			lastNarratorMentionedEntity =
				mentioned.length === 1 ? (mentioned[0] ?? null) : null;
			return {
				paragraphIndex,
				text,
				speakerKind: "narrator",
				speakerName: "旁白",
				entityId: null,
				isDialogue: false,
			};
		}

		// Rule A: 引号前显式说话人标签
		const prefixSpeaker = detectExplicitPrefixSpeaker(text, index);
		if (prefixSpeaker !== null) {
			lastDialogueSpeaker = prefixSpeaker;
			lastDialogueParagraph = paragraphIndex;
			lastNarratorMentionedEntity = null;
			consecutiveUnattributedQuotes = 0;
			recordRecentSpeaker(recentTwoSpeakers, prefixSpeaker);
			return {
				paragraphIndex,
				text,
				speakerKind: "character",
				speakerName: prefixSpeaker.characterName,
				entityId: prefixSpeaker.entityId,
				isDialogue: true,
			};
		}

		// Rule B: 引号后/插话说话人标签
		const trailingSpeaker = detectTrailingQuoteSpeaker(text, index);
		if (trailingSpeaker !== null) {
			lastDialogueSpeaker = trailingSpeaker;
			lastDialogueParagraph = paragraphIndex;
			lastNarratorMentionedEntity = null;
			consecutiveUnattributedQuotes = 0;
			recordRecentSpeaker(recentTwoSpeakers, trailingSpeaker);
			return {
				paragraphIndex,
				text,
				speakerKind: "character",
				speakerName: trailingSpeaker.characterName,
				entityId: trailingSpeaker.entityId,
				isDialogue: true,
			};
		}

		// Rule C: 无标签纯对话上下文指代延续 / 双人轮替
		let inferred: MatchedSpeaker | null = null;
		if (
			consecutiveUnattributedQuotes === 0 &&
			lastNarratorMentionedEntity !== null &&
			(lastDialogueSpeaker === null ||
				paragraphIndex - lastDialogueParagraph > 1 ||
				recentTwoSpeakers.length < 2)
		) {
			inferred = lastNarratorMentionedEntity;
		} else if (
			recentTwoSpeakers.length === 2 &&
			lastDialogueSpeaker !== null &&
			paragraphIndex - lastDialogueParagraph <= 3
		) {
			const [first, second] = recentTwoSpeakers;
			if (first !== undefined && second !== undefined) {
				inferred =
					lastDialogueSpeaker.entityId === first.entityId ? second : first;
			}
		} else if (
			lastDialogueSpeaker !== null &&
			paragraphIndex - lastDialogueParagraph <= 3
		) {
			inferred = lastDialogueSpeaker;
		} else if (lastNarratorMentionedEntity !== null) {
			inferred = lastNarratorMentionedEntity;
		}

		consecutiveUnattributedQuotes += 1;
		lastNarratorMentionedEntity = null;

		if (inferred !== null) {
			lastDialogueSpeaker = inferred;
			lastDialogueParagraph = paragraphIndex;
			recordRecentSpeaker(recentTwoSpeakers, inferred);
			return {
				paragraphIndex,
				text,
				speakerKind: "character",
				speakerName: inferred.characterName,
				entityId: inferred.entityId,
				isDialogue: true,
			};
		}

		return {
			paragraphIndex,
			text,
			speakerKind: "narrator",
			speakerName: "旁白",
			entityId: null,
			isDialogue: true,
		};
	});
}
