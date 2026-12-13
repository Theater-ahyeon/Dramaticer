import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
	BREAKPOINTS,
	MEDIA_QUERIES,
	formatBreakpointCssVars,
	getViewportTier,
} from "../src/lib/breakpoints";

// 设计系统的硬约束（Paper & Ink + D5/D6）：
// 两套主题的文字都过 WCAG AA，暗色的两处定义一致，不用玻璃模糊；
// shell.css 与 features/**/*.css 零硬编码色值；首屏核心样式 tokens.css + shell.css 压缩后 ≤ 14 KB。
const tokensCss = readFileSync(
	resolve(import.meta.dirname, "../src/lib/tokens.css"),
	"utf8",
);
const shellCss = readFileSync(
	resolve(import.meta.dirname, "../src/shell/shell.css"),
	"utf8",
);

function walkCss(
	dir: string,
): { readonly name: string; readonly text: string }[] {
	return readdirSync(dir).flatMap((entry) => {
		const full = resolve(dir, entry);
		if (statSync(full).isDirectory()) {
			return walkCss(full);
		}
		if (!entry.endsWith(".css")) return [];
		return [{ name: entry, text: readFileSync(full, "utf8") }];
	});
}

const featureCssFiles = walkCss(
	resolve(import.meta.dirname, "../src/features"),
);

function block(css: string, opener: string): string {
	const start = css.indexOf(opener);
	if (start < 0) throw new Error(`找不到 ${opener}`);
	const open = css.indexOf("{", start + opener.length - 1);
	const close = css.indexOf("}", open);
	return css.slice(open + 1, close);
}

type Rgba = readonly [number, number, number, number];

function tokens(body: string): Map<string, Rgba> {
	const map = new Map<string, Rgba>();
	for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
		const color = parseColor(value?.trim() ?? "");
		if (name !== undefined && color !== null) map.set(name, color);
	}
	return map;
}

function parseColor(value: string): Rgba | null {
	const hex = /^#([0-9a-f]{6})$/i.exec(value);
	if (hex?.[1] !== undefined) {
		const n = Number.parseInt(hex[1], 16);
		return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
	}
	const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
	if (rgba !== null) {
		return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
	}
	return null;
}

function over(top: Rgba, base: Rgba): Rgba {
	const a = top[3];
	return [
		top[0] * a + base[0] * (1 - a),
		top[1] * a + base[1] * (1 - a),
		top[2] * a + base[2] * (1 - a),
		1,
	];
}

function luminance([r, g, b]: Rgba): number {
	const f = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: Rgba, b: Rgba): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
		number,
		number,
	];
	return (hi + 0.05) / (lo + 0.05);
}

const light = tokens(block(tokensCss, "html:root {"));
const darkMedia = block(tokensCss, 'html:root:not([data-theme="light"]) {');
const darkFixed = block(tokensCss, 'html:root[data-theme="dark"] {');
const dark = new Map([...light, ...tokens(darkFixed)]);
const mistPaper = new Map([
	...light,
	...tokens(block(tokensCss, 'html:root[data-theme-pack="mist-paper"] {')),
]);
const warmApricot = new Map([
	...light,
	...tokens(block(tokensCss, 'html:root[data-theme-pack="warm-apricot"] {')),
]);
const cyanInkNight = new Map([
	...dark,
	...tokens(block(tokensCss, 'html:root[data-theme-pack="cyan-ink-night"] {')),
]);
const pineSootCare = new Map([
	...dark,
	...tokens(block(tokensCss, 'html:root[data-theme-pack="pine-soot-care"] {')),
]);

describe.each([
	["亮（纸）", light],
	["暗（墨）", dark],
	["晨雾宣纸", mistPaper],
	["暖杏旧书", warmApricot],
	["青墨夜间", cyanInkNight],
	["松烟护眼", pineSootCare],
])("%s主题", (_name, theme) => {
	const get = (name: string): Rgba => {
		const value = theme.get(name);
		if (value === undefined) throw new Error(`缺少颜色 --${name}`);
		return value;
	};
	const surfaces = ["bg", "sheet", "raise", "field"] as const;
	const texts = ["ink", "muted", "slate", "cinnabar-ink", "ok", "bad"] as const;

	it.each(
		surfaces.flatMap((surface) =>
			texts.map((text) => [text, surface] as const),
		),
	)("文字 --%s 在 --%s 上不低于 4.5:1", (text, surface) => {
		expect(contrast(get(text), get(surface))).toBeGreaterThanOrEqual(4.5);
	});

	it("朱砂主按钮上的文字不低于 4.5:1", () => {
		expect(
			contrast(get("on-cinnabar"), get("cinnabar")),
		).toBeGreaterThanOrEqual(4.5);
	});

	it.each([
		["cinnabar-ink", "cinnabar-wash"],
		["ok", "ok-wash"],
		["bad", "bad-wash"],
		["muted", "soft"],
	] as const)("标记文字 --%s 在 --%s 底上不低于 4.5:1", (text, wash) => {
		const base = over(get(wash), get("sheet"));
		expect(contrast(get(text), base)).toBeGreaterThanOrEqual(4.5);
	});

	it("输入框与开关的边线不低于 3:1", () => {
		for (const surface of ["sheet", "field"] as const) {
			expect(contrast(get("line-strong"), get(surface))).toBeGreaterThanOrEqual(
				3,
			);
		}
	});
});

describe("新壳样式表与 D5 体积硬门禁", () => {
	it("跟随系统的暗色与手动固定的暗色定义一致", () => {
		const norm = (body: string) =>
			body
				.split(";")
				.map((line) => line.trim())
				.filter(Boolean)
				.sort();
		expect(norm(darkMedia)).toEqual(norm(darkFixed));
	});

	it("不使用玻璃模糊", () => {
		expect(tokensCss).not.toMatch(/backdrop-filter/);
		expect(shellCss).not.toMatch(/backdrop-filter/);
		for (const file of featureCssFiles) {
			expect(file.text, file.name).not.toMatch(/backdrop-filter/);
		}
	});

	it("shell.css 与全部 features/**/*.css 不写死颜色（零 #hex）", () => {
		expect(shellCss.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(featureCssFiles.length).toBeGreaterThan(0);
		for (const file of featureCssFiles) {
			expect(file.text.match(/#[0-9a-f]{3,8}\b/gi) ?? [], file.name).toEqual(
				[],
			);
		}
	});

	it("首屏基础样式 tokens.css + shell.css 压缩后不超过 14 KB", () => {
		const size = gzipSync(tokensCss + shellCss, { level: 9 }).length;
		expect(size).toBeLessThanOrEqual(14 * 1024);
	});
});

describe("断点令牌单源（D6）", () => {
	it("全仓断点常量锁定为 720 / 1200 / 1360 且不可变", () => {
		expect(Object.isFrozen(BREAKPOINTS)).toBe(true);
		expect(BREAKPOINTS).toEqual({
			mobile: 720,
			tablet: 1200,
			wide: 1360,
		});
	});

	it("媒体查询与 CSS 自定义属性均由 BREAKPOINTS 精确派生", () => {
		expect(MEDIA_QUERIES.mobile).toBe("(max-width: 719px)");
		expect(MEDIA_QUERIES.tabletUp).toBe("(min-width: 720px)");
		expect(MEDIA_QUERIES.desktopUp).toBe("(min-width: 1200px)");
		expect(MEDIA_QUERIES.wideUp).toBe("(min-width: 1360px)");
		expect(getViewportTier(719)).toBe("mobile");
		expect(getViewportTier(720)).toBe("tablet");
		expect(getViewportTier(1199)).toBe("tablet");
		expect(getViewportTier(1200)).toBe("desktop");
		expect(getViewportTier(1360)).toBe("wide");
		const cssVars = formatBreakpointCssVars();
		expect(cssVars).toContain("--bp-mobile: 720px;");
		expect(cssVars).toContain("--bp-tablet: 1200px;");
		expect(cssVars).toContain("--bp-wide: 1360px;");
	});
});
