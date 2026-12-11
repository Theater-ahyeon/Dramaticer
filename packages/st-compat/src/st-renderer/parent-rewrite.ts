/**
 * 安全改写角色卡脚本中的 `window.parent` / `window.top` / `globalThis.parent` / `self.parent` 引用，
 * 指向沙箱局部代理 `window.__stParentShim`（不触碰真实跨域父窗口，且严格跳过字符串、注释与正则字面量）。
 */

export interface RewriteStParentRefsOptions {
	/**
	 * ES Module 脚本或楼层内联 `<script>` 无法用 IIFE 形参 `(parent, top)` 遮蔽全局名，
	 * 开启后会额外把裸 `parent.<已知窗口属性>` / `top.<已知窗口属性>` 安全重定向至 `__stParentShim`。
	 */
	readonly rewriteBareParentKnownProps?: boolean;
}

type TokenKind =
	| "ident"
	| "string"
	| "number"
	| "regex"
	| "punct"
	| "template_head"
	| "template_tail";

interface JsToken {
	readonly kind: TokenKind;
	readonly start: number;
	readonly end: number;
	readonly value: string;
	readonly closesControlParen?: boolean;
}

const SHIM_EXPR = "(window.__stParentShim||window)";
const GLOBAL_ROOTS = new Set(["window", "globalThis", "self"]);
const PARENT_KEYS = new Set(["parent", "top"]);
const DECLARATION_KEYWORDS = new Set([
	"var",
	"let",
	"const",
	"function",
	"class",
]);
const NON_RECEIVER_KEYWORDS = new Set([
	"return",
	"throw",
	"typeof",
	"void",
	"delete",
	"new",
	"in",
	"of",
	"await",
	"yield",
	"case",
	"else",
	"do",
	"var",
	"let",
	"const",
	"function",
	"class",
	"import",
	"export",
	"default",
	"if",
	"for",
	"while",
	"with",
	"switch",
	"try",
	"catch",
	"finally",
	"break",
	"continue",
	"super",
	"extends",
	"instanceof",
]);
const SKIP_AFTER_INDIRECT_PARENT = new Set([
	"=",
	"+=",
	"-=",
	"*=",
	"/=",
	"%=",
	"**=",
	"<<=",
	">>=",
	">>>=",
	"&=",
	"^=",
	"|=",
	"&&=",
	"||=",
	"??=",
	"++",
	"--",
	"(",
]);
const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);
const REGEX_PRECEDING_KEYWORDS = new Set([
	"return",
	"throw",
	"case",
	"in",
	"instanceof",
	"typeof",
	"void",
	"delete",
	"new",
	"else",
	"do",
	"of",
	"yield",
	"await",
	"export",
	"default",
]);
const REGEX_PRECEDING_PUNCTS = new Set([
	"(",
	"[",
	"{",
	"}",
	",",
	";",
	":",
	"?",
	"!",
	"~",
	"=",
	"==",
	"===",
	"!=",
	"!==",
	"<",
	"<=",
	">",
	">=",
	"+",
	"-",
	"*",
	"/",
	"%",
	"**",
	"&",
	"|",
	"^",
	"&&",
	"||",
	"??",
	"<<",
	">>",
	">>>",
	"=>",
	"+=",
	"-=",
	"*=",
	"/=",
	"%=",
	"&&=",
	"||=",
	"??=",
	"...",
]);

const BARE_PARENT_KNOWN_PROPS = new Set([
	"document",
	"SillyTavern",
	"TavernHelper",
	"$",
	"jQuery",
	"_",
	"Vue",
	"toastr",
	"Mvu",
	"z",
	"Zod",
	"YAML",
	"jsyaml",
	"tavern_events",
	"Function",
	"eval",
	"setTimeout",
	"clearTimeout",
	"setInterval",
	"clearInterval",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"localStorage",
	"sessionStorage",
	"indexedDB",
	"location",
	"navigator",
	"eventOn",
	"eventOnce",
	"eventEmit",
	"eventOnButton",
	"getButtonEvent",
	"eventRemoveListener",
	"eventClearEvent",
	"eventClearAll",
	"eventMakeFirst",
	"eventMakeLast",
	"getVariables",
	"getNativeVariables",
	"getNativeVariable",
	"getVariable",
	"replaceVariables",
	"insertOrAssignVariable",
	"insertOrAssignVariables",
	"insertVariables",
	"updateVariablesWith",
	"deleteVariable",
	"getChatMessages",
	"getChatMessage",
	"getLastMessageId",
	"getCurrentMessageId",
	"refreshChatMessages",
	"setChatMessages",
	"updateChatMessages",
	"createChatMessages",
	"deleteChatMessages",
	"getLorebookEntries",
	"setLorebookEntries",
	"createLorebookEntries",
	"deleteLorebookEntries",
	"getWorldbook",
	"setWorldbook",
	"getWorldbookNames",
	"getCharWorldbookNames",
	"getChatWorldbookName",
	"getLorebookSettings",
	"setLorebookSettings",
	"getTavernRegexes",
	"isCharacterTavernRegexesEnabled",
	"getTavernHelperVersion",
	"getTavernVersion",
	"getScriptId",
	"getScriptName",
	"getScriptInfo",
	"replaceScriptInfo",
	"getIframeName",
	"getScriptButtons",
	"replaceScriptButtons",
	"appendInexistentScriptButtons",
	"power_user",
	"powerUserSettings",
	"extension_settings",
	"chat_metadata",
	"saveChat",
	"saveChatConditional",
	"saveChatDebounced",
	"saveSettings",
	"saveSettingsDebounced",
	"saveMetadata",
	"saveMetadataDebounced",
	"updateChatMetadata",
	"reloadCurrentChat",
	"updateMessageBlock",
	"printMessages",
	"reloadIframe",
	"refreshOneMessage",
	"isAdmin",
	"initializeGlobal",
	"setExtensionPrompt",
	"callPopup",
	"callGenericPopup",
	"openImage",
	"triggerSlash",
	"triggerSlashWithResult",
	"injectPrompts",
	"uninjectPrompts",
	"getInjectedPrompts",
	"generate",
	"generateRaw",
	"generateQuiet",
	"registerOverlay",
	"postMessage",
	"addEventListener",
	"removeEventListener",
	"dispatchEvent",
	"getComputedStyle",
	"matchMedia",
	"parent",
	"top",
	"window",
	"self",
]);

const MULTI_CHAR_PUNCTS = [
	">>>",
	"===",
	"!==",
	"&&=",
	"||=",
	"??=",
	"...",
	"?.",
	"==",
	"!=",
	"<=",
	">=",
	"=>",
	"++",
	"--",
	"&&",
	"||",
	"??",
	"<<",
	">>",
	"**",
	"+=",
	"-=",
	"*=",
	"/=",
	"%=",
];

const EXECUTABLE_SCRIPT_TYPES = new Set([
	"",
	"text/javascript",
	"application/javascript",
	"application/ecmascript",
	"text/ecmascript",
	"text/jscript",
	"text/livescript",
	"application/x-javascript",
	"text/javascript1.0",
	"text/javascript1.1",
	"text/javascript1.2",
	"text/javascript1.3",
	"text/javascript1.4",
	"text/javascript1.5",
	"module",
]);

export function isExecutableHtmlScriptType(
	rawType: string | null | undefined,
): boolean {
	const normalized = String(rawType ?? "")
		.split(";")[0]
		?.trim()
		.toLowerCase();
	return EXECUTABLE_SCRIPT_TYPES.has(normalized ?? "");
}

function isIdentStart(code: number): boolean {
	return (
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		code === 95 ||
		code === 36 ||
		code >= 128
	);
}

function isIdentPart(code: number): boolean {
	return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isDigit(code: number): boolean {
	return code >= 48 && code <= 57;
}

function isWhitespace(code: number): boolean {
	return (
		code === 32 ||
		code === 9 ||
		code === 10 ||
		code === 13 ||
		code === 12 ||
		code === 11 ||
		code === 0xfeff
	);
}

function canPrecedeRegex(prev: JsToken | null): boolean {
	if (prev === null) return true;
	if (prev.kind === "template_head") return true;
	if (prev.kind === "ident") return REGEX_PRECEDING_KEYWORDS.has(prev.value);
	if (prev.kind === "punct") {
		if (prev.value === ")") return prev.closesControlParen === true;
		return REGEX_PRECEDING_PUNCTS.has(prev.value);
	}
	return false;
}

function decodeSimpleStringLiteral(tokenValue: string): string | null {
	if (tokenValue.length < 2) return null;
	const quote = tokenValue[0];
	if (
		(quote !== '"' && quote !== "'") ||
		tokenValue[tokenValue.length - 1] !== quote
	) {
		return null;
	}
	const inner = tokenValue.slice(1, -1);
	if (inner.includes("\\")) return null;
	return inner;
}

function tokenizeJs(source: string): JsToken[] {
	const tokens: JsToken[] = [];
	const len = source.length;
	const templateStack: Array<{ braceDepth: number }> = [];
	const parenStack: boolean[] = [];
	let i = 0;

	const scanTemplateSegment = (startPos: number): void => {
		let pos = startPos;
		while (pos < len) {
			const ch = source[pos];
			if (ch === "\\") {
				pos += 2;
				continue;
			}
			if (ch === "`") {
				tokens.push({
					kind: "template_tail",
					start: startPos,
					end: pos + 1,
					value: source.slice(startPos, pos + 1),
				});
				i = pos + 1;
				return;
			}
			if (ch === "$" && source[pos + 1] === "{") {
				tokens.push({
					kind: "template_head",
					start: startPos,
					end: pos + 2,
					value: source.slice(startPos, pos + 2),
				});
				templateStack.push({ braceDepth: 0 });
				i = pos + 2;
				return;
			}
			pos += 1;
		}
		tokens.push({
			kind: "template_tail",
			start: startPos,
			end: len,
			value: source.slice(startPos, len),
		});
		i = len;
	};

	while (i < len) {
		const code = source.charCodeAt(i);
		if (isWhitespace(code)) {
			i += 1;
			continue;
		}
		const ch = source[i];
		const next = source[i + 1];

		// 单行注释
		if (ch === "/" && next === "/") {
			i += 2;
			while (i < len && source[i] !== "\n" && source[i] !== "\r") i += 1;
			continue;
		}
		// 多行注释
		if (ch === "/" && next === "*") {
			i += 2;
			while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
			if (i < len) i += 2;
			continue;
		}
		// 字符串字面量
		if (ch === '"' || ch === "'") {
			const start = i;
			const quote = ch;
			i += 1;
			while (i < len) {
				const c = source[i];
				if (c === "\\") {
					i += 2;
					continue;
				}
				if (c === quote) {
					i += 1;
					break;
				}
				if (c === "\n" || c === "\r") break;
				i += 1;
			}
			tokens.push({
				kind: "string",
				start,
				end: i,
				value: source.slice(start, i),
			});
			continue;
		}
		// 模板字符串
		if (ch === "`") {
			scanTemplateSegment(i + 1);
			continue;
		}
		// 模板插值内的花括号配对
		if (ch === "{" && templateStack.length > 0) {
			const top = templateStack[templateStack.length - 1];
			if (top !== undefined) top.braceDepth += 1;
			tokens.push({ kind: "punct", start: i, end: i + 1, value: "{" });
			i += 1;
			continue;
		}
		if (ch === "}" && templateStack.length > 0) {
			const top = templateStack[templateStack.length - 1];
			if (top !== undefined && top.braceDepth === 0) {
				templateStack.pop();
				scanTemplateSegment(i + 1);
				continue;
			}
			if (top !== undefined) top.braceDepth -= 1;
			tokens.push({ kind: "punct", start: i, end: i + 1, value: "}" });
			i += 1;
			continue;
		}
		// 正则字面量（与除法 `/` 区分）
		if (ch === "/") {
			const prev =
				tokens.length > 0 ? (tokens[tokens.length - 1] ?? null) : null;
			if (canPrecedeRegex(prev)) {
				const start = i;
				i += 1;
				let inClass = false;
				while (i < len) {
					const c = source[i];
					if (c === "\\") {
						i += 2;
						continue;
					}
					if (c === "[") {
						inClass = true;
						i += 1;
						continue;
					}
					if (c === "]") {
						inClass = false;
						i += 1;
						continue;
					}
					if (c === "/" && !inClass) {
						i += 1;
						while (i < len && /[a-zA-Z]/.test(source[i] ?? "")) i += 1;
						break;
					}
					if (c === "\n" || c === "\r") break;
					i += 1;
				}
				tokens.push({
					kind: "regex",
					start,
					end: i,
					value: source.slice(start, i),
				});
				continue;
			}
		}
		// 数字字面量
		if (
			isDigit(code) ||
			(ch === "." && i + 1 < len && isDigit(source.charCodeAt(i + 1)))
		) {
			const start = i;
			i += 1;
			while (i < len) {
				const c = source[i];
				if (
					c !== undefined &&
					(/[0-9a-fA-FxXoObBnN._]/.test(c) ||
						((c === "+" || c === "-") &&
							(source[i - 1] === "e" || source[i - 1] === "E")))
				) {
					i += 1;
					continue;
				}
				break;
			}
			tokens.push({
				kind: "number",
				start,
				end: i,
				value: source.slice(start, i),
			});
			continue;
		}
		// 标识符
		if (isIdentStart(code)) {
			const start = i;
			i += 1;
			while (i < len && isIdentPart(source.charCodeAt(i))) i += 1;
			tokens.push({
				kind: "ident",
				start,
				end: i,
				value: source.slice(start, i),
			});
			continue;
		}
		// 多字符标点
		let matchedPunct: string | null = null;
		for (const candidate of MULTI_CHAR_PUNCTS) {
			if (source.startsWith(candidate, i)) {
				// `?.` 后紧跟数字属于三元运算符 `a ? .5 : 1`，不是可选链
				if (
					candidate === "?." &&
					i + 2 < len &&
					isDigit(source.charCodeAt(i + 2))
				) {
					continue;
				}
				matchedPunct = candidate;
				break;
			}
		}
		if (matchedPunct !== null) {
			tokens.push({
				kind: "punct",
				start: i,
				end: i + matchedPunct.length,
				value: matchedPunct,
			});
			i += matchedPunct.length;
			continue;
		}
		// 单字符标点（顺便跟踪 if/while/for/with 后的圆括号，用于区分正则）
		if (ch === "(") {
			const prev = tokens.length > 0 ? tokens[tokens.length - 1] : undefined;
			parenStack.push(
				prev !== undefined &&
					prev.kind === "ident" &&
					CONTROL_PAREN_KEYWORDS.has(prev.value),
			);
			tokens.push({ kind: "punct", start: i, end: i + 1, value: "(" });
			i += 1;
			continue;
		}
		if (ch === ")") {
			const closesControl = parenStack.pop() === true;
			tokens.push({
				kind: "punct",
				start: i,
				end: i + 1,
				value: ")",
				...(closesControl ? { closesControlParen: true } : {}),
			});
			i += 1;
			continue;
		}
		tokens.push({
			kind: "punct",
			start: i,
			end: i + 1,
			value: ch ?? "",
		});
		i += 1;
	}

	return tokens;
}

interface TextReplacement {
	readonly start: number;
	readonly end: number;
	readonly replacement: string;
}

export function rewriteStCompatParentRefs(
	source: string,
	options: RewriteStParentRefsOptions = {},
): string {
	if (!source.includes("parent") && !source.includes("top")) {
		return source;
	}
	const tokens = tokenizeJs(source);
	const replacements: TextReplacement[] = [];
	const rewriteBare = options.rewriteBareParentKnownProps === true;

	for (let idx = 0; idx < tokens.length; idx += 1) {
		const tok = tokens[idx];
		if (tok === undefined || tok.kind !== "ident") continue;
		const prev = idx > 0 ? tokens[idx - 1] : undefined;
		if (
			prev !== undefined &&
			prev.kind === "punct" &&
			(prev.value === "." || prev.value === "?.")
		) {
			continue;
		}
		if (
			prev !== undefined &&
			prev.kind === "ident" &&
			DECLARATION_KEYWORDS.has(prev.value)
		) {
			continue;
		}

		// 规则 1：显式全局根 window/globalThis/self 上的 parent/top
		if (GLOBAL_ROOTS.has(tok.value)) {
			const t1 = tokens[idx + 1];
			const t2 = tokens[idx + 2];
			const t3 = tokens[idx + 3];
			const t4 = tokens[idx + 4];
			if (
				t1 !== undefined &&
				t1.kind === "punct" &&
				(t1.value === "." || t1.value === "?.") &&
				t2 !== undefined &&
				t2.kind === "ident" &&
				PARENT_KEYS.has(t2.value)
			) {
				if (t3?.kind === "punct" && t3.value === "=") continue;
				replacements.push({
					start: tok.start,
					end: t2.end,
					replacement: SHIM_EXPR,
				});
				idx += 2;
				continue;
			}
			if (
				t1 !== undefined &&
				t1.kind === "punct" &&
				t1.value === "[" &&
				t2 !== undefined &&
				t2.kind === "string" &&
				t3 !== undefined &&
				t3.kind === "punct" &&
				t3.value === "]"
			) {
				const key = decodeSimpleStringLiteral(t2.value);
				if (key !== null && PARENT_KEYS.has(key)) {
					if (t4?.kind === "punct" && t4.value === "=") continue;
					replacements.push({
						start: tok.start,
						end: t3.end,
						replacement: SHIM_EXPR,
					});
					idx += 3;
					continue;
				}
			}
			if (
				t1 !== undefined &&
				t1.kind === "punct" &&
				t1.value === "?." &&
				t2 !== undefined &&
				t2.kind === "punct" &&
				t2.value === "[" &&
				t3 !== undefined &&
				t3.kind === "string" &&
				t4 !== undefined &&
				t4.kind === "punct" &&
				t4.value === "]"
			) {
				const key = decodeSimpleStringLiteral(t3.value);
				const t5 = tokens[idx + 5];
				if (key !== null && PARENT_KEYS.has(key)) {
					if (t5?.kind === "punct" && t5.value === "=") continue;
					replacements.push({
						start: tok.start,
						end: t4.end,
						replacement: SHIM_EXPR,
					});
					idx += 4;
					continue;
				}
			}
			continue;
		}

		// 规则 2：ES Module 或内联 <script> 中的裸 parent.<已知属性> / top.<已知属性>
		if (rewriteBare && PARENT_KEYS.has(tok.value)) {
			const t1 = tokens[idx + 1];
			const t2 = tokens[idx + 2];
			const t3 = tokens[idx + 3];
			if (
				t1 !== undefined &&
				t1.kind === "punct" &&
				(t1.value === "." || t1.value === "?.") &&
				t2 !== undefined &&
				t2.kind === "ident" &&
				BARE_PARENT_KNOWN_PROPS.has(t2.value)
			) {
				replacements.push({
					start: tok.start,
					end: tok.end,
					replacement: SHIM_EXPR,
				});
				continue;
			}
			if (
				t1 !== undefined &&
				t1.kind === "punct" &&
				t1.value === "[" &&
				t2 !== undefined &&
				t2.kind === "string" &&
				t3 !== undefined &&
				t3.kind === "punct" &&
				t3.value === "]"
			) {
				const key = decodeSimpleStringLiteral(t2.value);
				if (key !== null && BARE_PARENT_KNOWN_PROPS.has(key)) {
					replacements.push({
						start: tok.start,
						end: tok.end,
						replacement: SHIM_EXPR,
					});
					continue;
				}
			}
		}

		// 规则 3：间接窗口引用 `<ident>.top` / `<ident>.parent`（如 `win.top`、`host.top.XSD2`）
		// 经运行期指针身份检查 `__stSafeWin` 仅在值等于真实跨域 parent/top 时替换为代理，绝不误伤普通对象 `{ top, parent }`。
		if (!NON_RECEIVER_KEYWORDS.has(tok.value)) {
			const t1 = tokens[idx + 1];
			const t2 = tokens[idx + 2];
			const t3 = tokens[idx + 3];
			if (
				t1 !== undefined &&
				t1.kind === "punct" &&
				(t1.value === "." || t1.value === "?.") &&
				t2 !== undefined &&
				t2.kind === "ident" &&
				PARENT_KEYS.has(t2.value)
			) {
				const prevIsUpdate =
					prev?.kind === "punct" &&
					(prev.value === "++" || prev.value === "--");
				const prevIsDelete = prev?.kind === "ident" && prev.value === "delete";
				const nextIsMember =
					t3?.kind === "punct" &&
					(t3.value === "." || t3.value === "?." || t3.value === "[");
				const skipAfter =
					(t3?.kind === "punct" && SKIP_AFTER_INDIRECT_PARENT.has(t3.value)) ||
					t3?.kind === "template_head" ||
					t3?.kind === "template_tail";
				if (!prevIsUpdate && !skipAfter && (!prevIsDelete || nextIsMember)) {
					const rawExpr = source.slice(tok.start, t2.end);
					const wrapped = `(window.__stSafeWin?window.__stSafeWin(${rawExpr}):${rawExpr})`;
					if (
						t1.value === "?." &&
						t3 !== undefined &&
						t3.kind === "punct" &&
						(t3.value === "." || t3.value === "[")
					) {
						replacements.push({
							start: tok.start,
							end: t3.end,
							replacement: t3.value === "." ? `${wrapped}?.` : `${wrapped}?.[`,
						});
						idx += 3;
					} else {
						replacements.push({
							start: tok.start,
							end: t2.end,
							replacement: wrapped,
						});
						idx += 2;
					}
				}
			}
		}
	}

	if (replacements.length === 0) return source;
	let out = "";
	let cursor = 0;
	for (const item of replacements) {
		out += source.slice(cursor, item.start);
		out += item.replacement;
		cursor = item.end;
	}
	out += source.slice(cursor);
	return out;
}

export interface RawHtmlTagCloseMatch {
	readonly bodyEnd: number;
	readonly closeEnd: number;
}

/**
 * 在可执行 `<script>` 内跳过 JS 字符串、模板字符串、注释与正则字面量，
 * 查找真正位于代码层的 `</script>` 闭合标签；若遇未闭合语法则回退到最后一个 `</script>`。
 */
export function findJsScriptClose(
	source: string,
	bodyStart: number,
): RawHtmlTagCloseMatch | null {
	const len = source.length;
	const templateStack: Array<{ braceDepth: number }> = [];
	const parenStack: boolean[] = [];
	let prevToken: JsToken | null = null;
	let i = bodyStart;

	const scanTemplateSegment = (startPos: number): void => {
		let pos = startPos;
		while (pos < len) {
			const ch = source[pos];
			if (ch === "\\") {
				pos += 2;
				continue;
			}
			if (ch === "`") {
				prevToken = {
					kind: "template_tail",
					start: startPos,
					end: pos + 1,
					value: "`",
				};
				i = pos + 1;
				return;
			}
			if (ch === "$" && source[pos + 1] === "{") {
				prevToken = {
					kind: "template_head",
					start: startPos,
					end: pos + 2,
					value: "${",
				};
				templateStack.push({ braceDepth: 0 });
				i = pos + 2;
				return;
			}
			pos += 1;
		}
		i = len;
	};

	while (i < len) {
		const code = source.charCodeAt(i);
		if (isWhitespace(code)) {
			i += 1;
			continue;
		}
		const ch = source[i];
		const next = source[i + 1];

		if (ch === "<" && next === "/") {
			const closeMatch = /^<\/script\s*>/i.exec(source.slice(i));
			if (closeMatch !== null) {
				return { bodyEnd: i, closeEnd: i + closeMatch[0].length };
			}
		}
		if (ch === "/" && next === "/") {
			i += 2;
			while (i < len && source[i] !== "\n" && source[i] !== "\r") {
				if (source[i] === "<" && source[i + 1] === "/") {
					const closeMatch = /^<\/script\s*>/i.exec(source.slice(i));
					if (closeMatch !== null)
						return { bodyEnd: i, closeEnd: i + closeMatch[0].length };
				}
				i += 1;
			}
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
			if (i < len) i += 2;
			continue;
		}
		if (ch === '"' || ch === "'") {
			const start = i;
			const quote = ch;
			i += 1;
			while (i < len) {
				const c = source[i];
				if (c === "\\") {
					i += 2;
					continue;
				}
				if (c === quote) {
					i += 1;
					break;
				}
				if (c === "\n" || c === "\r") break;
				i += 1;
			}
			prevToken = { kind: "string", start, end: i, value: "" };
			continue;
		}
		if (ch === "`") {
			scanTemplateSegment(i + 1);
			continue;
		}
		if (ch === "{" && templateStack.length > 0) {
			const top = templateStack[templateStack.length - 1];
			if (top !== undefined) top.braceDepth += 1;
			prevToken = { kind: "punct", start: i, end: i + 1, value: "{" };
			i += 1;
			continue;
		}
		if (ch === "}" && templateStack.length > 0) {
			const top = templateStack[templateStack.length - 1];
			if (top !== undefined && top.braceDepth === 0) {
				templateStack.pop();
				scanTemplateSegment(i + 1);
				continue;
			}
			if (top !== undefined) top.braceDepth -= 1;
			prevToken = { kind: "punct", start: i, end: i + 1, value: "}" };
			i += 1;
			continue;
		}
		if (ch === "/" && canPrecedeRegex(prevToken)) {
			const start = i;
			i += 1;
			let inClass = false;
			while (i < len) {
				const c = source[i];
				if (c === "\\") {
					i += 2;
					continue;
				}
				if (c === "[") {
					inClass = true;
					i += 1;
					continue;
				}
				if (c === "]") {
					inClass = false;
					i += 1;
					continue;
				}
				if (c === "/" && !inClass) {
					i += 1;
					while (i < len && /[a-zA-Z]/.test(source[i] ?? "")) i += 1;
					break;
				}
				if (c === "\n" || c === "\r") break;
				i += 1;
			}
			prevToken = { kind: "regex", start, end: i, value: "" };
			continue;
		}
		if (
			isDigit(code) ||
			(ch === "." && i + 1 < len && isDigit(source.charCodeAt(i + 1)))
		) {
			const start = i;
			i += 1;
			while (i < len) {
				const c = source[i];
				if (
					c !== undefined &&
					(/[0-9a-fA-FxXoObBnN._]/.test(c) ||
						((c === "+" || c === "-") &&
							(source[i - 1] === "e" || source[i - 1] === "E")))
				) {
					i += 1;
					continue;
				}
				break;
			}
			prevToken = { kind: "number", start, end: i, value: "" };
			continue;
		}
		if (isIdentStart(code)) {
			const start = i;
			i += 1;
			while (i < len && isIdentPart(source.charCodeAt(i))) i += 1;
			prevToken = {
				kind: "ident",
				start,
				end: i,
				value: source.slice(start, i),
			};
			continue;
		}
		let matchedPunct: string | null = null;
		for (const candidate of MULTI_CHAR_PUNCTS) {
			if (source.startsWith(candidate, i)) {
				if (
					candidate === "?." &&
					i + 2 < len &&
					isDigit(source.charCodeAt(i + 2))
				) {
					continue;
				}
				matchedPunct = candidate;
				break;
			}
		}
		if (matchedPunct !== null) {
			prevToken = {
				kind: "punct",
				start: i,
				end: i + matchedPunct.length,
				value: matchedPunct,
			};
			i += matchedPunct.length;
			continue;
		}
		if (ch === "(") {
			parenStack.push(
				prevToken !== null &&
					prevToken.kind === "ident" &&
					CONTROL_PAREN_KEYWORDS.has(prevToken.value),
			);
			prevToken = { kind: "punct", start: i, end: i + 1, value: "(" };
			i += 1;
			continue;
		}
		if (ch === ")") {
			const closesControl = parenStack.pop() === true;
			prevToken = {
				kind: "punct",
				start: i,
				end: i + 1,
				value: ")",
				...(closesControl ? { closesControlParen: true } : {}),
			};
			i += 1;
			continue;
		}
		prevToken = { kind: "punct", start: i, end: i + 1, value: ch ?? "" };
		i += 1;
	}

	// 兜底：若脚本存在未闭合引号等畸形语法，取最后一个 `</script>` 防止吃掉后文
	const fallbackRe = /<\/script\s*>/gi;
	fallbackRe.lastIndex = bodyStart;
	let lastMatch: RegExpExecArray | null = null;
	for (;;) {
		const m = fallbackRe.exec(source);
		if (m === null) break;
		lastMatch = m;
	}
	if (lastMatch === null) return null;
	return {
		bodyEnd: lastMatch.index,
		closeEnd: lastMatch.index + lastMatch[0].length,
	};
}

/** 在 `<style>` 内跳过 CSS 字符串与注释查找闭合 `</style>`。 */
export function findCssStyleClose(
	source: string,
	bodyStart: number,
): RawHtmlTagCloseMatch | null {
	const len = source.length;
	let i = bodyStart;
	while (i < len) {
		const ch = source[i];
		const next = source[i + 1];
		if (ch === "<" && next === "/") {
			const closeMatch = /^<\/style\s*>/i.exec(source.slice(i));
			if (closeMatch !== null) {
				return { bodyEnd: i, closeEnd: i + closeMatch[0].length };
			}
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
			if (i < len) i += 2;
			continue;
		}
		if (ch === '"' || ch === "'") {
			const quote = ch;
			i += 1;
			while (i < len) {
				const c = source[i];
				if (c === "\\") {
					i += 2;
					continue;
				}
				if (c === quote) {
					i += 1;
					break;
				}
				if (c === "\n" || c === "\r") break;
				i += 1;
			}
			continue;
		}
		i += 1;
	}
	const fallbackRe = /<\/style\s*>/gi;
	fallbackRe.lastIndex = bodyStart;
	let lastMatch: RegExpExecArray | null = null;
	for (;;) {
		const m = fallbackRe.exec(source);
		if (m === null) break;
		lastMatch = m;
	}
	if (lastMatch === null) return null;
	return {
		bodyEnd: lastMatch.index,
		closeEnd: lastMatch.index + lastMatch[0].length,
	};
}

/**
 * 将 JS 字符串、模板字符串、注释与正则字面量内部裸露的 `</script` 转义为 `<\/script`，
 * 避免浏览器在 `innerHTML` 解析楼层 HTML 时把大体积内联 `<script>` 提前截断，同时保持 JS 运行期语义完全不变。
 */
export function escapeClosingScriptTagInJs(jsBody: string): string {
	if (!/<\/script\b/i.test(jsBody)) return jsBody;
	const len = jsBody.length;
	const templateStack: Array<{ braceDepth: number }> = [];
	const parenStack: boolean[] = [];
	let prevToken: JsToken | null = null;
	let out = "";
	let i = 0;

	const escapeSpan = (span: string): string =>
		span.replace(/<\/(script\b)/gi, "<\\/$1");

	const scanTemplateSegment = (startPos: number): void => {
		let pos = startPos;
		while (pos < len) {
			const ch = jsBody[pos];
			if (ch === "\\") {
				pos += 2;
				continue;
			}
			if (ch === "`") {
				out += escapeSpan(jsBody.slice(startPos, pos + 1));
				prevToken = {
					kind: "template_tail",
					start: startPos,
					end: pos + 1,
					value: "`",
				};
				i = pos + 1;
				return;
			}
			if (ch === "$" && jsBody[pos + 1] === "{") {
				out += escapeSpan(jsBody.slice(startPos, pos + 2));
				prevToken = {
					kind: "template_head",
					start: startPos,
					end: pos + 2,
					value: "${",
				};
				templateStack.push({ braceDepth: 0 });
				i = pos + 2;
				return;
			}
			pos += 1;
		}
		out += escapeSpan(jsBody.slice(startPos));
		i = len;
	};

	while (i < len) {
		const code = jsBody.charCodeAt(i);
		if (isWhitespace(code)) {
			out += jsBody[i];
			i += 1;
			continue;
		}
		const ch = jsBody[i];
		const next = jsBody[i + 1];

		if (ch === "/" && next === "/") {
			const start = i;
			i += 2;
			while (i < len && jsBody[i] !== "\n" && jsBody[i] !== "\r") i += 1;
			out += escapeSpan(jsBody.slice(start, i));
			continue;
		}
		if (ch === "/" && next === "*") {
			const start = i;
			i += 2;
			while (i < len && !(jsBody[i] === "*" && jsBody[i + 1] === "/")) i += 1;
			if (i < len) i += 2;
			out += escapeSpan(jsBody.slice(start, i));
			continue;
		}
		if (ch === '"' || ch === "'") {
			const start = i;
			const quote = ch;
			i += 1;
			while (i < len) {
				const c = jsBody[i];
				if (c === "\\") {
					i += 2;
					continue;
				}
				if (c === quote) {
					i += 1;
					break;
				}
				if (c === "\n" || c === "\r") break;
				i += 1;
			}
			out += escapeSpan(jsBody.slice(start, i));
			prevToken = { kind: "string", start, end: i, value: "" };
			continue;
		}
		if (ch === "`") {
			out += "`";
			scanTemplateSegment(i + 1);
			continue;
		}
		if (ch === "{" && templateStack.length > 0) {
			const top = templateStack[templateStack.length - 1];
			if (top !== undefined) top.braceDepth += 1;
			out += "{";
			prevToken = { kind: "punct", start: i, end: i + 1, value: "{" };
			i += 1;
			continue;
		}
		if (ch === "}" && templateStack.length > 0) {
			const top = templateStack[templateStack.length - 1];
			if (top !== undefined && top.braceDepth === 0) {
				templateStack.pop();
				out += "}";
				scanTemplateSegment(i + 1);
				continue;
			}
			if (top !== undefined) top.braceDepth -= 1;
			out += "}";
			prevToken = { kind: "punct", start: i, end: i + 1, value: "}" };
			i += 1;
			continue;
		}
		if (ch === "/" && canPrecedeRegex(prevToken)) {
			const start = i;
			i += 1;
			let inClass = false;
			while (i < len) {
				const c = jsBody[i];
				if (c === "\\") {
					i += 2;
					continue;
				}
				if (c === "[") {
					inClass = true;
					i += 1;
					continue;
				}
				if (c === "]") {
					inClass = false;
					i += 1;
					continue;
				}
				if (c === "/" && !inClass) {
					i += 1;
					while (i < len && /[a-zA-Z]/.test(jsBody[i] ?? "")) i += 1;
					break;
				}
				if (c === "\n" || c === "\r") break;
				i += 1;
			}
			// 只转义正则主体内部（保留首 `/` 不动）
			out += `/${escapeSpan(jsBody.slice(start + 1, i))}`;
			prevToken = { kind: "regex", start, end: i, value: "" };
			continue;
		}
		if (
			isDigit(code) ||
			(ch === "." && i + 1 < len && isDigit(jsBody.charCodeAt(i + 1)))
		) {
			const start = i;
			i += 1;
			while (i < len) {
				const c = jsBody[i];
				if (
					c !== undefined &&
					(/[0-9a-fA-FxXoObBnN._]/.test(c) ||
						((c === "+" || c === "-") &&
							(jsBody[i - 1] === "e" || jsBody[i - 1] === "E")))
				) {
					i += 1;
					continue;
				}
				break;
			}
			out += jsBody.slice(start, i);
			prevToken = { kind: "number", start, end: i, value: "" };
			continue;
		}
		if (isIdentStart(code)) {
			const start = i;
			i += 1;
			while (i < len && isIdentPart(jsBody.charCodeAt(i))) i += 1;
			const val = jsBody.slice(start, i);
			out += val;
			prevToken = { kind: "ident", start, end: i, value: val };
			continue;
		}
		let matchedPunct: string | null = null;
		for (const candidate of MULTI_CHAR_PUNCTS) {
			if (jsBody.startsWith(candidate, i)) {
				if (
					candidate === "?." &&
					i + 2 < len &&
					isDigit(jsBody.charCodeAt(i + 2))
				) {
					continue;
				}
				matchedPunct = candidate;
				break;
			}
		}
		if (matchedPunct !== null) {
			out += matchedPunct;
			prevToken = {
				kind: "punct",
				start: i,
				end: i + matchedPunct.length,
				value: matchedPunct,
			};
			i += matchedPunct.length;
			continue;
		}
		if (ch === "(") {
			parenStack.push(
				prevToken !== null &&
					prevToken.kind === "ident" &&
					CONTROL_PAREN_KEYWORDS.has(prevToken.value),
			);
			out += "(";
			prevToken = { kind: "punct", start: i, end: i + 1, value: "(" };
			i += 1;
			continue;
		}
		if (ch === ")") {
			const closesControl = parenStack.pop() === true;
			out += ")";
			prevToken = {
				kind: "punct",
				start: i,
				end: i + 1,
				value: ")",
				...(closesControl ? { closesControlParen: true } : {}),
			};
			i += 1;
			continue;
		}
		out += ch ?? "";
		prevToken = { kind: "punct", start: i, end: i + 1, value: ch ?? "" };
		i += 1;
	}
	return out;
}
