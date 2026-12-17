/** 显示策略：原生组件、沙箱 iframe 里的 HTML 模板，或者不显示。 */
export type BlockDisplayStrategy =
	| { readonly kind: "native"; readonly component: string }
	| { readonly kind: "html"; readonly template: string }
	| { readonly kind: "hidden" };

/** 上下文策略：块内容进入 prompt 的方式。压缩的具体实现留给后续任务。 */
export type BlockContextStrategy =
	| { readonly kind: "keep" }
	| { readonly kind: "drop" }
	| { readonly kind: "keep-depth"; readonly depth: number }
	| { readonly kind: "compress" };

export function assertBlockContextStrategy(
	context: BlockContextStrategy,
	name: string,
): void {
	if (context.kind === "keep-depth") {
		if (!Number.isInteger(context.depth) || context.depth < 1) {
			throw new Error(`块类型 ${name} 的 keep-depth 深度必须是正整数`);
		}
		return;
	}
	if (
		context.kind !== "keep" &&
		context.kind !== "drop" &&
		context.kind !== "compress"
	) {
		throw new Error(`块类型 ${name} 的上下文策略未知：${String(context)}`);
	}
}

/** `default` 在更早楼层省略显示类块；`full` 与改动前的历史渲染逐字节一致。 */
export const HISTORY_BLOCK_POLICY_MODES = ["default", "full"] as const;

export type HistoryBlockPolicyMode =
	(typeof HISTORY_BLOCK_POLICY_MODES)[number];

export interface HistoryBlockPolicy {
	readonly mode: HistoryBlockPolicyMode;
	/** 按块类型名覆盖上下文策略；优先于 `default` 的省略列表与块类型自带策略。 */
	readonly overrides: Readonly<Record<string, BlockContextStrategy>>;
}

export const DEFAULT_HISTORY_BLOCK_POLICY: HistoryBlockPolicy = Object.freeze({
	mode: "default",
	overrides: Object.freeze({}),
});

export const DEFAULT_RECENT_RAW_FLOORS = 1;

/** `default` 策略在更早楼层整段省略的显示类块，见 DESIGN §6。 */
export const DEFAULT_HISTORY_OMITTED_BLOCK_NAMES: readonly string[] =
	Object.freeze(["选项", "状态栏", "变量更新", "分析", "图片"]);

export function isHistoryBlockPolicyMode(
	value: unknown,
): value is HistoryBlockPolicyMode {
	return value === "default" || value === "full";
}

/** 校验策略对象；`overrides` 里的 `compress` 尚未实现，直接拒绝。 */
export function assertHistoryBlockPolicy(
	policy: unknown,
	label = "历史块策略",
): asserts policy is HistoryBlockPolicy {
	if (typeof policy !== "object" || policy === null) {
		throw new Error(`${label} 必须是对象`);
	}
	const record = policy as Record<string, unknown>;
	if (!isHistoryBlockPolicyMode(record.mode)) {
		throw new Error(
			`${label} 的 mode 必须是 default 或 full，实际为 ${String(record.mode)}`,
		);
	}
	const overrides = record.overrides;
	if (typeof overrides !== "object" || overrides === null) {
		throw new Error(`${label} 的 overrides 必须是对象`);
	}
	for (const [name, strategy] of Object.entries(overrides)) {
		if (name.length === 0) {
			throw new Error(`${label} 的 overrides 不能有空块类型名`);
		}
		try {
			assertBlockContextStrategy(strategy as BlockContextStrategy, name);
		} catch (error) {
			throw new Error(
				`${label} 的 overrides.${name} 不合法：${(error as Error).message}`,
			);
		}
		if ((strategy as BlockContextStrategy).kind === "compress") {
			throw new Error(
				`${label} 的 overrides.${name} 使用了尚未实现的 compress`,
			);
		}
	}
}

export interface HistoryViewOmission {
	readonly blockType: string;
	/** 被整段省略的原文总字符数（含标签）。 */
	readonly characters: number;
	readonly tokens: number;
}

/** 写进 Trace 的历史视图统计。 */
export interface HistoryViewTrace {
	readonly policy: HistoryBlockPolicyMode;
	readonly recentRawFloors: number;
	/** 没有省略时为空；按省略字符数从多到少排序。 */
	readonly omitted: readonly HistoryViewOmission[];
}

/**
 * 唯一正文视图（I8）里保留内部正文、仅剥离外层标签的内置块类型。
 * 其余已注册块类型均视为非正文协议块，派生正文视图时整段剥离。
 */
export const CANONICAL_PROSE_BLOCK_NAMES: readonly string[] = Object.freeze([
	"旁白",
	"悄悄话",
]);

/** 内置非正文协议块名（与 DEFAULT_BLOCK_TYPES 对齐）。 */
export const DEFAULT_NON_PROSE_BLOCK_NAMES: readonly string[] = Object.freeze([
	"thinking",
	"选项",
	"状态栏",
	"变量更新",
	"分析",
	"图片",
	"页眉",
	"备忘",
	"state_update",
	"plot_note",
	"background",
]);

/** 通用的非正文推理/排版标签名（领域中性，不含第三方生态专有词）。 */
export const GENERIC_NON_PROSE_TAG_NAMES: readonly string[] = Object.freeze([
	"think",
	"thought",
	"reasoning",
	"analysis",
	"scratchpad",
	"reflection",
	"progress",
	"advice",
	"status",
	"options",
	"选择",
	"思考",
]);

/** 嵌入 HTML 样式、脚本与折叠面板标签（与通用协议块一同剥离）。 */
const EMBEDDED_HTML_NON_PROSE_TAG_RE = /^(?:style|script|iframe|details)$/i;

/** 内部为原始文本的 HTML 块（跳过内部嵌套计数直到对应闭合标签）。 */
const RAW_TEXT_HTML_TAG_RE = /^(?:style|script)$/i;

const UNCLOSED_STRIP_TO_EOF_RE =
	/^(?:thinking|think|thought|reasoning|style|script|变量更新|state_update)$/i;

const HTML_STATUS_CONTAINER_TAGS: ReadonlySet<string> = new Set([
	"div",
	"section",
	"aside",
	"header",
	"footer",
	"nav",
	"table",
	"article",
	"figure",
	"template",
	"form",
	"fieldset",
	"dialog",
]);

const HTML_STATUS_ATTR_RE =
	/(?:\b(?:class|id|role|data-[\w-]+)\s*=\s*(?:"[^"]*(?:\b(?:status(?:[-_]?bar|[-_]?panel|[-_]?card|[-_]?box|[-_]?wrap(?:per)?|[-_]?container)?|stat[-_]?bar|hud|widget|panel|infobox|sidebar|card[-_]?ui|meta[-_]?bar|toolbar|drawer|modal|overlay|dashboard|hidden|sr-only)\b|状态栏|属性栏|信息栏|面板)[^"]*"|'[^']*(?:\b(?:status(?:[-_]?bar|[-_]?panel|[-_]?card|[-_]?box|[-_]?wrap(?:per)?|[-_]?container)?|stat[-_]?bar|hud|widget|panel|infobox|sidebar|card[-_]?ui|meta[-_]?bar|toolbar|drawer|modal|overlay|dashboard|hidden|sr-only)\b|状态栏|属性栏|信息栏|面板)[^']*')|\bstyle\s*=\s*(?:"[^"]*(?:display\s*:\s*none|visibility\s*:\s*hidden)[^"]*"|'[^']*(?:display\s*:\s*none|visibility\s*:\s*hidden)[^']*'))/i;

const NON_PROSE_FENCE_LANGS: ReadonlySet<string> = new Set([
	"html",
	"htm",
	"css",
	"js",
	"javascript",
	"ts",
	"typescript",
	"json",
	"jsonc",
	"json5",
	"yaml",
	"yml",
	"xml",
	"svg",
	"status",
	"hud",
	"panel",
	"patch",
	"diff",
	"ini",
	"toml",
	"sql",
	"状态栏",
	"变量更新",
]);

/** 外部插件注册的非正文块别名定义。 */
export interface ExternalBlockAliasRegistration {
	/** 唯一来源标识（例如扩展/兼容插件 id）；同 id 重复注册会幂等覆盖。 */
	readonly sourceId: string;
	/** 大小写不敏感的非正文块标签名。 */
	readonly aliases: readonly string[];
	/** 自包含占位符标签（可省略闭合标签）；未闭合时仅剥离该开标签本身。 */
	readonly placeholderAliases?: readonly string[];
	/** 输出被截断时，明确隐藏到原文末尾的协议块。 */
	readonly stripUnclosedAliases?: readonly string[];
	/** 可选动态标签名匹配器（用于复合前后缀类非正文标签）。 */
	readonly matchers?: readonly ((tagName: string) => boolean)[];
}

interface NormalizedExternalAliasEntry {
	readonly aliases: ReadonlyMap<string, string>;
	readonly lowerPlaceholders: ReadonlySet<string>;
	readonly stripUnclosed: ReadonlySet<string>;
	readonly matchers: readonly ((tagName: string) => boolean)[];
}

const externalBlockAliasRegistry = new Map<
	string,
	NormalizedExternalAliasEntry
>();

function assertExternalAliasName(name: string): void {
	if (typeof name !== "string" || name.length === 0) {
		throw new Error("外部块别名必须是非空字符串");
	}
	if (/[<>/\s]/.test(name)) {
		throw new Error(`外部块别名不能包含 '<'、'>'、'/' 或空白：${name}`);
	}
}

/** 注册外部插件声明的非正文协议块别名（D9）；返回幂等注销函数。 */
export function registerExternalBlockAliases(
	registration: ExternalBlockAliasRegistration,
): () => void {
	const sourceId = registration.sourceId.trim();
	if (sourceId.length === 0) {
		throw new Error("外部块别名的 sourceId 必须是非空字符串");
	}
	const aliases = new Map<string, string>();
	const placeholders = registration.placeholderAliases ?? [];
	for (const alias of [...registration.aliases, ...placeholders]) {
		assertExternalAliasName(alias);
		const lower = alias.toLowerCase();
		if (!aliases.has(lower)) aliases.set(lower, alias);
	}
	const lowerPlaceholders = new Set(
		placeholders.map((alias) => alias.toLowerCase()),
	);
	const stripUnclosed = new Set<string>();
	for (const alias of registration.stripUnclosedAliases ?? []) {
		const lower = alias.toLowerCase();
		if (!aliases.has(lower) || lowerPlaceholders.has(lower))
			throw new Error("截断策略仅适用于已注册的非占位块");
		stripUnclosed.add(lower);
	}
	externalBlockAliasRegistry.set(sourceId, {
		stripUnclosed,
		aliases,
		lowerPlaceholders,
		matchers: Object.freeze([...(registration.matchers ?? [])]),
	});
	return () => {
		unregisterExternalBlockAliases(sourceId);
	};
}

/** 按来源 id 注销先前注册的外部块别名。 */
export function unregisterExternalBlockAliases(sourceId: string): boolean {
	return externalBlockAliasRegistry.delete(sourceId.trim());
}

/** 列出当前全部已注册的外部非正文块别名（按字典序稳定返回）。 */
export function listRegisteredExternalBlockAliases(): readonly string[] {
	const names = new Map<string, string>();
	for (const { aliases } of externalBlockAliasRegistry.values()) {
		for (const [key, alias] of aliases) {
			if (!names.has(key)) names.set(key, alias);
		}
	}
	return [...names.values()].sort((left, right) => left.localeCompare(right));
}

/** 判断标签名是否命中任意已注册的外部块别名或匹配器。 */
export function isRegisteredExternalBlockTag(tagName: string): boolean {
	const lower = tagName.toLowerCase();
	for (const entry of externalBlockAliasRegistry.values()) {
		if (entry.aliases.has(lower)) return true;
		if (entry.matchers.some((fn) => fn(tagName))) return true;
	}
	return false;
}

/** 清空全部已注册外部块别名（仅用于测试隔离）。 */
export function resetExternalBlockAliases(): void {
	externalBlockAliasRegistry.clear();
}

export interface CanonicalProseViewOptions {
	/** 可选块类型注册表；其中非正文保留块名都会视作非正文协议块。 */
	readonly registry?: { readonly names: readonly string[] };
	/** 本次调用额外视作非正文的块/标签名（大小写不敏感）。 */
	readonly extraBlockAliases?: readonly string[];
	/** 是否包含全局已注册的外部块别名；默认 true。 */
	readonly includeRegisteredAliases?: boolean;
}

interface ProseTagClassifier {
	readonly isProseWrapper: (lowerName: string) => boolean;
	readonly isNonProseTag: (tagName: string, lowerName: string) => boolean;
	readonly stripUnclosed: (lowerName: string) => boolean;
	readonly isPlaceholderTag: (lowerName: string) => boolean;
}

function buildProseTagClassifier(
	options: CanonicalProseViewOptions,
): ProseTagClassifier {
	const proseWrappers = new Set(
		CANONICAL_PROSE_BLOCK_NAMES.map((name) => name.toLowerCase()),
	);
	const nonProse = new Set<string>([
		...DEFAULT_NON_PROSE_BLOCK_NAMES.map((n) => n.toLowerCase()),
		...GENERIC_NON_PROSE_TAG_NAMES.map((n) => n.toLowerCase()),
	]);
	const placeholders = new Set<string>();
	const stripUnclosed = new Set<string>();
	const matchers: ((tagName: string) => boolean)[] = [];
	for (const name of [
		...(options.registry?.names ?? []),
		...(options.extraBlockAliases ?? []),
	]) {
		const lower = name.toLowerCase();
		if (!proseWrappers.has(lower)) nonProse.add(lower);
	}
	if (options.includeRegisteredAliases !== false) {
		for (const entry of externalBlockAliasRegistry.values()) {
			for (const lower of entry.aliases.keys()) {
				if (!proseWrappers.has(lower)) nonProse.add(lower);
			}
			for (const lower of entry.stripUnclosed) stripUnclosed.add(lower);
			for (const lower of entry.lowerPlaceholders) placeholders.add(lower);
			matchers.push(...entry.matchers);
		}
	}
	return {
		isProseWrapper: (lowerName) => proseWrappers.has(lowerName),
		isNonProseTag: (tagName, lowerName) =>
			nonProse.has(lowerName) ||
			EMBEDDED_HTML_NON_PROSE_TAG_RE.test(lowerName) ||
			matchers.some((fn) => fn(tagName)),
		isPlaceholderTag: (lowerName) => placeholders.has(lowerName),
		stripUnclosed: (lowerName) =>
			stripUnclosed.has(lowerName) || UNCLOSED_STRIP_TO_EOF_RE.test(lowerName),
	};
}

function isLikelyStatusFenceBody(body: string): boolean {
	const trimmed = body.trim();
	if (trimmed.length === 0) return false;
	const first = trimmed[0];
	if (first === "<" || first === "{" || first === "[") return true;
	return /^(?:状态栏|属性|生命|地点|时间|hp|mp|status)\s*[:：]/im.test(trimmed);
}

function stripNonProseFencedBlocks(
	text: string,
	classifier: ProseTagClassifier,
): string {
	return text.replace(
		/(^|\n)[ \t]*```([^\n`]*)\n([\s\S]*?)```[ \t]*(?=\n|$)/g,
		(match, leading: string, info: string, body: string) => {
			const token = info.trim().split(/\s+/)[0] ?? "";
			const lower = token.toLowerCase();
			if (
				(lower.length > 0 &&
					(NON_PROSE_FENCE_LANGS.has(lower) ||
						classifier.isNonProseTag(token, lower))) ||
				(lower.length === 0 && isLikelyStatusFenceBody(body))
			) {
				return leading;
			}
			return match;
		},
	);
}

interface ParsedTagToken {
	readonly end: number;
	readonly isClose: boolean;
	readonly selfClosing: boolean;
	readonly name: string;
	readonly lowerName: string;
	readonly attrs: string;
}

const TAG_NAME_START_RE = /^[\p{L}_]/u;
const TAG_NAME_CHAR_RE = /^[\p{L}\p{N}_:~.-]$/u;

function parseTagAt(text: string, start: number): ParsedTagToken | null {
	const len = text.length;
	if (start >= len || text[start] !== "<") return null;
	let cursor = start + 1;
	const isClose = cursor < len && text[cursor] === "/";
	if (isClose) cursor += 1;
	if (cursor >= len || !TAG_NAME_START_RE.test(text[cursor] ?? "")) return null;
	const nameStart = cursor;
	while (cursor < len && TAG_NAME_CHAR_RE.test(text[cursor] ?? "")) cursor += 1;
	const name = text.slice(nameStart, cursor);
	const lowerName = name.toLowerCase();
	if (isClose) {
		while (cursor < len && (text[cursor] === " " || text[cursor] === "\t")) {
			cursor += 1;
		}
		return cursor < len && text[cursor] === ">"
			? {
					end: cursor + 1,
					isClose: true,
					selfClosing: false,
					name,
					lowerName,
					attrs: "",
				}
			: null;
	}
	const afterName = text[cursor];
	if (
		afterName !== undefined &&
		afterName !== ">" &&
		afterName !== "/" &&
		!/\s/.test(afterName)
	) {
		return null;
	}
	const attrsStart = cursor;
	let quote: string | null = null;
	while (cursor < len) {
		const ch = text[cursor];
		if (quote !== null) {
			if (ch === quote) quote = null;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ">") {
			const trimmedAttrs = text.slice(attrsStart, cursor).trimEnd();
			const selfClosing = trimmedAttrs.endsWith("/");
			const attrs = selfClosing
				? trimmedAttrs.slice(0, -1).trim()
				: trimmedAttrs.trim();
			return {
				end: cursor + 1,
				isClose: false,
				selfClosing,
				name,
				lowerName,
				attrs,
			};
		}
		cursor += 1;
	}
	return null;
}

function findMatchingCloseTagEnd(
	text: string,
	searchFrom: number,
	targetLowerName: string,
): number {
	const rawTextTag = RAW_TEXT_HTML_TAG_RE.test(targetLowerName);
	let depth = 1;
	let cursor = searchFrom;
	const len = text.length;
	while (cursor < len) {
		const nextLt = text.indexOf("<", cursor);
		if (nextLt === -1) return -1;
		if (!rawTextTag && text.startsWith("<!--", nextLt)) {
			const commentEnd = text.indexOf("-->", nextLt + 4);
			if (commentEnd === -1) return -1;
			cursor = commentEnd + 3;
			continue;
		}
		const token = parseTagAt(text, nextLt);
		if (token === null) {
			cursor = nextLt + 1;
			continue;
		}
		if (token.lowerName === targetLowerName) {
			if (token.isClose) {
				depth -= 1;
				if (depth === 0) return token.end;
			} else if (!rawTextTag && !token.selfClosing) {
				depth += 1;
			}
		}
		cursor = token.end;
	}
	return -1;
}

function stripNonProseMarkup(
	text: string,
	classifier: ProseTagClassifier,
): string {
	let out = "";
	let cursor = 0;
	const len = text.length;
	while (cursor < len) {
		const nextLt = text.indexOf("<", cursor);
		if (nextLt === -1) {
			out += text.slice(cursor);
			break;
		}
		if (nextLt > cursor) out += text.slice(cursor, nextLt);
		if (text.startsWith("<!--", nextLt)) {
			const commentEnd = text.indexOf("-->", nextLt + 4);
			cursor = commentEnd === -1 ? len : commentEnd + 3;
			continue;
		}
		const token = parseTagAt(text, nextLt);
		if (token === null) {
			out += "<";
			cursor = nextLt + 1;
			continue;
		}
		if (classifier.isProseWrapper(token.lowerName)) {
			cursor = token.end;
			continue;
		}
		if (token.isClose) {
			if (!classifier.isNonProseTag(token.name, token.lowerName)) {
				out += text.slice(nextLt, token.end);
			}
			cursor = token.end;
			continue;
		}
		const isStatusHtml =
			HTML_STATUS_CONTAINER_TAGS.has(token.lowerName) &&
			token.attrs.length > 0 &&
			HTML_STATUS_ATTR_RE.test(token.attrs);
		if (classifier.isNonProseTag(token.name, token.lowerName) || isStatusHtml) {
			if (token.selfClosing) {
				cursor = token.end;
				continue;
			}
			const closeEnd = findMatchingCloseTagEnd(
				text,
				token.end,
				token.lowerName,
			);
			if (closeEnd !== -1) {
				cursor = closeEnd;
				continue;
			}
			cursor =
				!isStatusHtml &&
				!classifier.isPlaceholderTag(token.lowerName) &&
				classifier.stripUnclosed(token.lowerName)
					? len
					: token.end;
			continue;
		}
		out += text.slice(nextLt, token.end);
		cursor = token.end;
	}
	return out;
}

/**
 * 从楼层原文派生全仓唯一正文视图（D9 / I8）：
 * 基于核心块注册表与外部插件注册的非正文块别名，统一剥离所有协议块、
 * HTML 样式/脚本/注释/状态栏容器与围栏状态代码块，保留正文与旁白/悄悄话内容（I4 只读）。
 */
export function deriveCanonicalProseView(
	raw: string,
	options: CanonicalProseViewOptions = {},
): string {
	if (raw.length === 0) return "";
	const normalized = raw.replace(/\r\n?/g, "\n");
	const classifier = buildProseTagClassifier(options);
	const withoutFences = stripNonProseFencedBlocks(normalized, classifier);
	const withoutMarkup = stripNonProseMarkup(withoutFences, classifier);
	return withoutMarkup
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n[ \t]+(?=\n)/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}
