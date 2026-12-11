import { performance } from "node:perf_hooks";
import { scanSandboxDomains } from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";
import type { StRegexScript } from "../preset.js";
import type { StMacroSubstitute } from "../st-content/macros.js";
import {
	DEFAULT_REGEX_GUARD_MAX_INPUT_CHARS,
	DEFAULT_REGEX_GUARD_MAX_MATCHES,
	DEFAULT_REGEX_GUARD_MAX_OUTPUT_CHARS,
	DEFAULT_REGEX_GUARD_MAX_PATTERN_CHARS,
	DEFAULT_REGEX_GUARD_MAX_TOTAL_MS,
	DEFAULT_REGEX_GUARD_TIMEOUT_MS,
	type GuardedRegexErrorCode,
	type GuardedRegexOptions,
	executeGuardedRegexScript,
	isPotentialBacktrackingRegex,
} from "../st-content/regex-guard.js";
import {
	ST_REGEX_PLACEMENT,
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
export const DEFAULT_DISPLAY_REGEX_TIMEOUT_MS = DEFAULT_REGEX_GUARD_TIMEOUT_MS;
export const DEFAULT_DISPLAY_REGEX_MAX_PATTERN_CHARS =
	DEFAULT_REGEX_GUARD_MAX_PATTERN_CHARS;
export const DEFAULT_DISPLAY_REGEX_MAX_INPUT_CHARS =
	DEFAULT_REGEX_GUARD_MAX_INPUT_CHARS;
export const DEFAULT_DISPLAY_REGEX_MAX_OUTPUT_CHARS =
	DEFAULT_REGEX_GUARD_MAX_OUTPUT_CHARS;
export const DEFAULT_DISPLAY_REGEX_MAX_TOTAL_MS =
	DEFAULT_REGEX_GUARD_MAX_TOTAL_MS;
export const DEFAULT_DISPLAY_REGEX_MAX_MATCHES =
	DEFAULT_REGEX_GUARD_MAX_MATCHES;

export { isPotentialBacktrackingRegex };

/** 从卡里挑出来、只用于显示的美化正则。 */
export interface StDisplayRegex {
	readonly id: string;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimStrings: readonly string[];
	readonly substituteRegex: number | null;
	readonly placement?: readonly number[];
	readonly minDepth?: number | null;
	readonly maxDepth?: number | null;
	readonly markdownOnly?: boolean;
}

export type StDisplayRegexDiagnosticCode = GuardedRegexErrorCode;

export interface StDisplayRegexDiagnostic {
	readonly id: string;
	readonly name: string;
	readonly findRegex: string;
	readonly code: StDisplayRegexDiagnosticCode;
	readonly message: string;
	readonly durationMs?: number;
}

export interface ApplyStDisplayRegexOptions extends GuardedRegexOptions {
	readonly depth?: number;
	readonly placement?: (typeof ST_REGEX_PLACEMENT)[keyof typeof ST_REGEX_PLACEMENT];
	readonly substitute?: StMacroSubstitute;
}

export interface ApplyStDisplayRegexResult {
	readonly text: string;
	readonly applied: boolean;
	readonly diagnostics: readonly StDisplayRegexDiagnostic[];
}

function isDisplayScript(script: StRegexScript): boolean {
	if (script.disabled || script.promptOnly) return false;
	// ST 中 markdownOnly 表示“仅在显示/Markdown 渲染时生效、不改写存储原文”，
	// 与 placement（常见为 [2] AI_OUTPUT 或 [0] MD_DISPLAY）正交，不能因 markdownOnly 排斥 aiOutput。
	if (script.placement.length === 0) return script.markdownOnly;
	return script.placement.some((placement) =>
		DISPLAY_PLACEMENTS.includes(placement),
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
		placement: [...script.placement],
		minDepth: script.minDepth,
		maxDepth: script.maxDepth,
		markdownOnly: script.markdownOnly,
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
		placement: entry.placement ?? [ST_REGEX_PLACEMENT.aiOutput],
		disabled: false,
		markdownOnly: entry.markdownOnly ?? false,
		promptOnly: false,
		runOnEdit: false,
		substituteRegex: entry.substituteRegex,
		minDepth: entry.minDepth ?? null,
		maxDepth: entry.maxDepth ?? null,
		raw: {},
	};
}

/** 判断某条可编译的显示正则是否存在高回溯风险（避免未受保护地暴露给外部匹配器）。 */
export function isRiskyDisplayRegex(
	entry: StDisplayRegex,
	maxPatternChars = DEFAULT_DISPLAY_REGEX_MAX_PATTERN_CHARS,
	substitute?: StMacroSubstitute,
): boolean {
	if (entry.findRegex.length > maxPatternChars) return false;
	const regex = displayRegexPattern(entry, substitute);
	if (regex === null) return false;
	return isPotentialBacktrackingRegex(regex.source);
}

/** 认领楼层用的正则；脚本里的正则写不出来或超长时返回 null。 */
export function displayRegexPattern(
	entry: StDisplayRegex,
	substitute?: StMacroSubstitute,
): RegExp | null {
	if (entry.findRegex.length > DEFAULT_DISPLAY_REGEX_MAX_PATTERN_CHARS) {
		return null;
	}
	return stRegexForScript(toDisplayRegexScript(entry), substitute);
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
	const maxTotalMs = options.maxTotalMs ?? DEFAULT_DISPLAY_REGEX_MAX_TOTAL_MS;

	let text = raw;
	let applied = false;
	const diagnostics: StDisplayRegexDiagnostic[] = [];
	const batchStartedAt = performance.now();

	for (const entry of entries) {
		const script = toDisplayRegexScript(entry);
		if (typeof options.depth === "number") {
			if (
				script.minDepth !== null &&
				script.minDepth >= -1 &&
				options.depth < script.minDepth
			) {
				continue;
			}
			if (
				script.maxDepth !== null &&
				script.maxDepth >= 0 &&
				options.depth > script.maxDepth
			) {
				continue;
			}
		}
		if (options.placement !== undefined) {
			if (
				script.placement.length > 0 &&
				!script.placement.includes(options.placement)
			) {
				continue;
			}
		} else if (
			script.placement.length > 0 &&
			!script.placement.some((placement) =>
				DISPLAY_PLACEMENTS.includes(placement),
			)
		) {
			continue;
		}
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

		const run = executeGuardedRegexScript(script, text, {
			compile: () => stRegexForScript(script, options.substitute),
			runFast: (input) =>
				runStRegexScript(script, input, {
					characterName,
					substitute: options.substitute,
				}),
			characterName,
			substitute: options.substitute,
			guard: options,
		});
		if (run.error !== null) {
			diagnostics.push({
				id: entry.id,
				name: entry.name,
				findRegex:
					run.error.code === "pattern_too_long"
						? entry.findRegex.slice(0, 120)
						: entry.findRegex,
				code: run.error.code,
				message: run.error.message,
				...(run.durationMs > 0 ? { durationMs: run.durationMs } : {}),
			});
			continue;
		}
		if (run.matched) {
			text = run.text;
			applied = true;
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
