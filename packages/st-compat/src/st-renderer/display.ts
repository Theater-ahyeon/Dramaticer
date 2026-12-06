import { performance } from "node:perf_hooks";
import vm from "node:vm";
import { scanSandboxDomains } from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";
import type { StRegexScript } from "../preset.js";
import { createStMacroEngine } from "../st-content/macros.js";
import {
	ST_REGEX_PLACEMENT,
	ST_SUBSTITUTE_REGEX,
	parseStRegexScript,
	runStRegexScript,
	stRegexForScript,
} from "../st-content/regex.js";

/** 显示层可用的正则位置：markdown 显示与 AI 输出。 */
const DISPLAY_PLACEMENTS: readonly number[] = [
	ST_REGEX_PLACEMENT.markdownDisplay,
	ST_REGEX_PLACEMENT.aiOutput,
];

/** 单条显示正则故障隔离默认护栏。 */
export const DEFAULT_DISPLAY_REGEX_TIMEOUT_MS = 80;
export const DEFAULT_DISPLAY_REGEX_MAX_PATTERN_CHARS = 32_768;
export const DEFAULT_DISPLAY_REGEX_MAX_INPUT_CHARS = 256_000;
export const DEFAULT_DISPLAY_REGEX_MAX_OUTPUT_CHARS = 512_000;
export const DEFAULT_DISPLAY_REGEX_MAX_TOTAL_MS = 400;
export const DEFAULT_DISPLAY_REGEX_MAX_MATCHES = 10_000;

/** 超过该文本长度时，即便正则静态结构看似简单也开启 vm 超时隔离。 */
const GUARDED_TEXT_LENGTH_THRESHOLD = 16_384;

/** 从卡里挑出来、只用于显示的美化正则。 */
export interface StDisplayRegex {
	readonly id: string;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimStrings: readonly string[];
	readonly substituteRegex: number | null;
}

export type StDisplayRegexDiagnosticCode =
	| "compile_error"
	| "runtime_error"
	| "timeout"
	| "pattern_too_long"
	| "input_too_long"
	| "output_too_long"
	| "total_budget_exceeded";

export interface StDisplayRegexDiagnostic {
	readonly id: string;
	readonly name: string;
	readonly findRegex: string;
	readonly code: StDisplayRegexDiagnosticCode;
	readonly message: string;
	readonly durationMs?: number;
}

export interface ApplyStDisplayRegexOptions {
	/** 单条高风险正则的超时上限（毫秒，默认 80）。 */
	readonly timeoutMs?: number;
	/** 单条正则源码长度上限（默认 32_768）。 */
	readonly maxPatternChars?: number;
	/** 单条正则允许处理的最大文本长度（默认 256_000）。 */
	readonly maxInputChars?: number;
	/** 单条正则替换后允许产出的最大文本长度（默认 512_000）。 */
	readonly maxOutputChars?: number;
	/** 整楼所有显示正则的累计时间预算（毫秒，默认 400）。 */
	readonly maxTotalMs?: number;
	/** 单条全局正则允许的最大命中次数（默认 10_000）。 */
	readonly maxMatches?: number;
	/** 强制所有正则均在 vm 超时隔离中运行。 */
	readonly alwaysGuardTimeout?: boolean;
}

export interface ApplyStDisplayRegexResult {
	readonly text: string;
	readonly applied: boolean;
	readonly diagnostics: readonly StDisplayRegexDiagnostic[];
}

interface CollectedRegexMatch {
	readonly index: number;
	readonly match: string;
	readonly captures: readonly (string | undefined)[];
	readonly groups: Readonly<Record<string, string | undefined>> | null;
}

function isDisplayScript(script: StRegexScript): boolean {
	if (script.disabled || script.promptOnly) return false;
	return (
		script.markdownOnly ||
		script.placement.some((placement) => DISPLAY_PLACEMENTS.includes(placement))
	);
}

function toDisplayRegex(script: StRegexScript, index: number): StDisplayRegex {
	return {
		id: script.id.length > 0 ? script.id : `regex-${index + 1}`,
		name:
			script.scriptName.length > 0 ? script.scriptName : `正则 ${index + 1}`,
		findRegex: script.findRegex,
		replaceString: script.replaceString,
		trimStrings: [...script.trimStrings],
		substituteRegex: script.substituteRegex,
	};
}

/**
 * 卡的 `extensions.regex_scripts` 与预设的显示层正则。卡里的脚本照酒馆的
 * 顺序在前，预设的在后；禁用的、只改 prompt 的与作用位置不在显示层的都跳过。
 */
export function collectStDisplayRegexes(
	card: StCharacterCard,
	presetScripts: readonly StRegexScript[] = [],
): StDisplayRegex[] {
	const raw = card.extensions.regex_scripts;
	if (raw !== undefined && raw !== null && !Array.isArray(raw)) {
		throw new Error("角色卡 extensions.regex_scripts 必须是数组");
	}
	const fromCard = (raw ?? [])
		.map((item) => parseStRegexScript(item))
		.filter((item): item is StRegexScript => item !== null);
	return toStDisplayRegexes([...fromCard, ...presetScripts]);
}

/** 已经解析过的正则脚本里挑出显示层的一部分。 */
export function toStDisplayRegexes(
	scripts: readonly StRegexScript[],
): StDisplayRegex[] {
	return scripts.filter(isDisplayScript).map(toDisplayRegex);
}

/** 把保存下来的条目还原成酒馆执行器认识的结构。 */
export function toDisplayRegexScript(entry: StDisplayRegex): StRegexScript {
	return {
		id: entry.id,
		scriptName: entry.name,
		findRegex: entry.findRegex,
		replaceString: entry.replaceString,
		trimStrings: [...entry.trimStrings],
		placement: [ST_REGEX_PLACEMENT.aiOutput],
		disabled: false,
		markdownOnly: false,
		promptOnly: false,
		runOnEdit: false,
		substituteRegex: entry.substituteRegex,
		minDepth: null,
		maxDepth: null,
		raw: {},
	};
}

/**
 * 静态识别可能发生指数级回溯（ReDoS）的正则源码特征：
 * - 嵌套量词（如 `(a+)+`、`([a-z]*)*`、`(a+){2,}`）
 * - 带量词的分支交替组（如 `(a|aa)+`）
 * - 连续/串联的无界通配符（如 `.*.*foo`、`[\s\S]*[\s\S]*`）
 * - 带量词的反向引用（如 `\1+`）
 */
export function isPotentialBacktrackingRegex(patternSource: string): boolean {
	// 1. 组内含量词且组外也带重复量词
	if (
		/\([^)]*(?:[+*]|\{\s*\d+\s*,\s*\d*\s*\})[^)]*\)\s*(?:[+*]|\{\s*\d+\s*,)/.test(
			patternSource,
		)
	) {
		return true;
	}
	// 2. 分支交替组带重复量词
	if (/\([^)]*\|[^)]*\)\s*(?:[+*]|\{\s*\d+\s*,)/.test(patternSource)) {
		return true;
	}
	// 3. 串联无界通配符（在长文本上易引发二次/三次多项式回溯）
	if (
		/(?:\.\*|\.\+|\[\\s\\S\]\*|\[\\s\\S\]\+).{0,16}(?:\.\*|\.\+|\[\\s\\S\]\*|\[\\s\\S\]\+)/.test(
			patternSource,
		)
	) {
		return true;
	}
	// 4. 带量词的反向引用
	if (/\\[1-9]\s*(?:[+*]|\{\s*\d+\s*,)/.test(patternSource)) {
		return true;
	}
	return false;
}

/** 判断某条可编译的显示正则是否存在高回溯风险（避免未受保护地暴露给外部匹配器）。 */
export function isRiskyDisplayRegex(
	entry: StDisplayRegex,
	maxPatternChars = DEFAULT_DISPLAY_REGEX_MAX_PATTERN_CHARS,
): boolean {
	if (entry.findRegex.length > maxPatternChars) return false;
	const regex = displayRegexPattern(entry);
	if (regex === null) return false;
	return isPotentialBacktrackingRegex(regex.source);
}

/** 认领楼层用的正则；脚本里的正则写不出来或超长时返回 null。 */
export function displayRegexPattern(entry: StDisplayRegex): RegExp | null {
	if (entry.findRegex.length > DEFAULT_DISPLAY_REGEX_MAX_PATTERN_CHARS) {
		return null;
	}
	return stRegexForScript(toDisplayRegexScript(entry));
}

function diagnoseRegexCompileError(script: StRegexScript): string {
	const substitute = createStMacroEngine().substitute;
	let patternText = script.findRegex;
	if (script.substituteRegex === ST_SUBSTITUTE_REGEX.raw) {
		patternText = substitute(script.findRegex);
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
	characterName: string,
	maxOutputChars: number,
): { readonly text: string; readonly exceeded: boolean } {
	const substitute = createStMacroEngine().substitute;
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

/**
 * 按顺序执行显示层正则，带单条故障隔离与结构化诊断：
 * - 单条畸形正则、运行时异常、超长回溯超时或输出膨胀仅跳过该条并记录诊断，绝不拖垮整楼渲染；
 * - `applied` 表示至少有一条正常命中并生效，渲染器据此决定按 HTML 还是纯文本展示。
 */
export function applyStDisplayRegexes(
	raw: string,
	entries: readonly StDisplayRegex[],
	characterName: string,
	options: ApplyStDisplayRegexOptions = {},
): ApplyStDisplayRegexResult {
	const timeoutMs = options.timeoutMs ?? DEFAULT_DISPLAY_REGEX_TIMEOUT_MS;
	const maxPatternChars =
		options.maxPatternChars ?? DEFAULT_DISPLAY_REGEX_MAX_PATTERN_CHARS;
	const maxInputChars =
		options.maxInputChars ?? DEFAULT_DISPLAY_REGEX_MAX_INPUT_CHARS;
	const maxOutputChars =
		options.maxOutputChars ?? DEFAULT_DISPLAY_REGEX_MAX_OUTPUT_CHARS;
	const maxTotalMs = options.maxTotalMs ?? DEFAULT_DISPLAY_REGEX_MAX_TOTAL_MS;
	const maxMatches = options.maxMatches ?? DEFAULT_DISPLAY_REGEX_MAX_MATCHES;

	let text = raw;
	let applied = false;
	const diagnostics: StDisplayRegexDiagnostic[] = [];
	const batchStartedAt = performance.now();

	for (const entry of entries) {
		const elapsedTotal = performance.now() - batchStartedAt;
		if (elapsedTotal > maxTotalMs) {
			diagnostics.push({
				id: entry.id,
				name: entry.name,
				findRegex: entry.findRegex,
				code: "total_budget_exceeded",
				message: `整楼显示正则累计耗时已超过 ${maxTotalMs}ms 预算，跳过后续规则`,
				durationMs: Math.round(elapsedTotal * 100) / 100,
			});
			continue;
		}
		if (entry.findRegex.length > maxPatternChars) {
			diagnostics.push({
				id: entry.id,
				name: entry.name,
				findRegex: entry.findRegex.slice(0, 120),
				code: "pattern_too_long",
				message: `正则源码长度（${entry.findRegex.length}）超过上限 ${maxPatternChars}`,
			});
			continue;
		}
		if (text.length > maxInputChars) {
			diagnostics.push({
				id: entry.id,
				name: entry.name,
				findRegex: entry.findRegex,
				code: "input_too_long",
				message: `楼层文本长度（${text.length}）超过上限 ${maxInputChars}，跳过该正则`,
			});
			continue;
		}

		const script = toDisplayRegexScript(entry);
		const regex = stRegexForScript(script);
		if (regex === null) {
			diagnostics.push({
				id: entry.id,
				name: entry.name,
				findRegex: entry.findRegex,
				code: "compile_error",
				message: `正则编译失败：${diagnoseRegexCompileError(script)}`,
			});
			continue;
		}

		const startedAt = performance.now();
		const needsTimeoutGuard =
			options.alwaysGuardTimeout === true ||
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
				if (matches.length === 0) continue;
				const rendered = renderCollectedReplacement(
					script,
					text,
					matches,
					characterName,
					maxOutputChars,
				);
				if (rendered.exceeded) {
					diagnostics.push({
						id: entry.id,
						name: entry.name,
						findRegex: entry.findRegex,
						code: "output_too_long",
						message: `正则替换结果超过最大输出长度上限（${maxOutputChars} 字符），已跳过该规则`,
						durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
					});
					continue;
				}
				text = rendered.text;
				applied = true;
			} else {
				regex.lastIndex = 0;
				if (!regex.test(text)) continue;
				const nextText = runStRegexScript(script, text, { characterName });
				if (nextText.length > maxOutputChars) {
					diagnostics.push({
						id: entry.id,
						name: entry.name,
						findRegex: entry.findRegex,
						code: "output_too_long",
						message: `正则替换结果超过最大输出长度上限（${maxOutputChars} 字符），已跳过该规则`,
						durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
					});
					continue;
				}
				text = nextText;
				applied = true;
			}
		} catch (error) {
			const durationMs =
				Math.round((performance.now() - startedAt) * 100) / 100;
			if (isVmTimeoutError(error)) {
				diagnostics.push({
					id: entry.id,
					name: entry.name,
					findRegex: entry.findRegex,
					code: "timeout",
					message: `正则执行超时（>${timeoutMs}ms，疑似回溯过深），已跳过该规则`,
					durationMs,
				});
			} else if (readErrorMessage(error) === "REGEX_MATCH_LIMIT") {
				diagnostics.push({
					id: entry.id,
					name: entry.name,
					findRegex: entry.findRegex,
					code: "runtime_error",
					message: `正则命中次数超过上限（>${maxMatches} 次），已跳过该规则`,
					durationMs,
				});
			} else {
				diagnostics.push({
					id: entry.id,
					name: entry.name,
					findRegex: entry.findRegex,
					code: "runtime_error",
					message: `正则执行异常：${readErrorMessage(error)}`,
					durationMs,
				});
			}
		}
	}

	return { text, applied, diagnostics };
}

/** 正则与替换里的外部域名；用于导入卡时的联网检测。 */
export function scanDisplayRegexDomains(
	entries: readonly StDisplayRegex[],
): string[] {
	const found = new Set<string>();
	for (const entry of entries) {
		for (const text of [
			entry.findRegex,
			entry.replaceString,
			...entry.trimStrings,
		]) {
			for (const domain of scanSandboxDomains(text)) found.add(domain);
		}
	}
	return [...found].sort();
}
