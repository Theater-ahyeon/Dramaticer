import {
	type JsonObject,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";

export const MVU_SCOPE_VIOLATION_REASON =
	"compat.st-mvu 写域严格锁定在 mvu.*，禁止路径穿越、空路径段、只读 $native 或越域写入";

function unescapeJsonPointerSegment(segment: string): string {
	return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

/**
 * 校验已解码的单个 MVU 键名是否安全：
 * - 允许常见角色卡根键（`character` / `scene` / `relations` / `a..b` / `a/`）；
 * - 拒绝空/纯空白键名、路径穿越段 `..` 以及任何 `$native`（含前缀、后缀或分隔段）。
 */
export function isDisallowedMvuKey(key: string): boolean {
	const trimmed = key.trim();
	if (trimmed.length === 0) return true;
	const slashParts = trimmed.split(/[/\\]/);
	if (slashParts.some((part) => part.trim() === "..")) return true;
	const tokenParts = trimmed.split(/[/\\.]/);
	return tokenParts.some((part) => /^\$native$/i.test(part.trim()));
}

/**
 * 校验原始 JSON Pointer（RFC 6901）路径是否越出 `mvu.*` 写域。
 * 不做前置 `.trim()`，确保带前导空白、无前导 `/`、空段、穿越段或 `$native` 一律拒绝。
 */
export function isDisallowedMvuPath(rawPath: string): boolean {
	if (rawPath.length === 0 || !rawPath.startsWith("/")) return true;
	const rawSegments = rawPath.slice(1).split("/");
	for (const rawSegment of rawSegments) {
		if (rawSegment.trim().length === 0) return true;
		if (isDisallowedMvuKey(rawSegment)) return true;
		const unescaped = unescapeJsonPointerSegment(rawSegment);
		if (isDisallowedMvuKey(unescaped)) return true;
	}
	return false;
}

/**
 * 递归清洗嵌套对象/数组值中的不安全键名（防止经由 `[initvar]` 或可扩展对象 `insert` 偷渡 `$native`/`..`/空键）。
 */
export function sanitizeMvuValue(
	value: JsonValue,
	basePath: readonly string[] = [],
): {
	readonly sanitized: JsonValue;
	readonly strippedPaths: readonly string[];
} {
	if (Array.isArray(value)) {
		const strippedPaths: string[] = [];
		const nextArray: JsonValue[] = value.map((item, idx) => {
			const res = sanitizeMvuValue(item, [...basePath, String(idx)]);
			strippedPaths.push(...res.strippedPaths);
			return res.sanitized;
		});
		return { sanitized: nextArray, strippedPaths };
	}
	if (isJsonObject(value)) {
		const strippedPaths: string[] = [];
		const out: JsonObject = {};
		for (const [key, entry] of Object.entries(value)) {
			if (entry === undefined) continue;
			const childPath = [...basePath, key];
			if (isDisallowedMvuKey(key)) {
				strippedPaths.push(`/${childPath.join("/")}`);
				continue;
			}
			const res = sanitizeMvuValue(entry, childPath);
			strippedPaths.push(...res.strippedPaths);
			out[key] = res.sanitized;
		}
		return { sanitized: out, strippedPaths };
	}
	return { sanitized: value, strippedPaths: [] };
}

export function sanitizeMvuObject(obj: JsonObject): {
	readonly sanitized: JsonObject;
	readonly strippedPaths: readonly string[];
} {
	const result = sanitizeMvuValue(obj);
	return {
		sanitized: isJsonObject(result.sanitized) ? result.sanitized : {},
		strippedPaths: result.strippedPaths,
	};
}
