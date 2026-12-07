import { performance } from "node:perf_hooks";
import vm from "node:vm";
import type { StRegexScript } from "../preset.js";
import { type StMacroSubstitute, createStMacroEngine } from "./macros.js";

/** 单条正则故障隔离默认护栏（与显示层正则共用，守 SSOT 与 ReDoS 防护）。 */
export const DEFAULT_REGEX_GUARD_TIMEOUT_MS = 80;
export const DEFAULT_REGEX_GUARD_MAX_PATTERN_CHARS = 32_768;
export const DEFAULT_REGEX_GUARD_MAX_INPUT_CHARS = 256_000;
export const DEFAULT_REGEX_GUARD_MAX_OUTPUT_CHARS = 512_000;
export const DEFAULT_REGEX_GUARD_MAX_TOTAL_MS = 400;
export const DEFAULT_REGEX_GUARD_MAX_MATCHES = 10_000;

/** 超过该文本长度时，即便正则静态结构看似简单也开启 vm 超时隔离。 */
export const GUARDED_TEXT_LENGTH_THRESHOLD = 16_384;

export type GuardedRegexErrorCode =
	| "compile_error"
	| "runtime_error"
	| "timeout"
	| "pattern_too_long"
	| "input_too_long"
	| "output_too_long"
	| "total_budget_exceeded";

export interface GuardedRegexOptions {
	/** 单条高风险正则的超时上限（毫秒，默认 80）。 */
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
	/** 强制所有正则均在 vm 超时隔离中运行。 */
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
}

interface CollectedRegexMatch {
	readonly index: number;
	readonly match: string;
	readonly captures: readonly (string | undefined)[];
	readonly groups: Readonly<Record<string, string | undefined>> | null;
}

/**
 * 静态识别可能发生指数级回溯（ReDoS）的正则源码特征：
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

const VM_COLLECT_MATCHES_SCRIPT = new vm.Script(`(function () {
	var re = new RegExp(source, flags);
	var out = [];
	if (!re.global) {
		var single = re.exec(text);
		if (single !== null) {
			out.push({
				index: single.index,
				match: single[0],
				captures: Array.prototype.slice.call(single, 1),
				groups: single.groups ? Object.assign({}, single.groups) : null
			});
		}
		return out;
	}
	var m;
	while ((m = re.exec(text)) !== null) {
		out.push({
			index: m.index,
			match: m[0],
			captures: Array.prototype.slice.call(m, 1),
			groups: m.groups ? Object.assign({}, m.groups) : null
		});
		if (out.length > maxMatches) {
			throw new Error("REGEX_MATCH_LIMIT");
		}
		if (m[0].length === 0) {
			re.lastIndex += 1;
		}
	}
	return out;
})()`);

function collectMatchesWithTimeout(
	regex: RegExp,
	text: string,
	timeoutMs: number,
	maxMatches: number,
): CollectedRegexMatch[] {
	const sandbox = vm.createContext({
		source: regex.source,
		flags: regex.flags,
		text,
		maxMatches,
	});
	return VM_COLLECT_MATCHES_SCRIPT.runInContext(sandbox, {
		timeout: Math.max(1, Math.floor(timeoutMs)),
	}) as CollectedRegexMatch[];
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

function isVmTimeoutError(error: unknown): boolean {
	if (error === null || typeof error !== "object") return false;
	const err = error as { code?: unknown; message?: unknown };
	return (
		err.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ||
		(typeof err.message === "string" &&
			/Script execution timed out/i.test(err.message))
	);
}

function roundMs(ms: number): number {
	return Math.round(ms * 100) / 100;
}

/**
 * 在 ReDoS 超时隔离、长度护栏与单条 try/catch 下只读执行单条正则脚本。
 * 绝不修改调用方持有的原始数据（守 I4/I8）。
 */
export function executeGuardedRegexScript(
	script: StRegexScript,
	text: string,
	params: {
		readonly compile: () => RegExp | null;
		readonly runFast: (input: string) => string;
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
	const needsTimeoutGuard =
		params.guard?.alwaysGuardTimeout === true ||
		text.length >= GUARDED_TEXT_LENGTH_THRESHOLD ||
		isPotentialBacktrackingRegex(regex.source);

	try {
		if (needsTimeoutGuard) {
			const matches = collectMatchesWithTimeout(
				regex,
				text,
				timeoutMs,
				maxMatches,
			);
			const durationMs = roundMs(performance.now() - startedAt);
			if (matches.length === 0) {
				return {
					text,
					matched: false,
					changed: false,
					durationMs,
					error: null,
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
				};
			}
			return {
				text: rendered.text,
				matched: true,
				changed: rendered.text !== text,
				durationMs: roundMs(performance.now() - startedAt),
				error: null,
			};
		}

		regex.lastIndex = 0;
		if (!regex.test(text)) {
			return {
				text,
				matched: false,
				changed: false,
				durationMs: roundMs(performance.now() - startedAt),
				error: null,
			};
		}
		const nextText = params.runFast(text);
		const durationMs = roundMs(performance.now() - startedAt);
		if (nextText.length > maxOutputChars) {
			return {
				text,
				matched: true,
				changed: false,
				durationMs,
				error: {
					code: "output_too_long",
					message: `正则替换结果超过最大输出长度上限（${maxOutputChars} 字符），已跳过该规则`,
				},
			};
		}
		return {
			text: nextText,
			matched: true,
			changed: nextText !== text,
			durationMs,
			error: null,
		};
	} catch (error) {
		const durationMs = roundMs(performance.now() - startedAt);
		if (isVmTimeoutError(error)) {
			return {
				text,
				matched: false,
				changed: false,
				durationMs,
				error: {
					code: "timeout",
					message: `正则执行超时（>${timeoutMs}ms，疑似回溯过深），已跳过该规则`,
				},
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
		};
	}
}
