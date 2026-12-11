// 前端体积预算（ui-lite 规格）：构建之后运行，超了就以非零退出码失败。
// 首屏 JS 指 index.html 直接引用和预加载的脚本；按需加载的分包不算。
// 首屏 CSS 指 index.html 通过 <link rel="stylesheet"> 直接加载的样式；按需路由分包不算。
// 用法：node scripts/budget.mjs [--dist dist] [--js-kb 200] [--initial-css-kb 24] [--total-css-kb 58] [--max-lazy-css-kb 12]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

export const DEFAULT_LIMITS = {
	jsKb: 200,
	initialCssKb: 24,
	totalCssKb: 58,
	maxLazyCssKb: 12,
};
const FONT = /\.(woff2?|ttf|otf|eot)$/i;

function walk(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

function gzipKb(path) {
	return gzipSync(readFileSync(path), { level: 9 }).length / 1024;
}

function extractInitialStylesheets(html) {
	const stylesheets = new Set();
	for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
		const tag = match[0];
		if (!/\brel\s*=\s*["']stylesheet["']/i.test(tag)) continue;
		const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
		const href = hrefMatch?.[1];
		if (href !== undefined && !/^https?:/.test(href)) {
			stylesheets.add(href);
		}
	}
	return stylesheets;
}

/** 检查一个构建目录，返回各项体积和超出的项目；不抛错，由调用方决定怎么报。 */
export function checkBudget(distDir, limits = DEFAULT_LIMITS) {
	const html = readFileSync(join(distDir, "index.html"), "utf8");
	const scripts = new Set();
	for (const match of html.matchAll(
		/<script[^>]*\bsrc="([^"]+)"|<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g,
	)) {
		const src = match[1] ?? match[2];
		if (src !== undefined && !/^https?:/.test(src)) scripts.add(src);
	}
	const stylesheets = extractInitialStylesheets(html);
	const files = walk(distDir);
	const jsKb = [...scripts].reduce(
		(sum, src) => sum + gzipKb(join(distDir, src.replace(/^\//, ""))),
		0,
	);
	const initialCssKb = [...stylesheets].reduce(
		(sum, href) => sum + gzipKb(join(distDir, href.replace(/^\//, ""))),
		0,
	);
	const initialCssPaths = new Set(
		[...stylesheets].map((href) => join(distDir, href.replace(/^\//, ""))),
	);
	const lazyCssChunks = files
		.filter((path) => path.endsWith(".css") && !initialCssPaths.has(path))
		.map((path) => ({ path, kb: gzipKb(path) }));
	const totalCssKb = lazyCssChunks.reduce((sum, chunk) => sum + chunk.kb, 0) +
		initialCssKb;
	const maxLazyCssKb = lazyCssChunks.reduce(
		(max, chunk) => Math.max(max, chunk.kb),
		0,
	);
	const fonts = files.filter((path) => FONT.test(path));

	const jsLimit = limits.jsKb ?? DEFAULT_LIMITS.jsKb;
	const totalCssLimit =
		limits.totalCssKb ?? limits.cssKb ?? DEFAULT_LIMITS.totalCssKb;
	const initialCssLimit =
		limits.initialCssKb ??
		(limits.cssKb !== undefined
			? Math.min(DEFAULT_LIMITS.initialCssKb, limits.cssKb)
			: DEFAULT_LIMITS.initialCssKb);
	const maxLazyCssLimit =
		limits.maxLazyCssKb ?? DEFAULT_LIMITS.maxLazyCssKb;

	const failures = [];
	if (jsKb > jsLimit) {
		failures.push(`首屏 JS ${jsKb.toFixed(1)} KB > ${jsLimit} KB`);
	}
	if (initialCssKb > initialCssLimit) {
		failures.push(
			`首屏 CSS ${initialCssKb.toFixed(1)} KB > ${initialCssLimit} KB`,
		);
	}
	if (totalCssKb > totalCssLimit) {
		failures.push(`CSS ${totalCssKb.toFixed(1)} KB > ${totalCssLimit} KB`);
	}
	if (maxLazyCssKb > maxLazyCssLimit) {
		failures.push(
			`懒加载 CSS 单文件 ${maxLazyCssKb.toFixed(1)} KB > ${maxLazyCssLimit} KB`,
		);
	}
	if (fonts.length > 0) {
		failures.push(`不应打包字体文件，发现 ${fonts.length} 个`);
	}
	return {
		jsKb,
		initialCssKb,
		totalCssKb,
		maxLazyCssKb,
		cssKb: totalCssKb,
		fonts: fonts.length,
		failures,
	};
}

function argValue(args, name) {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const args = process.argv.slice(2);
	const dist = resolve(argValue(args, "--dist") ?? "dist");
	const legacyCssKb = argValue(args, "--css-kb");
	const totalCssKbArg = argValue(args, "--total-css-kb") ?? legacyCssKb;
	const initialCssKbArg = argValue(args, "--initial-css-kb");
	const limits = {
		jsKb: Number(argValue(args, "--js-kb") ?? DEFAULT_LIMITS.jsKb),
		initialCssKb: Number(
			initialCssKbArg ??
				(legacyCssKb !== undefined
					? Math.min(DEFAULT_LIMITS.initialCssKb, Number(legacyCssKb))
					: DEFAULT_LIMITS.initialCssKb),
		),
		totalCssKb: Number(totalCssKbArg ?? DEFAULT_LIMITS.totalCssKb),
		maxLazyCssKb: Number(
			argValue(args, "--max-lazy-css-kb") ?? DEFAULT_LIMITS.maxLazyCssKb,
		),
	};
	const result = checkBudget(dist, limits);
	console.log(
		`体积预算：首屏 JS ${result.jsKb.toFixed(1)} / ${limits.jsKb} KB，首屏 CSS ${result.initialCssKb.toFixed(1)} / ${limits.initialCssKb} KB，总 CSS ${result.totalCssKb.toFixed(1)} / ${limits.totalCssKb} KB，懒加载 CSS 单文件上限 ${result.maxLazyCssKb.toFixed(1)} / ${limits.maxLazyCssKb} KB（gzip），字体文件 ${result.fonts} 个`,
	);
	if (result.failures.length > 0) {
		for (const failure of result.failures) console.error(`超出预算：${failure}`);
		process.exit(1);
	}
}
