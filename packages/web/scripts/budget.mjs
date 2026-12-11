// 前端单入口体积预算（W3-A 切流定稿：14/22/8/38 KB gz + Play 分包 ≤ 55 KB + 0 字体）：构建之后运行，超了就以非零退出码失败。
// 首屏 JS 指入口直接引用和预加载的脚本；按需加载的分包不算。
// 首屏 CSS 指入口直接加载的样式；按需路由分包单计懒加载单文件上限与总 CSS 上限。
// 重卡运行时（sandbox-runtime）单列账目，不污染主入口预算。
// 用法：node scripts/budget.mjs [--dist dist] [--entry index] [--js-kb 200] [--initial-css-kb 14] [--resident-css-kb 22] [--max-lazy-css-kb 8] [--total-css-kb 38] [--play-chunk-kb 55]
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

export const DEFAULT_LIMITS = {
	jsKb: 200,
	initialCssKb: 14,
	residentCssKb: 22,
	maxLazyCssKb: 8,
	totalCssKb: 38,
	playChunkKb: 55,
};

export const NEXT_ENTRY_LIMITS = { ...DEFAULT_LIMITS };

const FONT = /\.(woff2?|ttf|otf|eot)$/i;
const DEFAULT_PLAY_CHUNK_RE =
	/(?:^|\/)(?:NextPlayView|play|Play)(?:[-_.][^/]*)?\.m?js$/;
const DEFAULT_SANDBOX_RUNTIME_RE = /sandbox-runtime/i;

function walk(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

function gzipKb(path) {
	return gzipSync(readFileSync(path), { level: 9 }).length / 1024;
}

function normalizeRelAsset(assetPath) {
	return assetPath.replace(/^\/+/, "").replace(/\\/g, "/");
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

function extractInitialScripts(html) {
	const scripts = new Set();
	for (const match of html.matchAll(
		/<script[^>]*\bsrc="([^"]+)"|<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g,
	)) {
		const src = match[1] ?? match[2];
		if (src !== undefined && !/^https?:/.test(src)) scripts.add(src);
	}
	return scripts;
}

function findManifestPath(distDir, explicitPath) {
	if (explicitPath) {
		const resolved = resolve(distDir, explicitPath);
		return existsSync(resolved) ? resolved : null;
	}
	for (const rel of [".vite/manifest.json", "manifest.json"]) {
		const candidate = join(distDir, rel);
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

function normalizeEntryId(entry) {
	if (!entry) return "entry:index";
	return entry.startsWith("entry:") ? entry : `entry:${entry}`;
}

function shortEntryName(entry) {
	if (!entry) return "index";
	return entry.startsWith("entry:") ? entry.slice("entry:".length) : entry;
}

function resolveManifestEntryKey(manifest, entryName) {
	if (entryName in manifest) return entryName;
	const entries = Object.entries(manifest).filter(([, chunk]) => chunk?.isEntry);
	const lower = entryName.toLowerCase();
	if (lower === "next") {
		const found =
			entries.find(([key, chunk]) => {
				const hay = `${key} ${chunk.name ?? ""} ${chunk.src ?? ""}`.toLowerCase();
				return hay.includes("next") || hay.includes("shell");
			}) ?? (entries.length === 1 ? entries[0] : undefined);
		return found?.[0] ?? null;
	}
	if (lower === "index" || lower === "main") {
		const found =
			entries.find(([key, chunk]) => {
				const hay = `${key} ${chunk.name ?? ""} ${chunk.src ?? ""}`.toLowerCase();
				return (
					key === "index.html" ||
					chunk.name === "index" ||
					chunk.name === "main" ||
					hay.includes("shell")
				);
			}) ?? (entries.length === 1 ? entries[0] : undefined);
		return found?.[0] ?? null;
	}
	const exactName = entries.find(
		([key, chunk]) =>
			key === entryName || chunk.name === entryName || chunk.src === entryName,
	);
	return exactName?.[0] ?? null;
}

function evaluateLimits(metrics, limits) {
	const failures = [];
	if (metrics.jsKb > limits.jsKb) {
		failures.push(`首屏 JS ${metrics.jsKb.toFixed(1)} KB > ${limits.jsKb} KB`);
	}
	if (metrics.initialCssKb > limits.initialCssKb) {
		failures.push(
			`首屏 CSS ${metrics.initialCssKb.toFixed(1)} KB > ${limits.initialCssKb} KB`,
		);
	}
	if (
		limits.residentCssKb !== undefined &&
		metrics.residentCssKb > limits.residentCssKb
	) {
		failures.push(
			`常驻 CSS ${metrics.residentCssKb.toFixed(1)} KB > ${limits.residentCssKb} KB`,
		);
	}
	if (metrics.totalCssKb > limits.totalCssKb) {
		failures.push(
			`CSS ${metrics.totalCssKb.toFixed(1)} KB > ${limits.totalCssKb} KB`,
		);
	}
	if (metrics.maxLazyCssKb > limits.maxLazyCssKb) {
		failures.push(
			`懒加载 CSS 单文件 ${metrics.maxLazyCssKb.toFixed(1)} KB > ${limits.maxLazyCssKb} KB`,
		);
	}
	if (
		limits.playChunkKb !== undefined &&
		metrics.playChunkKb > limits.playChunkKb
	) {
		failures.push(
			`Play 分包 ${metrics.playChunkKb.toFixed(1)} KB > ${limits.playChunkKb} KB`,
		);
	}
	if (metrics.fonts > 0) {
		failures.push(`不应打包字体文件，发现 ${metrics.fonts} 个`);
	}
	return failures;
}

/**
 * 按入口分别记账（D5）：
 * - 优先读取 Vite manifest，按入口闭包统计首屏 JS/CSS、常驻 CSS、懒加载单块 CSS、总 CSS、Play 分包与单列 `sandbox-runtime`；
 * - 无 manifest 时回退按 HTML 入口统计，保持与 `checkBudget` 一致。
 */
export function checkEntryBudget(distDir, options = {}) {
	const shortName = shortEntryName(options.entry);
	const entryLabel = normalizeEntryId(options.entry);
	const baseLimits = DEFAULT_LIMITS;
	const rawLimits = options.limits ?? {};
	const limits = {
		jsKb: rawLimits.jsKb ?? baseLimits.jsKb,
		initialCssKb:
			rawLimits.initialCssKb ??
			(rawLimits.cssKb !== undefined
				? Math.min(baseLimits.initialCssKb, rawLimits.cssKb)
				: baseLimits.initialCssKb),
		residentCssKb: rawLimits.residentCssKb ?? baseLimits.residentCssKb,
		totalCssKb: rawLimits.totalCssKb ?? rawLimits.cssKb ?? baseLimits.totalCssKb,
		maxLazyCssKb: rawLimits.maxLazyCssKb ?? baseLimits.maxLazyCssKb,
		playChunkKb: rawLimits.playChunkKb ?? baseLimits.playChunkKb,
	};

	const playChunkPattern = options.playChunkPattern ?? DEFAULT_PLAY_CHUNK_RE;
	const sandboxRuntimePattern =
		options.sandboxRuntimePattern ?? DEFAULT_SANDBOX_RUNTIME_RE;
	const residentCssPattern = options.residentCssPattern ?? null;
	const files = walk(distDir);
	const fonts = files.filter((path) => FONT.test(path));

	const manifestPath = findManifestPath(distDir, options.manifestPath);
	if (manifestPath !== null) {
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		const entryKey = resolveManifestEntryKey(manifest, shortName);
		if (entryKey === null) {
			return {
				entry: entryLabel,
				source: "manifest",
				jsKb: 0,
				initialCssKb: 0,
				residentCssKb: 0,
				totalCssKb: 0,
				maxLazyCssKb: 0,
				playChunkKb: 0,
				sandboxRuntimeKb: 0,
				cssKb: 0,
				fonts: fonts.length,
				limits,
				failures: [`未在 Vite manifest 中找到入口 ${entryLabel}`],
			};
		}

		const initialNodes = new Set();
		const visitStatic = (key) => {
			if (initialNodes.has(key) || !(key in manifest)) return;
			initialNodes.add(key);
			for (const dep of manifest[key]?.imports ?? []) visitStatic(dep);
		};
		visitStatic(entryKey);

		const reachableNodes = new Set(initialNodes);
		const visitDynamic = (key) => {
			if (reachableNodes.has(key) || !(key in manifest)) return;
			reachableNodes.add(key);
			for (const dep of manifest[key]?.imports ?? []) visitDynamic(dep);
			for (const dyn of manifest[key]?.dynamicImports ?? []) visitDynamic(dyn);
		};
		for (const key of [...initialNodes]) {
			for (const dyn of manifest[key]?.dynamicImports ?? []) visitDynamic(dyn);
		}

		const initialJsFiles = new Set();
		const initialCssFiles = new Set();
		const lazyCssFiles = new Set();
		const residentCssFiles = new Set();
		const sandboxFiles = new Set();
		let playChunkKb = 0;

		const isSandboxAsset = (key, assetPath) =>
			sandboxRuntimePattern.test(key) || sandboxRuntimePattern.test(assetPath);

		for (const key of initialNodes) {
			const chunk = manifest[key];
			if (!chunk) continue;
			if (chunk.file && /\.m?js$/i.test(chunk.file)) {
				const rel = normalizeRelAsset(chunk.file);
				if (isSandboxAsset(key, rel)) sandboxFiles.add(rel);
				else initialJsFiles.add(rel);
			}
			for (const css of chunk.css ?? []) {
				const rel = normalizeRelAsset(css);
				if (isSandboxAsset(key, rel)) sandboxFiles.add(rel);
				else {
					initialCssFiles.add(rel);
					residentCssFiles.add(rel);
				}
			}
		}

		for (const key of reachableNodes) {
			if (initialNodes.has(key)) continue;
			const chunk = manifest[key];
			if (!chunk) continue;
			if (chunk.file && /\.m?js$/i.test(chunk.file)) {
				const rel = normalizeRelAsset(chunk.file);
				if (isSandboxAsset(key, rel)) {
					sandboxFiles.add(rel);
				} else if (
					playChunkPattern.test(rel) ||
					/(?:^|\/)(?:NextPlayView|Play)\.(?:tsx|ts|jsx|js)$/i.test(key)
				) {
					const full = join(distDir, rel);
					if (existsSync(full)) {
						playChunkKb = Math.max(playChunkKb, gzipKb(full));
					}
				}
			}
			for (const css of chunk.css ?? []) {
				const rel = normalizeRelAsset(css);
				if (isSandboxAsset(key, rel)) {
					sandboxFiles.add(rel);
				} else if (!initialCssFiles.has(rel)) {
					lazyCssFiles.add(rel);
					if (
						residentCssPattern !== null &&
						(residentCssPattern.test(rel) || residentCssPattern.test(key))
					) {
						residentCssFiles.add(rel);
					}
				}
			}
		}

		const sumFiles = (set) =>
			[...set].reduce((sum, rel) => {
				const full = join(distDir, rel);
				return existsSync(full) ? sum + gzipKb(full) : sum;
			}, 0);

		const jsKb = sumFiles(initialJsFiles);
		const initialCssKb = sumFiles(initialCssFiles);
		const residentCssKb = sumFiles(residentCssFiles);
		const lazySizes = [...lazyCssFiles].map((rel) => {
			const full = join(distDir, rel);
			return existsSync(full) ? gzipKb(full) : 0;
		});
		const maxLazyCssKb = lazySizes.reduce((max, kb) => Math.max(max, kb), 0);
		const totalCssKb =
			initialCssKb + lazySizes.reduce((sum, kb) => sum + kb, 0);
		const sandboxRuntimeKb = sumFiles(sandboxFiles);

		const metrics = {
			jsKb,
			initialCssKb,
			residentCssKb,
			totalCssKb,
			maxLazyCssKb,
			playChunkKb,
			sandboxRuntimeKb,
			fonts: fonts.length,
		};
		return {
			entry: entryLabel,
			source: "manifest",
			...metrics,
			cssKb: totalCssKb,
			limits,
			failures: evaluateLimits(metrics, limits),
		};
	}

	const htmlFile = options.htmlFile ?? "index.html";
	const html = readFileSync(join(distDir, htmlFile), "utf8");
	const scripts = extractInitialScripts(html);
	const stylesheets = extractInitialStylesheets(html);
	const jsKb = [...scripts].reduce(
		(sum, src) => sum + gzipKb(join(distDir, normalizeRelAsset(src))),
		0,
	);
	const initialCssKb = [...stylesheets].reduce(
		(sum, href) => sum + gzipKb(join(distDir, normalizeRelAsset(href))),
		0,
	);
	const initialCssPaths = new Set(
		[...stylesheets].map((href) => join(distDir, normalizeRelAsset(href))),
	);
	const initialJsPaths = new Set(
		[...scripts].map((src) => join(distDir, normalizeRelAsset(src))),
	);
	const sandboxFiles = files.filter((path) =>
		sandboxRuntimePattern.test(path.replace(/\\/g, "/")),
	);
	const sandboxSet = new Set(sandboxFiles);
	const sandboxRuntimeKb = sandboxFiles.reduce((sum, p) => sum + gzipKb(p), 0);
	const lazyCssChunks = files
		.filter(
			(path) =>
				path.endsWith(".css") &&
				!initialCssPaths.has(path) &&
				!sandboxSet.has(path),
		)
		.map((path) => ({ path, kb: gzipKb(path) }));
	const residentExtraKb =
		residentCssPattern === null
			? 0
			: lazyCssChunks
					.filter((chunk) =>
						residentCssPattern.test(chunk.path.replace(/\\/g, "/")),
					)
					.reduce((sum, chunk) => sum + chunk.kb, 0);
	const residentCssKb = initialCssKb + residentExtraKb;
	const totalCssKb =
		lazyCssChunks.reduce((sum, chunk) => sum + chunk.kb, 0) + initialCssKb;
	const maxLazyCssKb = lazyCssChunks.reduce(
		(max, chunk) => Math.max(max, chunk.kb),
		0,
	);
	const playChunkKb = files
		.filter(
			(path) =>
				!initialJsPaths.has(path) &&
				!sandboxSet.has(path) &&
				playChunkPattern.test(path.replace(/\\/g, "/")),
		)
		.reduce((max, path) => Math.max(max, gzipKb(path)), 0);

	const metrics = {
		jsKb,
		initialCssKb,
		residentCssKb,
		totalCssKb,
		maxLazyCssKb,
		playChunkKb,
		sandboxRuntimeKb,
		fonts: fonts.length,
	};
	return {
		entry: entryLabel,
		source: "html",
		...metrics,
		cssKb: totalCssKb,
		limits,
		failures: evaluateLimits(metrics, limits),
	};
}

/** 检查一个构建目录，返回各项体积和超出的项目；不抛错，由调用方决定怎么报。 */
export function checkBudget(distDir, limits = DEFAULT_LIMITS) {
	const result = checkEntryBudget(distDir, {
		entry: "index",
		limits,
	});
	return {
		jsKb: result.jsKb,
		initialCssKb: result.initialCssKb,
		residentCssKb: result.residentCssKb,
		totalCssKb: result.totalCssKb,
		maxLazyCssKb: result.maxLazyCssKb,
		playChunkKb: result.playChunkKb,
		sandboxRuntimeKb: result.sandboxRuntimeKb,
		cssKb: result.totalCssKb,
		fonts: result.fonts,
		failures: result.failures,
	};
}

function argValue(args, name) {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const args = process.argv.slice(2);
	const dist = resolve(argValue(args, "--dist") ?? "dist");
	const entryArg = argValue(args, "--entry");
	const base = DEFAULT_LIMITS;
	const legacyCssKb = argValue(args, "--css-kb");
	const totalCssKbArg = argValue(args, "--total-css-kb") ?? legacyCssKb;
	const initialCssKbArg = argValue(args, "--initial-css-kb");
	const residentCssKbArg = argValue(args, "--resident-css-kb");
	const playChunkKbArg = argValue(args, "--play-chunk-kb");
	const limits = {
		jsKb: Number(argValue(args, "--js-kb") ?? base.jsKb),
		initialCssKb: Number(
			initialCssKbArg ??
				(legacyCssKb !== undefined
					? Math.min(base.initialCssKb, Number(legacyCssKb))
					: base.initialCssKb),
		),
		residentCssKb: Number(residentCssKbArg ?? base.residentCssKb),
		totalCssKb: Number(totalCssKbArg ?? base.totalCssKb),
		maxLazyCssKb: Number(
			argValue(args, "--max-lazy-css-kb") ?? base.maxLazyCssKb,
		),
		playChunkKb: Number(playChunkKbArg ?? base.playChunkKb),
	};
	const result = checkEntryBudget(dist, {
		entry: entryArg ?? "index",
		limits,
	});
	console.log(
		`体积预算（${result.entry} / ${result.source}）：首屏 JS ${result.jsKb.toFixed(1)} / ${limits.jsKb} KB，首屏 CSS ${result.initialCssKb.toFixed(1)} / ${limits.initialCssKb} KB，常驻 CSS ${result.residentCssKb.toFixed(1)} / ${limits.residentCssKb} KB，总 CSS ${result.totalCssKb.toFixed(1)} / ${limits.totalCssKb} KB，懒加载 CSS 单文件上限 ${result.maxLazyCssKb.toFixed(1)} / ${limits.maxLazyCssKb} KB，Play 分包 ${result.playChunkKb.toFixed(1)} / ${limits.playChunkKb} KB（gzip），字体文件 ${result.fonts} 个`,
	);
	if (result.failures.length > 0) {
		for (const failure of result.failures) console.error(`超出预算：${failure}`);
		process.exit(1);
	}
}
