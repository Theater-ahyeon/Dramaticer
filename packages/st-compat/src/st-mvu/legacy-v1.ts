import {
	type JsonObject,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";
import { stringify as stringifyYaml } from "yaml";
import type { MvuPatchOperation } from "./parser.js";
import { MVU_UNSAFE_KEYS, isMvuValueWithDescription } from "./schema.js";

/** 仅解析旧版 MVU v1（`_.set` / `_.add` / `_.assign` / `_.remove`），零 eval，所有操作统一转为 MvuPatchOperation。 */
export function parseLegacyMvuV1Calls(
	source: string,
	label = "MVU v1",
): {
	readonly operations: readonly MvuPatchOperation[];
	readonly issues: readonly string[];
	readonly foundCalls: number;
} {
	const operations: MvuPatchOperation[] = [];
	const issues: string[] = [];
	const cleaned = stripLegacyComments(source);
	const callRe = /_\.(set|add|assign|remove)\s*\(/g;
	let foundCalls = 0;
	let match = callRe.exec(cleaned);
	while (match !== null) {
		foundCalls += 1;
		const method = match[1] as "set" | "add" | "assign" | "remove";
		const argsStart = match.index + match[0].length;
		const parsedArgs = parseLegacyCallArgs(cleaned, argsStart);
		if (!parsedArgs.ok) {
			issues.push(
				`${label} 第 ${foundCalls} 条 _.${method} 参数非法：${parsedArgs.error}`,
			);
			match = callRe.exec(cleaned);
			continue;
		}
		callRe.lastIndex = parsedArgs.nextIndex;
		const args = parsedArgs.args;
		const rawPath = args[0];
		if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
			issues.push(
				`${label} 第 ${foundCalls} 条 _.${method} 缺少有效路径字符串`,
			);
			match = callRe.exec(cleaned);
			continue;
		}
		const basePointer = legacyPathToPointer(rawPath);
		if (basePointer === null) {
			issues.push(
				`${label} 第 ${foundCalls} 条 _.${method} 路径非法或包含受限键：${rawPath}`,
			);
			match = callRe.exec(cleaned);
			continue;
		}
		if (method === "set") {
			if (args.length < 2) {
				issues.push(`${label} 第 ${foundCalls} 条 _.set 至少需要 2 个参数`);
			} else {
				const value =
					args.length >= 3 ? (args[2] as JsonValue) : (args[1] as JsonValue);
				operations.push({ op: "replace", path: basePointer, value });
			}
		} else if (method === "add") {
			if (args.length < 2) {
				issues.push(`${label} 第 ${foundCalls} 条 _.add 需要 2 个参数`);
			} else {
				const delta = args[1] as JsonValue;
				if (typeof delta === "number" && Number.isFinite(delta)) {
					operations.push({ op: "delta", path: basePointer, value: delta });
				} else {
					operations.push({ op: "add", path: basePointer, value: delta });
				}
			}
		} else if (method === "assign") {
			if (args.length >= 3 && typeof args[1] === "string") {
				const key = args[1];
				if (MVU_UNSAFE_KEYS.includes(key)) {
					issues.push(
						`${label} 第 ${foundCalls} 条 _.assign 禁止使用键 ${key}`,
					);
				} else {
					operations.push({
						op: "insert",
						path: `${basePointer}/${escapePointerSegment(key)}`,
						value: args[2] as JsonValue,
					});
				}
			} else if (args.length >= 2 && isJsonObject(args[1])) {
				for (const [key, value] of Object.entries(args[1])) {
					if (MVU_UNSAFE_KEYS.includes(key)) {
						issues.push(
							`${label} 第 ${foundCalls} 条 _.assign 禁止使用键 ${key}`,
						);
						continue;
					}
					operations.push({
						op: "insert",
						path: `${basePointer}/${escapePointerSegment(key)}`,
						value,
					});
				}
			} else if (args.length >= 2) {
				operations.push({
					op: "insert",
					path: `${basePointer}/-`,
					value: args[1] as JsonValue,
				});
			} else {
				issues.push(`${label} 第 ${foundCalls} 条 _.assign 缺少赋值对象或键值`);
			}
		} else if (method === "remove") {
			if (
				args.length >= 2 &&
				(typeof args[1] === "string" || typeof args[1] === "number")
			) {
				const key = String(args[1]);
				if (MVU_UNSAFE_KEYS.includes(key)) {
					issues.push(
						`${label} 第 ${foundCalls} 条 _.remove 禁止使用键 ${key}`,
					);
				} else {
					operations.push({
						op: "remove",
						path: `${basePointer}/${escapePointerSegment(key)}`,
					});
				}
			} else {
				operations.push({ op: "remove", path: basePointer });
			}
		}
		match = callRe.exec(cleaned);
	}
	return { operations, issues, foundCalls };
}

function visibleKey(key: string): boolean {
	return (
		!key.startsWith("$") && key !== "__scopes" && !MVU_UNSAFE_KEYS.includes(key)
	);
}

function visibleValue(value: JsonValue): JsonValue {
	if (Array.isArray(value)) return value.map(visibleValue);
	if (!isJsonObject(value)) return value;
	const out: JsonObject = {};
	for (const [key, item] of Object.entries(value)) {
		if (visibleKey(key) && item !== undefined) out[key] = visibleValue(item);
	}
	return out;
}

/** 只读当前楼层的变量。整棵 stat_data 也须排除脚本作用域与原生投影。 */
export function resolveMvuMessageVariableMacros(
	text: string,
	state: JsonObject | (() => JsonObject),
	options: {
		readonly fallback?: string;
		readonly postProcess?: (value: string) => string;
	} = {},
): string {
	const fallback = options.fallback ?? "";
	let root: JsonObject | undefined;
	const cache = new Map<string, string>();
	return text.replace(
		/\{\{\s*(get|format)_message_variable\s*::\s*([^{}]+?)\s*\}\}/gi,
		(match, op: string, rawPath: string) => {
			const cached = cache.get(match);
			if (cached !== undefined) return cached;
			const path = rawPath.trim();
			const segments =
				path === "stat_data" || path === "/stat_data"
					? []
					: splitLegacyPathSegments(path);
			if (segments === null || !segments.every(visibleKey)) return fallback;
			if (!root) {
				const data = typeof state === "function" ? state() : state;
				root = isJsonObject(data.stat_data) ? data.stat_data : data;
			}
			let cur: JsonValue | undefined = root;
			for (const seg of segments) {
				if (cur === null || cur === undefined) return fallback;
				if (Array.isArray(cur)) {
					if (!/^\d+$/.test(seg)) return fallback;
					cur = cur[Number(seg)];
				} else if (isJsonObject(cur)) {
					cur = Object.hasOwn(cur, seg) ? cur[seg] : undefined;
				} else {
					return fallback;
				}
			}
			if (cur === undefined || cur === null) return fallback;
			const unwrapped = isMvuValueWithDescription(cur) ? cur[0] : cur;
			if (unwrapped === null || unwrapped === undefined) return fallback;
			const visible = visibleValue(unwrapped);
			const value =
				typeof visible !== "object"
					? String(visible)
					: op.toLowerCase() === "format"
						? stringifyYaml(visible, { lineWidth: 0 }).trimEnd()
						: JSON.stringify(visible);
			const output = options.postProcess?.(value) ?? value;
			cache.set(match, output);
			return output;
		},
	);
}

function escapePointerSegment(segment: string): string {
	return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

function splitLegacyPathSegments(rawPath: string): string[] | null {
	let normalized = rawPath.trim();
	if (normalized.length === 0) return null;
	if (normalized.startsWith("/")) {
		normalized = normalized.slice(1);
		if (normalized.startsWith("stat_data/")) {
			normalized = normalized.slice("stat_data/".length);
		}
		const segs = normalized
			.split("/")
			.filter((s) => s.length > 0)
			.map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
		if (segs.length === 0 || segs.some((s) => MVU_UNSAFE_KEYS.includes(s))) {
			return null;
		}
		return segs;
	}
	if (normalized.startsWith("stat_data.")) {
		normalized = normalized.slice("stat_data.".length);
	}
	const segs = normalized
		.replace(/\[(['"]?)([^[\]]+)\1\]/g, ".$2")
		.split(".")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	if (segs.length === 0 || segs.some((s) => MVU_UNSAFE_KEYS.includes(s))) {
		return null;
	}
	return segs;
}

function legacyPathToPointer(rawPath: string): string | null {
	const segs = splitLegacyPathSegments(rawPath);
	if (segs === null) return null;
	return `/${segs.map(escapePointerSegment).join("/")}`;
}

function stripLegacyComments(source: string): string {
	let out = "";
	let quote: string | null = null;
	for (let i = 0; i < source.length; i += 1) {
		const ch = source[i] as string;
		if (quote !== null) {
			out += ch;
			if (ch === "\\" && i + 1 < source.length) {
				i += 1;
				out += source[i] as string;
			} else if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			out += ch;
			continue;
		}
		if (ch === "/" && source[i + 1] === "/") {
			const nl = source.indexOf("\n", i + 2);
			if (nl === -1) break;
			i = nl - 1;
			continue;
		}
		if (ch === "/" && source[i + 1] === "*") {
			const end = source.indexOf("*/", i + 2);
			if (end === -1) break;
			i = end + 1;
			continue;
		}
		out += ch;
	}
	return out;
}

function parseLegacyCallArgs(
	source: string,
	start: number,
):
	| {
			readonly ok: true;
			readonly args: JsonValue[];
			readonly nextIndex: number;
	  }
	| { readonly ok: false; readonly error: string } {
	let pos = start;
	const skipWs = () => {
		while (pos < source.length && /\s/.test(source[pos] as string)) pos += 1;
	};
	const parseString = (): string => {
		const quote = source[pos];
		pos += 1;
		let out = "";
		while (pos < source.length) {
			const ch = source[pos] as string;
			if (ch === "\\") {
				const next = source[pos + 1];
				if (next === undefined) throw new Error("未闭合的字符串");
				out +=
					next === "n"
						? "\n"
						: next === "r"
							? "\r"
							: next === "t"
								? "\t"
								: next;
				pos += 2;
			} else if (ch === quote) {
				pos += 1;
				return out;
			} else {
				out += ch;
				pos += 1;
			}
		}
		throw new Error("未闭合的字符串");
	};
	const parseValue = (): JsonValue => {
		skipWs();
		const ch = source[pos];
		if (ch === undefined) throw new Error("参数提前结束");
		if (ch === "'" || ch === '"') return parseString();
		if (ch === "[") {
			pos += 1;
			const arr: JsonValue[] = [];
			skipWs();
			while (pos < source.length && source[pos] !== "]") {
				arr.push(parseValue());
				skipWs();
				if (source[pos] === ",") {
					pos += 1;
					skipWs();
				} else break;
			}
			if (source[pos] !== "]") throw new Error("未闭合的数组字面量");
			pos += 1;
			return arr;
		}
		if (ch === "{") {
			pos += 1;
			const obj: JsonObject = {};
			skipWs();
			while (pos < source.length && source[pos] !== "}") {
				let key: string;
				if (source[pos] === "'" || source[pos] === '"') {
					key = parseString();
				} else {
					const m = /^[A-Za-z0-9_$\u4e00-\u9fff-]+/.exec(source.slice(pos));
					if (!m) throw new Error("对象键名非法");
					key = m[0];
					pos += key.length;
				}
				if (MVU_UNSAFE_KEYS.includes(key)) throw new Error(`禁止使用键 ${key}`);
				skipWs();
				if (source[pos] !== ":") throw new Error("对象字面量缺少冒号");
				pos += 1;
				obj[key] = parseValue();
				skipWs();
				if (source[pos] === ",") {
					pos += 1;
					skipWs();
				} else break;
			}
			if (source[pos] !== "}") throw new Error("未闭合的对象字面量");
			pos += 1;
			return obj;
		}
		const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(
			source.slice(pos),
		);
		if (numMatch) {
			pos += numMatch[0].length;
			const n = Number(numMatch[0]);
			if (!Number.isFinite(n)) throw new Error("数字超出有限范围");
			return n;
		}
		if (source.startsWith("true", pos)) {
			pos += 4;
			return true;
		}
		if (source.startsWith("false", pos)) {
			pos += 5;
			return false;
		}
		if (source.startsWith("null", pos)) {
			pos += 4;
			return null;
		}
		throw new Error(`不支持的字面量起始字符 ${ch}`);
	};
	try {
		const args: JsonValue[] = [];
		skipWs();
		while (pos < source.length && source[pos] !== ")") {
			args.push(parseValue());
			skipWs();
			if (source[pos] === ",") {
				pos += 1;
				skipWs();
			} else break;
		}
		if (source[pos] !== ")") {
			return { ok: false, error: "缺少闭合括号 )" };
		}
		return { ok: true, args, nextIndex: pos + 1 };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}
