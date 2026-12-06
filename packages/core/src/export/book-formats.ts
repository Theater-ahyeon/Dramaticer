import { strToU8, zipSync } from "fflate";
import { defaultBlockTypeRegistry } from "../blocks/default-types.js";
import { BlockParser } from "../blocks/parser.js";
import type { ParsedContent } from "../blocks/types.js";
import { assertSafeArchiveEntryPath } from "../store/backup.js";
import {
	EPUB_MIMETYPE,
	buildEpubBytes,
	interleaveParagraphsAndImages,
} from "./epub-builder.js";

/** 支持的多格式小说阅读导出类型。 */
export const BOOK_EXPORT_FORMATS = ["txt", "md-zip", "epub"] as const;

export type BookExportFormat = (typeof BOOK_EXPORT_FORMATS)[number];

const BOOK_EXPORT_FORMAT_SET: ReadonlySet<string> = new Set(
	BOOK_EXPORT_FORMATS,
);

export function isBookExportFormat(value: unknown): value is BookExportFormat {
	return typeof value === "string" && BOOK_EXPORT_FORMAT_SET.has(value);
}

/** 导出成书时附带的一张本地插图（已通过服务端路径安全校验并读取为字节）。 */
export interface BookExportImage {
	readonly id: string;
	readonly title?: string | null;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
	/** 插在第几段之后；0 表示段前，null/undefined 表示该楼层末尾。 */
	readonly insertAfterParagraph?: number | null;
}

/** 导出成书的一层楼输入；原文只读不修改（I4 / I8）。 */
export interface BookExportFloor {
	readonly id: string;
	readonly role: "user" | "assistant" | "system";
	readonly raw: string;
	/** 该楼开启新场景时的场景摘要（可选）。 */
	readonly sceneSummary?: string | null;
	/** 附属于该楼的已生成插图列表（按 ordinal 排序）。 */
	readonly images?: readonly BookExportImage[];
}

/** 按章节组织的一章楼层列表。 */
export interface BookExportChapter {
	readonly ordinal: number;
	readonly title?: string | null;
	readonly floors: readonly BookExportFloor[];
}

/** 故事封面图字节与 MIME 类型。 */
export interface BookExportCover {
	readonly mediaType: string;
	readonly bytes: Uint8Array;
}

/** 多格式小说导出的纯领域输入（无 I/O、无数据库耦合）。 */
export interface BookExportInput {
	readonly storyId: string;
	readonly title: string;
	readonly author?: string | null;
	readonly language?: string;
	/** ISO-8601 时间字符串，用于 EPUB dcterms:modified；省略时使用固定基准以保证确定性。 */
	readonly modifiedAt?: string;
	readonly chapters: readonly BookExportChapter[];
	readonly cover?: BookExportCover | null;
	/** 是否包含玩家楼层（默认 true）。 */
	readonly includeUserFloors?: boolean;
	/** 可选玩家发言标识；非空时在玩家楼层前标出。 */
	readonly playerLabel?: string | null;
}

/** 多格式导出的产物：文件名、MIME 类型与完整文件字节。 */
export interface BookExportOutput {
	readonly format: BookExportFormat;
	readonly fileName: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
}

const FILE_NAME_ILLEGAL = /[\\/:*?"<>|]/g;
const FILE_NAME_FALLBACK = "story";
const DEFAULT_LANGUAGE = "zh-CN";
const DEFAULT_MODIFIED_ISO = "2026-01-01T00:00:00Z";

/** 在小说阅读导出中保留正文内容的块类型；其余协议块（思考、状态栏、选项、变量更新等）自动剥离。 */
const PROSE_BLOCK_NAMES: ReadonlySet<string> = new Set(["旁白", "悄悄话"]);

/** 非正文标签块与脚本/样式剥离正则（仅作用于派生阅读视图，不修改楼层原文 I4/I8）。 */
const STRIP_PAIRED_TAGS_RE =
	/<(think|thinking|thought|status|details|style|script)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

function sanitizeFileNameStem(raw: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i += 1) {
		const code = raw.charCodeAt(i);
		out += code < 0x20 ? "_" : (raw[i] ?? "");
	}
	return out.replace(FILE_NAME_ILLEGAL, "_").trim();
}

/** 根据标题与故事 id 生成跨平台安全的下载文件名主干。 */
export function buildBookExportFileName(
	title: string,
	storyId: string,
	format: BookExportFormat,
): string {
	const fromTitle = sanitizeFileNameStem(title);
	const fromId = sanitizeFileNameStem(storyId);
	const stem = fromTitle.length > 0 ? fromTitle : fromId;
	const safeStem = stem.length > 0 ? stem : FILE_NAME_FALLBACK;
	switch (format) {
		case "txt":
			return `${safeStem}.txt`;
		case "md-zip":
			return `${safeStem}.md.zip`;
		case "epub":
			return `${safeStem}.epub`;
	}
}

/** 从楼层原文派生干净的小说正文：剔除思考、状态栏、变量更新等非正文协议块（严守 I4 / I8）。 */
export function extractCleanFloorProse(raw: string): string {
	const normalized = raw.replace(/\r\n?/g, "\n");
	const parser = new BlockParser({ registry: defaultBlockTypeRegistry() });
	parser.push(normalized);
	const parsed = parser.finish();
	const collected = collectProseFromContent(parsed);
	const cleaned = collected
		.replace(HTML_COMMENT_RE, "")
		.replace(STRIP_PAIRED_TAGS_RE, "")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return cleaned;
}

function collectProseFromContent(items: readonly ParsedContent[]): string {
	let out = "";
	for (const item of items) {
		if (item.kind === "text") {
			out += item.text;
			continue;
		}
		if (PROSE_BLOCK_NAMES.has(item.name)) {
			const inner = collectProseFromContent(item.content).trim();
			if (inner.length > 0) {
				out += `\n\n${inner}\n\n`;
			}
		}
	}
	return out;
}

function splitParagraphs(text: string): string[] {
	return text
		.split(/\n{2,}/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

function extFromImageMediaType(mediaType: string): string {
	const normalized = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
	switch (normalized) {
		case "image/png":
			return "png";
		case "image/jpeg":
		case "image/jpg":
			return "jpg";
		case "image/webp":
			return "webp";
		case "image/gif":
			return "gif";
		case "image/svg+xml":
			return "svg";
		default:
			return "bin";
	}
}

function normalizeImageMediaType(mediaType: string): string {
	const normalized = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
	if (normalized === "image/jpg") return "image/jpeg";
	if (
		normalized === "image/png" ||
		normalized === "image/jpeg" ||
		normalized === "image/webp" ||
		normalized === "image/gif" ||
		normalized === "image/svg+xml"
	) {
		return normalized;
	}
	return "application/octet-stream";
}

function chapterHeading(chapter: BookExportChapter): string {
	const suffix = chapter.title?.trim();
	return suffix && suffix.length > 0
		? `第 ${chapter.ordinal} 章 ${suffix}`
		: `第 ${chapter.ordinal} 章`;
}

interface PlacedImage {
	readonly archiveName: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
	readonly caption: string;
	readonly insertAfterParagraph: number;
}

interface PreparedFloor {
	readonly role: BookExportFloor["role"];
	readonly sceneSummary: string | null;
	readonly paragraphs: readonly string[];
	readonly images: readonly PlacedImage[];
}

interface PreparedChapter {
	readonly ordinal: number;
	readonly heading: string;
	readonly floors: readonly PreparedFloor[];
}

interface PreparedBook {
	readonly title: string;
	readonly author: string;
	readonly language: string;
	readonly modifiedIso: string;
	readonly identifier: string;
	readonly cover: {
		readonly archiveName: string;
		readonly mediaType: string;
		readonly bytes: Uint8Array;
	} | null;
	readonly chapters: readonly PreparedChapter[];
	readonly allImages: readonly PlacedImage[];
}

function formatIsoUtcNoMillis(iso: string | undefined): string {
	if (!iso) return DEFAULT_MODIFIED_ISO;
	const parsed = Date.parse(iso);
	if (!Number.isFinite(parsed)) return DEFAULT_MODIFIED_ISO;
	return `${new Date(parsed).toISOString().slice(0, 19)}Z`;
}

function prepareBook(input: BookExportInput): PreparedBook {
	const title =
		input.title.trim().length > 0 ? input.title.trim() : FILE_NAME_FALLBACK;
	const author =
		input.author && input.author.trim().length > 0
			? input.author.trim()
			: "Dramaticer";
	const language =
		input.language && input.language.trim().length > 0
			? input.language.trim()
			: DEFAULT_LANGUAGE;
	const includeUserFloors = input.includeUserFloors ?? true;
	const playerLabel =
		input.playerLabel && input.playerLabel.trim().length > 0
			? input.playerLabel.trim()
			: null;

	let cover: PreparedBook["cover"] = null;
	if (input.cover && input.cover.bytes.byteLength > 0) {
		const mediaType = normalizeImageMediaType(input.cover.mediaType);
		const ext = extFromImageMediaType(mediaType);
		cover = {
			archiveName: `cover.${ext}`,
			mediaType,
			bytes: input.cover.bytes,
		};
	}

	const allImages: PlacedImage[] = [];
	let imageCounter = 0;

	const rawChapters: readonly BookExportChapter[] =
		input.chapters.length > 0 ? input.chapters : [];

	const chapters: PreparedChapter[] = [];
	for (const chapter of rawChapters) {
		const preparedFloors: PreparedFloor[] = [];
		for (const floor of chapter.floors) {
			if (floor.role === "system") continue;
			if (floor.role === "user" && !includeUserFloors) continue;
			const prose = extractCleanFloorProse(floor.raw);
			const rawParagraphs = splitParagraphs(prose);
			const paragraphs =
				floor.role === "user" &&
				playerLabel !== null &&
				rawParagraphs.length > 0
					? [`【${playerLabel}】${rawParagraphs[0]}`, ...rawParagraphs.slice(1)]
					: rawParagraphs;

			const floorImages: PlacedImage[] = [];
			for (const img of floor.images ?? []) {
				if (img.bytes.byteLength === 0) continue;
				imageCounter += 1;
				const mediaType = normalizeImageMediaType(img.mediaType);
				const ext = extFromImageMediaType(mediaType);
				const archiveName = `img-${String(imageCounter).padStart(3, "0")}.${ext}`;
				const rawPos = img.insertAfterParagraph;
				const clampedPos =
					typeof rawPos === "number" && Number.isInteger(rawPos)
						? Math.max(0, Math.min(rawPos, paragraphs.length))
						: paragraphs.length;
				const placed: PlacedImage = {
					archiveName,
					mediaType,
					bytes: img.bytes,
					caption:
						img.title && img.title.trim().length > 0
							? img.title.trim()
							: `插图 ${imageCounter}`,
					insertAfterParagraph: clampedPos,
				};
				floorImages.push(placed);
				allImages.push(placed);
			}

			if (paragraphs.length === 0 && floorImages.length === 0) {
				continue;
			}
			const sceneSummary =
				floor.sceneSummary && floor.sceneSummary.trim().length > 0
					? floor.sceneSummary.trim()
					: null;
			preparedFloors.push({
				role: floor.role,
				sceneSummary,
				paragraphs,
				images: floorImages,
			});
		}

		if (preparedFloors.length > 0) {
			chapters.push({
				ordinal: chapter.ordinal,
				heading: chapterHeading(chapter),
				floors: preparedFloors,
			});
		}
	}

	const safeIdSlug =
		input.storyId.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 64) || "story";

	return {
		title,
		author,
		language,
		modifiedIso: formatIsoUtcNoMillis(input.modifiedAt),
		identifier: `urn:dramaticer:story:${safeIdSlug}`,
		cover,
		chapters,
		allImages,
	};
}

/** 剥离纯文本导出里常见的 Markdown 装饰符（仅作轻量可读清洗）。 */
function cleanMarkdownForPlainText(paragraph: string): string {
	return paragraph
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/\*\*([^*\n]+)\*\*/g, "$1")
		.replace(/__([^_\n]+)__/g, "$1")
		.replace(/`([^`\n]+)`/g, "$1");
}

function buildTxtBytes(book: PreparedBook): Uint8Array {
	const blocks: string[] = [
		book.title,
		"=".repeat(Math.min(40, Math.max(12, book.title.length * 2))),
	];
	if (book.chapters.length === 0) {
		blocks.push("暂无正文内容。");
	} else {
		for (const chapter of book.chapters) {
			blocks.push(chapter.heading);
			for (const floor of chapter.floors) {
				if (floor.sceneSummary !== null) {
					blocks.push(`***\n[场景概要] ${floor.sceneSummary}`);
				}
				for (const paragraph of floor.paragraphs) {
					blocks.push(cleanMarkdownForPlainText(paragraph));
				}
			}
		}
	}
	return strToU8(`${blocks.join("\n\n")}\n`);
}

function escapeMarkdownAlt(text: string): string {
	return text.replace(/[\r\n]+/g, " ").replace(/[[\]]/g, "");
}

function buildMdZipBytes(book: PreparedBook): Uint8Array {
	const blocks: string[] = [`# ${book.title}`];
	if (book.cover !== null) {
		blocks.push(`![封面](images/${book.cover.archiveName})`);
	}
	if (book.chapters.length === 0) {
		blocks.push("暂无正文内容。");
	} else {
		for (const chapter of book.chapters) {
			blocks.push(`## ${chapter.heading}`);
			for (const floor of chapter.floors) {
				if (floor.sceneSummary !== null) {
					blocks.push(`> ${floor.sceneSummary.replace(/\n+/g, "\n> ")}`);
				}
				const pieces = interleaveParagraphsAndImages(
					floor.paragraphs,
					floor.images,
					(paragraph) => paragraph,
					(img) =>
						`![${escapeMarkdownAlt(img.caption)}](images/${img.archiveName})`,
				);
				blocks.push(...pieces);
			}
		}
	}

	const entries: Record<string, Uint8Array> = {
		"story.md": strToU8(`${blocks.join("\n\n")}\n`),
	};
	if (book.cover !== null) {
		const path = assertSafeArchiveEntryPath(`images/${book.cover.archiveName}`);
		entries[path] = book.cover.bytes;
	}
	for (const img of book.allImages) {
		const path = assertSafeArchiveEntryPath(`images/${img.archiveName}`);
		entries[path] = img.bytes;
	}
	return zipSync(entries, { level: 6 });
}

/**
 * 将故事章节与楼层导出为阅读出版格式（纯文本 TXT、带本地插图的 Markdown ZIP 或标准 EPUB 3.0）。
 * 严守 I4 / I8：只读派生干净正文，不修改楼层原文；零新外部依赖（复用已登记的 fflate）。
 */
export function exportBookFormat(
	input: BookExportInput,
	format: BookExportFormat,
): BookExportOutput {
	const book = prepareBook(input);
	const fileName = buildBookExportFileName(book.title, input.storyId, format);
	switch (format) {
		case "txt":
			return {
				format,
				fileName,
				mediaType: "text/plain; charset=utf-8",
				bytes: buildTxtBytes(book),
			};
		case "md-zip":
			return {
				format,
				fileName,
				mediaType: "application/zip",
				bytes: buildMdZipBytes(book),
			};
		case "epub":
			return {
				format,
				fileName,
				mediaType: EPUB_MIMETYPE,
				bytes: buildEpubBytes(book),
			};
	}
}
