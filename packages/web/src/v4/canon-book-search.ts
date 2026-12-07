import type {
	CanonChapterExtractionRecord,
	CanonChapterRecord,
} from "@dramaticer/protocol";

export const CHAPTER_STATUS_LABELS: Readonly<
	Record<CanonChapterExtractionRecord["status"], string>
> = {
	pending: "待抽取",
	running: "抽取中",
	done: "已完成",
	failed: "失败",
};

export const EXTRACTION_STATUS_LABELS: Readonly<Record<string, string>> = {
	idle: "未开始",
	running: "抽取中",
	paused: "已暂停",
	done: "已完成",
	failed: "有失败章",
};

export const MAX_CANON_STYLE_EXEMPLARS = 3;
export const MAX_CANON_STYLE_EXEMPLAR_CHARS = 1_200;

export interface CanonExemplarItem {
	readonly key: string;
	readonly chapterOrdinal: number;
	readonly chapterTitle: string;
	readonly paragraphIndex: number;
	readonly text: string;
}

export interface CanonAliasEntityRef {
	readonly name: string;
	readonly aliases: readonly string[];
}

export interface CanonBookSearchMatch {
	readonly chapterId: string;
	readonly chapterOrdinal: number;
	readonly chapterTitle: string;
	readonly paragraphIndex: number;
	/** 完整不截断的自然段原文。 */
	readonly paragraph: string;
	readonly citation: string;
	readonly matchedTerms: readonly string[];
	readonly matchedEntities: readonly CanonAliasEntityRef[];
}

const CANON_SEARCH_SPLIT_RE =
	/[\s,，。、；;：:!?！？"'“”‘’「」『』（）()【】[\]—\-·]+/;

function normalizeCanonTerm(value: string): string {
	return value.normalize("NFKC").trim().replace(/\s+/g, "").toLocaleLowerCase();
}

/** 根据汇编/抽取实体名册展开查询别名：命中标准名或任一别名时双向召回。 */
export function expandCanonAliasesForBook(
	query: string,
	entities: readonly CanonAliasEntityRef[],
): {
	readonly terms: readonly string[];
	readonly matchedEntities: readonly CanonAliasEntityRef[];
} {
	const trimmed = query.trim();
	const queryNorm = normalizeCanonTerm(trimmed);
	if (queryNorm.length === 0) {
		return { terms: [], matchedEntities: [] };
	}
	const rawTokens = trimmed
		.split(CANON_SEARCH_SPLIT_RE)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	const tokens = rawTokens.length > 0 ? rawTokens : [trimmed];
	const tokenNorms = tokens
		.map((token) => normalizeCanonTerm(token))
		.filter((token) => token.length > 0);

	const terms: string[] = [];
	const seenTerms = new Set<string>();
	const addTerm = (term: string): void => {
		const clean = term.trim();
		const norm = normalizeCanonTerm(clean);
		if (norm.length === 0 || seenTerms.has(norm)) return;
		seenTerms.add(norm);
		terms.push(clean);
	};
	addTerm(trimmed);
	for (const token of tokens) addTerm(token);

	const matchedEntities: CanonAliasEntityRef[] = [];
	const seenEntities = new Set<string>();
	for (const entity of entities) {
		const nameNorm = normalizeCanonTerm(entity.name);
		if (nameNorm.length === 0 || seenEntities.has(nameNorm)) continue;
		const aliases = entity.aliases
			.map((alias) => alias.trim())
			.filter((alias) => alias.length > 0);
		const candidates = [entity.name, ...aliases];
		const hit = candidates.some((candidate) => {
			const norm = normalizeCanonTerm(candidate);
			if (norm.length === 0) return false;
			if (norm === queryNorm) return true;
			if (norm.length >= 2 && queryNorm.includes(norm)) return true;
			return tokenNorms.some(
				(token) =>
					token === norm ||
					(token.length >= 2 && norm.includes(token)) ||
					(norm.length >= 2 && token.includes(norm)),
			);
		});
		if (!hit) continue;
		seenEntities.add(nameNorm);
		matchedEntities.push({ name: entity.name, aliases });
		addTerm(entity.name);
		for (const alias of aliases) addTerm(alias);
	}
	return { terms, matchedEntities };
}

/** 在已加载的原著章节中执行别名感知整段检索，返回完整不截断自然段与章节/段落出处。 */
export function searchCanonChapterParagraphs(input: {
	readonly query: string;
	readonly chapters: readonly {
		readonly id: string;
		readonly ordinal: number;
		readonly title: string;
		readonly paragraphs: readonly string[];
	}[];
	readonly entities: readonly CanonAliasEntityRef[];
	readonly limit?: number;
}): {
	readonly matchedEntities: readonly CanonAliasEntityRef[];
	readonly hits: readonly CanonBookSearchMatch[];
} {
	const trimmed = input.query.trim();
	if (trimmed.length === 0) return { matchedEntities: [], hits: [] };
	const { terms, matchedEntities } = expandCanonAliasesForBook(
		trimmed,
		input.entities,
	);
	const termEntries = terms
		.map((term) => ({ term, norm: normalizeCanonTerm(term) }))
		.filter((entry) => entry.norm.length > 0);
	const entityTerms = matchedEntities.map((entity) => ({
		entity,
		norms: new Set(
			[entity.name, ...entity.aliases]
				.map((item) => normalizeCanonTerm(item))
				.filter((item) => item.length > 0),
		),
	}));
	const limit = input.limit ?? 30;
	const hits: CanonBookSearchMatch[] = [];
	const sortedChapters = [...input.chapters].sort(
		(left, right) => left.ordinal - right.ordinal,
	);
	for (const chapter of sortedChapters) {
		for (let idx = 0; idx < chapter.paragraphs.length; idx += 1) {
			const paragraph = chapter.paragraphs[idx];
			if (paragraph === undefined || paragraph.trim().length === 0) continue;
			const paraNorm = normalizeCanonTerm(paragraph);
			const matchedTerms: string[] = [];
			const hitNorms = new Set<string>();
			for (const entry of termEntries) {
				if (!paraNorm.includes(entry.norm)) continue;
				if (!hitNorms.has(entry.norm)) {
					hitNorms.add(entry.norm);
					matchedTerms.push(entry.term);
				}
			}
			if (matchedTerms.length === 0) continue;
			const hitEntities = entityTerms
				.filter((item) => [...hitNorms].some((norm) => item.norms.has(norm)))
				.map((item) => item.entity);
			const paragraphIndex = idx + 1;
			hits.push({
				chapterId: chapter.id,
				chapterOrdinal: chapter.ordinal,
				chapterTitle: chapter.title,
				paragraphIndex,
				paragraph,
				citation: `第 ${chapter.ordinal} 章《${chapter.title}》第 ${paragraphIndex} 段`,
				matchedTerms,
				matchedEntities: hitEntities,
			});
			if (hits.length >= limit) {
				return { matchedEntities, hits };
			}
		}
	}
	return { matchedEntities, hits };
}

/** 从指定章节挑选 1–3 段代表性自然段（优先长度适中、自动去重）。 */
export function pickRepresentativeCanonParagraphs(
	chapter: {
		readonly ordinal: number;
		readonly title: string;
		readonly paragraphs: readonly string[];
	},
	maxCount = MAX_CANON_STYLE_EXEMPLARS,
): readonly CanonExemplarItem[] {
	const indexed = chapter.paragraphs
		.map((raw, idx) => ({
			paragraphIndex: idx + 1,
			text: raw.trim().slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS),
		}))
		.filter((item) => item.text.length > 0);
	const ideal = indexed.filter(
		(item) => item.text.length >= 60 && item.text.length <= 600,
	);
	const pool = ideal.length > 0 ? ideal : indexed;
	const picked: CanonExemplarItem[] = [];
	const seenText = new Set<string>();
	for (const item of pool) {
		if (seenText.has(item.text)) continue;
		seenText.add(item.text);
		picked.push({
			key: `${chapter.ordinal}:${item.paragraphIndex}`,
			chapterOrdinal: chapter.ordinal,
			chapterTitle: chapter.title,
			paragraphIndex: item.paragraphIndex,
			text: item.text,
		});
		if (picked.length >= maxCount) break;
	}
	return picked;
}

/** 合并并去重文风示范列表（最多保留 3 段，自动裁剪超长段落）。 */
export function mergeStyleExemplars(
	existing: readonly string[],
	incoming: readonly string[],
	maxCount = MAX_CANON_STYLE_EXEMPLARS,
): {
	readonly next: readonly string[];
	readonly addedCount: number;
	readonly duplicateCount: number;
	readonly trimmedCount: number;
} {
	const existingClean: string[] = [];
	const seen = new Set<string>();
	for (const raw of existing) {
		const clean = raw.trim().slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
		if (clean.length === 0 || seen.has(clean)) continue;
		seen.add(clean);
		existingClean.push(clean);
	}
	const newUnique: string[] = [];
	let duplicateCount = 0;
	for (const raw of incoming) {
		const clean = raw.trim().slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
		if (clean.length === 0) continue;
		if (seen.has(clean)) {
			duplicateCount += 1;
			continue;
		}
		seen.add(clean);
		newUnique.push(clean);
	}
	const combined = [...existingClean, ...newUnique];
	const trimmedCount = Math.max(0, combined.length - maxCount);
	const next = trimmedCount > 0 ? combined.slice(-maxCount) : combined;
	return {
		next,
		addedCount: newUnique.length,
		duplicateCount,
		trimmedCount,
	};
}

/** 切换单段文风示范的选中状态，超上限时返回提示语。 */
export function toggleCanonExemplarItem(
	current: readonly CanonExemplarItem[],
	item: CanonExemplarItem,
): {
	readonly next: readonly CanonExemplarItem[];
	readonly notice?: string;
} {
	const normalizedText = item.text
		.trim()
		.slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
	if (normalizedText.length === 0) return { next: current };
	const exists = current.some(
		(existing) => existing.key === item.key || existing.text === normalizedText,
	);
	if (exists) {
		return {
			next: current.filter(
				(existing) =>
					existing.key !== item.key && existing.text !== normalizedText,
			),
		};
	}
	if (current.length >= MAX_CANON_STYLE_EXEMPLARS) {
		return {
			next: current,
			notice: `最多同时挑选 ${MAX_CANON_STYLE_EXEMPLARS} 段文风示范，请先移除已有片段`,
		};
	}
	return { next: [...current, { ...item, text: normalizedText }] };
}

/** 从当前章节自动补充/替换代表性文风示范，返回更新后的列表与提示语。 */
export function autoPickCanonExemplars(
	current: readonly CanonExemplarItem[],
	activeChapter: CanonChapterRecord | null,
): {
	readonly next: readonly CanonExemplarItem[];
	readonly notice: string;
} {
	if (activeChapter === null || activeChapter.paragraphs.length === 0) {
		return { next: current, notice: "请先打开包含正文段落的章节" };
	}
	const remaining = MAX_CANON_STYLE_EXEMPLARS - current.length;
	const candidates = pickRepresentativeCanonParagraphs(
		activeChapter,
		MAX_CANON_STYLE_EXEMPLARS,
	);
	if (candidates.length === 0) {
		return { next: current, notice: "当前章节没有可摘录的正文段落" };
	}
	if (remaining <= 0) {
		return {
			next: candidates,
			notice: `已从第 ${activeChapter.ordinal} 章重新挑选 ${candidates.length} 段代表文段`,
		};
	}
	const existingText = new Set(current.map((item) => item.text));
	const additions = candidates
		.filter((item) => !existingText.has(item.text))
		.slice(0, remaining);
	if (additions.length === 0) {
		return { next: current, notice: "本章节代表文段已在摘录列表中（已去重）" };
	}
	return {
		next: [...current, ...additions],
		notice: `已从第 ${activeChapter.ordinal} 章自动挑选 ${additions.length} 段代表文段`,
	};
}

function canonExemplarDraftStorageKey(bookId: string): string {
	return `dramaticer.canonExemplars:${bookId}`;
}

function isCanonExemplarItem(item: unknown): item is CanonExemplarItem {
	if (typeof item !== "object" || item === null) return false;
	return (
		"key" in item &&
		typeof item.key === "string" &&
		"chapterOrdinal" in item &&
		typeof item.chapterOrdinal === "number" &&
		"chapterTitle" in item &&
		typeof item.chapterTitle === "string" &&
		"paragraphIndex" in item &&
		typeof item.paragraphIndex === "number" &&
		"text" in item &&
		typeof item.text === "string"
	);
}

export function loadCanonExemplarDraft(
	bookId: string,
): readonly CanonExemplarItem[] {
	if (typeof localStorage === "undefined" || bookId.trim() === "") return [];
	try {
		const raw = localStorage.getItem(canonExemplarDraftStorageKey(bookId));
		if (raw === null) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter(isCanonExemplarItem)
			.slice(0, MAX_CANON_STYLE_EXEMPLARS);
	} catch {
		return [];
	}
}

export function saveCanonExemplarDraft(
	bookId: string,
	items: readonly CanonExemplarItem[],
): void {
	if (typeof localStorage === "undefined" || bookId.trim() === "") return;
	try {
		if (items.length === 0) {
			localStorage.removeItem(canonExemplarDraftStorageKey(bookId));
		} else {
			localStorage.setItem(
				canonExemplarDraftStorageKey(bookId),
				JSON.stringify(items.slice(0, MAX_CANON_STYLE_EXEMPLARS)),
			);
		}
	} catch {
		// 隐私模式下忽略本地草稿持久化
	}
}
