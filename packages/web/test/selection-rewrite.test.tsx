import { parseBlocks } from "@dramaticer/core/blocks";
import { type NodeImage, toDisplayedBlocks } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Prose, stripUnclosedStreamingMeta } from "../src/v4/FloorProse";
import {
	SelectionRewritePopover,
	resolveDomBoundaryOffset,
	resolveSelectionFromRawOffsets,
} from "../src/v4/SelectionRewritePopover";

function collectParagraphRawBounds(
	html: string,
): { readonly start: number; readonly end: number; readonly text: string }[] {
	const matches: { start: number; end: number; text: string }[] = [];
	const re =
		/<p[^>]*data-raw-start="(\d+)" data-raw-end="(\d+)"[^>]*>([^<]*)<\/p>/g;
	for (const match of html.matchAll(re)) {
		matches.push({
			start: Number(match[1]),
			end: Number(match[2]),
			text: match[3] ?? "",
		});
	}
	return matches;
}

describe("SelectionRewritePopover 与 FloorProse 原文偏移映射", () => {
	it("Prose 为所有正文段落输出精确 data-raw-start/data-raw-end，并为非正文块标出 data-non-prose", () => {
		const raw = [
			"<thinking>先想一想人物动机。</thinking>",
			"  第一段：屋檐滴水。 ",
			"<旁白>第二段：街灯闪烁。\n  第三段：旧门吱呀作响。</旁白>",
			"<状态栏>地点：旧宅\n状态：警觉</状态栏>",
			"<选项>推门进去\n转身离开</选项>",
			"<background>巡防营正在街尾换岗。</background>",
			"第四段：屋檐滴水。\n\n第五段：门口有人。",
		].join("\n");

		const items = toDisplayedBlocks(parseBlocks(raw));
		const images: NodeImage[] = [
			{
				id: "img-1",
				nodeId: "n1",
				ordinal: 1,
				insertAfterParagraph: 2,
				prompt: "night street",
				negativePrompt: "",
				title: "夜街灯影",
				workflowId: "wf-1",
				status: "done",
				url: "/media/img-1.png",
				width: 512,
				height: 512,
				error: null,
				seed: null,
			},
		];

		const html = renderToStaticMarkup(
			<Prose items={items} nodeId="n1" images={images} />,
		);

		const bounds = collectParagraphRawBounds(html);
		expect(bounds).toHaveLength(5);
		for (const item of bounds) {
			expect(raw.slice(item.start, item.end)).toBe(item.text);
		}
		expect(bounds.map((b) => b.text)).toEqual([
			"第一段：屋檐滴水。",
			"第二段：街灯闪烁。",
			"第三段：旧门吱呀作响。",
			"第四段：屋檐滴水。",
			"第五段：门口有人。",
		]);

		// 非正文元素均带有 data-non-prose="true"
		expect(html).toContain(
			'<details data-non-prose="true"><summary>思考</summary>',
		);
		expect(html).toContain(
			'<ul class="statusline" data-non-prose="true" aria-label="状态">',
		);
		expect(html).toContain(
			'<details class="block block-background" data-non-prose="true">',
		);
		expect(html).toContain(
			'<figure class="floor-ill" data-image-id="img-1" data-non-prose="true">',
		);
		// 隐藏选项不会残留但后续偏移依然精确匹配
		expect(html).not.toContain("推门进去");

		// 开启逐段点击朗读时：<p> 内文与 data-raw-start/end 保持 100% 一致，且 .tts-p-btn 无文本节点
		const htmlWithTts = renderToStaticMarkup(
			<Prose
				items={items}
				nodeId="n1"
				images={images}
				tts={{
					activeParagraph: 2,
					status: "playing",
					onToggleParagraph: () => {},
				}}
			/>,
		);
		const ttsBounds = collectParagraphRawBounds(htmlWithTts);
		expect(ttsBounds).toEqual(bounds);
		expect(htmlWithTts).toContain('class="prose-tts-row"');
		expect(htmlWithTts).toContain('class="tts-p-btn"');
		expect(htmlWithTts).not.toMatch(
			/<button[^>]*class="tts-p-btn"[^>]*>[^<]+<\/button>/,
		);
	});

	it("resolveSelectionFromRawOffsets 区分重复短语并按 validateBlockSpanBoundary 生成按钮禁用状态", () => {
		const raw =
			"第一段：屋檐滴水。\n\n第二段：<旁白>旧灯摇曳</旁白>。\n\n第三段：屋檐滴水。";
		const firstStart = raw.indexOf("屋檐滴水");
		const secondStart = raw.lastIndexOf("屋檐滴水");
		expect(firstStart).not.toBe(secondStart);

		// (a) 重复短语用精确 start/end 消除歧义
		const second = resolveSelectionFromRawOffsets(
			raw,
			secondStart,
			secondStart + "屋檐滴水".length,
		);
		expect(second).toEqual({
			quote: "屋檐滴水",
			range: { start: secondStart, end: secondStart + "屋檐滴水".length },
		});

		// (b) 单换行内的多行选区允许局部重写
		const multiLineRaw = "甲段：雨落。\n乙段：风起。";
		const multiLine = resolveSelectionFromRawOffsets(
			multiLineRaw,
			0,
			multiLineRaw.length,
		);
		expect(multiLine?.replaceDisabledReason).toBeUndefined();
		expect(multiLine?.truncateDisabledReason).toBeUndefined();

		// (c) 跨空行段落锯齿选区：禁用局部重写但允许从此处截断续写
		const plainMultiPara = "第一段：屋檐滴水。\n\n第二段：门口有人。";
		const jaggedStart = plainMultiPara.indexOf("滴水");
		const jaggedEnd = plainMultiPara.indexOf("门口") + 2;
		const jagged = resolveSelectionFromRawOffsets(
			plainMultiPara,
			jaggedStart,
			jaggedEnd,
		);
		expect(jagged?.replaceDisabledReason).toContain("跨段落");
		expect(jagged?.truncateDisabledReason).toBeUndefined();

		const popHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={{
					nodeId: "n1",
					quote: jagged?.quote ?? "",
					range: jagged?.range,
					replaceDisabledReason: jagged?.replaceDisabledReason,
					truncateDisabledReason: jagged?.truncateDisabledReason,
					top: 20,
					left: 20,
				}}
				disabled={false}
				onChoose={() => {}}
				onDismiss={() => {}}
			/>,
		);
		expect(popHtml).toContain("disabled");
		expect(popHtml).toContain("跨段落");

		// (d) 跨越未闭合 <旁白> 标签边界（从旁白内部结束、开头在旁白外）：同时禁用局部重写与截断续写
		const crossNarrationStart = raw.indexOf("第二段");
		const crossNarrationEnd = raw.indexOf("旧灯") + 2;
		const crossNarration = resolveSelectionFromRawOffsets(
			raw,
			crossNarrationStart,
			crossNarrationEnd,
		);
		expect(crossNarration?.replaceDisabledReason).toBeDefined();
		expect(crossNarration?.truncateDisabledReason).toBeDefined();
	});

	it("支持富文本 Markdown 渲染并保持原文偏移精确，流式清洗隐藏未闭合元标签", () => {
		const raw = [
			"## 第三章",
			"> 「不要回头。」",
			"- 检查 *北塔* 与 **银钥匙**",
			"她低声念出 ***禁忌词***、~~旧名~~ 与 `CODE-42`。",
			"---",
			"```",
			"signal=ok",
			"```",
		].join("\n");
		const items = toDisplayedBlocks(parseBlocks(raw));
		const html = renderToStaticMarkup(<Prose items={items} nodeId="n-md" />);

		expect(html).toContain('<h2 class="prose-h"');
		expect(html).toContain("第三章");
		expect(html).toContain('<blockquote class="prose-quote"');
		expect(html).toContain('<p class="prose-li"');
		expect(html).toMatch(/<em[^>]*>北塔<\/em>/);
		expect(html).toMatch(/<strong[^>]*>银钥匙<\/strong>/);
		expect(html).toMatch(/<strong[^>]*><em>禁忌词<\/em><\/strong>/);
		expect(html).toMatch(/<del[^>]*>旧名<\/del>/);
		expect(html).toContain('<code class="prose-inline-code"');
		expect(html).toContain('<hr class="prose-hr" data-non-prose="true"/>');
		expect(html).toContain('<div class="prose-code"');

		// 校验每个内联元素 data-raw-start/end 与原文子串严格一致
		for (const m of html.matchAll(
			/<(strong|em|del|code|span)[^>]*data-raw-start="(\d+)" data-raw-end="(\d+)"[^>]*>(?:<em>)?([^<]*)(?:<\/em>)?<\/\1>/g,
		)) {
			const start = Number(m[2]);
			const end = Number(m[3]);
			expect(raw.slice(start, end)).toBe(m[4]);
		}

		// 流式未闭合元标签清洗
		expect(
			stripUnclosedStreamingMeta(
				"<thinking>已闭合</thinking>正文落地<UpdateVariable>未闭合内容",
			),
		).toBe("<thinking>已闭合</thinking>正文落地");
		expect(stripUnclosedStreamingMeta("纯正文没有标签")).toBe("纯正文没有标签");
	});

	it("白名单 <ruby><rt><rp> 注音安全渲染并保持 data-raw-start/end 偏移精确，拦截属性注入与 XSS", () => {
		const raw = [
			"她念出<ruby>白银<rp>(</rp><rt>しろがね</rt><rp>)</rp></ruby>与<ruby>漢字<rt>かんじ</rt></ruby>之名。",
			"连写**<ruby>魔法<rt>Magic</rt></ruby>**与`<ruby>字面<rt>literal</rt></ruby>`。",
			'恶意1：<ruby onclick="alert(1)">基字<rt>读音</rt></ruby>',
			'恶意2：<ruby>基字<rt onmouseover="alert(1)">读音</rt></ruby>',
			"恶意3：<ruby><img src=x onerror=alert(1)><rt>读音</rt></ruby>",
			"恶意4：<ruby>基字<rt><script>alert(1)</script></rt></ruby>",
			"无注音：<ruby>仅基字</ruby>与未闭合<ruby>残缺<rt>读音",
		].join("\n");
		const rawSnapshot = raw;
		const items = toDisplayedBlocks(parseBlocks(raw));
		const html = renderToStaticMarkup(<Prose items={items} nodeId="n-ruby" />);

		// I4 / I8：原文只读不改
		expect(raw).toBe(rawSnapshot);

		// 合法白名单 <ruby><rp><rt> 正确渲染为语义标签
		expect(html).toContain("<ruby ");
		expect(html).toMatch(
			/<ruby data-raw-start="\d+" data-raw-end="\d+"><span data-raw-start="\d+" data-raw-end="\d+">白银<\/span><rp data-raw-start="\d+" data-raw-end="\d+">\(<\/rp><rt data-raw-start="\d+" data-raw-end="\d+">しろがね<\/rt><rp data-raw-start="\d+" data-raw-end="\d+">\)<\/rp><\/ruby>/,
		);
		expect(html).toMatch(
			/<ruby data-raw-start="\d+" data-raw-end="\d+"><span data-raw-start="\d+" data-raw-end="\d+">漢字<\/span><rt data-raw-start="\d+" data-raw-end="\d+">かんじ<\/rt><\/ruby>/,
		);
		expect(html).toMatch(
			/<strong data-raw-start="\d+" data-raw-end="\d+"><ruby data-raw-start="\d+" data-raw-end="\d+"><span data-raw-start="\d+" data-raw-end="\d+">魔法<\/span><rt data-raw-start="\d+" data-raw-end="\d+">Magic<\/rt><\/ruby><\/strong>/,
		);
		// 行内代码中的 <ruby> 保持转义字面量，不转为标签
		expect(html).toContain(
			"&lt;ruby&gt;字面&lt;rt&gt;literal&lt;/rt&gt;&lt;/ruby&gt;",
		);

		// 校验每个带偏移的叶子内联节点与原文精确对齐
		for (const m of html.matchAll(
			/<(span|rt|rp)[^>]*data-raw-start="(\d+)" data-raw-end="(\d+)"[^>]*>([^<]*)<\/\1>/g,
		)) {
			const start = Number(m[2]);
			const end = Number(m[3]);
			const decoded = (m[4] ?? "")
				.replaceAll("&lt;", "<")
				.replaceAll("&gt;", ">")
				.replaceAll("&quot;", '"')
				.replaceAll("&amp;", "&");
			expect(raw.slice(start, end)).toBe(decoded);
		}
		// 校验每个 <ruby> 外层节点的 data-raw-start/end 精确覆盖完整原文 <ruby>...</ruby>
		for (const m of html.matchAll(
			/<ruby data-raw-start="(\d+)" data-raw-end="(\d+)">/g,
		)) {
			const start = Number(m[1]);
			const end = Number(m[2]);
			const slice = raw.slice(start, end);
			expect(slice.startsWith("<ruby>")).toBe(true);
			expect(slice.endsWith("</ruby>")).toBe(true);
		}
		// 首段前后选区偏移精确无漂移
		const afterRuby = raw.indexOf("之名。");
		expect(
			resolveSelectionFromRawOffsets(raw, afterRuby, afterRuby + 3)?.quote,
		).toBe("之名。");

		// 严禁属性注入、脚本与非法标签穿透（只应有 3 个合法 <ruby>）
		expect(html.match(/<ruby\b/g)).toHaveLength(3);
		expect(html).not.toContain("<script");
		expect(html).not.toContain("<img");
		expect(html).not.toMatch(/<ruby[^>]*onclick/i);
		expect(html).not.toMatch(/<rt[^>]*onmouseover/i);
		expect(html).toContain("&lt;ruby onclick=");
		expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
		expect(html).toContain("&lt;ruby&gt;仅基字&lt;/ruby&gt;");
	});

	it("resolveDomBoundaryOffset 在 Element 边界选区（如三击整段/selectNodeContents）下优先读取子元素原始偏移，不被可见长度截断", () => {
		const makeAttrEl = (
			attrs: Record<string, string>,
			children: unknown[] = [],
			visibleText = "",
		) => {
			const el: Record<string, unknown> = {
				nodeType: 1,
				childNodes: children,
				getAttribute: (name: string) => attrs[name] ?? null,
				matches: (sel: string) =>
					sel === "[data-raw-start][data-raw-end]" &&
					attrs["data-raw-start"] !== undefined &&
					attrs["data-raw-end"] !== undefined,
				closest: (sel: string) =>
					sel === "[data-raw-start][data-raw-end]" &&
					attrs["data-raw-start"] !== undefined
						? el
						: null,
				querySelector: () => null,
				querySelectorAll: () => ({ length: 0, item: () => null }),
				contains: (node: unknown) => node === el || children.includes(node),
				textContent: visibleText,
			};
			return el;
		};
		const spanLead = makeAttrEl(
			{ "data-raw-start": "0", "data-raw-end": "3" },
			[],
			"她念出",
		);
		const rubyNode = makeAttrEl(
			{ "data-raw-start": "3", "data-raw-end": "34" },
			[],
			"白银(しろがね)",
		);
		const strongNode = makeAttrEl(
			{ "data-raw-start": "36", "data-raw-end": "40" },
			[],
			"魔法",
		);
		const pEl = makeAttrEl(
			{ "data-raw-start": "0", "data-raw-end": "42" },
			[spanLead, rubyNode, strongNode],
			"她念出白银(しろがね)魔法",
		);
		const proseEl = {
			nodeType: 1,
			childNodes: [pEl],
			contains: (node: unknown) =>
				node === pEl ||
				node === spanLead ||
				node === rubyNode ||
				node === strongNode,
			ownerDocument: {
				createRange: () => ({
					selectNodeContents: () => {},
					setEnd: () => {},
					toString: () => "她念出白银(しろがね)魔法",
				}),
			},
		} as unknown as HTMLElement;

		// 模拟 selectNodeContents(p) 或三击段落，包含 <ruby> 与 **魔法**
		expect(
			resolveDomBoundaryOffset(proseEl, pEl as unknown as Node, 0, false),
		).toBe(0);
		expect(
			resolveDomBoundaryOffset(proseEl, pEl as unknown as Node, 3, true),
		).toBe(40);
		// 仅跨到 <ruby> 子节点边界时，也返回完整的 <ruby> rawEnd=34（不会被可见长度 11 截断）
		expect(
			resolveDomBoundaryOffset(proseEl, pEl as unknown as Node, 1, false),
		).toBe(3);
		expect(
			resolveDomBoundaryOffset(proseEl, pEl as unknown as Node, 2, true),
		).toBe(34);
	});
});
