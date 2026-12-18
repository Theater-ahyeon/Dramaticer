import {
	SANDBOX_BRIDGE_CAPABILITIES,
	type SandboxAssetLinkView,
	type SandboxBridgeCapability,
	type SandboxDomainGroups,
	type SandboxVendorAssetUrls,
	type StorySandboxHostInlineScript,
	buildSandboxContentSecurityPolicy,
} from "@dramaticer/protocol";
import {
	type FloorSandboxMessage,
	MAX_FLOOR_BRIDGE_TEXT,
	MAX_FLOOR_VIOLATION_LENGTH,
	MAX_SANDBOX_BRIDGE_JSON_BYTES,
	extractRejectedRequestId,
	normalizeOverlayDescriptors,
	parseFloorSandboxMessage,
} from "./floor-sandbox-messages";
import {
	FLOOR_SANDBOX_HEIGHT_SHIM,
	FLOOR_SANDBOX_RUNTIME_SHIM,
} from "./floor-sandbox-runtime-shim";
import { FLOOR_SANDBOX_STORAGE_SHIM } from "./floor-sandbox-storage-shim";
import {
	FLOOR_SANDBOX_BASE_STYLE,
	FLOOR_SANDBOX_THEME_SHIM,
	FLOOR_THEME_VARIABLES,
	type FloorSandboxTheme,
	readFloorSandboxTheme,
} from "./floor-sandbox-theme";
import {
	offlineModuleImportMap,
	rewriteOfflineVendorHtml,
	shouldLoadOfflineTailwind,
} from "./offline-vendor-rewrite";
import { MIN_SANDBOX_HEIGHT } from "./sandbox";
import { FLOOR_SANDBOX_CRYPTO_SHIM } from "./sandbox-crypto-bridge";

export {
	FLOOR_THEME_VARIABLES,
	type FloorSandboxMessage,
	type FloorSandboxTheme,
	MAX_FLOOR_BRIDGE_TEXT,
	MAX_FLOOR_VIOLATION_LENGTH,
	MAX_SANDBOX_BRIDGE_JSON_BYTES,
	extractRejectedRequestId,
	normalizeOverlayDescriptors,
	parseFloorSandboxMessage,
	readFloorSandboxTheme,
};

/** iframe 只能用 allow-scripts；没有 allow-same-origin 才是不同源。 */
export const FLOOR_SANDBOX_ATTRIBUTES = "allow-scripts";

export interface FloorSandboxDocumentInput {
	readonly html: string;
	readonly script: string | null;
	readonly style: string | null;
	readonly allowedDomainGroups?: SandboxDomainGroups;
	/** 兼容旧单组传参；未传分组时安全收口到 `media`（绝不开放 `connect-src`）。 */
	readonly allowedDomains?: readonly string[];
	/** 高风险显式开关：是否对该故事开启 CSP `'unsafe-eval'`（默认 false，I18）。 */
	readonly allowDynamicEval?: boolean;
	readonly theme: FloorSandboxTheme;
	/** 已解析过的开放能力；高权限默认关闭（I18）。 */
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly localAssetOrigin?: string | null;
	readonly bootNonce?: string | null;
	readonly vendorAssets?: SandboxVendorAssetUrls | null;
	readonly externalAssets?: readonly SandboxAssetLinkView[];
	readonly inlineScripts?: readonly StorySandboxHostInlineScript[];
	readonly storageSnapshot?: {
		readonly local: Readonly<Record<string, string>>;
		readonly session: Readonly<Record<string, string>>;
	};
	readonly viewportHeightPx?: number;
}

function resolveLocalAssetOrigin(explicit?: string | null): string | null {
	if (typeof explicit === "string" && explicit.trim().length > 0) {
		return explicit;
	}
	if (
		typeof window !== "undefined" &&
		typeof window.location?.origin === "string" &&
		(window.location.origin.startsWith("http://") ||
			window.location.origin.startsWith("https://"))
	) {
		return window.location.origin;
	}
	return null;
}

function toAbsoluteAssetUrl(
	assetPath: string,
	localAssetOrigin: string | null,
): string {
	if (localAssetOrigin === null) return assetPath;
	if (assetPath.startsWith("http://") || assetPath.startsWith("https://")) {
		return assetPath;
	}
	return `${localAssetOrigin}${assetPath.startsWith("/") ? "" : "/"}${assetPath}`;
}

function collectExternalAssets(
	vendorAssets: SandboxVendorAssetUrls | null | undefined,
	extraAssets: readonly SandboxAssetLinkView[] | undefined,
	localAssetOrigin: string | null,
	includeTailwind: boolean,
): SandboxAssetLinkView[] {
	const list: SandboxAssetLinkView[] = [];
	if (vendorAssets) {
		const optionalVendorJs = [
			vendorAssets.vueJs,
			vendorAssets.piniaJs,
			vendorAssets.vueRouterJs,
			vendorAssets.showdownJs,
			vendorAssets.markedJs,
			vendorAssets.zodJs,
			vendorAssets.yamlJs,
			includeTailwind ? vendorAssets.tailwindJs : undefined,
		].filter((url): url is string => Boolean(url));
		if (vendorAssets.faCss) {
			list.push({
				kind: "css",
				url: toAbsoluteAssetUrl(vendorAssets.faCss, localAssetOrigin),
			});
		}
		list.push(
			{
				kind: "css",
				url: toAbsoluteAssetUrl(vendorAssets.toastrCss, localAssetOrigin),
			},
			{
				kind: "js",
				url: toAbsoluteAssetUrl(vendorAssets.jqueryJs, localAssetOrigin),
			},
			{
				kind: "js",
				url: toAbsoluteAssetUrl(vendorAssets.lodashJs, localAssetOrigin),
			},
			{
				kind: "js",
				url: toAbsoluteAssetUrl(vendorAssets.toastrJs, localAssetOrigin),
			},
			...optionalVendorJs.map((url) => ({
				kind: "js" as const,
				url: toAbsoluteAssetUrl(url, localAssetOrigin),
			})),
		);
	}
	for (const asset of extraAssets ?? []) {
		list.push({
			kind: asset.kind,
			url: toAbsoluteAssetUrl(asset.url, localAssetOrigin),
		});
	}
	return list;
}

/**
 * 生成沙箱 iframe 的完整文档：
 * - 三分组分指令 CSP（media / cdn / api + `/sandbox-assets/<bootNonce>/`）；
 * - 零 `allow-same-origin` 同步预水合 `Proxy localStorage` / `sessionStorage`；
 * - 修正 `about:srcdoc` 相对路径误报并仅对 `api` 放行组放行 `fetch`/`XHR`/`WebSocket`；
 * - 外置脚本 `async = false`、`crossorigin = "anonymous"` 并延迟派发 `DOMContentLoaded`。
 */
export function buildFloorSandboxDocument(
	input: FloorSandboxDocumentInput,
): string {
	const groups: SandboxDomainGroups = input.allowedDomainGroups ?? {
		media: input.allowedDomains ?? [],
		cdn: [],
		api: [],
	};
	const localAssetOrigin = resolveLocalAssetOrigin(input.localAssetOrigin);
	const csp = buildSandboxContentSecurityPolicy({
		media: groups.media,
		cdn: groups.cdn,
		api: groups.api,
		localAssetOrigin,
		bootNonce: input.bootNonce ?? null,
		allowDynamicEval: input.allowDynamicEval === true,
	});
	const includeTailwind =
		Boolean(input.vendorAssets?.tailwindJs) &&
		shouldLoadOfflineTailwind(input.html, input.script, input.inlineScripts);
	const externalAssets = collectExternalAssets(
		input.vendorAssets,
		input.externalAssets,
		localAssetOrigin,
		includeTailwind,
	);
	const rewrittenHtml = rewriteOfflineVendorHtml(
		input.html,
		input.vendorAssets,
		(assetPath) => toAbsoluteAssetUrl(assetPath, localAssetOrigin),
		groups.cdn,
		includeTailwind,
	);
	const config = JSON.stringify({
		html: rewrittenHtml,
		script: input.script,
		style: input.style,
		allowedApiDomains: groups.api,
		permissions: input.permissions,
		theme: input.theme,
		bridge: SANDBOX_BRIDGE_CAPABILITIES,
		externalAssets,
		inlineScripts: input.inlineScripts ?? [],
		storageSnapshot: input.storageSnapshot ?? { local: {}, session: {} },
		viewportHeightPx:
			typeof input.viewportHeightPx === "number" &&
			Number.isFinite(input.viewportHeightPx) &&
			input.viewportHeightPx > 0
				? input.viewportHeightPx
				: typeof window !== "undefined" && Number.isFinite(window.innerHeight)
					? window.innerHeight
					: 860,
	}).replaceAll("<", "\\u003c");
	const themeAttribute =
		input.theme.dataTheme === null || input.theme.dataTheme === ""
			? ""
			: ` data-theme="${escapeAttribute(input.theme.dataTheme)}"`;
	return `<!doctype html>
<html${themeAttribute}>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">
${offlineModuleImportMap(input.vendorAssets?.moduleImports, input.bootNonce, localAssetOrigin, groups.cdn)}
<style>
${FLOOR_SANDBOX_BASE_STYLE}
</style>
</head>
<body>
<div id="floor-root"></div>
<script>
(function () {
	"use strict";
	var config = ${config};
	var root = document.documentElement;
	var pending = new Map();
	var nextId = 1;

	function post(message) {
		parent.postMessage(message, "*");
	}

${FLOOR_SANDBOX_THEME_SHIM}

${FLOOR_SANDBOX_HEIGHT_SHIM}

${FLOOR_SANDBOX_STORAGE_SHIM}

${FLOOR_SANDBOX_CRYPTO_SHIM}

${FLOOR_SANDBOX_RUNTIME_SHIM}
})();
</script>
</body>
</html>`;
}

/** 楼层高度至少一像素，避免空 iframe 把布局挤掉。 */
export const MIN_FLOOR_HEIGHT = MIN_SANDBOX_HEIGHT;

function escapeAttribute(text: string): string {
	return text
		.split("&")
		.join("&amp;")
		.split('"')
		.join("&quot;")
		.split("<")
		.join("&lt;")
		.split(">")
		.join("&gt;");
}
