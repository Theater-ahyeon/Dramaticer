/** 0-LLM 文本审计共享原语（L2：供 `tools/` 与 `background/` 共用，严守 G1=0）。 */

export const OOC_PATTERNS: readonly RegExp[] = [
	/作为\s*(?:AI|人工智能|语言模型|助手)/i,
	/\bOOC\b/i,
	/\[(?:系统提示|系统消息|旁白注|OOC)\]/i,
	/【(?:系统|作者注|作者按|提示词)】/,
	/打破第四面墙|上下文窗口|提示词约束/,
];

const LEARNING_VERB_RE = /告诉|得知|发现|看到|听见|揭露|坦白|说明|交代|读到/;

const STOPWORDS = new Set([
	"已经",
	"刚才",
	"现在",
	"其实",
	"因为",
	"所以",
	"如果",
	"虽然",
	"但是",
	"自己",
	"知道",
	"事情",
	"这个",
	"那个",
	"这里",
	"那里",
	"什么",
	"怎么",
]);

export function isClauseLearningTerm(raw: string, term: string): boolean {
	const clauses = raw.split(/[，,。！？!?；;\n\r]+/);
	const matchingClauses = clauses.filter((clause) => clause.includes(term));
	if (matchingClauses.length === 0) {
		const idx = raw.indexOf(term);
		if (idx === -1) return false;
		const start = Math.max(0, idx - 16);
		const end = Math.min(raw.length, idx + term.length + 16);
		return LEARNING_VERB_RE.test(raw.slice(start, end));
	}
	return matchingClauses.every((clause) => LEARNING_VERB_RE.test(clause));
}

export function extractSalientSecretTerms(fact: string): string[] {
	const terms = new Set<string>();
	for (const m of fact.matchAll(/[「“"『]([^」”"』]{2,16})[」”"』]/g)) {
		const candidate = m[1]?.trim() ?? "";
		if (candidate.length >= 2 && !STOPWORDS.has(candidate)) {
			terms.add(candidate);
		}
	}
	for (const m of fact.matchAll(/[\p{Script=Han}]{2,}/gu)) {
		const run = m[0];
		if (run === undefined) continue;
		if (run.length <= 6) {
			if (!STOPWORDS.has(run)) terms.add(run);
			continue;
		}
		const step = run.length <= 14 ? 1 : 2;
		for (let i = 0; i <= run.length - 4; i += step) {
			const gram4 = run.slice(i, i + 4);
			if (!STOPWORDS.has(gram4)) terms.add(gram4);
			if (i + 5 <= run.length) {
				const gram5 = run.slice(i, i + 5);
				if (!STOPWORDS.has(gram5)) terms.add(gram5);
			}
		}
		if (!STOPWORDS.has(run.slice(-4))) terms.add(run.slice(-4));
		if (!STOPWORDS.has(run.slice(-5))) terms.add(run.slice(-5));
	}
	return [...terms].slice(0, 16);
}

export function detectBannedWordHits(
	raw: string,
	bannedWords: readonly string[],
): string[] {
	const hits: string[] = [];
	for (const word of bannedWords) {
		if (word.length > 0 && raw.includes(word)) {
			hits.push(word);
		}
	}
	return hits;
}

export function detectOocHits(raw: string): string[] {
	const hits: string[] = [];
	for (const pattern of OOC_PATTERNS) {
		const match = pattern.exec(raw);
		if (match !== null) {
			hits.push(match[0]);
		}
	}
	return hits;
}

export interface TextAuditOutcome {
	readonly passed: boolean;
	readonly bannedWordHits: readonly string[];
	readonly oocHits: readonly string[];
}

export function auditDraftText(
	raw: string,
	bannedWords: readonly string[],
): TextAuditOutcome {
	const bannedWordHits = detectBannedWordHits(raw, bannedWords);
	const oocHits = detectOocHits(raw);
	return {
		passed: bannedWordHits.length === 0 && oocHits.length === 0,
		bannedWordHits,
		oocHits,
	};
}
