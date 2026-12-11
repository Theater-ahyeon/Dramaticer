export interface SourceLine {
	readonly text: string;
	readonly start: number;
}

export interface MarkdownTable {
	readonly headers: readonly string[];
	readonly alignments: readonly ("left" | "center" | "right" | null)[];
	readonly rows: readonly (readonly string[])[];
	readonly end: number;
}

export interface MarkdownListLine {
	readonly text: string;
	readonly start: number;
	readonly indent: number;
	readonly ordered: boolean;
	readonly number: number | null;
}

const TABLE_DELIMITER_RE =
	/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const LIST_LINE_RE = /^(\s*)([-+*]|\d+[.)])\s+(.+)$/;

export function splitTableRow(line: string): readonly string[] {
	const value = line.trim().replace(/^\|/, "").replace(/\|$/, "");
	const cells: string[] = [];
	let start = 0;
	let escaped = false;
	for (let index = 0; index < value.length; index += 1) {
		const char = value[index];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (char === "\\") {
			escaped = true;
			continue;
		}
		if (char !== "|") continue;
		cells.push(value.slice(start, index).trim());
		start = index + 1;
	}
	cells.push(value.slice(start).trim());
	return cells;
}

export function parseTableAt(
	lines: readonly SourceLine[],
	index: number,
): MarkdownTable | null {
	const header = lines[index];
	const delimiter = lines[index + 1];
	if (header === undefined || delimiter === undefined) return null;
	if (!header.text.includes("|") || !TABLE_DELIMITER_RE.test(delimiter.text)) {
		return null;
	}
	const headers = splitTableRow(header.text);
	const alignments = splitTableRow(delimiter.text).map((cell) => {
		const left = cell.startsWith(":");
		const right = cell.endsWith(":");
		return left && right ? "center" : right ? "right" : left ? "left" : null;
	});
	if (alignments.length !== headers.length) return null;
	const rows: string[][] = [];
	let end = index + 2;
	while (end < lines.length) {
		const line = lines[end];
		if (line === undefined || !line.text.includes("|")) break;
		const cells = splitTableRow(line.text);
		rows.push([
			...cells,
			...Array(Math.max(0, headers.length - cells.length)).fill(""),
		]);
		end += 1;
	}
	return { headers, alignments, rows, end };
}

export function parseListLine(line: SourceLine): MarkdownListLine | null {
	const match = LIST_LINE_RE.exec(line.text);
	if (match === null) return null;
	return {
		text: match[3] ?? "",
		start: line.start + (match[0].length - (match[3]?.length ?? 0)),
		indent: (match[1]?.length ?? 0) > 1 ? 1 : 0,
		ordered: /^\d/.test(match[2] ?? ""),
		number: /^\d/.test(match[2] ?? "")
			? Number.parseInt(match[2] ?? "", 10)
			: null,
	};
}

export function safeHttpUrl(value: string): string | null {
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:"
			? url.href
			: null;
	} catch {
		return null;
	}
}

export function safeImageUrl(value: string): string | null {
	const trimmed = value.trim();
	return /^https?:\/\//i.test(trimmed) ||
		/^data:image\/(?:png|jpe?g|gif|webp);/i.test(trimmed)
		? (safeHttpUrl(trimmed) ??
				(/^data:image\//i.test(trimmed) ? trimmed : null))
		: null;
}

export function markdownSpeechText(value: string): string {
	return value
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/, "")
		.replace(/\|/g, "，");
}
