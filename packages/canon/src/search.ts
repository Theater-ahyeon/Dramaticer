import type { StoryStore } from "@dramaticer/core";
import { type CanonDbSource, canonStore } from "./canon-store.js";
import { resolveCanonCursor } from "./cursor.js";
import type {
	CanonChapterRecord,
	CanonCompiledEntityRecord,
	CanonEntityKind,
	CanonEntityRecord,
	CanonEventRecord,
} from "./types.js";

/** 原著检索默认返回条数与上限。 */
export const DEFAULT_CANON_SEARCH_LIMIT = 10;
export const MAX_CANON_SEARCH_LIMIT = 50;

export interface CanonSearchEntitySummary {
	readonly name: string;
	readonly kind: CanonEntityKind;
	readonly aliases: readonly string[];
}

export interface CanonParagraphMatchedEntity extends CanonSearchEntitySummary {
	/** 命中的标准名或别名（供界面提示召回依据）。 */
	readonly matchedVia: string;
}

export interface CanonParagraphSearchHit {
	readonly bookId: string;
	readonly chapterId: string;
	readonly chapterOrdinal: number;
	readonly chapterTitle: string;
	readonly volumeTitle: string | null;
	/** 1-based 自然段序号。 */
	readonly paragraphIndex: number;
	/** 完整不截断的自然段原文。 */
	readonly paragraph: string;
	/** 规范化出处标签，例如「第 1 章《初入山门》第 3 段」。 */
	readonly citation: string;
	readonly matchedTerms: readonly string[];
	readonly matchedEntities: readonly CanonParagraphMatchedEntity[];
	readonly score: number;
}

export interface CanonParagraphSearchResult {
	readonly bookId: string;
	readonly query: string;
	readonly expandedTerms: readonly string[];
	readonly matchedEntities: readonly CanonSearchEntitySummary[];
	readonly hits: readonly CanonParagraphSearchHit[];
	readonly totalHits: number;
}

export interface CanonParagraphSearchOptions {
	/** 防剧透上限章节（含）；不传时搜索全书。 */
	readonly upToChapter?: number;
	/** 最多返回条数（1–50，默认 10）。 */
	readonly limit?: number;
}

export interface CanonStorySearchOptions {
	/** 可选锚点楼层；默认取当前故事 head。 */
	readonly nodeId?: string | null;
	/** 最多返回条数（1–50，默认 10）。 */
	readonly limit?: number;
}

export interface CanonSearchEntitySource {
	readonly name: string;
	readonly kind: CanonEntityKind;
	readonly aliases: readonly string[];
	readonly firstChapterOrdinal: number;
}

export interface CanonInMemorySearchInput {
	readonly bookId: string;
	readonly query: string;
	readonly chapters: readonly CanonChapterRecord[];
	readonly entities: readonly CanonSearchEntitySource[];
	readonly events?: readonly CanonEventRecord[];
	readonly upToChapter?: number;
	readonly limit?: number;
}

const TOKEN_SPLIT_RE =
	/[\s,，。、；;：:!?！？"'“”‘’「」『』（）()【】[\]—\-·]+/;

export function normalizeCanonLookupKey(value: string): string {
	return value.normalize("NFKC").trim().replace(/\s+/g, "").toLocaleLowerCase();
}

function clampSearchLimit(limit: number | undefined): number {
	if (limit === undefined) return DEFAULT_CANON_SEARCH_LIMIT;
	if (!Number.isInteger(limit) || limit < 1) {
		throw new Error(`检索条数必须是 1 到 ${MAX_CANON_SEARCH_LIMIT} 之间的整数`);
	}
	return Math.min(limit, MAX_CANON_SEARCH_LIMIT);
}

function splitQueryTokens(query: string): string[] {
	const trimmed = query.trim();
	if (trimmed.length === 0) return [];
	const parts = trimmed
		.split(TOKEN_SPLIT_RE)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	return [...new Set(parts.length > 0 ? parts : [trimmed])];
}

function termMatchesQuery(
	termNorm: string,
	queryNorm: string,
	tokenNorms: readonly string[],
): boolean {
	if (termNorm.length === 0) return false;
	if (termNorm === queryNorm) return true;
	if (termNorm.length >= 2 && queryNorm.includes(termNorm)) return true;
	for (const token of tokenNorms) {
		if (token === termNorm) return true;
		if (token.length >= 2 && termNorm.includes(token)) return true;
		if (termNorm.length >= 2 && token.includes(termNorm)) return true;
	}
	return false;
}

interface ResolvedEntityIndex {
	readonly matchedEntities: readonly CanonSearchEntitySummary[];
	readonly expandedTerms: readonly string[];
	readonly termToEntities: ReadonlyMap<
		string,
		readonly CanonSearchEntitySummary[]
	>;
	readonly canonicalSet: ReadonlySet<string>;
}

/**
 * 依据汇编/抽取实体名册展开查询：命中任一标准名或别名时，同时纳入标准名与全部别名。
 * 若给出 `upToChapter`，仅使用首章 `<= upToChapter` 的实体，严防剧透泄漏。
 */
export function expandCanonQueryWithAliases(
	query: string,
	entities: readonly CanonSearchEntitySource[],
	upToChapter?: number,
): ResolvedEntityIndex {
	const queryTrimmed = query.trim();
	const queryNorm = normalizeCanonLookupKey(queryTrimmed);
	const tokens = splitQueryTokens(queryTrimmed);
	const tokenNorms = tokens
		.map((token) => normalizeCanonLookupKey(token))
		.filter((token) => token.length > 0);

	const expandedOrder: string[] = [];
	const expandedNormSeen = new Set<string>();
	const addExpandedTerm = (raw: string): void => {
		const trimmed = raw.trim();
		const norm = normalizeCanonLookupKey(trimmed);
		if (norm.length === 0 || expandedNormSeen.has(norm)) return;
		expandedNormSeen.add(norm);
		expandedOrder.push(trimmed);
	};

	if (queryTrimmed.length > 0) addExpandedTerm(queryTrimmed);
	for (const token of tokens) addExpandedTerm(token);

	const matchedEntities: CanonSearchEntitySummary[] = [];
	const matchedEntityNames = new Set<string>();
	const termToEntities = new Map<string, CanonSearchEntitySummary[]>();
	const canonicalSet = new Set<string>();

	const registerTermEntity = (
		term: string,
		entity: CanonSearchEntitySummary,
	): void => {
		const norm = normalizeCanonLookupKey(term);
		if (norm.length === 0) return;
		const list = termToEntities.get(norm) ?? [];
		if (!list.some((item) => item.name === entity.name)) {
			list.push(entity);
			termToEntities.set(norm, list);
		}
	};

	for (const entity of entities) {
		if (upToChapter !== undefined && entity.firstChapterOrdinal > upToChapter) {
			continue;
		}
		const nameNorm = normalizeCanonLookupKey(entity.name);
		if (nameNorm.length === 0 || matchedEntityNames.has(nameNorm)) continue;
		const aliasList = entity.aliases
			.map((alias) => alias.trim())
			.filter((alias) => alias.length > 0);
		const candidates = [entity.name, ...aliasList];
		const matched = candidates.some((candidate) =>
			termMatchesQuery(
				normalizeCanonLookupKey(candidate),
				queryNorm,
				tokenNorms,
			),
		);
		if (!matched) continue;
		matchedEntityNames.add(nameNorm);
		const summary: CanonSearchEntitySummary = {
			name: entity.name,
			kind: entity.kind,
			aliases: aliasList,
		};
		matchedEntities.push(summary);
		canonicalSet.add(nameNorm);
		addExpandedTerm(entity.name);
		registerTermEntity(entity.name, summary);
		for (const alias of aliasList) {
			addExpandedTerm(alias);
			registerTermEntity(alias, summary);
		}
	}

	return {
		matchedEntities,
		expandedTerms: expandedOrder,
		termToEntities,
		canonicalSet,
	};
}

export function formatCanonParagraphCitation(
	chapterOrdinal: number,
	chapterTitle: string,
	paragraphIndex: number,
): string {
	const title = chapterTitle.trim();
	return title.length > 0
		? `第 ${chapterOrdinal} 章《${title}》第 ${paragraphIndex} 段`
		: `第 ${chapterOrdinal} 章 第 ${paragraphIndex} 段`;
}

function matchEntitiesOnEvent(
	event: CanonEventRecord,
	matchedEntities: readonly CanonSearchEntitySummary[],
	termToEntities: ReadonlyMap<string, readonly CanonSearchEntitySummary[]>,
): readonly CanonParagraphMatchedEntity[] {
	if (matchedEntities.length === 0) return [];
	const hits: CanonParagraphMatchedEntity[] = [];
	const seen = new Set<string>();
	const probe = (rawName: string | null): void => {
		if (rawName === null || rawName.trim().length === 0) return;
		const norm = normalizeCanonLookupKey(rawName);
		const entities = termToEntities.get(norm);
		if (entities === undefined) return;
		for (const entity of entities) {
			if (seen.has(entity.name)) continue;
			seen.add(entity.name);
			hits.push({ ...entity, matchedVia: rawName.trim() });
		}
	};
	for (const participant of event.participants) probe(participant);
	probe(event.location);
	return hits;
}

/**
 * 纯内存别名感知整段检索：始终返回完整不截断的自然段原文与章节/段落出处。
 */
export function searchCanonParagraphsInMemory(
	input: CanonInMemorySearchInput,
): CanonParagraphSearchResult {
	const query = input.query.trim();
	const limit = clampSearchLimit(input.limit);
	if (query.length === 0) {
		return {
			bookId: input.bookId,
			query: "",
			expandedTerms: [],
			matchedEntities: [],
			hits: [],
			totalHits: 0,
		};
	}

	const upToChapter = input.upToChapter;
	if (
		upToChapter !== undefined &&
		(!Number.isInteger(upToChapter) || upToChapter < 1)
	) {
		throw new Error("截止章节必须是正整数");
	}

	const index = expandCanonQueryWithAliases(query, input.entities, upToChapter);
	const queryNorm = normalizeCanonLookupKey(query);
	const tokenNorms = new Set(
		splitQueryTokens(query)
			.map((token) => normalizeCanonLookupKey(token))
			.filter((token) => token.length > 0),
	);
	const searchEntries = index.expandedTerms
		.map((term) => ({ term, norm: normalizeCanonLookupKey(term) }))
		.filter((entry) => entry.norm.length > 0);

	const eventsByChapter = new Map<string, CanonEventRecord[]>();
	if (input.events !== undefined && index.matchedEntities.length > 0) {
		for (const event of input.events) {
			if (upToChapter !== undefined && event.chapterOrdinal > upToChapter) {
				continue;
			}
			const list = eventsByChapter.get(event.chapterId) ?? [];
			list.push(event);
			eventsByChapter.set(event.chapterId, list);
		}
	}

	const allHits: CanonParagraphSearchHit[] = [];
	const chapters = [...input.chapters]
		.filter(
			(chapter) => upToChapter === undefined || chapter.ordinal <= upToChapter,
		)
		.sort((left, right) => left.ordinal - right.ordinal);

	for (const chapter of chapters) {
		const chapterEvents = eventsByChapter.get(chapter.id) ?? [];
		for (let idx = 0; idx < chapter.paragraphs.length; idx += 1) {
			const paragraph = chapter.paragraphs[idx];
			if (paragraph === undefined || paragraph.trim().length === 0) continue;
			const paragraphIndex = idx + 1;
			const paraNorm = normalizeCanonLookupKey(paragraph);

			const matchedTerms: string[] = [];
			const matchedTermNorms = new Set<string>();
			const entityMap = new Map<string, CanonParagraphMatchedEntity>();
			let score = 0;

			for (const entry of searchEntries) {
				if (!paraNorm.includes(entry.norm)) continue;
				if (!matchedTermNorms.has(entry.norm)) {
					matchedTermNorms.add(entry.norm);
					matchedTerms.push(entry.term);
				}
				if (entry.norm === queryNorm) {
					score += 10;
				} else if (index.canonicalSet.has(entry.norm)) {
					score += 8;
				} else if (index.termToEntities.has(entry.norm)) {
					score += 7;
				} else if (tokenNorms.has(entry.norm)) {
					score += 4;
				}
				const owners = index.termToEntities.get(entry.norm);
				if (owners !== undefined) {
					for (const owner of owners) {
						if (!entityMap.has(owner.name)) {
							entityMap.set(owner.name, { ...owner, matchedVia: entry.term });
						}
					}
				}
			}

			for (const event of chapterEvents) {
				if (
					paragraphIndex < event.paragraphStart ||
					paragraphIndex > event.paragraphEnd
				) {
					continue;
				}
				const viaEvent = matchEntitiesOnEvent(
					event,
					index.matchedEntities,
					index.termToEntities,
				);
				if (viaEvent.length === 0) continue;
				score += 2;
				for (const item of viaEvent) {
					if (!entityMap.has(item.name)) {
						entityMap.set(item.name, item);
					}
				}
			}

			if (score <= 0) continue;
			allHits.push({
				bookId: input.bookId,
				chapterId: chapter.id,
				chapterOrdinal: chapter.ordinal,
				chapterTitle: chapter.title,
				volumeTitle: chapter.volumeTitle,
				paragraphIndex,
				paragraph,
				citation: formatCanonParagraphCitation(
					chapter.ordinal,
					chapter.title,
					paragraphIndex,
				),
				matchedTerms,
				matchedEntities: [...entityMap.values()],
				score,
			});
		}
	}

	allHits.sort(
		(left, right) =>
			right.score - left.score ||
			left.chapterOrdinal - right.chapterOrdinal ||
			left.paragraphIndex - right.paragraphIndex,
	);

	return {
		bookId: input.bookId,
		query,
		expandedTerms: index.expandedTerms,
		matchedEntities: index.matchedEntities,
		hits: allHits.slice(0, limit),
		totalHits: allHits.length,
	};
}

function loadBookSearchEntities(
	store: CanonDbSource,
	bookId: string,
): readonly (CanonCompiledEntityRecord | CanonEntityRecord)[] {
	const db = canonStore(store);
	const compiled = db.listCanonCompiledEntities(bookId);
	return compiled.length > 0 ? compiled : db.listCanonEntities(bookId);
}

/**
 * 原著别名感知整段检索：复用汇编结果中的实体别名，返回完整不截断的自然段及章节/段落出处。
 */
export function searchCanonParagraphs(
	store: CanonDbSource,
	bookId: string,
	query: string,
	options: CanonParagraphSearchOptions = {},
): CanonParagraphSearchResult {
	const db = canonStore(store);
	const book = db.getCanonBook(bookId);
	if (book === null) {
		throw new Error(`原著 ${bookId} 不存在`);
	}
	if (!book.hasText) {
		return {
			bookId,
			query: query.trim(),
			expandedTerms: [],
			matchedEntities: [],
			hits: [],
			totalHits: 0,
		};
	}
	return searchCanonParagraphsInMemory({
		bookId,
		query,
		chapters: db.listCanonChapterRecords(bookId),
		entities: loadBookSearchEntities(store, bookId),
		events: db.listCanonEvents(bookId),
		upToChapter: options.upToChapter,
		limit: options.limit,
	});
}

/**
 * 故事上下文下的原著别名感知整段检索：未开启全书剧透时自动按当前游标章节防剧透截断。
 */
export function searchStoryCanonParagraphs(
	store: StoryStore,
	storyId: string,
	query: string,
	options: CanonStorySearchOptions = {},
): CanonParagraphSearchResult | null {
	const db = canonStore(store);
	const binding = db.getStoryCanonBinding(storyId);
	if (binding === null) return null;
	const targetNodeId =
		options.nodeId === undefined
			? (store.getHead(storyId)?.id ?? null)
			: options.nodeId;
	const resolved = resolveCanonCursor(store, storyId, targetNodeId);
	const upToChapter = binding.allowFullBookSpoilers
		? undefined
		: (resolved?.chapterOrdinal ?? binding.startChapterOrdinal);
	return searchCanonParagraphs(store, binding.bookId, query, {
		upToChapter,
		limit: options.limit,
	});
}
