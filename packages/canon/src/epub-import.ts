import { posix } from "node:path";
import { unzipEntriesSync } from "@dramaticer/core";
import type { CanonChapterKind, NewCanonChapter } from "./types.js";

const MAX_EPUB_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

export interface ParsedEpubBook {
	readonly title: string | null;
	readonly language: string | null;
	readonly chapters: readonly NewCanonChapter[];
	readonly encoding: "epub";
}

/** 检测字节流是否为 PKZIP（.epub 容器）头。 */
export function isEpubZipBytes(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 4 &&
		bytes[0] === 0x50 &&
		bytes[1] === 0x4b &&
		(bytes[2] === 0x03 || bytes[2] === 0x05) &&
		(bytes[3] === 0x04 || bytes[3] === 0x06)
	);
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "–",
	mdash: "—",
	hellip: "…",
	ldquo: "“",
	rdquo: "”",
	lsquo: "‘",
	rsquo: "’",
};

function decodeHtmlEntities(input: string): string {
	return input.replace(
		/&(?:#x([0-9a-fA-F]+)|#(\d+)|([A-Za-z]+));/g,
		(full, hex?: string, dec?: string, named?: string) => {
			if (hex !== undefined) {
				const code = Number.parseInt(hex, 16);
				return Number.isFinite(code) && code > 0
					? String.fromCodePoint(code)
					: full;
			}
			if (dec !== undefined) {
				const code = Number.parseInt(dec, 10);
				return Number.isFinite(code) && code > 0
					? String.fromCodePoint(code)
					: full;
			}
			if (named !== undefined && Object.hasOwn(NAMED_HTML_ENTITIES, named)) {
				return NAMED_HTML_ENTITIES[named] as string;
			}
			return full;
		},
	);
}

function parseXmlAttributes(tagSource: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	for (const match of tagSource.matchAll(attrRe)) {
		const name = match[1]?.toLowerCase();
		const value = match[2] ?? match[3] ?? "";
		if (name) {
			attrs[name] = decodeHtmlEntities(value).trim();
		}
	}
	return attrs;
}

function normalizeZipPath(rawPath: string): string {
	const cleaned = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
	return posix.normalize(cleaned);
}

function lookupZipEntry(
	entries: Readonly<Record<string, Uint8Array>>,
	targetPath: string,
): Uint8Array | null {
	const normalized = normalizeZipPath(targetPath);
	if (entries[normalized] !== undefined) return entries[normalized];
	let decoded = normalized;
	try {
		decoded = decodeURIComponent(normalized);
	} catch {
		// 保留原始路径。
	}
	if (entries[decoded] !== undefined) return entries[decoded];
	const lower = decoded.toLowerCase();
	for (const [key, value] of Object.entries(entries)) {
		if (normalizeZipPath(key).toLowerCase() === lower) {
			return value;
		}
	}
	return null;
}

function extractContainerOpfPath(containerXml: string): string {
	const rootfileMatch = /<rootfile\b([^>]*)\/?\s*>/i.exec(containerXml);
	if (!rootfileMatch?.[1]) {
		throw new Error("EPUB 缺少 META-INF/container.xml 中的 rootfile 节点");
	}
	const attrs = parseXmlAttributes(rootfileMatch[1]);
	const fullPath = attrs["full-path"];
	if (!fullPath) {
		throw new Error("EPUB container.xml 的 rootfile 缺少 full-path 属性");
	}
	return normalizeZipPath(fullPath);
}

interface ParsedOpf {
	readonly title: string | null;
	readonly language: string | null;
	readonly spineHrefs: readonly string[];
}

function parseOpfXml(opfXml: string): ParsedOpf {
	const titleMatch =
		/<(?:[A-Za-z0-9_-]+:)?title\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?title>/i.exec(
			opfXml,
		);
	const title = titleMatch?.[1]
		? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, "")).trim() || null
		: null;
	const langMatch =
		/<(?:[A-Za-z0-9_-]+:)?language\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?language>/i.exec(
			opfXml,
		);
	const language = langMatch?.[1]
		? decodeHtmlEntities(langMatch[1].replace(/<[^>]+>/g, "")).trim() || null
		: null;

	const manifest = new Map<
		string,
		{ readonly href: string; readonly mediaType: string }
	>();
	for (const match of opfXml.matchAll(/<item\b([^>]*)\/?\s*>/gi)) {
		const attrs = parseXmlAttributes(match[1] ?? "");
		const id = attrs.id;
		const href = attrs.href;
		if (!id || !href) continue;
		manifest.set(id, {
			href,
			mediaType: (attrs["media-type"] ?? "").toLowerCase(),
		});
	}

	const spineHrefs: string[] = [];
	const spineBlock =
		/<spine\b[^>]*>([\s\S]*?)<\/spine>/i.exec(opfXml)?.[1] ?? opfXml;
	for (const match of spineBlock.matchAll(/<itemref\b([^>]*)\/?\s*>/gi)) {
		const attrs = parseXmlAttributes(match[1] ?? "");
		if (attrs.linear?.toLowerCase() === "no") continue;
		const idref = attrs.idref;
		if (!idref) continue;
		const item = manifest.get(idref);
		if (!item) continue;
		if (
			item.mediaType.length > 0 &&
			!item.mediaType.includes("html") &&
			!item.mediaType.includes("xml")
		) {
			continue;
		}
		spineHrefs.push(item.href);
	}

	return { title, language, spineHrefs };
}

function classifyChapterKind(title: string): CanonChapterKind {
	const trimmed = title.trim();
	if (
		/^(?:序章|楔子|引子|序幕|序言|序)(?:$|[\s　:：·、.．-])/.test(trimmed) ||
		/^(?:prologue|foreword|preface)(?:\b|$)/i.test(trimmed)
	) {
		return "prologue";
	}
	if (
		/^(?:尾声|终章|后记|尾记|大结局)(?:$|[\s　:：·、.．-])/.test(trimmed) ||
		/^(?:epilogue|afterword)(?:\b|$)/i.test(trimmed)
	) {
		return "epilogue";
	}
	if (
		/^(?:番外篇?|外传|前传|附录)(?:$|[\s　:：·、.．-])/.test(trimmed) ||
		/^(?:interlude|extra|side story)(?:\b|$)/i.test(trimmed)
	) {
		return "extra";
	}
	return "chapter";
}

function stripTagsClean(html: string): string {
	return decodeHtmlEntities(html.replace(/<[^>]+>/g, ""))
		.replace(/\u00A0/g, " ")
		.replace(/[ \t\f\v]+/g, " ")
		.trim();
}

function parseXhtmlChapter(
	xhtml: string,
	fallbackIndex: number,
): NewCanonChapter | null {
	const withoutComments = xhtml.replace(/<!--[\s\S]*?-->/g, "");
	const headTitleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(
		withoutComments,
	);
	const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(withoutComments);
	let body =
		bodyMatch?.[1] ??
		withoutComments.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "");

	// 移除脚本与样式块，避免正文污染。
	body = body
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
		.replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, "");

	const headingMatch = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(body);
	const headingTitle = headingMatch?.[1] ? stripTagsClean(headingMatch[1]) : "";
	const fallbackHeadTitle = headTitleMatch?.[1]
		? stripTagsClean(headTitleMatch[1])
		: "";
	const title =
		headingTitle.length > 0
			? headingTitle
			: fallbackHeadTitle.length > 0
				? fallbackHeadTitle
				: `第 ${fallbackIndex} 章`;

	// 若标题来自首个 <h1>..<h3>，从正文中剔除避免首段重复。
	const bodyForParagraphs =
		headingMatch !== null ? body.replace(headingMatch[0], "\n") : body;

	const withBreaks = bodyForParagraphs
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(?:p|div|li|h[1-6]|blockquote|section|article|tr)>/gi, "\n");

	const paragraphs = withBreaks
		.split(/\r?\n/)
		.map((line) => stripTagsClean(line))
		.filter((line) => line.length > 0);

	if (paragraphs.length === 0) return null;
	return {
		volumeTitle: null,
		title,
		kind: classifyChapterKind(title),
		paragraphs,
	};
}

/**
 * 解析标准 `.epub` 电子书字节流为有序原著章节列表：
 * `META-INF/container.xml` → `.opf` manifest & spine → 逐章 XHTML 剥离标签提取干净段落（复用已安装 `fflate`，零新增依赖）。
 */
export function parseEpubToCanonChapters(
	bytes: Uint8Array,
	options: { readonly fallbackTitle?: string | null } = {},
): ParsedEpubBook {
	if (!isEpubZipBytes(bytes)) {
		throw new Error("不是合法的 EPUB（ZIP）文件");
	}
	const entries = unzipEntriesSync(bytes, {
		maxUncompressedBytes: MAX_EPUB_UNCOMPRESSED_BYTES,
	});
	const containerBytes = lookupZipEntry(entries, "META-INF/container.xml");
	if (containerBytes === null) {
		throw new Error("EPUB 缺少 META-INF/container.xml");
	}
	const decoder = new TextDecoder("utf-8");
	const opfPath = extractContainerOpfPath(decoder.decode(containerBytes));
	const opfBytes = lookupZipEntry(entries, opfPath);
	if (opfBytes === null) {
		throw new Error(`EPUB 缺少 OPF 清单文件：${opfPath}`);
	}
	const opfDir = posix.dirname(opfPath);
	const opf = parseOpfXml(decoder.decode(opfBytes));
	if (opf.spineHrefs.length === 0) {
		throw new Error("EPUB spine 中没有任何可读章节条目");
	}

	const chapters: NewCanonChapter[] = [];
	for (const href of opf.spineHrefs) {
		const cleanHref = href.split("#")[0] ?? href;
		const resolvedPath =
			opfDir === "."
				? normalizeZipPath(cleanHref)
				: normalizeZipPath(posix.join(opfDir, cleanHref));
		const chapterBytes = lookupZipEntry(entries, resolvedPath);
		if (chapterBytes === null) continue;
		const chapter = parseXhtmlChapter(
			decoder.decode(chapterBytes),
			chapters.length + 1,
		);
		if (chapter !== null) {
			chapters.push(chapter);
		}
	}

	if (chapters.length === 0) {
		throw new Error("EPUB 中没有可提取的正文章节");
	}

	return {
		title: opf.title ?? options.fallbackTitle ?? null,
		language: opf.language,
		chapters,
		encoding: "epub",
	};
}
