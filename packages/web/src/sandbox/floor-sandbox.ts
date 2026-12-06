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
	MAX_SANDBOX_HEIGHT,
	MIN_SANDBOX_HEIGHT,
	clampSandboxHeight,
} from "./sandbox";

/** iframe 只能用 allow-scripts；没有 allow-same-origin 才是不同源。 */
export const FLOOR_SANDBOX_ATTRIBUTES = "allow-scripts";

/** 父页面与楼层沙箱交换的文本上限与结构化 JSON 桥载荷上限。 */
export const MAX_FLOOR_BRIDGE_TEXT = 16_384;
export const MAX_SANDBOX_BRIDGE_JSON_BYTES = 512 * 1024;
export const MAX_FLOOR_VIOLATION_LENGTH = 500;

export const FLOOR_THEME_VARIABLES = [
	"--bg",
	"--bg2",
	"--sheet",
	"--paper",
	"--raise",
	"--field",
	"--ink",
	"--muted",
	"--slate",
	"--line",
	"--line-strong",
	"--soft",
	"--cinnabar",
	"--cinnabar-ink",
	"--cinnabar-wash",
	"--ok",
	"--bad",
	"--gold",
	"--gold-ink",
	"--teal",
	"--accent",
	"--accent-soft",
	"--f-display",
	"--f-prose",
	"--f-ui",
	"--f-data",
	"--lh-prose",
	"--t-base",
] as const;

export interface FloorSandboxTheme {
	/** 父页面的 `data-theme`；跟随系统时为空，由 iframe 的媒体查询决定。 */
	readonly dataTheme: string | null;
	readonly variables: Readonly<Record<string, string>>;
}

/** 把主界面的 CSS 变量抄进沙箱；主题切换时父页面再推一次。 */
export function readFloorSandboxTheme(): FloorSandboxTheme {
	const root = document.documentElement;
	const style = getComputedStyle(root);
	const variables: Record<string, string> = {};
	for (const name of FLOOR_THEME_VARIABLES) {
		const value = style.getPropertyValue(name).trim();
		if (value.length > 0) variables[name] = value;
	}
	if (variables["--paper"] === undefined) {
		const paper = variables["--sheet"] ?? variables["--bg"];
		if (paper !== undefined) variables["--paper"] = paper;
	}
	return { dataTheme: root.dataset.theme ?? null, variables };
}

export interface FloorSandboxDocumentInput {
	readonly html: string;
	readonly script: string | null;
	readonly style: string | null;
	readonly allowedDomainGroups?: SandboxDomainGroups;
	/** 兼容旧单组传参；未传分组时安全收口到 `media`（绝不开放 `connect-src`）。 */
	readonly allowedDomains?: readonly string[];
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
	});
	const externalAssets: SandboxAssetLinkView[] = [];
	if (input.vendorAssets) {
		externalAssets.push(
			{
				kind: "css",
				url: toAbsoluteAssetUrl(input.vendorAssets.toastrCss, localAssetOrigin),
			},
			{
				kind: "js",
				url: toAbsoluteAssetUrl(input.vendorAssets.jqueryJs, localAssetOrigin),
			},
			{
				kind: "js",
				url: toAbsoluteAssetUrl(input.vendorAssets.lodashJs, localAssetOrigin),
			},
			{
				kind: "js",
				url: toAbsoluteAssetUrl(input.vendorAssets.toastrJs, localAssetOrigin),
			},
			...(input.vendorAssets.vueJs
				? [
						{
							kind: "js" as const,
							url: toAbsoluteAssetUrl(
								input.vendorAssets.vueJs,
								localAssetOrigin,
							),
						},
					]
				: []),
		);
	}
	for (const asset of input.externalAssets ?? []) {
		externalAssets.push({
			kind: asset.kind,
			url: toAbsoluteAssetUrl(asset.url, localAssetOrigin),
		});
	}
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
html { color-scheme: light; }
html[data-theme="dark"] { color-scheme: dark; }
@media (prefers-color-scheme: dark) {
	html:not([data-theme="light"]) { color-scheme: dark; }
}
html, body { margin: 0; padding: 0; background: transparent; }
body {
	color: var(--ink, #211d18);
	font: 18px / var(--lh-prose, 1.9) var(--f-prose, "Source Han Serif SC", serif);
}
img { max-width: 100%; height: auto; }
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

	function applyTheme(theme) {
		if (!theme) return;
		if (theme.dataTheme) root.setAttribute("data-theme", theme.dataTheme);
		else root.removeAttribute("data-theme");
		var variables = theme.variables || {};
		for (var name in variables) {
			root.style.setProperty(name, variables[name]);
		}
	}

	function postHeight() {
		var floorEl = document.getElementById("floor-root");
		var rectHeight =
			floorEl && typeof floorEl.getBoundingClientRect === "function"
				? Math.ceil(floorEl.getBoundingClientRect().height)
				: 0;
		var floorScroll = floorEl && typeof floorEl.scrollHeight === "number" ? floorEl.scrollHeight : 0;
		var height = Math.ceil(
			Math.max(
				document.documentElement ? document.documentElement.scrollHeight : 0,
				document.body ? document.body.scrollHeight : 0,
				floorScroll,
				rectHeight
			)
		);
		post({ type: "floor:height", height: height });
	}
	function scheduleHeights() {
		postHeight();
		if (typeof requestAnimationFrame === "function") {
			requestAnimationFrame(postHeight);
		}
		if (typeof setTimeout === "function") {
			setTimeout(postHeight, 120);
			setTimeout(postHeight, 450);
		}
	}

	// 隔离沙箱下的同步预水合 Proxy localStorage / sessionStorage
	function createStorageProxy(scopeName, initialObj) {
		var store = new Map();
		if (initialObj && typeof initialObj === "object") {
			var keys = Object.keys(initialObj);
			for (var i = 0; i < keys.length; i += 1) {
				store.set(String(keys[i]), String(initialObj[keys[i]]));
			}
		}
		var emitOp = function (op, key, value) {
			post({
				type: "floor:storage",
				scope: scopeName,
				op: op,
				key: key,
				value: value
			});
		};
		var methods = {
			getItem: function (key) {
				var k = String(key);
				return store.has(k) ? store.get(k) : null;
			},
			setItem: function (key, value) {
				var k = String(key);
				var v = String(value);
				store.set(k, v);
				emitOp("set", k, v);
			},
			removeItem: function (key) {
				var k = String(key);
				store.delete(k);
				emitOp("remove", k);
			},
			clear: function () {
				store.clear();
				emitOp("clear");
			},
			key: function (index) {
				var idx = Number(index);
				if (!Number.isInteger(idx) || idx < 0 || idx >= store.size) return null;
				return Array.from(store.keys())[idx] || null;
			}
		};
		var target = Object.create(null);
		var proxy = new Proxy(target, {
			get: function (_t, prop) {
				if (prop === "length") return store.size;
				if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(methods, prop)) {
					return methods[prop];
				}
				if (typeof prop === "string") {
					return store.has(prop) ? store.get(prop) : undefined;
				}
				return undefined;
			},
			set: function (_t, prop, value) {
				if (typeof prop === "string") {
					if (prop === "length" || Object.prototype.hasOwnProperty.call(methods, prop)) {
						return false;
					}
					var v = String(value);
					store.set(prop, v);
					emitOp("set", prop, v);
					return true;
				}
				return false;
			},
			deleteProperty: function (_t, prop) {
				if (typeof prop === "string" && store.has(prop)) {
					store.delete(prop);
					emitOp("remove", prop);
				}
				return true;
			},
			has: function (_t, prop) {
				return typeof prop === "string" && (store.has(prop) || prop === "length" || Object.prototype.hasOwnProperty.call(methods, prop));
			},
			ownKeys: function () {
				return Array.from(store.keys());
			},
			getOwnPropertyDescriptor: function (_t, prop) {
				if (typeof prop === "string" && store.has(prop)) {
					return {
						enumerable: true,
						configurable: true,
						writable: true,
						value: store.get(prop)
					};
				}
				return undefined;
			}
		});
		return { proxy: proxy, store: store };
	}

	var localStorageBox = createStorageProxy("local", config.storageSnapshot && config.storageSnapshot.local);
	var sessionStorageBox = createStorageProxy("session", config.storageSnapshot && config.storageSnapshot.session);
	try {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			get: function () { return localStorageBox.proxy; }
		});
	} catch (_ignored) {}
	try {
		Object.defineProperty(window, "sessionStorage", {
			configurable: true,
			get: function () { return sessionStorageBox.proxy; }
		});
	} catch (_ignored) {}

	window.addEventListener("pagehide", function () {
		post({ type: "floor:storage-flush" });
	});

	var allowedApi = new Set(config.allowedApiDomains || []);

	function extractTarget(rawInput) {
		var text = String(rawInput === undefined || rawInput === null ? "" : rawInput).trim();
		if (text === "") return { kind: "ignore", hostPort: "", host: "" };
		if (/^(?:about|data|blob):/i.test(text)) {
			return { kind: "ignore", hostPort: "", host: "" };
		}
		// 仅协议相对 //host 与显式 scheme URL 属于外部请求；about:srcdoc 下相对路径不再误报。
		if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) && !text.startsWith("//")) {
			if (text.startsWith("/api/") || text === "/api" || text.startsWith("/sandbox-assets/")) {
				return { kind: "forbidden-local", hostPort: text, host: "" };
			}
			return { kind: "ignore", hostPort: "", host: "" };
		}
		try {
			var parsed = new URL(text.startsWith("//") ? "https:" + text : text);
			if (parsed.pathname.indexOf("/sandbox-assets/") === 0) {
				return { kind: "forbidden-local", hostPort: parsed.host.toLowerCase(), host: parsed.hostname.toLowerCase() };
			}
			var hostname = parsed.hostname.toLowerCase().replace(/\\.$/, "");
			var hostPort = parsed.port ? hostname + ":" + parsed.port : hostname;
			return { kind: "external", hostPort: hostPort, host: hostname };
		} catch (_err) {
			return { kind: "invalid", hostPort: text, host: "" };
		}
	}

	function sandboxRefusal(target, label) {
		post({
			type: "floor:violation",
			kind: "network",
			target: String(target).slice(0, 500),
			reason: "沙箱仅允许自定义 API 分组联网：" + (label || target)
		});
		throw new Error("沙箱拒绝联网请求：" + target);
	}

	function assertAllowed(url) {
		var info = extractTarget(url);
		if (info.kind === "ignore") return;
		if (info.kind === "forbidden-local") {
			sandboxRefusal(url, info.hostPort);
		}
		if (info.kind === "external") {
			if (allowedApi.has(info.hostPort) || allowedApi.has(info.host)) return;
		}
		sandboxRefusal(url, info.hostPort || info.host);
	}

	var nativeFetch = window.fetch;
	window.fetch = function (input) {
		assertAllowed(
			typeof input === "string" ? input : (input && input.url) || String(input)
		);
		return nativeFetch.apply(this, arguments);
	};
	var nativeOpen = XMLHttpRequest.prototype.open;
	XMLHttpRequest.prototype.open = function (_method, url) {
		assertAllowed(url);
		return nativeOpen.apply(this, arguments);
	};
	var NativeWebSocket = window.WebSocket;
	window.WebSocket = function (url, protocols) {
		assertAllowed(url);
		return protocols === undefined
			? new NativeWebSocket(url)
			: new NativeWebSocket(url, protocols);
	};
	window.WebSocket.prototype = NativeWebSocket.prototype;
	document.addEventListener("securitypolicyviolation", function (event) {
		var blocked = String(event.blockedURI || "");
		if (blocked === "" || blocked === "about" || blocked === "inline") return;
		post({
			type: "floor:violation",
			kind: "network",
			target: blocked.slice(0, 500),
			reason: String(event.violatedDirective || "CSP").slice(0, 500)
		});
	});

	function call(method, args) {
		return new Promise(function (resolve, reject) {
			var id = nextId++;
			pending.set(id, { resolve: resolve, reject: reject });
			post({ type: "floor:bridge", id: id, method: method, args: args });
		});
	}

	var bridge = Object.create(null);
	config.bridge.forEach(function (name) {
		bridge[name] = function (value) {
			return call(name, [value]);
		};
	});
	Object.freeze(bridge);
	window.dramaticerBridge = bridge;

	function callPrompts(op, payload) {
		return new Promise(function (resolve, reject) {
			var id = nextId++;
			pending.set(id, { resolve: resolve, reject: reject });
			post({ type: "floor:prompts", id: id, op: op, payload: payload });
		});
	}
	window.dramaticerSandboxPrompts = Object.freeze({
		inject: function (payload) { return callPrompts("inject", payload); },
		uninject: function (payload) { return callPrompts("uninject", payload); },
		list: function () { return callPrompts("list", {}); }
	});

	window.addEventListener("message", function (event) {
		if (event.source !== parent) return;
		var data = event.data;
		if (!data || typeof data !== "object") return;
		if (data.type === "floor:measure") {
			scheduleHeights();
			return;
		}
		if (data.type === "floor:bridge-result") {
			var entry = pending.get(data.id);
			if (entry === undefined) return;
			pending.delete(data.id);
			if (data.ok) entry.resolve(data.value);
			else entry.reject(new Error(data.error || "沙箱调用被拒绝"));
			return;
		}
		if (data.type === "floor:theme") {
			applyTheme(data.theme);
			postHeight();
			return;
		}
		if (data.type === "sandbox:event" && data.event === "storage:updated" && data.payload) {
			var box = data.payload.scope === "session" ? sessionStorageBox : localStorageBox;
			if (data.payload.op === "set" && typeof data.payload.key === "string") {
				box.store.set(data.payload.key, String(data.payload.value || ""));
			} else if (data.payload.op === "remove" && typeof data.payload.key === "string") {
				box.store.delete(data.payload.key);
			} else if (data.payload.op === "clear") {
				box.store.clear();
			}
		}
	});

	applyTheme(config.theme);
	if (config.style) {
		var style = document.createElement("style");
		style.textContent = config.style;
		document.head.appendChild(style);
	}
	var nativeAddEventListener = document.addEventListener.bind(document);
	var deferredReadyCallbacks = [];
	var deferDomContentLoaded = true;
	document.addEventListener = function (type, listener, options) {
		if (
			deferDomContentLoaded &&
			type === "DOMContentLoaded" &&
			typeof listener === "function"
		) {
			deferredReadyCallbacks.push(listener);
			return;
		}
		return nativeAddEventListener(type, listener, options);
	};

	if (config.html) {
		document.getElementById("floor-root").innerHTML = config.html;
	}

	var loadPromises = [];
	var assets = Array.isArray(config.externalAssets) ? config.externalAssets : [];
	for (var assetIndex = 0; assetIndex < assets.length; assetIndex += 1) {
		(function (asset) {
			if (asset.kind === "css") {
				var link = document.createElement("link");
				link.rel = "stylesheet";
				link.href = asset.url;
				link.crossOrigin = "anonymous";
				document.head.appendChild(link);
				return;
			}
			var extScript = document.createElement("script");
			extScript.async = false;
			extScript.crossOrigin = "anonymous";
			if (asset.kind === "mjs") extScript.type = "module";
			extScript.src = asset.url;
			loadPromises.push(
				new Promise(function (resolve) {
					extScript.addEventListener("load", resolve);
					extScript.addEventListener("error", resolve);
				})
			);
			document.body.appendChild(extScript);
		})(assets[assetIndex]);
	}

	function runInlineAndReady() {
		if (config.script) {
			var script = document.createElement("script");
			script.textContent = config.script;
			document.body.appendChild(script);
		}
		if (config.html) {
			var floorRoot = document.getElementById("floor-root");
			var inlineScripts = floorRoot ? floorRoot.querySelectorAll("script") : [];
			for (var scriptIndex = 0; scriptIndex < inlineScripts.length; scriptIndex += 1) {
				var oldScript = inlineScripts[scriptIndex];
				var nextScript = document.createElement("script");
				for (var attrIndex = 0; attrIndex < oldScript.attributes.length; attrIndex += 1) {
					var attr = oldScript.attributes[attrIndex];
					nextScript.setAttribute(attr.name, attr.value);
				}
				if (oldScript.src) {
					nextScript.async = false;
					nextScript.crossOrigin = "anonymous";
				} else {
					nextScript.textContent = oldScript.textContent || "";
				}
				if (oldScript.parentNode) {
					oldScript.parentNode.replaceChild(nextScript, oldScript);
				}
			}
		}
		if (Array.isArray(config.inlineScripts)) {
			for (var inlineIdx = 0; inlineIdx < config.inlineScripts.length; inlineIdx += 1) {
				var inlineEntry = config.inlineScripts[inlineIdx];
				if (!inlineEntry || typeof inlineEntry.content !== "string") continue;
				var inlineEl = document.createElement("script");
				if (inlineEntry.isModule) inlineEl.type = "module";
				inlineEl.textContent = inlineEntry.content;
				document.body.appendChild(inlineEl);
			}
		}
		deferDomContentLoaded = false;
		for (var readyIndex = 0; readyIndex < deferredReadyCallbacks.length; readyIndex += 1) {
			try {
				deferredReadyCallbacks[readyIndex].call(document, new Event("DOMContentLoaded"));
			} catch (error) {
				console.error("[floor-sandbox] DOMContentLoaded 回调失败", error);
			}
		}
		scheduleHeights();
		post({ type: "floor:ready" });
	}

	if (loadPromises.length === 0) {
		runInlineAndReady();
	} else {
		Promise.allSettled(loadPromises).then(runInlineAndReady);
	}

	if (typeof ResizeObserver === "function") {
		var ro = new ResizeObserver(postHeight);
		ro.observe(document.documentElement);
		if (document.body) ro.observe(document.body);
		var initialFloorRoot = document.getElementById("floor-root");
		if (initialFloorRoot) ro.observe(initialFloorRoot);
	}
	if (typeof MutationObserver === "function") {
		new MutationObserver(postHeight).observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			characterData: true
		});
	}
	document.addEventListener("load", postHeight, true);
	window.addEventListener("load", scheduleHeights);
	window.addEventListener("resize", postHeight);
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
		default:
			return null;
	}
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
