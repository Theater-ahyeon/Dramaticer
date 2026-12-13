import { type JsonObject, isJsonObject } from "@dramaticer/core";

/** CCv3 规范定义的标准 Lorebook Decorator 名称集合。 */
export const CCV3_KNOWN_DECORATORS = new Set([
	"activate",
	"dont_activate",
	"activate_only_after",
	"activate_only_every",
	"keep_activate_after_match",
	"dont_activate_after_match",
	"depth",
	"reverse_depth",
	"instruct_depth",
	"role",
	"scan_depth",
	"is_greeting",
	"position",
	"ignore_on_max_context",
	"additional_keys",
	"exclude_keys",
	"is_user_icon",
	"ui_prompt",
]);

export interface Ccv3Decorator {
	/** 装饰器名称（不含 `@@` 或 `@@@` 前缀）。 */
	readonly name: string;
	/** 原始参数值；无参数装饰器为空字符串。 */
	readonly value: string;
	/** 是否为回退装饰器（`@@@...`）。 */
	readonly fallback: boolean;
	/** 该装饰器对应的已知/未知标识；未知装饰器在序列化时原样无损保留。 */
	readonly known: boolean;
	/** 原始行文本（不含换行符），确保双向无损往返。 */
	readonly rawLine: string;
}

export interface ParsedCcv3DecoratedContent {
	/** 按声明顺序提取出的所有 CCv3 装饰器（含回退装饰器与未知扩展装饰器）。 */
	readonly decorators: readonly Ccv3Decorator[];
	/** 结构化解析后的常用 CCv3 装饰器字段，供运行时消费。 */
	readonly structured: {
		readonly activate?: boolean;
		readonly activateOnlyAfter?: number;
		readonly activateOnlyEvery?: number;
		readonly keepActivateAfterMatch?: boolean;
		readonly dontActivateAfterMatch?: boolean;
		readonly depth?: number;
		readonly reverseDepth?: number;
		readonly instructDepth?: number;
		readonly role?: "assistant" | "system" | "user";
		readonly scanDepth?: number;
		readonly isGreeting?: number;
		readonly position?: string;
		readonly ignoreOnMaxContext?: boolean;
		readonly additionalKeys?: readonly string[];
		readonly excludeKeys?: readonly string[];
		readonly isUserIcon?: string;
	};
	/** 剥离首部装饰器行后的条目正文。 */
	readonly body: string;
}

export interface CharxEntryDecorators {
	readonly entryIndex: number;
	readonly name: string;
	readonly parsed: ParsedCcv3DecoratedContent;
}

function parseFiniteInt(raw: string): number | undefined {
	if (raw.length === 0) return undefined;
	const n = Number(raw);
	return Number.isInteger(n) ? n : undefined;
}

function splitCsvKeys(raw: string): string[] {
	return raw
		.split(",")
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

/**
 * 解析 CCv3 Lorebook 条目首部的 `@@decorator` 与 `@@@fallback` 行：
 * - 遇到首行非 `@@` 内容时停止装饰器区，保留完整正文与原始换行；
 * - 完整保留未知/自定义 `@@...` 装饰器以便双向无损往返。
 */
export function parseCcv3Decorators(
	content: string,
): ParsedCcv3DecoratedContent {
	const lines = content.split(/\r?\n/);
	const decorators: Ccv3Decorator[] = [];
	const structured: {
		activate?: boolean;
		activateOnlyAfter?: number;
		activateOnlyEvery?: number;
		keepActivateAfterMatch?: boolean;
		dontActivateAfterMatch?: boolean;
		depth?: number;
		reverseDepth?: number;
		instructDepth?: number;
		role?: "assistant" | "system" | "user";
		scanDepth?: number;
		isGreeting?: number;
		position?: string;
		ignoreOnMaxContext?: boolean;
		additionalKeys?: string[];
		excludeKeys?: string[];
		isUserIcon?: string;
	} = {};

	let bodyStartIndex = 0;
	for (let i = 0; i < lines.length; i += 1) {
		const rawLine = lines[i] ?? "";
		const trimmed = rawLine.trim();
		const match = /^(@@@?)([a-zA-Z0-9_.-]+)(?:[ \t]+([\s\S]*))?$/.exec(trimmed);
		if (match === null) {
			bodyStartIndex = i;
			break;
		}
		bodyStartIndex = i + 1;
		const prefix = match[1] ?? "@@";
		const name = (match[2] ?? "").toLowerCase();
		const value = (match[3] ?? "").trim();
		const fallback = prefix === "@@@";
		const known = CCV3_KNOWN_DECORATORS.has(name);
		decorators.push({ name, value, fallback, known, rawLine });

		if (fallback) continue;
		switch (name) {
			case "activate":
				structured.activate = true;
				break;
			case "dont_activate":
				structured.activate = false;
				break;
			case "activate_only_after": {
				const n = parseFiniteInt(value);
				if (n !== undefined) structured.activateOnlyAfter = n;
				break;
			}
			case "activate_only_every": {
				const n = parseFiniteInt(value);
				if (n !== undefined) structured.activateOnlyEvery = n;
				break;
			}
			case "keep_activate_after_match":
				structured.keepActivateAfterMatch = true;
				break;
			case "dont_activate_after_match":
				structured.dontActivateAfterMatch = true;
				break;
			case "depth": {
				const n = parseFiniteInt(value);
				if (n !== undefined) structured.depth = n;
				break;
			}
			case "reverse_depth": {
				const n = parseFiniteInt(value);
				if (n !== undefined) structured.reverseDepth = n;
				break;
			}
			case "instruct_depth": {
				const n = parseFiniteInt(value);
				if (n !== undefined) structured.instructDepth = n;
				break;
			}
			case "role":
				if (value === "assistant" || value === "system" || value === "user") {
					structured.role = value;
				}
				break;
			case "scan_depth": {
				const n = parseFiniteInt(value);
				if (n !== undefined) structured.scanDepth = n;
				break;
			}
			case "is_greeting": {
				const n = parseFiniteInt(value);
				if (n !== undefined) structured.isGreeting = n;
				break;
			}
			case "position":
				if (value.length > 0) structured.position = value;
				break;
			case "ignore_on_max_context":
				structured.ignoreOnMaxContext = true;
				break;
			case "additional_keys": {
				const keys = splitCsvKeys(value);
				structured.additionalKeys = [
					...(structured.additionalKeys ?? []),
					...keys,
				];
				break;
			}
			case "exclude_keys": {
				const keys = splitCsvKeys(value);
				structured.excludeKeys = [...(structured.excludeKeys ?? []), ...keys];
				break;
			}
			case "is_user_icon":
				if (value.length > 0) structured.isUserIcon = value;
				break;
			default:
				break;
		}
	}

	const body = lines.slice(bodyStartIndex).join("\n");
	return { decorators, structured, body };
}

/** 将解析后的 CCv3 装饰器与正文无损还原回字符串。 */
export function serializeCcv3Decorators(
	parsed: ParsedCcv3DecoratedContent,
): string {
	if (parsed.decorators.length === 0) return parsed.body;
	const header = parsed.decorators.map((dec) =>
		dec.rawLine.length > 0
			? dec.rawLine
			: `${dec.fallback ? "@@@" : "@@"}${dec.name}${dec.value.length > 0 ? ` ${dec.value}` : ""}`,
	);
	return parsed.body.length > 0
		? `${header.join("\n")}\n${parsed.body}`
		: header.join("\n");
}

/** 扫描 CCv3 `card.json` 内嵌世界书条目的所有 Decorators。 */
export function extractCardDecorators(
	cardJson: JsonObject,
): readonly CharxEntryDecorators[] {
	const dataNode = isJsonObject(cardJson.data) ? cardJson.data : cardJson;
	const book = dataNode.character_book;
	if (!isJsonObject(book)) return [];
	const rawEntries = book.entries;
	const list: unknown[] = Array.isArray(rawEntries)
		? rawEntries
		: isJsonObject(rawEntries)
			? Object.values(rawEntries)
			: [];
	const out: CharxEntryDecorators[] = [];
	for (const [index, entry] of list.entries()) {
		if (!isJsonObject(entry)) continue;
		const content = typeof entry.content === "string" ? entry.content : "";
		if (!content.trimStart().startsWith("@@")) continue;
		const parsed = parseCcv3Decorators(content);
		if (parsed.decorators.length === 0) continue;
		const name =
			typeof entry.name === "string" && entry.name.trim().length > 0
				? entry.name.trim()
				: typeof entry.comment === "string" && entry.comment.trim().length > 0
					? entry.comment.trim()
					: `entry-${index}`;
		out.push({ entryIndex: index, name, parsed });
	}
	return out;
}
