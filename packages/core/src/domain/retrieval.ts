export interface ChunkTextOptions {
	/** 每块的最大字符数（按 Unicode 码点计）。 */
	readonly maxChars?: number;
	/** 相邻块的重复字符数。 */
	readonly overlapChars?: number;
}

export interface ParentChunkOptions extends ChunkTextOptions {
	/** 父段的最大字符数；单个段落超过它时整楼退化成一个父段。 */
	readonly parentMaxChars?: number;
}

/** 一个小块以及它所属的父段。 */
export interface ParentChunkText {
	/** 父段在楼层内的序号，从 0 开始。 */
	readonly parentOrdinal: number;
	/** 命中后注入的父段文本。 */
	readonly parentText: string;
	/** 写进全文索引的小块文本。 */
	readonly text: string;
}

const CHUNK_DEFAULTS = {
	maxChars: 400,
	overlapChars: 80,
	parentMaxChars: 1200,
	minQueryChars: 2,
	minTrigramChars: 3,
} as const;

/** 索引策略：固定窗口是旧行为，父子分块检索小块并注入父段。 */
export type ChunkStrategy = "fixed" | "parent-child";

export const DEFAULT_CHUNK_STRATEGY: ChunkStrategy = "parent-child";

export function isChunkStrategy(value: unknown): value is ChunkStrategy {
	return value === "fixed" || value === "parent-child";
}

/**
 * 把一段文本切成固定长度的窗口，用于 BM25 基线。
 * 按码点切分，避免把代理对（emoji 等）拆成两半。
 */
export function chunkText(
	text: string,
	options: ChunkTextOptions = {},
): string[] {
	if (typeof text !== "string") {
		throw new Error("待分块的文本必须是字符串");
	}
	const maxChars = options.maxChars ?? CHUNK_DEFAULTS.maxChars;
	const overlapChars = options.overlapChars ?? CHUNK_DEFAULTS.overlapChars;
	if (!Number.isInteger(maxChars) || maxChars < 3) {
		throw new Error("分块长度必须是不小于 3 的整数");
	}
	if (
		!Number.isInteger(overlapChars) ||
		overlapChars < 0 ||
		overlapChars >= maxChars
	) {
		throw new Error("分块重叠必须是不小于 0、且小于分块长度的整数");
	}

	const chars = [...text.replaceAll("\r\n", "\n")];
	if (chars.length === 0) return [];
	if (chars.length <= maxChars) {
		const single = chars.join("").trim();
		return single === "" ? [] : [single];
	}

	const chunks: string[] = [];
	const step = maxChars - overlapChars;
	for (let start = 0; start < chars.length; start += step) {
		const end = Math.min(start + maxChars, chars.length);
		const chunk = chars.slice(start, end).join("").trim();
		if (chunk !== "") chunks.push(chunk);
		if (end === chars.length) break;
	}
	return chunks;
}

/**
 * 按段落边界切出父段，再在每个父段里切小块供全文检索。
 * 单个段落超过父段上限时无法保持段落完整，整楼退化成一个父段。
 */
export function chunkTextByParent(
	text: string,
	options: ParentChunkOptions = {},
): ParentChunkText[] {
	const parentMaxChars =
		options.parentMaxChars ?? CHUNK_DEFAULTS.parentMaxChars;
	if (!Number.isInteger(parentMaxChars) || parentMaxChars < 3) {
		throw new Error("父段长度必须是不小于 3 的整数");
	}
	const normalized = text.replaceAll("\r\n", "\n").trim();
	if (normalized === "") return [];
	const paragraphs = normalized
		.split(/\n+/)
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph !== "");
	if (paragraphs.some((paragraph) => [...paragraph].length > parentMaxChars)) {
		return chunkText(normalized, options).map((chunk) => ({
			parentOrdinal: 0,
			parentText: normalized,
			text: chunk,
		}));
	}
	const parents: string[] = [];
	let current = "";
	for (const paragraph of paragraphs) {
		if (current === "") {
			current = paragraph;
			continue;
		}
		if ([...current].length + 1 + [...paragraph].length <= parentMaxChars) {
			current = `${current}\n${paragraph}`;
		} else {
			parents.push(current);
			current = paragraph;
		}
	}
	if (current !== "") parents.push(current);
	return parents.flatMap((parentText, parentOrdinal) =>
		chunkText(parentText, options).map((chunk) => ({
			parentOrdinal,
			parentText,
			text: chunk,
		})),
	);
}

/**
 * 写入索引和构造查询共用的规范化：先做 NFKC，再去掉标点、符号和空白。
 * 两侧必须一致，否则全角字符与标点会把同一个词切成不同的三字窗口。
 */
export function normalizeRetrievalText(text: string): string {
	if (typeof text !== "string") {
		throw new Error("检索文本必须是字符串");
	}
	return text.normalize("NFKC").replace(/[\p{P}\p{S}\s]/gu, "");
}

const MAX_FTS_QUERY_TERMS = 16;

function sampleQueryTerms(
	terms: readonly string[],
	maxTerms = MAX_FTS_QUERY_TERMS,
): string[] {
	if (terms.length <= maxTerms) return [...terms];
	const sampled: string[] = [];
	const step = (terms.length - 1) / (maxTerms - 1);
	for (let i = 0; i < maxTerms; i += 1) {
		const term = terms[Math.round(i * step)];
		if (term !== undefined) sampled.push(term);
	}
	return sampled;
}

/**
 * 把检索文本转成 FTS5 trigram 查询：规范化后取最多 16 个均匀采样的三字窗口，用 OR 连接，
 * 避免长输入生成百项 OR 子句拖慢 FTS5。少于三个字符时返回 null。
 */
export function buildTrigramQuery(text: string): string | null {
	const chars = [...normalizeRetrievalText(text)];
	if (chars.length < CHUNK_DEFAULTS.minTrigramChars) return null;
	const grams = new Set<string>();
	for (
		let start = 0;
		start + CHUNK_DEFAULTS.minTrigramChars <= chars.length;
		start++
	) {
		grams.add(
			chars.slice(start, start + CHUNK_DEFAULTS.minTrigramChars).join(""),
		);
	}
	return sampleQueryTerms([...grams])
		.map((gram) => `"${gram.replaceAll('"', '""')}"`)
		.join(" OR ");
}

const HAN_CHAR_RE = /\p{Script=Han}/u;

/**
 * 提取连续汉字二元组（bigram），解决 FTS5 trigram 对 2 字中文人名/专有名词无法索引的问题。
 */
export function extractCjkBigrams(text: string): readonly string[] {
	const chars = [...normalizeRetrievalText(text)];
	if (chars.length < CHUNK_DEFAULTS.minQueryChars) return [];
	const grams: string[] = [];
	const seen = new Set<string>();
	for (let i = 0; i + 1 < chars.length; i += 1) {
		const left = chars[i] ?? "";
		const right = chars[i + 1] ?? "";
		if (!HAN_CHAR_RE.test(left) || !HAN_CHAR_RE.test(right)) continue;
		const gram = `${left}${right}`;
		if (seen.has(gram)) continue;
		seen.add(gram);
		grams.push(gram);
	}
	return grams;
}

export interface RetrievalQueryPlan {
	readonly trigramQuery: string | null;
	readonly bigramQuery: string | null;
}

/** 构造混合检索查询计划：3+ 字符走 trigram，2+ 汉字走 bigram 精确召回。 */
export function buildRetrievalQuery(text: string): RetrievalQueryPlan | null {
	const normalized = normalizeRetrievalText(text);
	const chars = [...normalized];
	if (chars.length < CHUNK_DEFAULTS.minQueryChars) return null;
	const trigramQuery = buildTrigramQuery(normalized);
	const bigrams = sampleQueryTerms(extractCjkBigrams(normalized));
	const bigramQuery =
		bigrams.length > 0
			? bigrams.map((gram) => `"${gram.replaceAll('"', '""')}"`).join(" OR ")
			: null;
	if (trigramQuery === null && bigramQuery === null) return null;
	return { trigramQuery, bigramQuery };
}

export type RetrievalKind = "chunk" | "event";

/** 参与排名融合的每一路。 */
export type RetrievalRoute = "bm25" | "vector" | "entity" | "event" | "recent";

/** 每一路在 RRF 融合里的权重；没有写出的路按 1 计算。 */
export type RetrievalRouteWeights = Partial<Record<RetrievalRoute, number>>;

/** 生产默认权重；来自 R1-T04.b 三对话留一交叉验证，见 ADR-0084。 */
export const DEFAULT_ROUTE_WEIGHTS: Readonly<Record<RetrievalRoute, number>> = {
	bm25: 2,
	vector: 1,
	entity: 0.5,
	event: 0.5,
	recent: 1,
};

export interface RetrievalSource {
	readonly route: RetrievalRoute;
	readonly rank: number;
}

export interface RetrievalHit {
	readonly kind: RetrievalKind;
	readonly nodeId: string;
	readonly score: number;
	/** 父段在楼层内的序号；事件与旧分块为 null。 */
	readonly parentOrdinal: number | null;
	/** 命中父段的文本；事件与旧分块为 null。 */
	readonly parentText: string | null;
	/** 命中来自哪些路，以及在该路上的名次（从 1 开始） */
	readonly sources: readonly RetrievalSource[];
}

/** 知情者过滤的统计，供 Trace 观察过滤量。 */
export interface RetrievalFilterSummary {
	/** null 表示全知视图 */
	readonly viewpoint: string | null;
	/** 知情者过滤前沿路径读取到的事件数 */
	readonly eventsBeforeFilter: number;
	/** 通过知情者过滤的事件数 */
	readonly eventsAfterFilter: number;
	/** 视角存在时原文块一律不注入 */
	readonly chunksExcluded: boolean;
}

/** 一路检索的原始名次，供评测与 Trace 单独观察每一路。 */
export interface RetrievalRouteItem {
	readonly kind: RetrievalKind;
	readonly nodeId: string;
	/** 父段的序号与文本；事件、新近度与旧分块为 null。 */
	readonly parentOrdinal?: number | null;
	readonly parentText?: string | null;
}

export interface RetrievalRouteRanking {
	readonly route: RetrievalRoute;
	readonly items: readonly RetrievalRouteItem[];
}

export interface RetrievalResult {
	readonly hits: readonly RetrievalHit[];
	readonly filter: RetrievalFilterSummary;
	/** 每一路的原始名次，供 Trace 与排障命令单独观察。 */
	readonly routes: readonly RetrievalRouteRanking[];
}

/** 融合后交给重排序的默认候选条数。 */
export const DEFAULT_RERANK_CANDIDATES = 20;
export const MAX_RERANK_CANDIDATES = 200;
