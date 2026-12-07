import { assertJsonValue } from "../json.js";

/** 解析库中 JSON 字符串并返回 unknown，避免直接暴露 JSON.parse 的 any 返回值。 */
export function parseJsonUnknown(text: string): unknown {
	return JSON.parse(text);
}

export function serializeJsonValue(value: unknown, path: string): string {
	assertJsonValue(value, path);
	return JSON.stringify(value);
}
