import DOMPurify from "dompurify";

const FROZEN_FORBID_TAGS = [
	"script",
	"iframe",
	"object",
	"embed",
	"applet",
	"meta",
	"base",
	"link",
	"noscript",
	"form",
];

const FROZEN_FORBID_ATTR = ["formaction", "xlink:href", "action", "srcdoc"];

const FROZEN_PURIFY_CONFIG = {
	USE_PROFILES: { html: true, svg: true },
	FORBID_TAGS: FROZEN_FORBID_TAGS,
	FORBID_ATTR: FROZEN_FORBID_ATTR,
	ALLOW_UNKNOWN_PROTOCOLS: false,
};

const DANGEROUS_CSS_RE =
	/@import\b[^;]*;?|expression\s*\([^)]*\)|url\s*\(\s*['"]?\s*(?:javascript|vbscript):[^)]*\)|behavior\s*:[^;]*;?/gi;
const FORBIDDEN_PAIRED_RE =
	/<\s*(script|iframe|object|embed|applet|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const FORBIDDEN_SINGLE_RE =
	/<\s*\/?\s*(script|iframe|object|embed|applet|meta|base|link|noscript|form)\b[^>]*>/gi;
const EVENT_ATTR_RE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi;
const SRCDOC_ATTR_RE = /\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi;
const UNSAFE_URI_ATTR_RE =
	/(\s+(?:href|src|xlink:href|action|formaction)\s*=\s*)(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|[^\s"'=<>`]*(?:javascript|vbscript):[^\s"'=<>`]*)/gi;

type PurifyFn = (dirty: string) => string;
let cachedDomPurifier: PurifyFn | null | undefined;

function strictStaticStripHtml(html: string): string {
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
					'<p>ok</p><script>1</script><img src="x" onerror="1"><a href="javascript:1">x</a>',
					FROZEN_PURIFY_CONFIG,
				),
			);
			if (
				probe.includes("<p>ok</p>") &&
				!/<script|\bonerror\s*=|javascript:/i.test(probe)
			) {
				cachedDomPurifier = (dirty: string) =>
					String(candidate.sanitize(dirty, FROZEN_PURIFY_CONFIG));
				return cachedDomPurifier;
			}
		}
	} catch (err) {
		// 非完整浏览器 DOM 环境（如 happy-dom / SSR）回退至等价严格静态剥离器。
		console.warn(
			"[surface-snapshot-sanitizer] DOMPurify probe unavailable; falling back to static stripper",
			err,
		);
	}
	cachedDomPurifier = null;
	return null;
}

/**
 * 历史楼零 JS 静态快照清洗器（真实浏览器走 DOMPurify，SSR/测试垫片自动探针回退至严格静态剥离器）：
 * 彻底剥离 `<script>`、内联 `on*` 事件处理器、`javascript:` 伪协议与嵌套 `<iframe>`，
 * 确保冻结后的历史楼在主文档渲染时 0 JS 执行、0 额外浏览器上下文开销。
 */
export function sanitizeFrozenSurfaceHtml(rawHtml: string): string {
	if (rawHtml.trim().length === 0) return "";
	const purifier = resolveDomPurifier();
	const pass1 =
		purifier !== null ? purifier(rawHtml) : strictStaticStripHtml(rawHtml);
	const pass2 =
		/<(?:script|iframe|object|embed)\b|\bon[a-z]+\s*=|javascript:/i.test(pass1)
			? strictStaticStripHtml(pass1)
			: pass1;
	return pass2.replace(DANGEROUS_CSS_RE, "");
}

/** 清洗冻结快照附加样式：移除 `@import`、`expression()`、`javascript:` URL。 */
export function sanitizeFrozenSurfaceCss(
	rawCss: string | null | undefined,
): string {
	if (!rawCss || rawCss.trim().length === 0) return "";
	return rawCss.replace(DANGEROUS_CSS_RE, "").replace(/<\/style/gi, "");
}
