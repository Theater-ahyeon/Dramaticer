import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import {
	type BookExportInput,
	buildBookExportFileName,
	exportBookFormat,
	extractCleanFloorProse,
	isBookExportFormat,
} from "../src/export/book-formats.js";

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const FAKE_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);
const FAKE_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 10, 11, 12]);

/** 在两个不同的系统时间导出 EPUB，用于验证 ZIP 时间戳不影响字节一致性。 */
function exportEpubAt(input: BookExportInput, timeMs: number) {
	vi.useFakeTimers();
	try {
		vi.setSystemTime(timeMs);
		return exportBookFormat(input, "epub");
	} finally {
		vi.useRealTimers();
	}
}

function sampleInput(): BookExportInput {
	return {
		storyId: "story-rain-01",
		title: "雨夜钟楼：序曲 & 终章 <测试>",
		author: "剧作者",
		language: "zh-CN",
		modifiedAt: "2026-12-06T10:20:30.456Z",
		cover: { mediaType: "image/png", bytes: FAKE_PNG },
		chapters: [
			{
				ordinal: 1,
				title: "初逢",
				floors: [
					{
						id: "n1",
						role: "user",
						raw: "我推开旧书店的门。",
					},
					{
						id: "n2",
						role: "assistant",
						sceneSummary: "暴雨中的旧书店初次会面",
						raw: [
							"<thinking>先安排灯光与氛围</thinking>",
							"<状态栏>地点：旧书店\n生命：100</状态栏>",
							"门铃轻响了一声，**煤油灯**在柜台后摇晃。\u0007",
							"",
							"<旁白>窗外的雨越下越大。</旁白>",
							"",
							"她抬起眼，合上手中的旧笔记本。",
							'<变量更新>{"mood":"alert"}</变量更新>',
							'<state_update>{"place":"shop"}</state_update>',
							"<选项>1. 坐下\n2. 离开</选项>",
						].join("\n"),
						images: [
							{
								id: "img-a",
								title: "雨夜柜台",
								mediaType: "image/jpeg",
								bytes: FAKE_JPG,
								insertAfterParagraph: 1,
							},
							{
								id: "img-b",
								title: "窗外雷电",
								mediaType: "image/webp",
								bytes: FAKE_WEBP,
								insertAfterParagraph: 0,
							},
						],
					},
				],
			},
			{
				ordinal: 2,
				floors: [
					{
						id: "n3",
						role: "assistant",
						raw: "<!-- comment --><script>alert(1)</script>次日清晨，雾气散去。<悄悄话>别回头。</悄悄话>",
					},
				],
			},
		],
	};
}

describe("多格式小说导出（book-formats）", () => {
	it("识别合法格式并生成跨平台安全文件名", () => {
		expect(isBookExportFormat("txt")).toBe(true);
		expect(isBookExportFormat("md-zip")).toBe(true);
		expect(isBookExportFormat("epub")).toBe(true);
		expect(isBookExportFormat("pdf")).toBe(false);

		expect(buildBookExportFileName("a/b:c*d?e", "id1", "txt")).toBe(
			"a_b_c_d_e.txt",
		);
		expect(buildBookExportFileName("   ", "id-9", "md-zip")).toBe(
			"id-9.md.zip",
		);
		expect(buildBookExportFileName("雾港记事", "id-9", "epub")).toBe(
			"雾港记事.epub",
		);
	});

	it("从楼层原文派生干净正文：剔除思考/状态栏/变量更新/脚本，保留正文与旁白悄悄话", () => {
		const raw = sampleInput().chapters[0]?.floors[1]?.raw ?? "";
		const clean = extractCleanFloorProse(raw);
		expect(clean).toContain("门铃轻响了一声");
		expect(clean).toContain("窗外的雨越下越大。");
		expect(clean).toContain("她抬起眼，合上手中的旧笔记本。");
		expect(clean).not.toContain("先安排灯光与氛围");
		expect(clean).not.toContain("生命：100");
		expect(clean).not.toContain("mood");
		expect(clean).not.toContain("place");
		expect(clean).not.toContain("1. 坐下");
	});

	it("TXT 导出包含标题、章节、场景概要与清洗后正文", () => {
		const output = exportBookFormat(sampleInput(), "txt");
		expect(output.format).toBe("txt");
		expect(output.mediaType).toBe("text/plain; charset=utf-8");
		expect(output.fileName.endsWith(".txt")).toBe(true);
		const text = strFromU8(output.bytes);
		expect(text).toContain("雨夜钟楼：序曲 & 终章 <测试>");
		expect(text).toContain("第 1 章 初逢");
		expect(text).toContain("[场景概要] 暴雨中的旧书店初次会面");
		expect(text).toContain("煤油灯在柜台后摇晃");
		expect(text).not.toContain("**煤油灯**");
		expect(text).not.toContain("alert(1)");
		expect(text).toContain("第 2 章");
		expect(text).toContain("别回头。");
	});

	it("图文 Markdown ZIP 打包 story.md 与封面/插图并按 insertAfterParagraph 正确穿插", () => {
		const output = exportBookFormat(sampleInput(), "md-zip");
		expect(output.format).toBe("md-zip");
		expect(output.mediaType).toBe("application/zip");
		expect(output.fileName.endsWith(".md.zip")).toBe(true);

		const files = unzipSync(output.bytes);
		expect(Object.keys(files).sort()).toEqual([
			"images/cover.png",
			"images/img-001.jpg",
			"images/img-002.webp",
			"story.md",
		]);
		expect(files["images/cover.png"]).toEqual(FAKE_PNG);
		expect(files["images/img-001.jpg"]).toEqual(FAKE_JPG);
		expect(files["images/img-002.webp"]).toEqual(FAKE_WEBP);

		const md = strFromU8(files["story.md"] ?? new Uint8Array());
		expect(md).toContain("![封面](images/cover.png)");
		expect(md).toContain("## 第 1 章 初逢");
		expect(md).toContain("> 暴雨中的旧书店初次会面");

		// img-002 (insertAfterParagraph=0) 在首段之前；img-001 (insertAfterParagraph=1) 在首段之后
		const posImg0 = md.indexOf("![窗外雷电](images/img-002.webp)");
		const posPara1 = md.indexOf("门铃轻响了一声");
		const posImg1 = md.indexOf("![雨夜柜台](images/img-001.jpg)");
		const posPara2 = md.indexOf("窗外的雨越下越大。");
		expect(posImg0).toBeGreaterThan(-1);
		expect(posPara1).toBeGreaterThan(posImg0);
		expect(posImg1).toBeGreaterThan(posPara1);
		expect(posPara2).toBeGreaterThan(posImg1);
	});

	it("EPUB 3.0 符合 OCF 规范：mimetype 为首个不压缩条目、清单与目录完整、XML 严格转义且可重复一致", () => {
		const input = sampleInput();
		const output = exportEpubAt(input, Date.parse("2026-12-06T10:20:30.000Z"));
		const output2 = exportEpubAt(input, Date.parse("2026-12-06T10:20:33.000Z"));
		expect(output.format).toBe("epub");
		expect(output.mediaType).toBe("application/epub+zip");
		expect(output.fileName.endsWith(".epub")).toBe(true);
		expect(output.bytes).toEqual(output2.bytes);

		// 直接校验 ZIP 首个 Local File Header：PK\x03\x04、压缩方法 0（STORE）、文件名 mimetype
		const bytes = output.bytes;
		expect(bytes[0]).toBe(0x50);
		expect(bytes[1]).toBe(0x4b);
		expect(bytes[2]).toBe(0x03);
		expect(bytes[3]).toBe(0x04);
		const compressionMethod = (bytes[8] ?? 0) | ((bytes[9] ?? 0) << 8);
		expect(compressionMethod).toBe(0);
		const nameLen = (bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8);
		const extraLen = (bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8);
		const firstName = strFromU8(bytes.subarray(30, 30 + nameLen));
		expect(firstName).toBe("mimetype");
		const payloadStart = 30 + nameLen + extraLen;
		const firstPayload = strFromU8(
			bytes.subarray(payloadStart, payloadStart + 20),
		);
		expect(firstPayload).toBe("application/epub+zip");

		const files = unzipSync(bytes);
		expect(strFromU8(files.mimetype ?? new Uint8Array())).toBe(
			"application/epub+zip",
		);
		const container = strFromU8(
			files["META-INF/container.xml"] ?? new Uint8Array(),
		);
		expect(container).toContain('full-path="OEBPS/content.opf"');

		const opf = strFromU8(files["OEBPS/content.opf"] ?? new Uint8Array());
		expect(opf).toContain('version="3.0"');
		expect(opf).toContain("雨夜钟楼：序曲 &amp; 终章 &lt;测试&gt;");
		expect(opf).toContain(
			'<meta property="dcterms:modified">2026-12-06T10:20:30Z</meta>',
		);
		expect(opf).toContain('properties="cover-image"');
		expect(opf).toContain('href="images/img-001.jpg"');
		expect(opf).toContain('href="images/img-002.webp"');

		const nav = strFromU8(files["OEBPS/nav.xhtml"] ?? new Uint8Array());
		expect(nav).toContain('epub:type="toc"');
		expect(nav).toContain('href="chapter-001.xhtml"');
		expect(nav).toContain('href="chapter-002.xhtml"');

		const ncx = strFromU8(files["OEBPS/toc.ncx"] ?? new Uint8Array());
		expect(ncx).toContain('<content src="chapter-001.xhtml"/>');

		const ch1 = strFromU8(files["OEBPS/chapter-001.xhtml"] ?? new Uint8Array());
		expect(ch1).toContain("<h1>第 1 章 初逢</h1>");
		expect(ch1).toContain('<img src="images/img-001.jpg"');
		expect(ch1).not.toContain("\u0007");
		expect(ch1).not.toContain("<thinking>");

		expect(files["OEBPS/images/cover.png"]).toEqual(FAKE_PNG);
		expect(files["OEBPS/images/img-001.jpg"]).toEqual(FAKE_JPG);
	});

	it("空故事仍生成合法的 TXT / MD-ZIP / EPUB 占位文档", () => {
		const empty: BookExportInput = {
			storyId: "empty-1",
			title: "空故事",
			chapters: [],
		};
		const txt = strFromU8(exportBookFormat(empty, "txt").bytes);
		expect(txt).toContain("暂无正文内容");

		const mdFiles = unzipSync(exportBookFormat(empty, "md-zip").bytes);
		expect(strFromU8(mdFiles["story.md"] ?? new Uint8Array())).toContain(
			"暂无正文内容",
		);

		const epubFiles = unzipSync(exportBookFormat(empty, "epub").bytes);
		expect(
			strFromU8(epubFiles["OEBPS/chapter-001.xhtml"] ?? new Uint8Array()),
		).toContain("暂无正文内容");
	});
});
