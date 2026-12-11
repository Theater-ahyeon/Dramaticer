import type { StEjsRuntime } from "./runtime.js";

/** Pure AST safe subset for D12 `st-ejs` (zero eval, zero Function, zero subprocess). */
export const DEFAULT_AST_MAX_STEPS = 10_000;
const [MAX_OUT, MAX_REPEAT, MAX_DEPTH] = [1_000_000, 65_536, 64];

export class StEjsAstBudgetError extends Error {
	constructor(
		readonly steps: number,
		readonly maxSteps: number,
	) {
		super(`AST 模板执行超出步数上限（${steps} > ${maxSteps}），已熔断终止`);
		this.name = "StEjsAstBudgetError";
	}
}
export class StEjsAstSecurityError extends Error {
	readonly code = "ERR_ACCESS_DENIED" as const;
	override readonly name = "StEjsAstSecurityError";
}
export class StEjsAstUnsupportedError extends Error {
	override readonly name = "StEjsAstUnsupportedError";
}

const sp = (s: string) => new Set(s.split(" "));
const BAD_P = sp(
	"__proto__ constructor prototype __defineGetter__ __defineSetter__ __lookupGetter__ __lookupSetter__",
);
const BAD_G = sp(
	"__proto__ constructor prototype globalThis global window document parent top self process require module exports Function eval Reflect Proxy fetch XMLHttpRequest WebSocket",
);
const BAD_KW = sp(
	"function class new try catch finally throw switch case default do with delete in instanceof void import export async await yield this super debugger var",
);
const HOST_FNS = sp(
	"getvar setvar addvar incvar decvar delvar insvar get_message_variable getGlobalVar setGlobalVar getLocalVar setLocalVar getMessageVar setMessageVar getwi getWorldInfo getChatMessage getChatMessages hasPromptsInjected getPromptsInjected print __append",
);
const ASGN = sp("= += -= *= /=");
const STR_M = sp(
	"trim trimStart trimEnd toLowerCase toUpperCase includes startsWith endsWith indexOf slice substring split replace replaceAll padStart padEnd charAt at repeat",
);
const ARR_M = sp("includes indexOf join slice concat at flat");
const MATH_M = sp("abs ceil floor round trunc max min pow sqrt sign random");
const OBJ_M = sp("keys values entries");
const NUM_M = sp("isFinite isNaN isInteger");
const TIERS = "??| || |&&|== != === !==|< <= > >=|+ -|* / %|**"
	.split("|")
	.map((t) => sp(t.trim()));
const prec = (op: string) => TIERS.findIndex((s) => s.has(op)) + 1;
const safeP = (p: string) => {
	if (BAD_P.has(p)) throw new StEjsAstSecurityError(`禁止属性：${p}`);
};
const sOut = (v: unknown) => (v == null ? "" : String(v));

type TK = "num" | "str" | "id" | "op" | "p" | "txt" | "esc" | "raw" | "eof";
type Tok = { readonly k: TK; readonly v: string; readonly e?: readonly Tok[] };
type N = Record<string, unknown> & { readonly k: string };

const JS_RE =
	/\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\d+(?:\.\d+)?|\.\d+|[A-Za-z_$][A-Za-z0-9_$]*|===|!==|==|!=|<=|>=|&&|\|\||\?\?|\*\*|\+=|-=|\*=|\/=|\+\+|--|\?\.|=>|[+\-*/%<>!=?&|:]|[()[\]{},.;]|[\s\S]/gy;

function lex(src: string): Tok[] {
	const out: Tok[] = [];
	JS_RE.lastIndex = 0;
	for (let m = JS_RE.exec(src); m !== null; m = JS_RE.exec(src)) {
		const v = m[0];
		const c = v[0] as string;
		if (/^\s|^\/\/|^\/\*/.test(v)) continue;
		if (c === "'" || c === '"') {
			const s = v
				.slice(1, -1)
				.replace(/\\(.)/g, (_, x) =>
					x === "n" ? "\n" : x === "r" ? "\r" : x === "t" ? "\t" : x,
				);
			out.push({ k: "str", v: s });
		} else if (/\d/.test(c) || (c === "." && v.length > 1)) {
			if (/[A-Za-z_$]/.test(src[JS_RE.lastIndex] ?? ""))
				throw new StEjsAstUnsupportedError("非法数字");
			out.push({ k: "num", v });
		} else if (/[A-Za-z_$]/.test(c)) {
			if (BAD_KW.has(v)) throw new StEjsAstUnsupportedError(`不支持：${v}`);
			out.push({ k: "id", v });
		} else if (v !== "=>" && /^[+\-*/%<>!=?&|:]/.test(c))
			out.push({ k: "op", v });
		else if ("()[]{},.;".includes(c)) out.push({ k: "p", v });
		else throw new StEjsAstUnsupportedError(`不支持记号：${v}`);
	}
	return out;
}

function tokenize(tpl: string): Tok[] {
	const out: Tok[] = [];
	let buf = "";
	for (let i = 0; i < tpl.length; ) {
		const open = tpl.indexOf("<%", i);
		if (open < 0) {
			buf += tpl.slice(i).replaceAll("%%>", "%>");
			break;
		}
		if (tpl.startsWith("<%%", open)) {
			buf += `${tpl.slice(i, open)}<%`;
			i = open + 3;
			continue;
		}
		buf += tpl.slice(i, open).replaceAll("%%>", "%>");
		const mk = tpl[open + 2] ?? "";
		const cur = open + 2 + (mk && "#=-_".includes(mk) ? 1 : 0);
		if (mk === "_") buf = buf.replace(/[ \t]+$/, "");
		if (buf) out.push({ k: "txt", v: buf });
		buf = "";
		let close = -1;
		for (let j = cur, q = ""; j < tpl.length - 1; j += 1) {
			const c = tpl[j] as string;
			if (q) {
				if (c === "\\") j += 1;
				else if (c === q) q = "";
			} else if (c === "'" || c === '"') q = c;
			else if (c === "%" && tpl[j + 1] === ">") {
				close = j;
				break;
			}
		}
		if (close < 0) throw new StEjsAstUnsupportedError("未闭合 EJS 标签");
		const tr =
			close > cur && "-_".includes(tpl[close - 1] ?? "") ? tpl[close - 1] : "";
		const code = tpl.slice(cur, tr ? close - 1 : close);
		if (mk === "=" || mk === "-")
			out.push({ k: mk === "=" ? "esc" : "raw", v: "", e: lex(code) });
		else if (mk !== "#") out.push(...lex(code));
		i = close + 2;
		if (tr === "_") while (tpl[i] === " " || tpl[i] === "\t") i += 1;
		if (tr) i += tpl.startsWith("\r\n", i) ? 2 : tpl[i] === "\n" ? 1 : 0;
	}
	if (buf) out.push({ k: "txt", v: buf });
	return [...out, { k: "eof", v: "" }];
}

function parseTokens(tokens: readonly Tok[], single = false): N[] {
	let idx = 0;
	let depth = 0;
	const pk = (o = 0): Tok => tokens[idx + o] ?? { k: "eof", v: "" };
	const is = (k: TK, v?: string) =>
		pk().k === k && (v === undefined || pk().v === v);
	const eat = (k: TK, v?: string) => (is(k, v) ? Boolean(++idx) : false);
	const req = (k: TK, v?: string): Tok => {
		const tok = pk();
		if (tok.k !== k || (v !== undefined && tok.v !== v))
			throw new StEjsAstUnsupportedError(`期望 ${v ?? k}`);
		return tokens[idx++] as Tok;
	};
	const list = (end: string): N[] => {
		const arr: N[] = [];
		while (!is("p", end)) {
			arr.push(expr());
			if (!eat("p", ",")) break;
		}
		req("p", end);
		return arr;
	};
	const vdecl = (bare = false): N => {
		const c = req("id").v === "const";
		const n = req("id").v;
		if (BAD_G.has(n)) throw new StEjsAstSecurityError(`受限名：${n}`);
		if (bare) return { k: "var", c, n };
		if (eat("op", "=")) return { k: "var", c, n, l: expr() };
		if (c) throw new StEjsAstUnsupportedError("const 必须初始化");
		return { k: "var", c: false, n, l: { k: "lit", v: undefined } };
	};
	const paren = () => {
		req("p", "(");
		const e = expr();
		req("p", ")");
		return e;
	};
	const stmt = (): N => {
		if (++depth > MAX_DEPTH) throw new StEjsAstUnsupportedError("嵌套过深");
		try {
			const t = pk();
			if (t.k === "txt") return { k: "txt", v: tokens[idx++]?.v };
			if (t.k === "esc" || t.k === "raw") {
				const esc = tokens[idx++]?.k === "esc";
				const l = parseTokens([...(t.e ?? []), { k: "eof", v: "" }], true)[0];
				return { k: "emit", esc, l };
			}
			if (eat("p", "{")) {
				const body: N[] = [];
				while (!eat("p", "}")) {
					if (is("eof")) throw new StEjsAstUnsupportedError("未闭合块");
					if (!eat("p", ";")) body.push(stmt());
				}
				return { k: "blk", list: body };
			}
			if (eat("id", "if") || eat("id", "while")) {
				const isIf = pk(-1).v === "if";
				const cond = paren();
				const a = stmt();
				return isIf
					? { k: "if", t: cond, a, b: eat("id", "else") ? stmt() : null }
					: { k: "for", init: null, t: cond, u: null, a };
			}
			if (eat("id", "for")) {
				req("p", "(");
				const isD = is("id", "const") || is("id", "let");
				if (isD && pk(1).k === "id" && pk(2).v === "of") {
					const d = vdecl(true);
					req("id", "of");
					const l = expr();
					req("p", ")");
					return { k: "for_of", c: d.c, n: d.n, l, a: stmt() };
				}
				const init = is("p", ";")
					? null
					: isD
						? vdecl()
						: { k: "expr", l: expr() };
				req("p", ";");
				const cond = is("p", ";") ? null : expr();
				req("p", ";");
				const u = is("p", ")") ? null : expr();
				req("p", ")");
				return { k: "for", init, t: cond, u, a: stmt() };
			}
			const s =
				is("id", "const") || is("id", "let")
					? vdecl()
					: eat("id", "break") || eat("id", "continue")
						? { k: pk(-1).v }
						: { k: "expr", l: expr() };
			eat("p", ";");
			return s;
		} finally {
			depth -= 1;
		}
	};
	const expr = (): N => {
		const l = bin(1);
		if (pk().k === "op" && ASGN.has(pk().v))
			return { k: "asgn", op: req("op").v, l, r: expr() };
		if (!eat("op", "?")) return l;
		const a = expr();
		req("op", ":");
		return { k: "cond", t: l, a, b: expr() };
	};
	const bin = (min: number): N => {
		let l = unary();
		while (pk().k === "op" && prec(pk().v) >= min) {
			const op = req("op").v;
			l = { k: "bin", op, l, r: bin(op === "**" ? prec(op) : prec(op) + 1) };
		}
		return l;
	};
	const unary = (): N => {
		if (is("op", "++") || is("op", "--"))
			return { k: "upd", op: req("op").v, l: unary(), pre: true };
		if (is("op", "!") || is("op", "-") || is("op", "+") || is("id", "typeof"))
			return { k: "un", op: tokens[idx++]?.v, l: unary() };
		let e = prim();
		while (true) {
			if (eat("p", ".") || eat("op", "?.") || eat("p", "[")) {
				const tok = pk(-1).v;
				const opt = tok === "?.";
				const comp = tok === "[" || (opt && eat("p", "["));
				const p = comp ? expr() : req("id").v;
				if (comp) req("p", "]");
				else safeP(p as string);
				e = { k: "mem", l: e, p, opt };
			} else if (eat("p", "(")) e = { k: "call", l: e, list: list(")") };
			else if (is("op", "++") || is("op", "--"))
				e = { k: "upd", op: req("op").v, l: e, pre: false };
			else break;
		}
		return e;
	};
	const prim = (): N => {
		const t = pk();
		if (t.k === "num" || t.k === "str")
			return { k: "lit", v: tokens[idx++]?.k === "num" ? Number(t.v) : t.v };
		if (t.k === "id") {
			idx += 1;
			if (t.v === "true" || t.v === "false")
				return { k: "lit", v: t.v === "true" };
			if (t.v === "null" || t.v === "undefined")
				return { k: "lit", v: t.v === "null" ? null : undefined };
			if (BAD_G.has(t.v)) throw new StEjsAstSecurityError(`禁止访问：${t.v}`);
			return { k: "id", n: t.v };
		}
		if (is("p", "(")) return paren();
		if (eat("p", "[")) return { k: "arr", list: list("]") };
		if (eat("p", "{")) {
			const entries: [string, N][] = [];
			while (!is("p", "}")) {
				const k = pk();
				if (k.k !== "id" && k.k !== "str" && k.k !== "num")
					throw new StEjsAstUnsupportedError("键非法");
				safeP(k.v);
				idx += 1;
				entries.push([k.v, eat("op", ":") ? expr() : { k: "id", n: k.v }]);
				if (!eat("p", ",")) break;
			}
			req("p", "}");
			return { k: "obj", entries };
		}
		throw new StEjsAstUnsupportedError(`无法解析：${t.v || t.k}`);
	};
	if (single) {
		const e = expr();
		req("eof");
		return [e];
	}
	const out: N[] = [];
	while (!is("eof")) if (!eat("p", ";")) out.push(stmt());
	return out;
}

/** 判定模板是否属于纯 AST 安全子集；复杂任意 JS 返回 false（保持 fail-closed）。 */
export function canRunInAstSubset(template: string): boolean {
	try {
		parseTokens(tokenize(template));
		return true;
	} catch {
		return false;
	}
}

export interface EvaluateAstSubsetOptions {
	readonly template: string;
	readonly runtime: StEjsRuntime;
	readonly escape?: "string" | "remote";
	readonly allowedFunctions?: readonly string[];
	readonly maxSteps?: number;
}
export interface EvaluateAstSubsetResult {
	readonly output: string;
	readonly steps: number;
	readonly functions: readonly string[];
}

type Sc = { m: Map<string, [unknown, boolean]>; p: Sc | null };
const cellOf = (s: Sc | null, k: string): [unknown, boolean] | undefined =>
	!s ? undefined : (s.m.get(k) ?? cellOf(s.p, k));
const setV = (s: Sc, k: string, v: unknown): void => {
	const cell = cellOf(s, k);
	if (!cell) s.m.set(k, [v, false]);
	else if (cell[1]) throw new Error(`不能向 const 变量 ${k} 赋值`);
	else cell[0] = v;
};

const GLOBALS: Readonly<Record<string, unknown>> = {
	Math,
	Array,
	Object,
	Number,
	String,
	Boolean,
	JSON,
	parseInt: Number.parseInt,
	parseFloat: Number.parseFloat,
	NaN: Number.NaN,
	Infinity: Number.POSITIVE_INFINITY,
};

function evalBin(op: string, l: unknown, r: unknown): unknown {
	if (op === "+")
		return typeof l === "string" || typeof r === "string"
			? `${sOut(l)}${sOut(r)}`
			: Number(l) + Number(r);
	if (op === "===" || op === "!==") return op === "===" ? l === r : l !== r;
	// biome-ignore lint/suspicious/noDoubleEquals: EJS 宽松相等兼容
	if (op === "==" || op === "!=") return op === "==" ? l == r : l != r;
	const [a, b] = [Number(l), Number(r)];
	if (op === "-" || op === "*") return op === "-" ? a - b : a * b;
	if (op === "/" || op === "%" || op === "**")
		return op === "/" ? a / b : op === "%" ? a % b : a ** b;
	if (op === "<" || op === "<=") return op === "<" ? a < b : a <= b;
	return op === ">" ? a > b : a >= b;
}

type AnyFn = (...x: unknown[]) => unknown;
function invokeMethod(
	recv: unknown,
	m: string,
	a: readonly unknown[],
	fail: () => never,
): unknown {
	safeP(m);
	const fn = (o: object) =>
		Object.getOwnPropertyDescriptor(o, m)?.value as AnyFn | undefined;
	if (recv === Math && MATH_M.has(m)) return fn(Math)?.(...a.map(Number));
	if (recv === Array && m === "isArray") return Array.isArray(a[0]);
	if (recv === Object && a[0] && typeof a[0] === "object" && OBJ_M.has(m))
		return fn(Object)?.(a[0]);
	if (recv === Number && NUM_M.has(m)) return fn(Number)?.(a[0]);
	if (recv === JSON && m === "stringify") return JSON.stringify(a[0]);
	if (typeof recv === "string" && STR_M.has(m)) {
		const n = Math.max(0, Math.floor(Number(a[0] ?? 0)));
		if (m === "repeat" && recv.length * n > MAX_REPEAT) fail();
		return fn(String.prototype)?.apply(recv, [...a]);
	}
	if (Array.isArray(recv) && ARR_M.has(m))
		return m === "flat"
			? recv.flat(Math.min(4, Math.max(0, Number(a[0] ?? 1))))
			: fn(Array.prototype)?.apply(recv, [...a]);
	throw new StEjsAstSecurityError(`禁止方法：${m}`);
}

/** 在纯 TypeScript AST 安全子集中求值 EJS 模板，带硬步数预算与原型链阻断。 */
export function evaluateAstSubset(
	options: EvaluateAstSubsetOptions,
): EvaluateAstSubsetResult {
	const maxSteps = options.maxSteps ?? DEFAULT_AST_MAX_STEPS;
	const rt = options.runtime;
	const ast = parseTokens(tokenize(options.template));
	const allowed = new Set(
		options.allowedFunctions ?? rt.listSandboxFunctions(),
	);
	const usedFns = new Set<string>();
	const chunks: string[] = [];
	let outChars = 0;
	let steps = 0;
	const failBudget = (): never => {
		throw new StEjsAstBudgetError(steps, maxSteps);
	};
	const tick = () => {
		if (++steps > maxSteps) failBudget();
	};
	const emit = (s: string) => {
		if (!s) return;
		outChars += s.length;
		if (outChars > MAX_OUT) failBudget();
		chunks.push(s);
	};
	const callHost = (name: string, a: readonly unknown[]): unknown => {
		if (name === "print" || name === "__append") {
			for (const v of a) emit(sOut(v));
			return undefined;
		}
		if (Object.hasOwn(GLOBALS, name) && typeof GLOBALS[name] === "function")
			return (GLOBALS[name] as AnyFn)(...a);
		const isSpecial = name === "get_message_variable" || name === "addvar";
		const ok = isSpecial
			? name === "addvar"
				? allowed.has("incvar") || allowed.has("setvar")
				: allowed.has("getvar") || allowed.has("getMessageVar")
			: allowed.has(name) && HOST_FNS.has(name);
		if (!ok) throw new StEjsAstSecurityError(`函数 ${name} 未在允许清单`);
		usedFns.add(name);
		if (!isSpecial) return rt.invokeSandboxFunction(name, a);
		const k = typeof a[0] === "string" ? a[0] : "";
		if (name === "get_message_variable") {
			const path = (k.startsWith("stat_data.") ? k.slice(10) : k) || null;
			return rt.variables.read(path);
		}
		if (typeof a[1] === "number" && Number.isFinite(a[1]))
			return rt.invokeSandboxFunction("incvar", [k, a[1], a[2]]);
		const p = rt.variables.read(k);
		const next = Array.isArray(p) ? [...p, a[1]] : `${sOut(p)}${sOut(a[1])}`;
		return rt.invokeSandboxFunction("setvar", [k, next, a[2]]);
	};
	const pKey = (p: unknown, sc: Sc) =>
		typeof p === "string" ? p : String(ev(p as N, sc));
	const ev = (e: N, sc: Sc): unknown => {
		tick();
		if (e.k === "lit") return e.v;
		if (e.k === "id") {
			const n = e.n as string;
			const cell = cellOf(sc, n);
			if (cell) return cell[0];
			const v = rt.variables.variables;
			if (n === "variables") return v;
			if (Object.hasOwn(GLOBALS, n)) return GLOBALS[n];
			return Object.hasOwn(v, n) ? v[n] : undefined;
		}
		if (e.k === "arr") return (e.list as N[]).map((x) => ev(x, sc));
		if (e.k === "obj") {
			const o: Record<string, unknown> = {};
			for (const [k, v] of e.entries as [string, N][]) o[k] = ev(v, sc);
			return o;
		}
		if (e.k === "un") {
			const v = ev(e.l as N, sc);
			if (e.op === "!") return !v;
			if (e.op === "-") return -Number(v);
			return e.op === "+" ? +Number(v) : typeof v;
		}
		if (e.k === "bin") {
			const l = ev(e.l as N, sc);
			if (e.op === "&&") return l ? ev(e.r as N, sc) : l;
			if (e.op === "||") return l ? l : ev(e.r as N, sc);
			if (e.op === "??") return l != null ? l : ev(e.r as N, sc);
			return evalBin(e.op as string, l, ev(e.r as N, sc));
		}
		if (e.k === "cond")
			return ev(e.t as N, sc) ? ev(e.a as N, sc) : ev(e.b as N, sc);
		if (e.k === "mem") {
			const o = ev(e.l as N, sc);
			const key = pKey(e.p, sc);
			safeP(key);
			if (o == null) {
				if (e.opt) return undefined;
				throw new Error(`无法读取属性 ${key}`);
			}
			if (typeof o === "string" || Array.isArray(o)) {
				if (key === "length") return o.length;
				return /^\d+$/.test(key) ? o[Number(key)] : undefined;
			}
			if (typeof o === "object" && Object.hasOwn(o, key))
				return (o as Record<string, unknown>)[key];
			return undefined;
		}
		if (e.k === "call") {
			const a = (e.list as N[]).map((x) => ev(x, sc));
			const fn = e.l as N;
			if (fn.k === "id") return callHost(fn.n as string, a);
			if (fn.k === "mem") {
				const o = ev(fn.l as N, sc);
				return fn.opt && o == null
					? undefined
					: invokeMethod(o, pKey(fn.p, sc), a, failBudget);
			}
			throw new StEjsAstSecurityError("AST 沙箱禁止动态调用");
		}
		if (e.k === "asgn") {
			const r = ev(e.r as N, sc);
			const t = e.l as N;
			const calc = (p: unknown) =>
				e.op === "=" ? r : evalBin((e.op as string)[0] as string, p, r);
			if (t.k === "id") {
				const next = calc(cellOf(sc, t.n as string)?.[0]);
				setV(sc, t.n as string, next);
				return next;
			}
			if (t.k !== "mem") throw new StEjsAstUnsupportedError("非法赋值目标");
			const o = ev(t.l as N, sc);
			const key = pKey(t.p, sc);
			safeP(key);
			if (typeof o !== "object" || o === null) throw new Error("无法赋值");
			const rec = o as Record<string, unknown>;
			rec[key] = calc(Object.hasOwn(rec, key) ? rec[key] : undefined);
			return rec[key];
		}
		const t = e.l as N;
		if (t.k !== "id") throw new StEjsAstUnsupportedError("非法自增目标");
		const prev = Number(cellOf(sc, t.n as string)?.[0]);
		const next = prev + (e.op === "++" ? 1 : -1);
		setV(sc, t.n as string, next);
		return e.pre ? next : prev;
	};
	const exec = (s: N, sc: Sc): "none" | "break" | "continue" => {
		tick();
		if (s.k === "txt" || s.k === "emit") {
			const txt = s.k === "txt" ? String(s.v ?? "") : sOut(ev(s.l as N, sc));
			emit(
				s.k === "emit" && s.esc && options.escape === "remote"
					? rt.formatEscapedValue(txt)
					: txt,
			);
		} else if (s.k === "blk") {
			const inner: Sc = { m: new Map(), p: sc };
			for (const ch of s.list as N[]) {
				const sig = exec(ch, inner);
				if (sig !== "none") return sig;
			}
		} else if (s.k === "var")
			sc.m.set(s.n as string, [ev(s.l as N, sc), s.c === true]);
		else if (s.k === "if")
			return ev(s.t as N, sc)
				? exec(s.a as N, sc)
				: s.b
					? exec(s.b as N, sc)
					: "none";
		else if (s.k === "for_of") {
			const it = ev(s.l as N, sc);
			if (!Array.isArray(it) && typeof it !== "string")
				throw new Error("for..of 目标必须是数组或字符串");
			for (const item of it) {
				tick();
				const isc: Sc = {
					m: new Map([[s.n as string, [item, s.c === true]]]),
					p: sc,
				};
				if (exec(s.a as N, isc) === "break") break;
			}
		} else if (s.k === "for") {
			const lsc: Sc = { m: new Map(), p: sc };
			if (s.init) exec(s.init as N, lsc);
			while (s.t === null || ev(s.t as N, lsc)) {
				tick();
				if (exec(s.a as N, { m: new Map(), p: lsc }) === "break") break;
				if (s.u) ev(s.u as N, lsc);
			}
		} else if (s.k === "break" || s.k === "continue") return s.k;
		else ev(s.l as N, sc);
		return "none";
	};
	const root: Sc = { m: new Map(), p: null };
	for (const s of ast) if (exec(s, root) !== "none") break;
	return { output: chunks.join(""), steps, functions: [...usedFns] };
}
