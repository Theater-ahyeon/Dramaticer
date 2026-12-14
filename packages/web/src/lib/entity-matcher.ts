import { reportRuntimeDiagnostic } from "./runtime-diagnostics";

export interface MatchableEntity {
	readonly id: string;
	readonly name: string;
	readonly kind?: string;
	readonly aliases?: readonly string[];
}

export interface EntityTextMatch {
	readonly entityId: string;
	readonly entityName: string;
	readonly kind: string;
	readonly matchedText: string;
	readonly start: number;
	readonly end: number;
}

export type TextEntitySegment =
	| {
			readonly kind: "text";
			readonly text: string;
			readonly start: number;
			readonly end: number;
	  }
	| { readonly kind: "entity"; readonly match: EntityTextMatch };

export interface EntityMatcherOptions {
	readonly excludeId?: string;
	readonly minLength?: number;
	readonly maxMatches?: number;
}

interface CompiledTerm {
	readonly entityId: string;
	readonly entityName: string;
	readonly kind: string;
	readonly term: string;
	readonly termLower: string;
	readonly isAsciiWord: boolean;
	readonly isPrimary: boolean;
}

export interface CompiledEntityMatcher {
	readonly size: number;
	readonly byFirstChar: ReadonlyMap<string, readonly CompiledTerm[]>;
}

const ASCII_WORD_RE = /^[A-Za-z0-9_-]+$/;
const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_]/;
const HTML_TAG_AT_RE = /^<\/?[A-Za-z][^>\n]*>/;

function isWordBoundary(text: string, start: number, end: number): boolean {
	const prev = start > 0 ? text[start - 1] : undefined;
	const next = end < text.length ? text[end] : undefined;
	return !(
		(prev !== undefined && ASCII_WORD_CHAR_RE.test(prev)) ||
		(next !== undefined && ASCII_WORD_CHAR_RE.test(next))
	);
}

/** 编译实体名称与别名表（最长匹配优先），用于零外部依赖的增量单次扫描。 */
export function compileEntityMatcher(
	entities: readonly MatchableEntity[],
	options: EntityMatcherOptions = {},
): CompiledEntityMatcher {
	const minLen = options.minLength ?? 2;
	const terms: CompiledTerm[] = [];
	const seenLower = new Set<string>();
	for (const entity of entities) {
		if (options.excludeId !== undefined && entity.id === options.excludeId)
			continue;
		const primary = entity.name.trim();
		const kind = entity.kind?.trim() || "unknown";
		const candidates = [primary, ...(entity.aliases ?? [])];
		for (let i = 0; i < candidates.length; i += 1) {
			const raw = (candidates[i] ?? "").trim();
			if (raw.length < minLen) continue;
			const termLower = raw.toLowerCase();
			if (seenLower.has(termLower)) continue;
			seenLower.add(termLower);
			terms.push({
				entityId: entity.id,
				entityName: primary || raw,
				kind,
				term: raw,
				termLower,
				isAsciiWord: ASCII_WORD_RE.test(raw),
				isPrimary: i === 0,
			});
		}
	}
	terms.sort(
		(a, b) =>
			b.term.length - a.term.length ||
			(a.isPrimary === b.isPrimary ? 0 : a.isPrimary ? -1 : 1),
	);
	const buckets = new Map<string, CompiledTerm[]>();
	for (const item of terms) {
		const ch = item.termLower[0];
		if (ch === undefined) continue;
		const list = buckets.get(ch);
		if (list === undefined) buckets.set(ch, [item]);
		else list.push(item);
	}
	return { size: terms.length, byFirstChar: buckets };
}

/** 单次增量扫描文本中的实体名称与别名（跳过 HTML 标签与行内代码，校验 ASCII 词边界）。 */
export function matchEntitiesInText(
	text: string,
	source: CompiledEntityMatcher | readonly MatchableEntity[],
	options: EntityMatcherOptions = {},
): EntityTextMatch[] {
	const matcher =
		!Array.isArray(source) && "byFirstChar" in source
			? source
			: compileEntityMatcher(source, options);
	if (text.length === 0 || matcher.size === 0) return [];
	const maxMatches = options.maxMatches ?? 500;
	const matches: EntityTextMatch[] = [];
	let pos = 0;
	while (pos < text.length && matches.length < maxMatches) {
		const ch = text[pos];
		if (ch === undefined) break;
		if (ch === "<") {
			const tagMatch = HTML_TAG_AT_RE.exec(text.slice(pos));
			if (tagMatch !== null) {
				pos += tagMatch[0].length;
				continue;
			}
		}
		if (ch === "`") {
			const closeIdx = text.indexOf("`", pos + 1);
			const nlIdx = text.indexOf("\n", pos + 1);
			if (closeIdx > pos && (nlIdx < 0 || closeIdx < nlIdx)) {
				pos = closeIdx + 1;
				continue;
			}
		}
		const bucket = matcher.byFirstChar.get(ch.toLowerCase());
		const hit = bucket?.find((c) => {
			const end = pos + c.term.length;
			if (end > text.length) return false;
			const slice = text.slice(pos, end);
			return c.isAsciiWord
				? slice.toLowerCase() === c.termLower && isWordBoundary(text, pos, end)
				: slice === c.term;
		});
		if (hit === undefined) {
			pos += 1;
			continue;
		}
		const end = pos + hit.term.length;
		matches.push({
			entityId: hit.entityId,
			entityName: hit.entityName,
			kind: hit.kind,
			matchedText: text.slice(pos, end),
			start: pos,
			end,
		});
		pos = end;
	}
	return matches;
}

/** 将文本切分为连续的纯文本段与实体命中段（覆盖 `[0, text.length)`）。 */
export function segmentTextWithEntities(
	text: string,
	source: CompiledEntityMatcher | readonly MatchableEntity[],
	options: EntityMatcherOptions = {},
): TextEntitySegment[] {
	const matches = matchEntitiesInText(text, source, options);
	if (matches.length === 0)
		return text.length === 0
			? []
			: [{ kind: "text", text, start: 0, end: text.length }];
	const out: TextEntitySegment[] = [];
	let cursor = 0;
	for (const match of matches) {
		if (match.start > cursor) {
			out.push({
				kind: "text",
				text: text.slice(cursor, match.start),
				start: cursor,
				end: match.start,
			});
		}
		out.push({ kind: "entity", match });
		cursor = match.end;
	}
	if (cursor < text.length) {
		out.push({
			kind: "text",
			text: text.slice(cursor),
			start: cursor,
			end: text.length,
		});
	}
	return out;
}

export interface FactCorrectionHint {
	readonly entityName: string;
	readonly entityKind: string;
	readonly field: string;
	readonly matchedEntities: readonly EntityTextMatch[];
}

const LOCATION_RE =
	/位置|地点|在哪|来到|走进|走到|离开|回到|走廊|房间|楼|门|室|屋|街|厅/;
const OUTFIT_RE = /穿|着装|衣服|衣着|长裙|风衣|外套|袍|衫|帽|鞋|袖/;
const MOOD_RE = /心情|情绪|生气|愤怒|高兴|笑|哭|害怕|紧张|冷静|悲伤|冷笑/;
const INJURIES_RE = /受伤|流血|伤口|伤势|骨折|包扎/;
const HOLDER_RE = /拿着|握着|揣着|藏着|持有|手里|身上带着/;

/** 从划选文本预判可能涉及的实体与状态属性（零 LLM 启发式预填）。 */
export function inferFactCorrectionHint(
	quote: string,
	source: CompiledEntityMatcher | readonly MatchableEntity[],
): FactCorrectionHint {
	const matched = matchEntitiesInText(quote, source, { maxMatches: 8 });
	const primary =
		matched.find((m) => m.kind === "character") ?? matched[0] ?? null;
	const hasItem = matched.some((m) => m.kind === "item");
	const hasLoc = matched.some((m) => m.kind === "location");
	const field =
		hasItem && HOLDER_RE.test(quote)
			? "holder"
			: OUTFIT_RE.test(quote)
				? "outfit"
				: INJURIES_RE.test(quote)
					? "status"
					: MOOD_RE.test(quote)
						? "mood"
						: LOCATION_RE.test(quote) || hasLoc
							? "location"
							: primary?.kind === "item"
								? "holder"
								: "location";
	return {
		entityName: primary?.entityName ?? "",
		entityKind: primary?.kind ?? "character",
		field,
		matchedEntities: matched,
	};
}

// ---- 正文实体速览开关（由阅读排版浮层、正文画布与速览卡共享） ----

const PROSE_ENTITY_LINKS_KEY = "dramaticer.proseEntityLinks";
const PROSE_ENTITY_LINKS_EVENT = "dramaticer:proseEntityLinks";

export function storedProseEntityLinks(): boolean {
	try {
		return localStorage.getItem(PROSE_ENTITY_LINKS_KEY) !== "off";
	} catch {
		return true;
	}
}

export function setProseEntityLinks(enabled: boolean): boolean {
	try {
		localStorage.setItem(PROSE_ENTITY_LINKS_KEY, enabled ? "on" : "off");
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "entity-links.write",
			fallback: "仅本次页面生效",
			error,
		});
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(PROSE_ENTITY_LINKS_EVENT));
	}
	return enabled;
}

export function onProseEntityLinksChange(
	listener: (enabled: boolean) => void,
): () => void {
	const handle = () => listener(storedProseEntityLinks());
	window.addEventListener(PROSE_ENTITY_LINKS_EVENT, handle);
	return () => window.removeEventListener(PROSE_ENTITY_LINKS_EVENT, handle);
}
