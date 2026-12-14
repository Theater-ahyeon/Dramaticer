import { StEjsVariableError } from "./variables.js";

const UNDEFINED_KEY = "__st_ejs_undefined__";
const REGEXP_KEY = "__st_ejs_regexp__";

/**
 * 沙箱与主线程之间的值编码：`undefined` 与正则换成带标记的对象，
 * 其余按 JSON 传递；函数、bigint 与循环引用直接拒绝。
 */
export function encodeSandboxValue(
	value: unknown,
	seen = new WeakSet(),
): unknown {
	if (value === undefined) return { [UNDEFINED_KEY]: true };
	if (value instanceof RegExp)
		return { [REGEXP_KEY]: [value.source, value.flags] };
	if (typeof value === "function") {
		throw new StEjsVariableError("沙箱执行不支持函数参数");
	}
	if (typeof value === "bigint") {
		throw new StEjsVariableError("沙箱执行不支持 bigint");
	}
	if (typeof value !== "object" || value === null) return value;
	if (seen.has(value)) {
		throw new StEjsVariableError("沙箱执行不支持循环引用");
	}
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			return value.map((entry) => encodeSandboxValue(entry, seen));
		}
		const output: Record<string, unknown> = {};
		for (const key of Object.keys(value)) {
			output[key] = encodeSandboxValue(
				(value as Record<string, unknown>)[key],
				seen,
			);
		}
		return output;
	} finally {
		seen.delete(value);
	}
}

export function decodeSandboxValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(decodeSandboxValue);
	if (typeof value !== "object" || value === null) return value;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record);
	if (keys.length === 1 && record[UNDEFINED_KEY] === true) return undefined;
	if (keys.length === 1 && Array.isArray(record[REGEXP_KEY])) {
		const parts = record[REGEXP_KEY] as unknown[];
		const source = typeof parts[0] === "string" ? parts[0] : "";
		const flags = typeof parts[1] === "string" ? parts[1] : "";
		return new RegExp(source, flags);
	}
	const output: Record<string, unknown> = {};
	for (const key of keys) output[key] = decodeSandboxValue(record[key]);
	return output;
}
