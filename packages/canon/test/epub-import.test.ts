import { zipEntriesSync } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { isEpubZipBytes, parseEpubToCanonChapters } from "../src/index.js";

const enc = new TextEncoder();
const xmlNs = (hostAndPath: string): string =>
	["http:", "", hostAndPath].join("/");

function buildSyntheticEpub(): Uint8Array {
	const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

	const opfNs = xmlNs("www.idpf.org/2007/opf");
	const dcNs = xmlNs("purl.org/dc/elements/1.1/");
	const xhtmlNs = xmlNs("www.w3.org/1999/xhtml");

	const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="${opfNs}" version="3.0">
  <metadata xmlns:dc="${dcNs}">
    <dc:title>白鹿港编年史</dc:title>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml"/>
    <item id="pro" href="text/prologue.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover" href="images/cover.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="nav" linear="no"/>
    <itemref idref="pro"/>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

	const prologueXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="${xhtmlNs}">
<head><title>序章 雾起</title><style>body { color: #000; }</style></head>
<body>
  <h1>序章 雾起</h1>
  <script>alert("should-be-stripped")</script>
  <p>那是港口最后一次亮起&ldquo;灯塔&rdquo;的夜晚。</p>
  <p>风与浪 &amp; 钟声交织。</p>
</body>
</html>`;

	const ch1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="${xhtmlNs}">
<head><title>第一章 栈桥</title></head>
<body>
  <h2>第一章 栈桥</h2>
  <p>林晚踏上潮湿的木板，看见&#x4E2D;央石碑。</p>
  <p>潮水缓缓退去。</p>
</body>
</html>`;

	const ch2Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="${xhtmlNs}">
<head><title>尾声 远航</title></head>
<body>
  <h1>尾声 远航</h1>
  <p>船帆在晨光中升起。</p>
</body>
</html>`;

	return zipEntriesSync({
		mimetype: enc.encode("application/epub+zip"),
		"META-INF/container.xml": enc.encode(containerXml),
		"OEBPS/content.opf": enc.encode(contentOpf),
		"OEBPS/nav.xhtml": enc.encode("<html><body><nav>目录</nav></body></html>"),
		"OEBPS/text/prologue.xhtml": enc.encode(prologueXhtml),
		"OEBPS/text/ch1.xhtml": enc.encode(ch1Xhtml),
		"OEBPS/text/ch2.xhtml": enc.encode(ch2Xhtml),
		"OEBPS/images/cover.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
	});
}

describe("Canon .epub 导入器（复用 fflate，零新增依赖）", () => {
	it("按 container.xml → .opf spine 顺序解析章节并干净剥离 HTML/script/style 与实体转义", () => {
		const epubBytes = buildSyntheticEpub();
		expect(isEpubZipBytes(epubBytes)).toBe(true);

		const parsed = parseEpubToCanonChapters(epubBytes);
		expect(parsed.encoding).toBe("epub");
		expect(parsed.title).toBe("白鹿港编年史");
		expect(parsed.language).toBe("zh-CN");
		expect(parsed.chapters).toHaveLength(3);

		expect(parsed.chapters[0]).toEqual({
			volumeTitle: null,
			title: "序章 雾起",
			kind: "prologue",
			paragraphs: ["那是港口最后一次亮起“灯塔”的夜晚。", "风与浪 & 钟声交织。"],
		});
		expect(parsed.chapters[1]).toEqual({
			volumeTitle: null,
			title: "第一章 栈桥",
			kind: "chapter",
			paragraphs: ["林晚踏上潮湿的木板，看见中央石碑。", "潮水缓缓退去。"],
		});
		expect(parsed.chapters[2]).toEqual({
			volumeTitle: null,
			title: "尾声 远航",
			kind: "epilogue",
			paragraphs: ["船帆在晨光中升起。"],
		});

		const joined = parsed.chapters.flatMap((c) => c.paragraphs).join("\n");
		expect(joined).not.toContain("should-be-stripped");
		expect(joined).not.toContain("<p>");
		expect(joined).not.toContain("color: #000");
	});
});
