import { type Zippable, strToU8, zipSync } from "fflate";
import { assertSafeArchiveEntryPath } from "../store/backup.js";

export const EPUB_MIMETYPE = "application/epub+zip";

export interface EpubImageModel {
	readonly archiveName: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
	readonly caption: string;
	readonly insertAfterParagraph: number;
}

export interface EpubFloorModel {
	readonly sceneSummary: string | null;
	readonly paragraphs: readonly string[];
	readonly images: readonly EpubImageModel[];
}

export interface EpubChapterModel {
	readonly ordinal: number;
	readonly heading: string;
	readonly floors: readonly EpubFloorModel[];
}

export interface EpubBookModel {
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
	readonly chapters: readonly EpubChapterModel[];
	readonly allImages: readonly EpubImageModel[];
}

export function interleaveParagraphsAndImages<
	T,
	Img extends { readonly insertAfterParagraph: number },
>(
	paragraphs: readonly string[],
	images: readonly Img[],
	renderParagraph: (text: string) => T,
	renderImage: (image: Img) => T,
): T[] {
	const bySlot = new Map<number, Img[]>();
	for (const img of images) {
		const slot = Math.max(
			0,
			Math.min(img.insertAfterParagraph, paragraphs.length),
		);
		const list = bySlot.get(slot);
		if (list === undefined) bySlot.set(slot, [img]);
		else list.push(img);
	}
	const out: T[] = [];
	for (const img of bySlot.get(0) ?? []) {
		out.push(renderImage(img));
	}
	for (let index = 0; index < paragraphs.length; index += 1) {
		const p = paragraphs[index];
		if (p !== undefined) {
			out.push(renderParagraph(p));
		}
		for (const img of bySlot.get(index + 1) ?? []) {
			out.push(renderImage(img));
		}
	}
	return out;
}

function stripXmlInvalidControlChars(raw: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i += 1) {
		const code = raw.charCodeAt(i);
		if (
			code <= 0x08 ||
			code === 0x0b ||
			code === 0x0c ||
			(code >= 0x0e && code <= 0x1f) ||
			code === 0xfffe ||
			code === 0xffff
		) {
			continue;
		}
		out += raw[i] ?? "";
	}
	return out;
}

function escapeXml(value: string): string {
	return stripXmlInvalidControlChars(value)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function renderParagraphXhtml(paragraph: string): string {
	const lines = paragraph
		.split("\n")
		.map((line) => escapeXml(line))
		.join("<br/>");
	return `<p>${lines}</p>`;
}

const EPUB_STYLES_CSS = `body {
  font-family: "Noto Serif CJK SC", "Songti SC", "SimSun", Georgia, serif;
  line-height: 1.8;
  margin: 1.2em;
  color: #1f1f1f;
}
h1, h2 {
  line-height: 1.35;
  margin-top: 1.2em;
  margin-bottom: 0.8em;
  page-break-after: avoid;
}
p {
  margin: 0.55em 0;
  text-indent: 2em;
}
aside.scene-summary {
  margin: 1em 0;
  padding: 0.6em 0.9em;
  border-left: 3px solid #888;
  font-size: 0.92em;
  color: #555;
}
aside.scene-summary p {
  text-indent: 0;
  margin: 0;
}
figure.illustration {
  margin: 1.2em 0;
  text-align: center;
  page-break-inside: avoid;
}
figure.illustration img {
  max-width: 100%;
  height: auto;
}
figure.illustration figcaption {
  margin-top: 0.4em;
  font-size: 0.85em;
  color: #666;
}
div.cover-wrap {
  text-align: center;
  margin: 0;
  padding: 0;
}
div.cover-wrap img {
  max-width: 100%;
  max-height: 95vh;
  height: auto;
}
`;

function buildContainerXml(): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;
}

function buildXhtmlPage(
	language: string,
	title: string,
	bodyHtml: string,
	extraNamespaces = "",
): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"${extraNamespaces} xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${bodyHtml}
</body>
</html>
`;
}

interface EpubChapterDoc {
	readonly id: string;
	readonly fileName: string;
	readonly heading: string;
	readonly xhtml: string;
}

function buildEpubChapterDocs(book: EpubBookModel): EpubChapterDoc[] {
	if (book.chapters.length === 0) {
		const body = `  <h1>${escapeXml(book.title)}</h1>\n  <p>暂无正文内容。</p>`;
		return [
			{
				id: "chapter-001",
				fileName: "chapter-001.xhtml",
				heading: book.title,
				xhtml: buildXhtmlPage(book.language, book.title, body),
			},
		];
	}
	return book.chapters.map((chapter, index) => {
		const num = String(index + 1).padStart(3, "0");
		const parts: string[] = [`  <h1>${escapeXml(chapter.heading)}</h1>`];
		for (const floor of chapter.floors) {
			if (floor.sceneSummary !== null) {
				parts.push(
					`  <aside class="scene-summary"><p>${escapeXml(floor.sceneSummary)}</p></aside>`,
				);
			}
			const items = interleaveParagraphsAndImages(
				floor.paragraphs,
				floor.images,
				(paragraph) => `  ${renderParagraphXhtml(paragraph)}`,
				(img) =>
					`  <figure class="illustration"><img src="images/${escapeXml(img.archiveName)}" alt="${escapeXml(img.caption)}"/><figcaption>${escapeXml(img.caption)}</figcaption></figure>`,
			);
			parts.push(...items);
		}
		return {
			id: `chapter-${num}`,
			fileName: `chapter-${num}.xhtml`,
			heading: chapter.heading,
			xhtml: buildXhtmlPage(book.language, chapter.heading, parts.join("\n")),
		};
	});
}

function buildNavXhtml(
	book: EpubBookModel,
	chapters: readonly EpubChapterDoc[],
): string {
	const items = chapters
		.map(
			(ch) =>
				`      <li><a href="${escapeXml(ch.fileName)}">${escapeXml(ch.heading)}</a></li>`,
		)
		.join("\n");
	const body = `  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${items}
    </ol>
  </nav>`;
	return buildXhtmlPage(
		book.language,
		`${book.title} - 目录`,
		body,
		' xmlns:epub="http://www.idpf.org/2007/ops"',
	);
}

function buildTocNcx(
	book: EpubBookModel,
	chapters: readonly EpubChapterDoc[],
): string {
	const navPoints = chapters
		.map(
			(
				ch,
				index,
			) => `    <navPoint id="navPoint-${index + 1}" playOrder="${index + 1}">
      <navLabel><text>${escapeXml(ch.heading)}</text></navLabel>
      <content src="${escapeXml(ch.fileName)}"/>
    </navPoint>`,
		)
		.join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(book.identifier)}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(book.title)}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>
`;
}

function buildContentOpf(
	book: EpubBookModel,
	chapters: readonly EpubChapterDoc[],
): string {
	const manifestItems: string[] = [
		'    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
		'    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
		'    <item id="css" href="styles.css" media-type="text/css"/>',
	];
	const spineItems: string[] = [];

	if (book.cover !== null) {
		manifestItems.push(
			'    <item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/>',
		);
		manifestItems.push(
			`    <item id="cover-image" href="images/${escapeXml(book.cover.archiveName)}" media-type="${escapeXml(book.cover.mediaType)}" properties="cover-image"/>`,
		);
		spineItems.push('    <itemref idref="cover-page"/>');
	}

	spineItems.push('    <itemref idref="nav"/>');

	for (const ch of chapters) {
		manifestItems.push(
			`    <item id="${escapeXml(ch.id)}" href="${escapeXml(ch.fileName)}" media-type="application/xhtml+xml"/>`,
		);
		spineItems.push(`    <itemref idref="${escapeXml(ch.id)}"/>`);
	}

	for (let index = 0; index < book.allImages.length; index += 1) {
		const img = book.allImages[index];
		if (img === undefined) continue;
		manifestItems.push(
			`    <item id="img-${String(index + 1).padStart(3, "0")}" href="images/${escapeXml(img.archiveName)}" media-type="${escapeXml(img.mediaType)}"/>`,
		);
	}

	const coverMeta =
		book.cover === null
			? ""
			: '\n    <meta name="cover" content="cover-image"/>';

	return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${escapeXml(book.language)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${escapeXml(book.identifier)}</dc:identifier>
    <dc:title>${escapeXml(book.title)}</dc:title>
    <dc:creator>${escapeXml(book.author)}</dc:creator>
    <dc:language>${escapeXml(book.language)}</dc:language>
    <meta property="dcterms:modified">${escapeXml(book.modifiedIso)}</meta>${coverMeta}
  </metadata>
  <manifest>
${manifestItems.join("\n")}
  </manifest>
  <spine toc="ncx">
${spineItems.join("\n")}
  </spine>
</package>
`;
}

/** 打包标准 EPUB 3.0 归档：首条目 mimetype 不压缩，包含 OPF / Nav / NCX / 封面与章节 XHTML。 */
export function buildEpubBytes(book: EpubBookModel): Uint8Array {
	const chapters = buildEpubChapterDocs(book);
	const entries: Zippable = {
		mimetype: [strToU8(EPUB_MIMETYPE), { level: 0 }],
		"META-INF/container.xml": [strToU8(buildContainerXml()), { level: 6 }],
		"OEBPS/content.opf": [
			strToU8(buildContentOpf(book, chapters)),
			{ level: 6 },
		],
		"OEBPS/nav.xhtml": [strToU8(buildNavXhtml(book, chapters)), { level: 6 }],
		"OEBPS/toc.ncx": [strToU8(buildTocNcx(book, chapters)), { level: 6 }],
		"OEBPS/styles.css": [strToU8(EPUB_STYLES_CSS), { level: 6 }],
	};

	if (book.cover !== null) {
		const coverBody = `  <div class="cover-wrap"><img src="images/${escapeXml(book.cover.archiveName)}" alt="${escapeXml(book.title)}"/></div>`;
		entries["OEBPS/cover.xhtml"] = [
			strToU8(buildXhtmlPage(book.language, book.title, coverBody)),
			{ level: 6 },
		];
		const coverPath = assertSafeArchiveEntryPath(
			`OEBPS/images/${book.cover.archiveName}`,
		);
		entries[coverPath] = [book.cover.bytes, { level: 0 }];
	}

	for (const ch of chapters) {
		const chPath = assertSafeArchiveEntryPath(`OEBPS/${ch.fileName}`);
		entries[chPath] = [strToU8(ch.xhtml), { level: 6 }];
	}

	for (const img of book.allImages) {
		const imgPath = assertSafeArchiveEntryPath(
			`OEBPS/images/${img.archiveName}`,
		);
		entries[imgPath] = [img.bytes, { level: 0 }];
	}

	return zipSync(entries, { mtime: Date.UTC(2026, 0, 1) });
}
