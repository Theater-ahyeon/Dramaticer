import {
	BlockParser,
	type FloorRendererDefinition,
	type ParsedContent,
	escapeFloorHtml,
	isJsonObject,
} from "@dramaticer/core";
import { ST_HELPER_TAVERN_EVENTS } from "../st-helper-host/events.js";
import {
	ST_CONTENT_RENDERER_ID,
	ST_HELPER_RENDERER_ID,
	ST_RENDERER_ALLOWED_STATE_PREFIXES,
	ST_RENDERER_PERMISSIONS,
	type StCardUiConfig,
} from "./config.js";
import {
	applyStDisplayRegexes,
	displayRegexPattern,
	isRiskyDisplayRegex,
} from "./display.js";
import {
	escapeClosingScriptTagInJs,
	findCssStyleClose,
	findJsScriptClose,
	isExecutableHtmlScriptType,
	rewriteStCompatParentRefs,
} from "./parent-rewrite.js";
import { buildStCardUiScript } from "./shim.js";

const DEFAULT_SANDBOX_AVATAR_DATA_URI =
	"data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2064%2064%27%3E%3Crect%20width%3D%2764%27%20height%3D%2764%27%20rx%3D%2732%27%20fill%3D%27%23334155%27%2F%3E%3Ccircle%20cx%3D%2732%27%20cy%3D%2724%27%20r%3D%2712%27%20fill%3D%27%23cbd5e1%27%2F%3E%3Cpath%20d%3D%27M14%2056c2-11%2010-16%2018-16s16%205%2018%2016%27%20fill%3D%27%23cbd5e1%27%2F%3E%3C%2Fsvg%3E";

function substituteDisplayAvatarMacros(text: string): string {
	return text.replace(
		/\{\{(?:userAvatarPath|charAvatarPath|user_avatar|char_avatar)\}\}/gi,
		DEFAULT_SANDBOX_AVATAR_DATA_URI,
	);
}

/** 将楼层 <style> 内的 vh/dvh/svh 单位改写为宿主同步的 `--TH-viewport-height`，防止 iframe 高度坍塌或无限棘轮增长。 */
function rewriteVhUnitsInCss(css: string): string {
	return css.replace(
		/(?<![A-Za-z0-9_-])(\d+(?:\.\d+)?|\.\d+)(?:d|s|l)?vh\b/gi,
		"calc(var(--TH-viewport-height, 8.6px) * $1)",
	);
}

export const ST_CARD_UI_STYLE = `.st-card-ui { color: inherit; font: inherit; line-height: inherit; }
.st-card-ui #st-floor-root { white-space: pre-wrap; overflow-wrap: anywhere; }
.st-card-ui #st-floor-root[data-st-html="true"] { white-space: normal; }
.st-card-ui img { max-width: 100%; height: auto; }
.st-card-ui button { font: inherit; cursor: pointer; }
.char_avatar, .user_avatar { background-image: url("${DEFAULT_SANDBOX_AVATAR_DATA_URI}"); background-size: cover; background-position: center; }`;

const MAX_FLOOR_INLINE_HELPER_SCRIPTS_COUNT = 2;
const MAX_FLOOR_INLINE_HELPER_SCRIPTS_CHARS = 32_768;

/**
 * 仅轻量楼层内联辅助脚本（<=2 个且总长 <=32 KB）随单楼 iframe 运行；
 * 重型故事级 SPA 脚本套件由常驻 StorySandboxHost 单例承载，避免在 N 个楼层里重复加载与污染正文。
 */
function shouldRunHelperScriptsPerFloor(
	scripts: readonly { readonly content: string }[],
): boolean {
	if (
		scripts.length === 0 ||
		scripts.length > MAX_FLOOR_INLINE_HELPER_SCRIPTS_COUNT
	) {
		return false;
	}
	let totalChars = 0;
	for (const script of scripts) {
		totalChars += script.content.length;
		if (totalChars > MAX_FLOOR_INLINE_HELPER_SCRIPTS_CHARS) return false;
	}
	return true;
}

/**
 * 把 st-compat 的卡片配置变成原生楼层渲染器：显示层正则先变换原文，
 * 再套一层容器；助手脚本与交互桥垫片在同一 iframe 里运行。原文只读（I8）。
 */
export function createStCardFloorRenderer(
	config: StCardUiConfig | null,
	options?: { readonly userName?: string },
): FloorRendererDefinition | null {
	if (config === null) return null;
	const regexActive = config.regexEnabled && config.regexes.length > 0;
	const directHtmlActive =
		config.regexEnabled && config.directHtmlEnabled === true;
	const helperActive = config.helperEnabled && config.scripts.length > 0;
	const floorHelperActive =
		helperActive && shouldRunHelperScriptsPerFloor(config.scripts);
	const storyHostOnlyScripts = helperActive && !floorHelperActive;
	if (!regexActive && !directHtmlActive && !floorHelperActive) return null;
	const patterns: RegExp[] = [];
	let hasRiskyRegex = false;
	if (regexActive) {
		for (const entry of config.regexes) {
			if (isRiskyDisplayRegex(entry)) {
				// 畸形或高回溯风险正则不直接暴露给未受超时保护的匹配数组，交由 render() 内部隔离执行。
				hasRiskyRegex = true;
				continue;
			}
			const pattern = displayRegexPattern(entry);
			if (pattern !== null) patterns.push(pattern);
		}
		if (hasRiskyRegex) patterns.push(/(?:)/);
	}
	if (regexActive || directHtmlActive) {
		// 启用原卡前端时，直出 HTML / 围栏 HTML 开场白与楼层即便未命中正则也要正常渲染。
		patterns.push(DIRECT_ST_HTML_PATTERN);
	}
	// 轻量内联助手脚本需要在无正则命中时也可挂载楼层交互。
	if (floorHelperActive) patterns.push(/(?:)/);
	if (patterns.length === 0) return null;
	const id = floorHelperActive ? ST_HELPER_RENDERER_ID : ST_CONTENT_RENDERER_ID;
	return {
		id,
		name: "酒馆卡片前端",
		patterns,
		permissions: [...ST_RENDERER_PERMISSIONS],
		allowedStatePrefixes: [...ST_RENDERER_ALLOWED_STATE_PREFIXES],
		render: (input) => {
			const visibleRaw = stripHiddenBlocksForDisplay(input.raw);
			const transformed = regexActive
				? applyStDisplayRegexes(
						visibleRaw,
						config.regexes,
						config.characterName,
					)
				: { text: visibleRaw, applied: false, diagnostics: [] };
			const cleaned = stripResidualMvuTags(transformed.text);
			const unwrapped = unwrapHtmlFences(cleaned);
			const hasFencedHtml = unwrapped !== cleaned;
			const visibleCandidate = stripHiddenEmptyHtmlPlaceholders(unwrapped);
			const hasDirectHtml = containsDirectStHtml(visibleCandidate);
			const hasVisibleHtml =
				hasFencedHtml ||
				hasDirectHtml ||
				(transformed.applied && containsHtmlMarkup(visibleCandidate));
			// 重型故事级 SPA 脚本（StorySandboxHost 常驻）或含高回溯兜底正则的卡片：
			// 仅产出纯文本或隐藏空占位标签（如 display:none / hidden 槽位）时退回原生 React 正文排版，
			// 避免长对话在几十层楼同时挂载重型 iframe 导致页面卡顿与失去原生划选/排版能力。
			if (
				(storyHostOnlyScripts && !floorHelperActive && !hasVisibleHtml) ||
				(hasRiskyRegex &&
					!floorHelperActive &&
					!transformed.applied &&
					!hasFencedHtml &&
					!hasDirectHtml)
			) {
				return null;
			}
			const htmlMode = hasVisibleHtml;
			const bodySource = substituteDisplayAvatarMacros(
				htmlMode &&
					(hasDirectHtml ||
						/<!doctype\b|<\/?(?:html|head|body)\b/i.test(unwrapped))
					? stripDocumentShell(unwrapped)
					: unwrapped,
			);
			const body = htmlMode
				? formatMixedStHtml(bodySource)
				: escapeFloorHtml(unwrapped.trimEnd());
			const state = isJsonObject(input.state) ? input.state : null;
			const mvu = state !== null && isJsonObject(state.mvu) ? state.mvu : {};
			const nativeState =
				state !== null && isJsonObject(state.$native) ? state.$native : {};
			return {
				html: `<div class="st-card-ui"><div id="st-floor-root"${
					htmlMode ? ' data-st-html="true"' : ""
				}>${body}</div></div>`,
				style: ST_CARD_UI_STYLE,
				script: buildStCardUiScript({
					rendererId: id,
					nodeId: input.nodeId,
					characterName: config.characterName,
					...(options?.userName ? { userName: options.userName } : {}),
					raw: input.raw,
					mvu,
					nativeState,
					scripts: floorHelperActive ? config.scripts : [],
					events: ST_HELPER_TAVERN_EVENTS,
					regexEnabled: config.regexEnabled,
					tavernRegexes: config.regexes.map((entry) => ({
						id: entry.id,
						name: entry.name,
						findRegex: entry.findRegex,
						replaceString: entry.replaceString,
						trimStrings: entry.trimStrings,
						enabled: config.regexEnabled,
						scope: "character" as const,
					})),
					...(transformed.diagnostics.length > 0
						? { regexDiagnostics: transformed.diagnostics }
						: {}),
				}),
			};
		},
	};
}

const VOID_HTML_TAGS = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

function stripHiddenBlocksForDisplay(raw: string): string {
	const parser = new BlockParser();
	parser.push(raw);
	return renderVisibleContent(parser.finish()).trimEnd();
}

function renderVisibleContent(items: readonly ParsedContent[]): string {
	let output = "";
	for (const item of items) {
		if (item.kind === "text") {
			output += item.text;
			continue;
		}
		if (item.type.display.kind === "hidden") continue;
		const inner = renderVisibleContent(item.content);
		output += item.complete
			? `<${item.name}>${inner}</${item.name}>`
			: `<${item.name}>${inner}`;
	}
	return output;
}

interface RawHtmlBlock {
	readonly tagName: "script" | "style";
	readonly openTag: string;
	readonly attrs: string;
	readonly bodyStart: number;
	readonly bodyEnd: number;
	readonly closeTag: string;
	readonly end: number;
}

const RAW_HTML_OPEN_TAG_RE = /^<(script|style)((?:"[^"]*"|'[^']*'|[^>"'])*)>/i;

function matchRawHtmlBlockAt(
	text: string,
	openPos: number,
): RawHtmlBlock | null {
	const openMatch = RAW_HTML_OPEN_TAG_RE.exec(text.slice(openPos));
	if (openMatch === null) return null;
	const tagName = (openMatch[1] ?? "").toLowerCase() as "script" | "style";
	const attrs = openMatch[2] ?? "";
	const openTag = openMatch[0];
	const bodyStart = openPos + openTag.length;
	const closeMatch =
		tagName === "script"
			? shouldRewriteInlineScriptTag(attrs)
				? findJsScriptClose(text, bodyStart)
				: (() => {
						const re = /<\/script\s*>/i;
						const m = re.exec(text.slice(bodyStart));
						return m === null
							? null
							: {
									bodyEnd: bodyStart + m.index,
									closeEnd: bodyStart + m.index + m[0].length,
								};
					})()
			: findCssStyleClose(text, bodyStart);
	const bodyEnd = closeMatch === null ? text.length : closeMatch.bodyEnd;
	const end = closeMatch === null ? text.length : closeMatch.closeEnd;
	const closeTag = closeMatch === null ? "" : text.slice(bodyEnd, end);
	return {
		tagName,
		openTag,
		attrs,
		bodyStart,
		bodyEnd,
		closeTag,
		end,
	};
}

/**
 * 仅对 `<script>` / `<style>` 区块之外的文本执行变换，严禁误改大体积内联脚本或样式字面量内部。
 */
function transformOutsideRawHtmlBlocks(
	text: string,
	transform: (chunk: string) => string,
): string {
	let out = "";
	let cursor = 0;
	let searchFrom = 0;
	while (searchFrom < text.length) {
		const open = text.indexOf("<", searchFrom);
		if (open === -1) break;
		const block = matchRawHtmlBlockAt(text, open);
		if (block === null) {
			searchFrom = open + 1;
			continue;
		}
		if (open > cursor) {
			out += transform(text.slice(cursor, open));
		}
		out += text.slice(open, block.end);
		cursor = block.end;
		searchFrom = block.end;
	}
	if (cursor < text.length) {
		out += transform(text.slice(cursor));
	}
	return out;
}

const MVU_PATCH_OPS = new Set([
	"add",
	"replace",
	"remove",
	"insert",
	"move",
	"copy",
	"test",
	"delta",
]);

function isMvuJsonPatchArray(rawJson: string): boolean {
	const trimmed = rawJson.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return false;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (!Array.isArray(parsed) || parsed.length === 0) return false;
		return parsed.every(
			(item) =>
				typeof item === "object" &&
				item !== null &&
				!Array.isArray(item) &&
				typeof (item as Record<string, unknown>).op === "string" &&
				MVU_PATCH_OPS.has((item as Record<string, unknown>).op as string) &&
				typeof (item as Record<string, unknown>).path === "string" &&
				((item as Record<string, unknown>).path as string).startsWith("/"),
		);
	} catch {
		return false;
	}
}

function stripResidualMvuTags(text: string): string {
	return transformOutsideRawHtmlBlocks(text, (chunk) =>
		chunk
			.replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, "")
			.replace(/<JSONPatch>[\s\S]*?<\/JSONPatch>/gi, "")
			.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, "")
			.replace(
				/```(?:json|jsonpatch)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gi,
				(full, body: string) => (isMvuJsonPatchArray(body) ? "" : full),
			)
			.replace(/\r\n/g, "\n")
			.replace(/\n{3,}/g, "\n\n"),
	);
}

function stripDocumentShell(text: string): string {
	return transformOutsideRawHtmlBlocks(text, (chunk) =>
		chunk
			.replace(/<!doctype[^>]*>\s*/gi, "")
			.replace(/<\/?(?:html|head|body)\b[^>]*>\s*/gi, ""),
	);
}

/**
 * 按行首/行尾围栏配对拆开 Markdown HTML 围栏，且扫描闭合围栏时跳过 `<script>` / `<style>` 内部，
 * 避免脚本模板字符串里的反引号提前截断围栏导致外层残留裸 ` ``` `。
 */
function unwrapHtmlFences(text: string): string {
	const len = text.length;
	let out = "";
	let pos = 0;

	const findLineEnd = (from: number): number => {
		const nl = text.indexOf("\n", from);
		return nl === -1 ? len : nl;
	};

	const findClosingFence = (
		contentStart: number,
		fenceLen: number,
	): { readonly closeStart: number; readonly afterClose: number } | null => {
		const closeRe = new RegExp(`^[ \\t]*\`{${fenceLen},}[ \\t]*\\r?$`);
		const trailingCloseRe = new RegExp(
			`^(.*>)[ \\t]*\`{${fenceLen},}[ \\t]*\\r?$`,
		);
		let scan = contentStart;
		let atLineStart = true;
		while (scan < len) {
			if (atLineStart) {
				const lineEnd = findLineEnd(scan);
				const line = text.slice(scan, lineEnd);
				if (closeRe.test(line)) {
					return {
						closeStart: scan,
						afterClose: lineEnd < len ? lineEnd + 1 : len,
					};
				}
				if (!/<(?:script|style)\b/i.test(line)) {
					const trailing = trailingCloseRe.exec(line);
					if (trailing?.[1] !== undefined) {
						return {
							closeStart: scan + trailing[1].length,
							afterClose: lineEnd < len ? lineEnd + 1 : len,
						};
					}
				}
			}
			const ch = text[scan];
			if (ch === "<") {
				const block = matchRawHtmlBlockAt(text, scan);
				if (block !== null) {
					scan = block.end;
					atLineStart = scan > 0 && text[scan - 1] === "\n";
					continue;
				}
			}
			atLineStart = ch === "\n";
			scan += 1;
		}
		return null;
	};

	let atLineStart = true;
	while (pos < len) {
		if (atLineStart) {
			const lineEnd = findLineEnd(pos);
			const line = text.slice(pos, lineEnd);
			const openMatch = /^[ \t]*(`{3,})(?:html?|xml|text|txt)?[ \t]*\r?$/i.exec(
				line,
			);
			if (openMatch !== null && lineEnd < len) {
				const fenceLen = (openMatch[1] ?? "```").length;
				const contentStart = lineEnd + 1;
				const closed = findClosingFence(contentStart, fenceLen);
				if (closed !== null) {
					const inner = text.slice(contentStart, closed.closeStart).trim();
					if (/^(?:<!doctype\b|<[a-zA-Z])/i.test(inner)) {
						out += stripDocumentShell(inner);
						if (closed.afterClose < len) out += "\n";
						pos = closed.afterClose;
						atLineStart = true;
						continue;
					}
				}
			}
		}
		if (text[pos] === "<") {
			const block = matchRawHtmlBlockAt(text, pos);
			if (block !== null) {
				out += text.slice(pos, block.end);
				pos = block.end;
				atLineStart = pos > 0 && text[pos - 1] === "\n";
				continue;
			}
		}
		const ch = text[pos] ?? "";
		out += ch;
		atLineStart = ch === "\n";
		pos += 1;
	}
	return out;
}

const DIRECT_ST_HTML_PATTERN =
	/```(?:html?|xml)?\s*\n\s*(?:<!doctype\b|<[a-zA-Z])|<(?:!doctype|html|head|body|style|script|link|div|section|article|main|header|footer|nav|aside|table|thead|tbody|tr|td|th|iframe|svg|canvas|button|details|summary|figure|figcaption|ul|ol|li|img|audio|video|form|input|select|textarea|h[1-6])(?:\s|>|\/)|<(?:p|span)\s+(?:class|style|id|data-)/i;

const HIDDEN_EMPTY_HTML_TAG_RE =
	/<(span|div|section|aside|p|i|b)\b[^>]*(?:\bhidden(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?|style\s*=\s*(?:"[^"]*display\s*:\s*none[^"]*"|'[^']*display\s*:\s*none[^']*'))[^>]*>\s*<\/\1>/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

function stripHiddenEmptyHtmlPlaceholders(text: string): string {
	return text
		.replace(HTML_COMMENT_RE, "")
		.replace(HIDDEN_EMPTY_HTML_TAG_RE, "");
}

function containsHtmlMarkup(text: string): boolean {
	return /<[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>]*)?>/.test(text);
}

export function containsDirectStHtml(text: string): boolean {
	return DIRECT_ST_HTML_PATTERN.test(text);
}

/**
 * HTML 模板往往带有缩进换行，但在它外面的纯文本段落又靠换行分段。
 * 只在闭合标签层级归零的纯文本间隙把换行转成 `<br>`，避免 HTML 卡片内部被撑出大段空白。
 */
function formatMixedStHtml(text: string): string {
	let result = "";
	let depth = 0;
	let index = 0;
	const emitText = (chunk: string) => {
		result += depth === 0 ? chunk.replaceAll("\n", "<br>") : chunk;
	};
	while (index < text.length) {
		const open = text.indexOf("<", index);
		if (open === -1) {
			emitText(text.slice(index));
			break;
		}
		if (open > index) {
			emitText(text.slice(index, open));
		}
		if (text.startsWith("<!--", open)) {
			const commentEnd = text.indexOf("-->", open + 4);
			const end = commentEnd === -1 ? text.length : commentEnd + 3;
			result += text.slice(open, end);
			index = end;
			continue;
		}
		const match =
			/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/.exec(
				text.slice(open),
			);
		if (match === null) {
			emitText("<");
			index = open + 1;
			continue;
		}
		const closing = match[1] === "/";
		const tagName = (match[2] ?? "").toLowerCase();
		const rest = match[3] ?? "";
		const selfClosing =
			rest.trimEnd().endsWith("/") || VOID_HTML_TAGS.has(tagName);
		const tagEnd = open + match[0].length;
		if (!closing && (tagName === "script" || tagName === "style")) {
			const block = matchRawHtmlBlockAt(text, open);
			if (block !== null) {
				if (
					block.tagName === "script" &&
					shouldRewriteInlineScriptTag(block.attrs)
				) {
					const rawBody = text.slice(block.bodyStart, block.bodyEnd);
					const safeBody = escapeClosingScriptTagInJs(
						rewriteStCompatParentRefs(rawBody, {
							rewriteBareParentKnownProps: true,
						}),
					);
					result += block.openTag + safeBody + block.closeTag;
				} else if (block.tagName === "style") {
					const rawCss = text.slice(block.bodyStart, block.bodyEnd);
					result +=
						block.openTag + rewriteVhUnitsInCss(rawCss) + block.closeTag;
				} else {
					result += text.slice(open, block.end);
				}
				index = block.end;
				continue;
			}
		}
		result += match[0];
		if (closing) {
			depth = Math.max(0, depth - 1);
		} else if (!selfClosing) {
			depth += 1;
		}
		index = tagEnd;
	}
	return result.trim();
}

function shouldRewriteInlineScriptTag(attrs: string): boolean {
	if (/\bsrc\s*=/i.test(attrs)) return false;
	const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(
		attrs,
	);
	if (typeMatch === null) return true;
	const rawType = typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? "";
	return isExecutableHtmlScriptType(rawType);
}
