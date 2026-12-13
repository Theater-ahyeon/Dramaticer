import { performance } from "node:perf_hooks";
import { RE2JS } from "re2js";
import type { StRegexScript } from "../preset.js";
import {
	DEFAULT_QUICKJS_REGEX_TIMEOUT_MS,
	QuickJsSandboxError,
	extractQuickJsErrorSafely,
	runQuickJsSync,
} from "../runtime/quickjs-sandbox.js";
import { type StMacroSubstitute, createStMacroEngine } from "./macros.js";

/** 单条正则故障隔离默认护栏（re2js 线性引擎 + QuickJS-WASM 45ms 回退，守 SSOT 与 ReDoS 防护）。 */
export const DEFAULT_REGEX_GUARD_TIMEOUT_MS = DEFAULT_QUICKJS_REGEX_TIMEOUT_MS;
export const DEFAULT_REGEX_GUARD_MAX_PATTERN_CHARS = 32_768;
export const DEFAULT_REGEX_GUARD_MAX_INPUT_CHARS = 256_000;
export const DEFAULT_REGEX_GUARD_MAX_OUTPUT_CHARS = 512_000;
export const DEFAULT_REGEX_GUARD_MAX_TOTAL_MS = 400;
export const DEFAULT_REGEX_GUARD_MAX_MATCHES = 10_000;

/** 保留导出以兼容既有常量引用；现已由 re2js + QuickJS-WASM 全量防护。 */
export const GUARDED_TEXT_LENGTH_THRESHOLD = 16_384;

/** 显式拒收任何正/负后顾语法，避免触发 re2js 非线性路径（配合 flags=0 双重硬锁）。 */
const LOOKBEHIND_SYNTAX_RE = /\(\?<[=!]/;
/** RE2 多行模式下 `$` 仅认 `\n`，遇 CRLF / Unicode 行分隔符须回退 QuickJS 保 100% 等价。 */
const NON_LF_LINE_BREAK_RE = /[\r\u2028\u2029]/;
const RE2_CACHE_LIMIT = 512;

const re2CompileCache = new Map<string, RE2JS | null>();

export type GuardedRegexEngine = "re2js" | "quickjs";

export type GuardedRegexErrorCode =
	| "compile_error"
	| "runtime_error"
	| "timeout"
	| "pattern_too_long"
	| "input_too_long"
	| "output_too_long"
	| "total_budget_exceeded";

export interface GuardedRegexOptions {
	/** QuickJS 回退单条超时上限（毫秒，默认 45，确保 ReDoS <= 50ms 中止）。 */
	readonly timeoutMs?: number;
	/** 单条正则源码长度上限（默认 32_768）。 */
	readonly maxPatternChars?: number;
	/** 单条正则允许处理的最大文本长度（默认 256_000）。 */
	readonly maxInputChars?: number;
	/** 单条正则替换后允许产出的最大文本长度（默认 512_000）。 */
	readonly maxOutputChars?: number;
	/** 整批正则的累计时间预算（毫秒，默认 400）。 */
	readonly maxTotalMs?: number;
	/** 单条全局正则允许的最大命中次数（默认 10_000）。 */
	readonly maxMatches?: number;
	/** 保留兼容字段：所有正则现已默认经 re2js 线性引擎或 QuickJS 沙箱防护。 */
	readonly alwaysGuardTimeout?: boolean;
}

export interface GuardedRegexStepError {
	readonly code: GuardedRegexErrorCode;
	readonly message: string;
}

export interface GuardedRegexRunResult {
	readonly text: string;
	readonly matched: boolean;
	readonly changed: boolean;
	readonly durationMs: number;
	readonly error: GuardedRegexStepError | null;
	readonly engine?: GuardedRegexEngine;
}

interface CollectedRegexMatch {
	readonly index: number;
	readonly match: string;
	readonly captures: readonly (string | undefined)[];
	readonly groups: Readonly<Record<string, string | undefined>> | null;
}

/**
 * 静态识别可能发生指数级回溯（ReDoS）的正则源码特征（供导入体检与审计告警复用）：
 * - 嵌套量词（如 `(a+)+`、`([a-z]*)*`、`(a+){2,}`）
 * - 带量词的分支交替组（如 `(a|aa)+`）
 * - 连续/串联的无界通配符（如 `.*.*foo`、`[\s\S]*[\s\S]*`）
 * - 带量词的反向引用（如 `\1+`）
 */
export function isPotentialBacktrackingRegex(patternSource: string): boolean {
	if (
		/\([^)]*(?:[+*]|\{\s*\d+\s*,\s*\d*\s*\})[^)]*\)\s*(?:[+*]|\{\s*\d+\s*,)/.test(
			patternSource,
		)
	) {
		return true;
	}
	if (/\([^)]*\|[^)]*\)\s*(?:[+*]|\{\s*\d+\s*,)/.test(patternSource)) {
		return true;
	}
	if (
		/(?:\.\*|\.\+|\[\\s\\S\]\*|\[\\s\\S\]\+).{0,16}(?:\.\*|\.\+|\[\\s\\S\]\*|\[\\s\\S\]\+)/.test(
			patternSource,
		)
	) {
		return true;
	}
	if (/\\[1-9]\s*(?:[+*]|\{\s*\d+\s*,)/.test(patternSource)) {
		return true;
	}
	return false;
}

export function diagnoseRegexCompileError(
	script: StRegexScript,
	substitute?: StMacroSubstitute,
): string {
	const engine = substitute ?? createStMacroEngine().substitute;
	let patternText = script.findRegex;
	if (script.substituteRegex === 1) {
		patternText = engine(script.findRegex);
	}
	try {
		const match = patternText.match(/(\/?)(.+)\1([a-z]*)/i);
		if (match === null) {
			return "正则表达式为空或格式无效";
		}
		const flags = match[3] ?? "";
		if (flags && !/^(?!.*?(.).*?\1)[gmixXsuUAJ]+$/.test(flags)) {
			new RegExp(patternText);
		} else {
			new RegExp(match[2] ?? "", flags);
		}
		return "正则表达式无法编译";
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

/**
 * 尝试用 `re2js` 编译正则（硬锁 `flags = 0` 禁用 `LOOKBEHINDS`，显式拒收 `(?<=` / `(?<!`）。
 * 无法由 RE2 精确表达的特性（后顾、前瞻、反向引用、`y`/`v` 标志、CRLF+`m`）返回 `null`，
 * 由调用方路由至 QuickJS-WASM 45ms 沙箱回退。
 */
export function tryCompileRe2Js(regex: RegExp, text: string): RE2JS | null {
	if (regex.sticky || regex.flags.includes("v")) {
		return null;
	}
	if (regex.multiline && NON_LF_LINE_BREAK_RE.test(text)) {
		return null;
	}
	if (LOOKBEHIND_SYNTAX_RE.test(regex.source)) {
		return null;
	}
	const inlineFlags =
		(regex.ignoreCase ? "i" : "") +
		(regex.multiline ? "m" : "") +
		(regex.dotAll ? "s" : "");
	const re2Source =
		inlineFlags.length > 0 ? `(?${inlineFlags}:${regex.source})` : regex.source;

	const cached = re2CompileCache.get(re2Source);
	if (cached !== undefined) {
		return cached;
	}

	let compiled: RE2JS | null = null;
	try {
		// 硬护栏：flags 恒锁 0（绝不传入 RE2JS.LOOKBEHINDS）。
		compiled = RE2JS.compile(re2Source, 0);
	} catch {
		compiled = null;
	}
	if (re2CompileCache.size >= RE2_CACHE_LIMIT) {
		re2CompileCache.clear();
	}
	re2CompileCache.set(re2Source, compiled);
	return compiled;
}

function toCollectedMatch(
	matchArray: RegExpExecArray | RegExpMatchArray | readonly unknown[],
): CollectedRegexMatch {
	const record = matchArray as RegExpMatchArray;
	const index = typeof record.index === "number" ? record.index : 0;
	const matchedText = typeof record[0] === "string" ? record[0] : "";
	const captures: (string | undefined)[] = [];
	for (let i = 1; i < record.length; i += 1) {
		const val = record[i];
		captures.push(typeof val === "string" ? val : undefined);
	}
	let groups: Record<string, string | undefined> | null = null;
	if (record.groups !== undefined && record.groups !== null) {
		groups = {};
		for (const [k, v] of Object.entries(record.groups)) {
			groups[k] = typeof v === "string" ? v : undefined;
		}
	}
	return { index, match: matchedText, captures, groups };
}

function collectMatchesWithRe2Js(
	re2: RE2JS,
	global: boolean,
	text: string,
	maxMatches: number,
): CollectedRegexMatch[] {
	if (!global) {
		const single = re2.exec(text);
		if (single === null) return [];
		return [toCollectedMatch(single)];
	}
	const out: CollectedRegexMatch[] = [];
	for (const item of re2.matchAll(text)) {
		out.push(toCollectedMatch(item));
		if (out.length > maxMatches) {
			throw new Error("REGEX_MATCH_LIMIT");
		}
	}
	return out;
}

const QUICKJS_COLLECT_MATCHES_SCRIPT = `(function () {
	var re = new RegExp(__rxSource, __rxFlags);
	var out = [];
	if (!re.global) {
		var single = re.exec(__rxText);
		if (single !== null) {
			var g = single.groups ? Object.assign({}, single.groups) : null;
			out.push({
				index: single.index,
				match: single[0],
				captures: Array.prototype.slice.call(single, 1),
				groups: g
			});
		}
		return out;
	}
	var m;
	while ((m = re.exec(__rxText)) !== null) {
		var mg = m.groups ? Object.assign({}, m.groups) : null;
		out.push({
			index: m.index,
			match: m[0],
			captures: Array.prototype.slice.call(m, 1),
			groups: mg
		});
		if (out.length > __rxMaxMatches) {
			throw new Error("REGEX_MATCH_LIMIT");
		}
		if (m[0].length === 0) {
			re.lastIndex += 1;
		}
	}
	return out;
})()`;

function collectMatchesWithQuickJs(
	regex: RegExp,
	text: string,
	timeoutMs: number,
	maxMatches: number,
): CollectedRegexMatch[] {
	return runQuickJsSync(
		{
			timeoutMs: Math.max(1, Math.floor(timeoutMs)),
			maxTicks: Number.POSITIVE_INFINITY,
			preloadEjsAndLodash: false,
		},
		({ runtime, context, guard }) => {
			const srcHandle = context.newString(regex.source);
			const flagsHandle = context.newString(regex.flags);
			const textHandle = context.newString(text);
			const limitHandle = context.newNumber(maxMatches);
			try {
				context.setProp(context.global, "__rxSource", srcHandle);
				context.setProp(context.global, "__rxFlags", flagsHandle);
				context.setProp(context.global, "__rxText", textHandle);
				context.setProp(context.global, "__rxMaxMatches", limitHandle);
			} finally {
				srcHandle.dispose();
				flagsHandle.dispose();
				textHandle.dispose();
				limitHandle.dispose();
			}

			guard.arm();
			const evalRes = context.evalCode(
				QUICKJS_COLLECT_MATCHES_SCRIPT,
				"regex-guard.js",
			);
			const stats = guard.getStats();
			guard.disarm();

			if (evalRes.error !== undefined) {
				const detail = extractQuickJsErrorSafely(
					runtime,
					context,
					evalRes.error,
					stats,
				);
				if (detail.message === "REGEX_MATCH_LIMIT") {
					throw new Error("REGEX_MATCH_LIMIT");
				}
				throw new QuickJsSandboxError({
					message: detail.message,
					reason: detail.reason,
					durationMs: stats.elapsedMs,
					opsExecuted: stats.opsExecuted,
				});
			}

			try {
				const raw = context.dump(evalRes.value);
				if (!Array.isArray(raw)) return [];
				return raw.map((entry: unknown) => {
					const item = entry as Record<string, unknown>;
					const rawCaptures = Array.isArray(item.captures) ? item.captures : [];
					const captures = rawCaptures.map((c) =>
						typeof c === "string" ? c : undefined,
					);
					let groups: Record<string, string | undefined> | null = null;
					if (item.groups !== null && typeof item.groups === "object") {
						groups = {};
						for (const [k, v] of Object.entries(
							item.groups as Record<string, unknown>,
						)) {
							groups[k] = typeof v === "string" ? v : undefined;
						}
					}
					return {
						index: typeof item.index === "number" ? item.index : 0,
						match: typeof item.match === "string" ? item.match : "",
						captures,
						groups,
					};
				});
			} finally {
				evalRes.value.dispose();
			}
		},
	);
}

function renderCollectedReplacement(
	script: StRegexScript,
	text: string,
	matches: readonly CollectedRegexMatch[],
	characterName: string | undefined,
	maxOutputChars: number,
	substitute: StMacroSubstitute,
): { readonly text: string; readonly exceeded: boolean } {
	const filterCaptured = (raw: string): string => {
		let value = raw;
		for (const trimString of script.trimStrings) {
			const substituted = substitute(trimString, {
				charOverride: characterName,
			});
			value = value.replaceAll(substituted, "");
		}
		return value;
	};

	const chunks: string[] = [];
	let outLen = 0;
	let cursor = 0;
	const pushChunk = (chunk: string): boolean => {
		outLen += chunk.length;
		if (outLen > maxOutputChars) return false;
		chunks.push(chunk);
		return true;
	};

	const withMatchTemplate = script.replaceString.replace(/{{match}}/gi, "$0");
	for (const item of matches) {
		if (item.index > cursor) {
			if (!pushChunk(text.slice(cursor, item.index))) {
				return { text, exceeded: true };
			}
		}
		const captures: readonly (string | undefined)[] = [
			item.match,
			...item.captures,
		];
		const replaced = withMatchTemplate.replaceAll(
			/\$(\d+)|\$<([^>]+)>/g,
			(
				_token: string,
				number: string | undefined,
				groupName: string | undefined,
			) => {
				let captured: string | undefined;
				if (number !== undefined) {
					const value = captures[Number(number)];
					captured = typeof value === "string" ? value : undefined;
				} else if (groupName !== undefined && item.groups !== null) {
					const value = item.groups[groupName];
					captured = typeof value === "string" ? value : undefined;
				}
				if (!captured) return "";
				return filterCaptured(captured);
			},
		);
		const expanded = substitute(replaced);
		if (!pushChunk(expanded)) {
			return { text, exceeded: true };
		}
		cursor = item.index + item.match.length;
	}
	if (cursor < text.length) {
		if (!pushChunk(text.slice(cursor))) {
			return { text, exceeded: true };
		}
	}
	return { text: chunks.join(""), exceeded: false };
}

function readErrorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (
		error !== null &&
		typeof error === "object" &&
		typeof (error as { message?: unknown }).message === "string"
	) {
		return (error as { message: string }).message;
	}
	return String(error);
}

function roundMs(ms: number): number {
	return Math.round(ms * 100) / 100;
}

/**
 * 在 `re2js` 线性无回溯引擎 + QuickJS-WASM 45ms 回退、长度护栏与单条 try/catch 下只读执行单条正则脚本。
 * 绝不修改调用方持有的原始数据（守 I4/I8）。
 */
export function executeGuardedRegexScript(
	script: StRegexScript,
	text: string,
	params: {
		readonly compile: () => RegExp | null;
		readonly runFast?: (input: string) => string;
		readonly characterName?: string;
		readonly substitute?: StMacroSubstitute;
		readonly guard?: GuardedRegexOptions;
	},
): GuardedRegexRunResult {
	const timeoutMs = params.guard?.timeoutMs ?? DEFAULT_REGEX_GUARD_TIMEOUT_MS;
	const maxPatternChars =
		params.guard?.maxPatternChars ?? DEFAULT_REGEX_GUARD_MAX_PATTERN_CHARS;
	const maxInputChars =
		params.guard?.maxInputChars ?? DEFAULT_REGEX_GUARD_MAX_INPUT_CHARS;
	const maxOutputChars =
		params.guard?.maxOutputChars ?? DEFAULT_REGEX_GUARD_MAX_OUTPUT_CHARS;
	const maxMatches =
		params.guard?.maxMatches ?? DEFAULT_REGEX_GUARD_MAX_MATCHES;
	const substitute = params.substitute ?? createStMacroEngine().substitute;

	if (script.findRegex.length > maxPatternChars) {
		return {
			text,
			matched: false,
			changed: false,
			durationMs: 0,
			error: {
				code: "pattern_too_long",
				message: `正则源码长度（${script.findRegex.length}）超过上限 ${maxPatternChars}`,
			},
		};
	}
	if (text.length > maxInputChars) {
		return {
			text,
			matched: false,
			changed: false,
			durationMs: 0,
			error: {
				code: "input_too_long",
				message: `楼层文本长度（${text.length}）超过上限 ${maxInputChars}，跳过该正则`,
			},
		};
	}

	const regex = params.compile();
	if (regex === null) {
		return {
			text,
			matched: false,
			changed: false,
			durationMs: 0,
			error: {
				code: "compile_error",
				message: `正则编译失败：${diagnoseRegexCompileError(script, substitute)}`,
			},
		};
	}

	const startedAt = performance.now();
	const re2 = tryCompileRe2Js(regex, text);
	const engine: GuardedRegexEngine = re2 !== null ? "re2js" : "quickjs";

	try {
		const matches =
			re2 !== null
				? collectMatchesWithRe2Js(re2, regex.global, text, maxMatches)
				: collectMatchesWithQuickJs(regex, text, timeoutMs, maxMatches);
		const durationMs = roundMs(performance.now() - startedAt);
		if (matches.length === 0) {
			return {
				text,
				matched: false,
				changed: false,
				durationMs,
				error: null,
				engine,
			};
		}
		const rendered = renderCollectedReplacement(
			script,
			text,
			matches,
			params.characterName,
			maxOutputChars,
			substitute,
		);
		if (rendered.exceeded) {
			return {
				text,
				matched: true,
				changed: false,
				durationMs: roundMs(performance.now() - startedAt),
				error: {
					code: "output_too_long",
					message: `正则替换结果超过最大输出长度上限（${maxOutputChars} 字符），已跳过该规则`,
				},
				engine,
			};
		}
		return {
			text: rendered.text,
			matched: true,
			changed: rendered.text !== text,
			durationMs: roundMs(performance.now() - startedAt),
			error: null,
			engine,
		};
	} catch (error) {
		const durationMs = roundMs(performance.now() - startedAt);
		if (
			error instanceof QuickJsSandboxError &&
			(error.reason === "timeout" || error.reason === "ticks")
		) {
			return {
				text,
				matched: false,
				changed: false,
				durationMs,
				error: {
					code: "timeout",
					message: `正则执行超时（>${timeoutMs}ms，疑似回溯过深），已跳过该规则`,
				},
				engine,
			};
		}
		if (readErrorMessage(error) === "REGEX_MATCH_LIMIT") {
			return {
				text,
				matched: false,
				changed: false,
				durationMs,
				error: {
					code: "runtime_error",
					message: `正则命中次数超过上限（>${maxMatches} 次），已跳过该规则`,
				},
				engine,
			};
		}
		return {
			text,
			matched: false,
			changed: false,
			durationMs,
			error: {
				code: "runtime_error",
				message: `正则执行异常：${readErrorMessage(error)}`,
			},
			engine,
		};
	}
}
