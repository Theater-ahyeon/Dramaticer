import {
	SANDBOX_BRIDGE_CAPABILITIES,
	type SandboxBridgeCapability,
	type SandboxDomainGroups,
	buildSandboxContentSecurityPolicy,
} from "@dramaticer/core/sandbox";
import type {
	SandboxAssetLinkView,
	SandboxOverlayDescriptor,
	SandboxVendorAssetUrls,
	StorySandboxHostInlineScript,
} from "@dramaticer/protocol";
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
	MAX_SANDBOX_HEIGHT,
	MIN_SANDBOX_HEIGHT,
	clampSandboxHeight,
} from "./sandbox";
import {
	FLOOR_SANDBOX_CRYPTO_SHIM,
	type SandboxCryptoVerifyPayload,
} from "./sandbox-crypto-bridge";

export { FLOOR_THEME_VARIABLES, type FloorSandboxTheme, readFloorSandboxTheme };

/** iframe 只能用 allow-scripts；没有 allow-same-origin 才是不同源。 */
export const FLOOR_SANDBOX_ATTRIBUTES = "allow-scripts";

/** 父页面与楼层沙箱交换的文本上限与结构化 JSON 桥载荷上限。 */
export const MAX_FLOOR_BRIDGE_TEXT = 16_384;
export const MAX_SANDBOX_BRIDGE_JSON_BYTES = 512 * 1024;
export const MAX_FLOOR_VIOLATION_LENGTH = 500;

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
): SandboxAssetLinkView[] {
	const list: SandboxAssetLinkView[] = [];
	if (vendorAssets) {
		const optionalVendorJs = [
			vendorAssets.vueJs,
			vendorAssets.zodJs,
			vendorAssets.yamlJs,
		].filter((url): url is string => Boolean(url));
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
	const externalAssets = collectExternalAssets(
		input.vendorAssets,
		input.externalAssets,
		localAssetOrigin,
	);
	const config = JSON.stringify({
		html: input.html,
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

export type FloorSandboxMessage =
	| { readonly kind: "ready" }
	| { readonly kind: "height"; readonly height: number }
	| {
			readonly kind: "bridge";
			readonly id: number;
			readonly method: string;
			readonly args: readonly unknown[];
	  }
	| {
			readonly kind: "violation";
			readonly rejection: "bridge" | "network";
			readonly target: string;
			readonly reason: string;
	  }
	| {
			readonly kind: "storage";
			readonly scope: "local" | "session";
			readonly op: "set" | "remove" | "clear";
			readonly key?: string;
			readonly value?: string;
	  }
	| { readonly kind: "storage-flush" }
	| {
			readonly kind: "prompts";
			readonly id: number;
			readonly op: "inject" | "uninject" | "list";
			readonly payload: unknown;
	  }
	| {
			readonly kind: "runtime-error";
			readonly scriptName: string;
			readonly message: string;
			readonly code: "security" | "eval" | "script";
	  }
	| { readonly kind: "ui-mounted"; readonly mounted: boolean }
	| {
			readonly kind: "crypto";
			readonly id: number;
			readonly payload: SandboxCryptoVerifyPayload;
	  }
	| {
			readonly kind: "toast";
			readonly level: "success" | "info" | "warning" | "error";
			readonly title: string;
			readonly message: string;
			readonly timeOut: number;
	  }
	| {
			readonly kind: "script-buttons";
			readonly buttons: readonly {
				readonly scriptId: string;
				readonly name: string;
			}[];
	  };

function jsonByteLength(value: unknown): number {
	try {
		const encoded = JSON.stringify(value);
		if (encoded === undefined) return 0;
		return new TextEncoder().encode(encoded).byteLength;
	} catch {
		return MAX_SANDBOX_BRIDGE_JSON_BYTES + 1;
	}
}

export function normalizeOverlayDescriptors(
	value: unknown,
): SandboxOverlayDescriptor[] {
	const list = Array.isArray(value) ? value : [value];
	const out: SandboxOverlayDescriptor[] = [];
	const seen = new Set<string>();
	for (const item of list.slice(0, 16)) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			continue;
		}
		const obj = item as Record<string, unknown>;
		const id = typeof obj.id === "string" ? obj.id.trim().slice(0, 64) : "";
		const label =
			typeof obj.label === "string" ? obj.label.trim().slice(0, 40) : "";
		if (id === "" || label === "" || seen.has(id)) continue;
		seen.add(id);
		const icon =
			typeof obj.icon === "string" && obj.icon.trim() !== ""
				? obj.icon.trim().slice(0, 16)
				: undefined;
		const badge =
			typeof obj.badge === "string" && obj.badge.trim() !== ""
				? obj.badge.trim().slice(0, 16)
				: undefined;
		out.push({
			id,
			label,
			...(icon === undefined ? {} : { icon }),
			...(badge === undefined ? {} : { badge }),
		});
	}
	return out;
}

/** 只认固定形状与体积上限（512 KB JSON）：其它消息一律忽略，不做反射式转发。 */
export function parseFloorSandboxMessage(
	value: unknown,
): FloorSandboxMessage | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const message = value as {
		readonly type?: unknown;
		readonly height?: unknown;
		readonly id?: unknown;
		readonly method?: unknown;
		readonly args?: unknown;
		readonly kind?: unknown;
		readonly target?: unknown;
		readonly reason?: unknown;
		readonly scope?: unknown;
		readonly op?: unknown;
		readonly key?: unknown;
		readonly value?: unknown;
		readonly payload?: unknown;
		readonly scriptName?: unknown;
		readonly message?: unknown;
		readonly code?: unknown;
		readonly mounted?: unknown;
		readonly title?: unknown;
		readonly timeOut?: unknown;
		readonly buttons?: unknown;
	};
	switch (message.type) {
		case "floor:ready":
			return { kind: "ready" };
		case "floor:height": {
			const height = message.height;
			if (typeof height !== "number" || !Number.isFinite(height)) return null;
			if (height < 0 || height > MAX_SANDBOX_HEIGHT) return null;
			return { kind: "height", height: clampSandboxHeight(height) };
		}
		case "floor:bridge": {
			const id = message.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
				return null;
			}
			const method = message.method;
			if (
				typeof method !== "string" ||
				method.length === 0 ||
				method.length > 64
			) {
				return null;
			}
			if (!Array.isArray(message.args) || message.args.length > 8) return null;
			if (jsonByteLength(message.args) > MAX_SANDBOX_BRIDGE_JSON_BYTES) {
				return null;
			}
			return { kind: "bridge", id, method, args: message.args };
		}
		case "floor:violation": {
			if (message.kind !== "bridge" && message.kind !== "network") return null;
			const target = message.target;
			const reason = message.reason;
			if (typeof target !== "string" || typeof reason !== "string") return null;
			return {
				kind: "violation",
				rejection: message.kind,
				target: target.slice(0, MAX_FLOOR_VIOLATION_LENGTH),
				reason: reason.slice(0, MAX_FLOOR_VIOLATION_LENGTH),
			};
		}
		case "floor:storage": {
			if (message.scope !== "local" && message.scope !== "session") return null;
			if (
				message.op !== "set" &&
				message.op !== "remove" &&
				message.op !== "clear"
			) {
				return null;
			}
			if (message.op !== "clear") {
				if (typeof message.key !== "string" || message.key.length === 0) {
					return null;
				}
			}
			if (message.op === "set") {
				if (typeof message.value !== "string") return null;
				if (
					jsonByteLength({ key: message.key, value: message.value }) >
					MAX_SANDBOX_BRIDGE_JSON_BYTES
				) {
					return null;
				}
			}
			return {
				kind: "storage",
				scope: message.scope,
				op: message.op,
				...(typeof message.key === "string" ? { key: message.key } : {}),
				...(typeof message.value === "string" ? { value: message.value } : {}),
			};
		}
		case "floor:storage-flush":
			return { kind: "storage-flush" };
		case "floor:prompts": {
			const id = message.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
				return null;
			}
			if (
				message.op !== "inject" &&
				message.op !== "uninject" &&
				message.op !== "list"
			) {
				return null;
			}
			if (jsonByteLength(message.payload) > MAX_SANDBOX_BRIDGE_JSON_BYTES) {
				return null;
			}
			return {
				kind: "prompts",
				id,
				op: message.op,
				payload: message.payload,
			};
		}
		case "floor:runtime-error": {
			const errMsg = message.message;
			if (typeof errMsg !== "string" || errMsg.trim().length === 0) return null;
			const scriptName =
				typeof message.scriptName === "string"
					? message.scriptName.slice(0, 120)
					: "";
			const code =
				message.code === "security" || message.code === "eval"
					? message.code
					: "script";
			return {
				kind: "runtime-error",
				scriptName,
				message: errMsg.slice(0, MAX_FLOOR_VIOLATION_LENGTH),
				code,
			};
		}
		case "floor:ui-mounted": {
			if (typeof message.mounted !== "boolean") return null;
			return { kind: "ui-mounted", mounted: message.mounted };
		}
		case "floor:crypto": {
			const id = message.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
				return null;
			}
			const payload = message.payload;
			if (
				typeof payload !== "object" ||
				payload === null ||
				Array.isArray(payload) ||
				jsonByteLength(payload) > MAX_SANDBOX_BRIDGE_JSON_BYTES
			) {
				return null;
			}
			const op = (payload as { readonly op?: unknown }).op;
			if (op !== "digest" && op !== "verify") return null;
			return {
				kind: "crypto",
				id,
				payload: payload as SandboxCryptoVerifyPayload,
			};
		}
		case "floor:toast": {
			const msg =
				typeof message.message === "string" ? message.message.trim() : "";
			const title =
				typeof message.title === "string" ? message.title.trim() : "";
			if (msg.length === 0 && title.length === 0) return null;
			const level =
				message.kind === "success" ||
				message.kind === "warning" ||
				message.kind === "error"
					? message.kind
					: "info";
			const rawTimeout =
				typeof message.timeOut === "number" && Number.isFinite(message.timeOut)
					? message.timeOut
					: 3200;
			return {
				kind: "toast",
				level,
				title: title.slice(0, 120),
				message: msg.slice(0, 260),
				timeOut: Math.max(800, Math.min(rawTimeout, 4000)),
			};
		}
		case "floor:script-buttons": {
			if (!Array.isArray(message.buttons)) return null;
			const buttons: { readonly scriptId: string; readonly name: string }[] =
				[];
			const seen = new Set<string>();
			for (const rawBtn of message.buttons.slice(0, 24)) {
				if (
					typeof rawBtn !== "object" ||
					rawBtn === null ||
					Array.isArray(rawBtn)
				) {
					continue;
				}
				const obj = rawBtn as {
					readonly scriptId?: unknown;
					readonly name?: unknown;
				};
				const name =
					typeof obj.name === "string" ? obj.name.trim().slice(0, 48) : "";
				const scriptId =
					typeof obj.scriptId === "string"
						? obj.scriptId.trim().slice(0, 96)
						: "";
				if (name.length === 0) continue;
				const dedupKey = `${scriptId}::${name}`;
				if (seen.has(dedupKey)) continue;
				seen.add(dedupKey);
				buttons.push({ scriptId, name });
			}
			return { kind: "script-buttons", buttons };
		}
		default:
			return null;
	}
}

/** 被体积上限或格式门禁拒收但带合法请求 `id` 的桥/加密/提示词消息，回绝 Promise 避免沙箱永久挂起。 */
export function extractRejectedRequestId(value: unknown): number | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const msg = value as { readonly type?: unknown; readonly id?: unknown };
	if (
		msg.type !== "floor:bridge" &&
		msg.type !== "floor:crypto" &&
		msg.type !== "floor:prompts"
	) {
		return null;
	}
	return typeof msg.id === "number" && Number.isInteger(msg.id) && msg.id >= 1
		? msg.id
		: null;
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
