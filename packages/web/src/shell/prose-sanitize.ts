import DOMPurify from "dompurify";
import type { HLJSApi, LanguageFn } from "highlight.js";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";

const DOMPURIFY_CONFIG = {
	FORBID_TAGS: ["script", "iframe", "style", "object", "embed", "form"],
	FORBID_ATTR: ["srcdoc"],
	ALLOW_DATA_ATTR: false,
};

type PurifyFn = (dirty: string) => string;
let cachedDomPurifier: PurifyFn | null | undefined;

const FORBIDDEN_PAIRED_RE =
	/<\s*(script|iframe|style|object|embed|form)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const FORBIDDEN_SINGLE_RE =
	/<\s*\/?\s*(script|iframe|style|object|embed|form)\b[^>]*>/gi;
const EVENT_ATTR_RE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi;
const SRCDOC_ATTR_RE = /\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi;
const UNSAFE_URI_ATTR_RE =
	/(\s+(?:href|src|xlink:href|action|formaction)\s*=\s*)(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|[^\s"'=<>`]*(?:javascript|vbscript):[^\s"'=<>`]*)/gi;

function fallbackSanitizeHtml(html: string): string {
	return html
		.replace(FORBIDDEN_PAIRED_RE, "")
		.replace(FORBIDDEN_SINGLE_RE, "")
		.replace(EVENT_ATTR_RE, "")
		.replace(SRCDOC_ATTR_RE, "")
		.replace(UNSAFE_URI_ATTR_RE, '$1""');
}

function resolveDomPurifier(): PurifyFn | null {
	if (cachedDomPurifier !== undefined) return cachedDomPurifier;
	if (typeof window === "undefined") return null;
	try {
		const candidate =
			DOMPurify.isSupported && typeof DOMPurify.sanitize === "function"
				? DOMPurify
				: typeof DOMPurify === "function"
					? DOMPurify(window)
					: null;
		if (candidate?.isSupported && typeof candidate.sanitize === "function") {
			const probe = String(
				candidate.sanitize(
					'<p>ok</p><script>1</script><iframe src="x"></iframe><style>a{}</style><img src="x" onerror="1">',
					DOMPURIFY_CONFIG,
				),
			);
			if (
				probe.includes("<p>ok</p>") &&
				!/<script|<iframe|<style|\bonerror\s*=/i.test(probe)
			) {
				cachedDomPurifier = (dirty: string) =>
					String(candidate.sanitize(dirty, DOMPURIFY_CONFIG));
				return cachedDomPurifier;
			}
		}
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "prose-sanitize.dom-initialize",
			fallback: "使用严格静态净化器",
			error,
		});
	}
	cachedDomPurifier = null;
	return null;
}

/** 统一 HTML 净化入口：真实浏览器走 DOMPurify（禁 script/iframe/style 与全部 on* 事件），SSR/垫片走等价严格净化。 */
export function sanitizeHtmlFragment(html: string): string {
	const purifier = resolveDomPurifier();
	const sanitized =
		purifier !== null ? purifier(html) : fallbackSanitizeHtml(html);
	return /<(?:script|iframe|style)\b|\bon[a-z]+\s*=/i.test(sanitized)
		? fallbackSanitizeHtml(sanitized)
		: sanitized;
}

export function isSafeHref(href: string): boolean {
	const t = href.trim();
	return (
		t.length > 0 &&
		(t.startsWith("/") ||
			t.startsWith("#") ||
			/^https?:\/\//i.test(t) ||
			/^mailto:/i.test(t))
	);
}

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
	js: "javascript",
	jsx: "javascript",
	javascript: "javascript",
	ts: "typescript",
	tsx: "typescript",
	typescript: "typescript",
	py: "python",
	python: "python",
	json: "json",
	css: "css",
	html: "xml",
	xml: "xml",
	svg: "xml",
	sh: "bash",
	bash: "bash",
	shell: "bash",
	zsh: "bash",
	sql: "sql",
	md: "markdown",
	markdown: "markdown",
	yml: "yaml",
	yaml: "yaml",
};

const LANGUAGE_LOADERS: Readonly<
	Record<string, () => Promise<{ readonly default: LanguageFn }>>
> = {
	javascript: () => import("highlight.js/lib/languages/javascript"),
	typescript: () => import("highlight.js/lib/languages/typescript"),
	python: () => import("highlight.js/lib/languages/python"),
	json: () => import("highlight.js/lib/languages/json"),
	css: () => import("highlight.js/lib/languages/css"),
	xml: () => import("highlight.js/lib/languages/xml"),
	bash: () => import("highlight.js/lib/languages/bash"),
	sql: () => import("highlight.js/lib/languages/sql"),
	markdown: () => import("highlight.js/lib/languages/markdown"),
	yaml: () => import("highlight.js/lib/languages/yaml"),
};

let hljsCorePromise: Promise<HLJSApi> | null = null;
const registeredLanguages = new Set<string>();

/** 按需动态加载 `highlight.js/lib/core` 与对应语言语法模块，不进入首屏与 Play 主包。 */
export async function loadHljsForLanguage(
	rawLang: string,
): Promise<{ readonly hljs: HLJSApi; readonly language: string } | null> {
	const key = rawLang.trim().toLowerCase().split(/\s+/)[0] ?? "";
	const canonical = LANGUAGE_ALIASES[key];
	const loader = canonical ? LANGUAGE_LOADERS[canonical] : undefined;
	if (!canonical || !loader) return null;
	if (hljsCorePromise === null) {
		hljsCorePromise = import("highlight.js/lib/core").then((m) => m.default);
	}
	const hljs = await hljsCorePromise;
	if (!registeredLanguages.has(canonical)) {
		hljs.registerLanguage(canonical, (await loader()).default);
		registeredLanguages.add(canonical);
	}
	return { hljs, language: canonical };
}

/** 将流式正文切分为「已闭合稳定块 + 活跃尾块」，保护未闭合代码围栏与 `<details>` 不被空行误拆。 */
export function splitStreamingMarkdownBlocks(text: string): readonly string[] {
	if (!text.trim()) return [];
	const blocks: string[] = [];
	let current: string[] = [];
	let inFence = false;
	let detailsDepth = 0;
	const flush = () => {
		const joined = current.join("\n").trim();
		if (joined.length > 0) blocks.push(joined);
		current = [];
	};
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (/^```/.test(trimmed)) inFence = !inFence;
		if (!inFence) {
			if (/<details\b/i.test(line) && !/<\/details\s*>/i.test(line)) {
				detailsDepth += 1;
			}
			if (/<\/details\s*>/i.test(line)) {
				detailsDepth = Math.max(0, detailsDepth - 1);
			}
		}
		if (!inFence && detailsDepth === 0 && trimmed === "") flush();
		else current.push(line);
	}
	flush();
	return blocks;
}

/** 对未吐完的活跃尾块做无害闭合（如未闭合的代码围栏），消除流式裸露源码与落定闪烁。 */
export function stabilizeStreamingBlock(block: string): string {
	const fenceMatches = block.match(/(?:^|\n)```/g);
	return fenceMatches && fenceMatches.length % 2 === 1
		? `${block}\n\`\`\``
		: block;
}
