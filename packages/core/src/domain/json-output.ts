const FAIL = Symbol();
const THINK =
	/^\s*<(?:thinking|think|reasoning|thought)>[\s\S]*?<\/(?:thinking|think|reasoning|thought)>\s*/gi;
const FENCE = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
const tryP = (s: string) => {
	try {
		return JSON.parse(s);
	} catch {
		return FAIL;
	}
};
function parseValue(raw: string, label: string, open: string, close: string) {
	if (typeof raw !== "string") throw new Error(`${label}必须是字符串`);
	const text = raw.trim().replace(THINK, "").trim();
	const direct = tryP(text);
	if (direct !== FAIL) return direct;
	for (const m of text.matchAll(FENCE)) {
		const hit = tryP((m[1] ?? "").trim());
		if (hit !== FAIL) return hit;
	}
	const start = text.indexOf(open);
	let end = text.lastIndexOf(close);
	for (let n = 0; start >= 0 && end > start && n < 8; n += 1) {
		const hit = tryP(text.slice(start, end + 1));
		if (hit !== FAIL) return hit;
		end = text.lastIndexOf(close, end - 1);
	}
	throw new Error(`${label}不是合法 JSON`);
}
export function parseJsonOutputArray(text: string, label: string): unknown[] {
	const parsed = parseValue(text, label, "[", "]");
	if (!Array.isArray(parsed)) throw new Error(`${label}必须是 JSON 数组`);
	return parsed;
}
export function parseJsonOutputObject(text: string, label: string) {
	const parsed = parseValue(text, label, "{", "}");
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
		throw new Error(`${label}必须是 JSON 对象`);
	return parsed as Record<string, unknown>;
}
