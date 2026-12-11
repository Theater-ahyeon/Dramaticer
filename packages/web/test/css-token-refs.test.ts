import { readFileSync, readdirSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 设计系统的引用完整性门禁：颜色与字体一律走 token，且 token 必须真的存在。
// 未定义又没有回退值的 var() 会静默失效（例如等宽字体退回无衬线），肉眼很难发现。
const V4_DIR = new URL("../src/v4/", import.meta.url);
const SRC_DIR = new URL("../src/", import.meta.url);
const CSS_FILES = [
	"v4.css",
	"panels.css",
	"panels-secondary.css",
	"WorldsmithStudio.css",
	"PresetLibrary.css",
	"KnowledgePanel.css",
	"EvidencePanel.css",
	"RelationPanel.css",
	"BranchCompare.css",
	"MemoryTimeline.css",
] as const;

function walk(dir: URL, ext: string): URL[] {
	return readdirSync(dir).flatMap((name) => {
		const url = new URL(name, dir);
		return statSync(url).isDirectory()
			? walk(new URL(`${name}/`, dir), ext)
			: name.endsWith(ext)
				? [url]
				: [];
	});
}

const cssTexts = CSS_FILES.map((name) => ({
	name,
	text: readFileSync(new URL(name, V4_DIR), "utf8"),
}));

const defined = new Set<string>();
for (const { text } of cssTexts) {
	for (const [, name] of text.matchAll(/(--[\w-]+)\s*:/g)) {
		if (name !== undefined) defined.add(name);
	}
}

/** 运行时由脚本注入的 token 必须自带回退值，因此不会出现在这份名单里。 */
const unresolved: { file: string; line: number; token: string }[] = [];
for (const { name, text } of cssTexts) {
	const lines = text.split("\n");
	lines.forEach((line, index) => {
		for (const [, token, comma] of line.matchAll(
			/var\(\s*(--[\w-]+)\s*(,)?/g,
		)) {
			if (comma === undefined && token !== undefined && !defined.has(token)) {
				unresolved.push({ file: name, line: index + 1, token });
			}
		}
	});
}

describe("样式表引用完整性", () => {
	it("没有回退值的 var() 必须引用已定义的 token", () => {
		expect(unresolved).toEqual([]);
	});

	it("任何样式表都不使用玻璃模糊", () => {
		for (const { name, text } of cssTexts) {
			expect(text, name).not.toMatch(/backdrop-filter/);
		}
	});
});

// 二维码本体必须白底黑块才能扫出来，是唯一允许写死颜色的地方；
// 其余界面颜色一律走 token，否则暗色主题下会出现白块或不可读的文字。
const QR_EXCEPTION_FILE = "LanAccessSection.tsx";
const QR_EXCEPTION_COLORS = new Set(["#ffffff", "#111111"]);

const hardcoded: { file: string; line: number; color: string }[] = [];
for (const url of walk(SRC_DIR, ".tsx")) {
	const file = url.pathname.split("/").pop() ?? "";
	const lines = readFileSync(url, "utf8").split("\n");
	lines.forEach((line, index) => {
		for (const [color] of line.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
			if (
				file === QR_EXCEPTION_FILE &&
				color !== undefined &&
				QR_EXCEPTION_COLORS.has(color.toLowerCase())
			) {
				continue;
			}
			hardcoded.push({ file, line: index + 1, color: color ?? "" });
		}
	});
}

describe("组件颜色", () => {
	it("除二维码本体外不写死颜色", () => {
		expect(hardcoded).toEqual([]);
	});
});
