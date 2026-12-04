import {
	type LoreEntry,
	type LorePrefilter,
	type NewLoreEntryInput,
	type NewLorePrefilterInput,
	loreEntryContentKey,
	loreEntryMatchScore,
} from "../domain/memory.js";
import { normalizeEntityName } from "../entity.js";

export {
	type LoreEntry,
	type LorePrefilter,
	type NewLoreEntryInput,
	type NewLorePrefilterInput,
	loreEntryContentKey,
	loreEntryMatchScore,
};

export interface LoreBm25Match {
	readonly entry: LoreEntry;
	readonly score: number;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const BM25_MIN_TOKEN_CHARS = 2;

/** 检索与索引共用同一套规范化后的二字窗口；中文不需要额外分词。 */
function bm25Tokens(text: string): string[] {
	const chars = [...normalizeEntityName(text)];
	if (chars.length < BM25_MIN_TOKEN_CHARS) return [];
	const tokens: string[] = [];
	for (let start = 0; start + BM25_MIN_TOKEN_CHARS <= chars.length; start++) {
		tokens.push(chars.slice(start, start + BM25_MIN_TOKEN_CHARS).join(""));
	}
	return tokens;
}

/**
 * 在内存里对世界书条目做 BM25 排序，只返回分数大于 0 的条目。
 * 分数相同时保持输入顺序；limit 是返回条数上限。
 */
export function rankLoreEntriesByBm25(
	entries: readonly LoreEntry[],
	query: string,
	limit: number,
): LoreBm25Match[] {
	if (!Array.isArray(entries)) {
		throw new Error("世界书条目必须是数组");
	}
	if (typeof query !== "string") {
		throw new Error("世界书预筛的查询必须是字符串");
	}
	if (!Number.isInteger(limit) || limit < 1) {
		throw new Error("世界书预筛的条数必须是正整数");
	}
	const queryTokens = [...new Set(bm25Tokens(query))];
	if (entries.length === 0 || queryTokens.length === 0) return [];
	const documents = entries.map((entry) => {
		const tokens = [
			...bm25Tokens(entry.name),
			...bm25Tokens(entry.keywords.join(" ")),
			...bm25Tokens(entry.content),
		];
		const frequencies = new Map<string, number>();
		for (const token of tokens) {
			frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
		}
		return { entry, tokens, frequencies };
	});
	const totalLength = documents.reduce(
		(sum, document) => sum + document.tokens.length,
		0,
	);
	const averageLength = totalLength / documents.length;
	const scored = documents.map((document, index) => {
		let score = 0;
		for (const token of queryTokens) {
			const frequency = document.frequencies.get(token);
			if (frequency === undefined) continue;
			const matching = documents.filter((item) =>
				item.frequencies.has(token),
			).length;
			const idf = Math.log(
				1 + (documents.length - matching + 0.5) / (matching + 0.5),
			);
			const denominator =
				frequency +
				BM25_K1 *
					(1 - BM25_B + (BM25_B * document.tokens.length) / averageLength);
			score += (idf * frequency * (BM25_K1 + 1)) / denominator;
		}
		return { entry: document.entry, score, index };
	});
	return scored
		.filter((item) => item.score > 0)
		.sort((left, right) => right.score - left.score || left.index - right.index)
		.slice(0, limit)
		.map(({ entry, score }) => ({ entry, score }));
}
