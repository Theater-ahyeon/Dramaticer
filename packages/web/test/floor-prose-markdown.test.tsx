import { parseBlocks } from "@dramaticer/core/blocks";
import { toDisplayedBlocks } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Prose, extractSpeakableParagraphs } from "../src/v4/FloorProse";

function render(raw: string): string {
	return renderToStaticMarkup(
		<Prose items={toDisplayedBlocks(parseBlocks(raw))} nodeId="markdown" />,
	);
}

describe("FloorProse 完整 Markdown 阅读", () => {
	it("渲染 H1–H6、GFM 表格对齐与安全 HTTP 外链", () => {
		const html = render(
			[
				"# 一级",
				"## 二级",
				"### 三级",
				"#### 四级",
				"##### 五级",
				"###### 六级",
				"| 名称 | 值 |",
				"| :--- | ---: |",
				"| 灯塔 | 42 |",
				"[安全](https://example.com/path)",
				"[本机](http://localhost:8080)",
				"[脚本](javascript:alert(1))",
			].join("\n"),
		);
		for (let level = 1; level <= 6; level += 1) {
			expect(html).toContain(`<h${level} class="prose-h"`);
		}
		expect(html).toContain('<table class="prose-table">');
		expect(html).toContain("text-align:left");
		expect(html).toContain("text-align:right");
		expect(html).toContain('href="https://example.com/path"');
		expect(html).toContain('href="http://localhost:8080/"');
		expect(html).toMatch(/rel="noopener noreferrer"/);
		expect(html).not.toContain('href="javascript:');
	});

	it("渲染有序、无序与嵌套列表并保留逐项原文偏移", () => {
		const html = render("3. 第三项\n   - 子项\n4. 第四项\n- 普通项");
		expect(html).toContain('<ol class="prose-list" start="3">');
		expect(html).toContain('<ul class="prose-list">');
		expect(html).toContain('value="4"');
		expect(html).toContain('data-raw-start="3" data-raw-end="6">第三项</p>');
	});

	it("内联图片只接受 HTTP(S) 与位图 data URL，代码块显示语言并可复制", () => {
		const html = render(
			"![港口](https://example.com/port.png)\n![内嵌](data:image/png;base64,AAAA)\n![危险](javascript:alert)\n```ts\nconst port = 42;\n```",
		);
		expect(html).toContain('class="prose-inline-image"');
		expect(html).toContain('src="https://example.com/port.png"');
		expect(html).toContain('src="data:image/png;base64,AAAA"');
		expect(html).not.toContain('src="javascript:');
		expect(html).toContain("ts");
		expect(html).toContain("复制代码");
		expect(html).toContain('class="language-ts"');
	});

	it("朗读编号跳过表格并保留列表顺序", () => {
		const raw =
			"# 标题\n| 名称 | 值 |\n| --- | --- |\n| 港口 | 42 |\n1. 第一项\n   - 子项\n2. 第二项";
		const paragraphs = extractSpeakableParagraphs(
			toDisplayedBlocks(parseBlocks(raw)),
		);
		expect(paragraphs.map((item) => item.text)).toEqual([
			"标题",
			"第一项",
			"子项",
			"第二项",
		]);
	});
});
