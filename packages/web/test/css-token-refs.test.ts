import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// 设计系统的引用完整性门禁：颜色与字体一律走 token，且 token 必须真的存在。
// 未定义又没有回退值的 var() 会静默失效，肉眼很难发现。
const SRC_DIR = resolve(import.meta.dirname, "../src");

function walk(dir: string, ext: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const full = resolve(dir, name);
		return statSync(full).isDirectory()
			? walk(full, ext)
			: name.endsWith(ext)
				? [full]
				: [];
	});
}

const cssFiles = walk(SRC_DIR, ".css");
const cssTexts = cssFiles.map((filePath) => ({
	name: relative(SRC_DIR, filePath).split(sep).join("/"),
	text: readFileSync(filePath, "utf8"),
}));

const defined = new Set<string>([
	// 运行时由 appearance.ts 注入的个性壁纸变量（带有 html[data-has-wallpaper="1"] 守卫）
	"--next-user-wallpaper",
]);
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
	it("扫描到核心样式表与全部功能样式表", () => {
		const names = cssTexts.map((c) => c.name);
		expect(names).toContain("lib/tokens.css");
		expect(names).toContain("shell/shell.css");
		expect(names.some((n) => n.startsWith("features/"))).toBe(true);
	});

	it("没有回退值的 var() 必须引用已定义的 token", () => {
		expect(unresolved).toEqual([]);
	});

	it("任何样式表都不使用玻璃模糊", () => {
		for (const { name, text } of cssTexts) {
			expect(text, name).not.toMatch(/backdrop-filter/);
		}
	});
});

// 其余界面颜色一律走 token，否则暗色主题下会出现白块或不可读的文字。
const hardcoded: { file: string; line: number; color: string }[] = [];
for (const filePath of walk(SRC_DIR, ".tsx")) {
	const file = filePath.split(sep).pop() ?? "";
	const lines = readFileSync(filePath, "utf8").split("\n");
	lines.forEach((line, index) => {
		for (const [color] of line.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
			hardcoded.push({ file, line: index + 1, color: color ?? "" });
		}
	});
}

describe("组件颜色", () => {
	it("组件 TSX 不写死颜色", () => {
		expect(hardcoded).toEqual([]);
	});
});
