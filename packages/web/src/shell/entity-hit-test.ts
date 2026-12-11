import {
	type CompiledEntityMatcher,
	type EntityTextMatch,
	type MatchableEntity,
	matchEntitiesInText,
} from "../lib/entity-matcher";

/**
 * 按需实体命中测试（X9）：
 * 正文默认零预包裹 DOM；仅在用户点按文字时调用 `caretPositionFromPoint`
 * （不支持时退回 `caretRangeFromPoint`）取得点击处的文本节点与偏移，再与客户端实体别名表匹配。
 */

export interface CaretPointResult {
	readonly node: Node;
	readonly offset: number;
}

interface CaretPositionLike {
	readonly offsetNode: Node | null;
	readonly offset: number;
}

interface CaretRangeLike {
	readonly startContainer: Node;
	readonly startOffset: number;
}

export interface DocumentCaretApi {
	readonly caretPositionFromPoint?: (
		x: number,
		y: number,
	) => CaretPositionLike | null;
	readonly caretRangeFromPoint?: (
		x: number,
		y: number,
	) => CaretRangeLike | null;
}

export function resolveCaretAtPoint(
	x: number,
	y: number,
	doc: DocumentCaretApi | null = typeof document !== "undefined"
		? (document as unknown as DocumentCaretApi)
		: null,
): CaretPointResult | null {
	if (doc === null) return null;
	if (typeof doc.caretPositionFromPoint === "function") {
		const pos = doc.caretPositionFromPoint(x, y);
		if (pos !== null && pos.offsetNode !== null) {
			return { node: pos.offsetNode, offset: pos.offset };
		}
	}
	if (typeof doc.caretRangeFromPoint === "function") {
		const range = doc.caretRangeFromPoint(x, y);
		if (range !== null && range.startContainer !== null) {
			return { node: range.startContainer, offset: range.startOffset };
		}
	}
	return null;
}

/** 在纯文本的给定字符偏移处查找覆盖该偏移的实体命中（含紧邻右边界 1 字符容差）。 */
export function matchEntityAtOffset(
	text: string,
	offset: number,
	source: CompiledEntityMatcher | readonly MatchableEntity[],
): EntityTextMatch | null {
	if (text.length === 0 || offset < 0 || offset > text.length) return null;
	const matches = matchEntitiesInText(text, source, { maxMatches: 200 });
	for (const match of matches) {
		if (offset >= match.start && offset <= match.end) {
			return match;
		}
	}
	return null;
}

/** 在点击坐标处按需定位文本节点并命中实体；空白处或非实体返回 null（U2/X9）。 */
export function hitTestEntityAtPoint(
	x: number,
	y: number,
	source: CompiledEntityMatcher | readonly MatchableEntity[],
	doc?: DocumentCaretApi | null,
): EntityTextMatch | null {
	const caret = resolveCaretAtPoint(x, y, doc);
	if (caret === null) return null;
	// Node.TEXT_NODE === 3
	if (caret.node.nodeType !== 3) return null;
	const text = caret.node.textContent ?? "";
	return matchEntityAtOffset(text, caret.offset, source);
}

const SENTENCE_BREAK_RE = /[。！？；.!?;；\n]/;

export interface SnappedSentenceRange {
	readonly start: number;
	readonly end: number;
	readonly quote: string;
}

/**
 * U12 局部改写句界吸附：将任意字符选区按中英文句末标点吸附到完整句段，
 * 避免半句改写导致语序断裂。
 */
export function snapToSentenceRange(
	text: string,
	rawStart: number,
	rawEnd: number,
): SnappedSentenceRange {
	const len = text.length;
	if (len === 0) return { start: 0, end: 0, quote: "" };
	let start = Math.max(0, Math.min(len, Math.min(rawStart, rawEnd)));
	let end = Math.max(start, Math.min(len, Math.max(rawStart, rawEnd)));
	if (start === end && end < len) {
		end = Math.min(len, start + 1);
	}
	while (start > 0 && !SENTENCE_BREAK_RE.test(text[start - 1] ?? "")) {
		start -= 1;
	}
	while (start < end && /\s/.test(text[start] ?? "")) {
		start += 1;
	}
	while (end < len && !SENTENCE_BREAK_RE.test(text[end - 1] ?? "")) {
		end += 1;
	}
	while (end > start && text[end - 1] === "\n") {
		end -= 1;
	}
	return {
		start,
		end,
		quote: text.slice(start, end),
	};
}
