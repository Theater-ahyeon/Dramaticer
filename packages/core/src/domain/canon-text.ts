import type { CanonChapterKind, NewCanonChapter } from "./canon-book.js";

/**
 * 原著 txt 的编码识别：先看 BOM，再看无 BOM 的 UTF-16 特征，
 * 然后用严格 UTF-8 解码，失败再按 GB18030（含 GBK）解码。
 * 两种都失败就抛错，不做有损替换。
 */

export type CanonTextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030";

export const CANON_TEXT_ENCODINGS: readonly CanonTextEncoding[] = [
	"utf-8",
	"utf-16le",
	"utf-16be",
	"gb18030",
];

export interface DecodedCanonText {
	readonly text: string;
	readonly encoding: CanonTextEncoding;
}

function decodeStrict(encoding: CanonTextEncoding, bytes: Uint8Array): string {
	return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

function hasBom(
	bytes: Uint8Array,
	first: number,
	second: number,
	third?: number,
): boolean {
	if (bytes.length < (third === undefined ? 2 : 3)) return false;
	if (bytes[0] !== first || bytes[1] !== second) return false;
	return third === undefined || bytes[2] === third;
}

/** BOM 缺失时，ASCII 为主的 UTF-16 会在奇数或偶数位上留下大量 0 字节。 */
function guessBomlessUtf16(bytes: Uint8Array): CanonTextEncoding | null {
	if (bytes.length < 4 || bytes.length % 2 !== 0) return null;
	let evenZeros = 0;
	let oddZeros = 0;
	const pairs = bytes.length / 2;
	for (let index = 0; index < bytes.length; index += 2) {
		if (bytes[index] === 0) evenZeros += 1;
		if (bytes[index + 1] === 0) oddZeros += 1;
	}
	const evenRate = evenZeros / pairs;
	const oddRate = oddZeros / pairs;
	if (oddRate > 0.3 && evenRate < 0.05) return "utf-16le";
	if (evenRate > 0.3 && oddRate < 0.05) return "utf-16be";
	return null;
}

export function decodeCanonBytes(bytes: Uint8Array): DecodedCanonText {
	if (bytes.length === 0) {
		throw new Error("原著文件是空的");
	}
	if (hasBom(bytes, 0xef, 0xbb, 0xbf)) {
		return { text: decodeStrict("utf-8", bytes), encoding: "utf-8" };
	}
	if (hasBom(bytes, 0xff, 0xfe)) {
		return { text: decodeStrict("utf-16le", bytes), encoding: "utf-16le" };
	}
	if (hasBom(bytes, 0xfe, 0xff)) {
		return { text: decodeStrict("utf-16be", bytes), encoding: "utf-16be" };
	}
	const utf16 = guessBomlessUtf16(bytes);
	if (utf16 !== null) {
		return { text: decodeStrict(utf16, bytes), encoding: utf16 };
	}
	try {
		return { text: decodeStrict("utf-8", bytes), encoding: "utf-8" };
	} catch {
		// 不是合法 UTF-8，继续试中文编码。
	}
	try {
		return { text: decodeStrict("gb18030", bytes), encoding: "gb18030" };
	} catch {
		throw new Error("无法识别原著文件的编码，只支持 UTF-8、UTF-16 与 GB18030");
	}
}

/** 标题行的长度上限；超过这个长度的行按正文处理。 */
const HEADING_MAX_CHARS = 60;

/** 没有显式标题时，按这个字数把正文切成若干章。 */
const FALLBACK_CHUNK_CHARS = 6000;

/** 第一个标题之前的文字至少这么多字才单独成章，否则当作书名页丢弃。 */
const LEADING_MIN_CHARS = 60;

const CJK_NUMBER = "〇零一二三四五六七八九十百千两0-9０-９";

const VOLUME_PATTERNS: readonly RegExp[] = [
	new RegExp(`^第[\\s　]*[${CJK_NUMBER}]+[\\s　]*卷`),
	new RegExp(`^卷[\\s　]*[${CJK_NUMBER}]+`),
	/^(volume|vol\.?|book|part)\s+([0-9]+|[ivxlcdm]+)\b/i,
];

const CHAPTER_PATTERNS: readonly RegExp[] = [
	new RegExp(`^第[\\s　]*[${CJK_NUMBER}]+[\\s　]*[章回节]`),
	/^(chapter|chap\.?)\s+([0-9]+|[ivxlcdm]+)\b/i,
];

const SPECIAL_CHAPTER_PATTERNS: readonly {
	readonly pattern: RegExp;
	readonly kind: CanonChapterKind;
}[] = [
	{
		pattern: /^(序章|楔子|引子|序幕|序言|序)(?:[\s　:：·、.．-].*)?$/,
		kind: "prologue",
	},
	{
		pattern: /^(尾声|终章|后记|尾记|大结局)(?:[\s　:：·、.．-].*)?$/,
		kind: "epilogue",
	},
	{
		pattern: /^(番外篇?|外传|前传|附录)(?:[\s　:：·、.．-].*)?$/,
		kind: "extra",
	},
	{
		pattern: /^(prologue|foreword|preface)(?:\b.*)?$/i,
		kind: "prologue",
	},
	{ pattern: /^(epilogue|afterword)(?:\b.*)?$/i, kind: "epilogue" },
	{ pattern: /^(interlude|extra|side story)(?:\b.*)?$/i, kind: "extra" },
];

/** 数字序号标题：`12 山门`、`12. 山门`、`12、山门`。 */
const NUMBERED_TITLE_PATTERN =
	/^[0-9０-９]{1,4}(?:[\s　]+|[.、．)）:：])[^\s　].{0,40}$/;

const SENTENCE_PUNCTUATION = /[，。！？；：、,.!?;:…—]/;
const TITLE_MARKUP = /[*\-=_~#|/\\]/;

function startsWithVolumePattern(line: string): boolean {
	return VOLUME_PATTERNS.some((pattern) => pattern.test(line));
}

function startsWithChapterPattern(line: string): boolean {
	return CHAPTER_PATTERNS.some((pattern) => pattern.test(line));
}

function isHeadingSized(line: string): boolean {
	return line.length <= HEADING_MAX_CHARS;
}

function specialKind(line: string): CanonChapterKind | null {
	for (const entry of SPECIAL_CHAPTER_PATTERNS) {
		if (entry.pattern.test(line)) return entry.kind;
	}
	return null;
}

/** 无标号的短行：只有前后都是空行、上一章已有内容、下一行是正文时才当标题。 */
function isBareTitle(line: string): boolean {
	if (line.length === 0 || line.length > 16) return false;
	if (SENTENCE_PUNCTUATION.test(line)) return false;
	if (TITLE_MARKUP.test(line)) return false;
	if (/^[0-9０-９]/.test(line)) return false;
	// 「第三天」「第一次」这类时间与次数说法在正文里常单独成段。
	if (line.startsWith("第")) return false;
	return true;
}

function nextNonEmptyLine(
	lines: readonly string[],
	from: number,
): string | null {
	for (let index = from + 1; index < lines.length; index += 1) {
		const trimmed = (lines[index] ?? "").trim();
		if (trimmed.length > 0) return trimmed;
	}
	return null;
}

export function countCanonChars(paragraphs: readonly string[]): number {
	let count = 0;
	for (const paragraph of paragraphs) {
		count += paragraph.replace(/\s/g, "").length;
	}
	return count;
}

interface MutableChapter {
	readonly volumeTitle: string | null;
	readonly title: string;
	readonly kind: CanonChapterKind;
	readonly paragraphs: string[];
}

function fallbackChapters(paragraphs: readonly string[]): MutableChapter[] {
	if (countCanonChars(paragraphs) <= FALLBACK_CHUNK_CHARS) {
		return [
			{
				volumeTitle: null,
				title: "全文",
				kind: "chapter",
				paragraphs: [...paragraphs],
			},
		];
	}
	const chunks: MutableChapter[] = [];
	let current: string[] = [];
	let currentChars = 0;
	const flush = () => {
		if (current.length === 0) return;
		chunks.push({
			volumeTitle: null,
			title: `第 ${chunks.length + 1} 部分`,
			kind: "chapter",
			paragraphs: current,
		});
		current = [];
		currentChars = 0;
	};
	for (const paragraph of paragraphs) {
		const chars = countCanonChars([paragraph]);
		if (current.length > 0 && currentChars + chars > FALLBACK_CHUNK_CHARS) {
			flush();
		}
		current.push(paragraph);
		currentChars += chars;
	}
	flush();
	return chunks;
}

/**
 * 把原文切成章。没有识别到任何标题时按字数兜底；
 * 标题之前的书名页只有达到一定字数才作为「卷首」保留。
 */
export function splitCanonText(text: string): NewCanonChapter[] {
	const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	const lines = normalized.split("\n");
	const chapters: MutableChapter[] = [];
	const leading: string[] = [];
	let current: MutableChapter | null = null;
	let volumeTitle: string | null = null;
	let sawHeading = false;
	let leadingResolved = false;

	const flush = () => {
		if (current !== null && current.paragraphs.length > 0) {
			chapters.push(current);
		}
		current = null;
	};
	const includeLeading = () => {
		if (leadingResolved) return;
		leadingResolved = true;
		if (leading.length > 0 && countCanonChars(leading) >= LEADING_MIN_CHARS) {
			chapters.push({
				volumeTitle: null,
				title: "卷首",
				kind: "chapter",
				paragraphs: [...leading],
			});
		}
	};
	const start = (title: string, kind: CanonChapterKind) => {
		flush();
		current = { volumeTitle, title, kind, paragraphs: [] };
	};
	const currentCharCount = () =>
		current === null ? 0 : countCanonChars(current.paragraphs);
	const appendParagraph = (line: string) => {
		if (current === null) return;
		current.paragraphs.push(line);
	};

	for (let index = 0; index < lines.length; index += 1) {
		const line = (lines[index] ?? "").trim();
		if (line.length === 0) continue;
		const headingSized = isHeadingSized(line);
		if (headingSized && startsWithVolumePattern(line)) {
			flush();
			includeLeading();
			sawHeading = true;
			volumeTitle = line;
			continue;
		}
		if (headingSized) {
			const kind = specialKind(line);
			if (kind !== null) {
				includeLeading();
				sawHeading = true;
				start(line, kind);
				continue;
			}
			if (startsWithChapterPattern(line)) {
				includeLeading();
				sawHeading = true;
				start(line, "chapter");
				continue;
			}
			if (
				NUMBERED_TITLE_PATTERN.test(line) &&
				!SENTENCE_PUNCTUATION.test(line)
			) {
				includeLeading();
				sawHeading = true;
				start(line, "chapter");
				continue;
			}
			if (
				currentCharCount() >= 20 &&
				(index === 0 || (lines[index - 1] ?? "").trim().length === 0) &&
				(index + 1 >= lines.length ||
					(lines[index + 1] ?? "").trim().length === 0) &&
				isBareTitle(line) &&
				(nextNonEmptyLine(lines, index)?.length ?? 0) >= 20
			) {
				includeLeading();
				sawHeading = true;
				start(line, "chapter");
				continue;
			}
		}
		if (current === null) {
			if (!sawHeading) {
				leading.push(line);
				continue;
			}
			start("卷首", "chapter");
		}
		appendParagraph(line);
	}
	flush();

	const result =
		sawHeading && chapters.length > 0 ? chapters : fallbackChapters(leading);
	if (result.length === 0) {
		throw new Error("原著里没有可分章的正文");
	}
	return result.map((chapter) => ({
		volumeTitle: chapter.volumeTitle,
		title: chapter.title,
		kind: chapter.kind,
		paragraphs: chapter.paragraphs,
	}));
}

/** 默认书名：优先玩家填写的书名，其次文件名去掉扩展名。 */
export function canonBookTitle(
	title: string | null | undefined,
	filename: string | null | undefined,
): string {
	const trimmedTitle = title?.trim() ?? "";
	if (trimmedTitle.length > 0) return trimmedTitle;
	const name = filename?.trim() ?? "";
	const base = name
		.replace(/^.*[\\/]/, "")
		.replace(/\.[^.]+$/u, "")
		.trim();
	return base.length > 0 ? base : "未命名原著";
}
