import {
	type SandboxVendorAssetUrls,
	type StorySandboxHostInlineScript,
	expandSandboxCdnCompanionDomains,
} from "@dramaticer/protocol";

const TAILWIND_SIGNAL_RE =
	/(?:cdn\.tailwindcss\.com|@tailwindcss\/browser|tailwindcss\b|\bclass\s*=\s*["'][^"']*\b(?:bg-(?:slate|zinc|neutral|stone|gray|red|amber|emerald|sky|indigo|purple|rose)-\d{2,3}|text-(?:slate|zinc|neutral|gray|amber|emerald|sky|indigo|purple|rose)-\d{2,3}|grid-cols-\d|space-[xy]-\d|rounded-(?:lg|xl|2xl|full)|backdrop-blur))/i;

type ScriptKey = Exclude<keyof SandboxVendorAssetUrls, "moduleImports">;

const KNOWN_SCRIPT_CDN_PATTERNS: readonly {
	readonly key: ScriptKey;
	readonly pattern: RegExp;
}[] = [
	{
		key: "tailwindJs",
		pattern:
			/(?:^https?:\/\/cdn\.tailwindcss\.com(?:\/|$|\?)|@tailwindcss\/browser|tailwindcss(?:\.min)?\.js)/i,
	},
	{
		key: "vueJs",
		pattern:
			/\/vue(?:@[\d.^~*-]+)?\/(?:dist\/)?vue(?:\.runtime)?\.global(?:\.prod)?\.js(?:[?#]|$)/i,
	},
	{
		key: "piniaJs",
		pattern:
			/\/pinia(?:@[\d.^~*-]+)?\/(?:dist\/)?pinia\.iife(?:\.prod)?\.js(?:[?#]|$)/i,
	},
	{
		key: "vueRouterJs",
		pattern:
			/\/vue-router(?:@[\d.^~*-]+)?\/(?:dist\/)?vue-router\.global(?:\.prod)?\.js(?:[?#]|$)/i,
	},
	{
		key: "showdownJs",
		pattern:
			/\/showdown(?:@[\d.^~*-]+)?\/(?:dist\/)?showdown(?:\.min)?\.js(?:[?#]|$)/i,
	},
	{
		key: "markedJs",
		pattern:
			/\/marked(?:@[\d.^~*-]+)?\/(?:lib\/)?marked(?:\.umd|\.min)?\.js(?:[?#]|$)/i,
	},
	{
		key: "lodashJs",
		pattern: /\/lodash(?:@[\d.^~*-]+)?\/lodash(?:\.min)?\.js(?:[?#]|$)/i,
	},
	{
		key: "jqueryJs",
		pattern:
			/\/jquery(?:@[\d.^~*-]+)?\/(?:dist\/)?jquery(?:-[\d.]+)?(?:\.min)?\.js(?:[?#]|$)/i,
	},
];

const FONTAWESOME_CSS_RE =
	/(?:font-?awesome|@fortawesome\/fontawesome-free)[^"'<>]*\.css(?:[?#]|$)/i;

export function shouldLoadOfflineTailwind(
	html: string,
	script: string | null,
	inlineScripts: readonly StorySandboxHostInlineScript[] | undefined,
): boolean {
	if (TAILWIND_SIGNAL_RE.test(html)) return true;
	if (script !== null && /tailwindcss/i.test(script)) return true;
	if (inlineScripts) {
		for (const item of inlineScripts) {
			if (TAILWIND_SIGNAL_RE.test(item.content)) return true;
		}
	}
	return false;
}

export function matchOfflineVendorScriptKey(rawUrl: string): ScriptKey | null {
	const url = rawUrl.trim();
	if (!/^(?:https?:)?\/\//i.test(url)) return null;
	for (const entry of KNOWN_SCRIPT_CDN_PATTERNS) {
		if (entry.pattern.test(url)) return entry.key;
	}
	return null;
}

function extractHostLower(rawUrl: string): string | null {
	try {
		const normalized = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
		return new URL(normalized).host.toLowerCase();
	} catch {
		return null;
	}
}

function allowedCdnHosts(domains: readonly string[]): ReadonlySet<string> {
	return new Set(
		expandSandboxCdnCompanionDomains(domains.map((d) => d.toLowerCase())),
	);
}

/** 原生导入映射同时处理静态、动态和外置模块，无需重写卡片源码。 */
export function offlineModuleImportMap(
	aliases: SandboxVendorAssetUrls["moduleImports"],
	bootNonce: string | null | undefined,
	localOrigin: string | null,
	allowedCdnDomains: readonly string[],
): string {
	if (!aliases || !bootNonce || !localOrigin) return "";
	const allowed = allowedCdnHosts(allowedCdnDomains);
	const imports: Record<string, string> = {};
	for (const [specifier, path] of Object.entries(aliases)) {
		const match =
			/^\/sandbox-assets\/([a-f0-9]{32,64})\/[a-f0-9]{64}\.mjs$/.exec(path);
		if (match?.[1] !== bootNonce) continue;
		const host = extractHostLower(specifier);
		if (
			!host ||
			!specifier.startsWith("https://") ||
			specifier.endsWith("/") ||
			allowed.has(host)
		)
			continue;
		imports[specifier] = `${localOrigin}${path}`;
	}
	if (!Object.keys(imports).length) return "";
	return `<script type="importmap">${JSON.stringify({ imports }).replaceAll("<", "\\u003c")}</script>`;
}

/**
 * 将楼层 HTML 内指向知名公开 CDN 的 `<script src>` 与未放行的 FontAwesome `<link>` 重写为离线预装语义：
 * - 已预注入的 JS 运行时（Vue/Pinia/VueRouter/showdown/marked/lodash/jQuery/Tailwind）标记 `data-st-vendor-preloaded="true"` 并去掉外链 `src`，防止重复初始化与离线 CSP 报错；
 * - 未放行 CDN 域的 FontAwesome CSS `<link>` 改写为离线 `faCss` 兜底，已放行时保留原 CDN 完整字库。
 */
export function rewriteOfflineVendorHtml(
	html: string,
	vendorAssets: SandboxVendorAssetUrls | null | undefined,
	toAbsoluteUrl: (path: string) => string,
	allowedCdnDomains: readonly string[],
	tailwindPreloaded: boolean,
): string {
	if (!vendorAssets || html.length === 0) return html;
	const allowedSet = allowedCdnHosts(allowedCdnDomains);

	let rewritten = html.replace(
		/<script\b([^>]*?)\bsrc\s*=\s*(["'])([^"']+)\2([^>]*)>/gi,
		(full, before: string, _quote: string, url: string, after: string) => {
			const key = matchOfflineVendorScriptKey(url);
			if (key === null) return full;
			const localPath = vendorAssets[key];
			if (!localPath) return full;
			if (key === "tailwindJs" && !tailwindPreloaded) {
				return `<script${before}src="${toAbsoluteUrl(localPath)}"${after}>`;
			}
			return `<script${before}data-st-vendor-preloaded="true" data-st-vendor-key="${key}"${after}>`;
		},
	);

	if (vendorAssets.faCss) {
		const localFa = toAbsoluteUrl(vendorAssets.faCss);
		rewritten = rewritten.replace(
			/<link\b([^>]*?)\bhref\s*=\s*(["'])([^"']+)\2([^>]*)>/gi,
			(full, before: string, quote: string, url: string, after: string) => {
				if (!FONTAWESOME_CSS_RE.test(url)) return full;
				if (allowedSet.has(extractHostLower(url) ?? "")) return full;
				return `<link${before}href=${quote}${localFa}${quote} data-st-vendor-fa="offline"${after}>`;
			},
		);
	}

	return rewritten;
}
