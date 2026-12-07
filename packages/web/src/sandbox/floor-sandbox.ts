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
		allowDynamicEval: input.allowDynamicEval === true,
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
			...(input.vendorAssets.zodJs
				? [
						{
							kind: "js" as const,
							url: toAbsoluteAssetUrl(
								input.vendorAssets.zodJs,
								localAssetOrigin,
							),
						},
					]
				: []),
			...(input.vendorAssets.yamlJs
				? [
						{
							kind: "js" as const,
							url: toAbsoluteAssetUrl(
								input.vendorAssets.yamlJs,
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

	var postingHeight = false;
	function postHeight() {
		if (postingHeight) return;
		postingHeight = true;
		try {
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
		} finally {
			postingHeight = false;
		}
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

	// 隔离沙箱下的同步预水合 Proxy localStorage / sessionStorage 与轻量异步 IndexedDB 代理
	var IDB_STORAGE_PREFIX = "__st_idb_v1__:";
	function createStorageProxy(scopeName, initialObj) {
		var store = new Map();
		if (initialObj && typeof initialObj === "object") {
			var keys = Object.keys(initialObj);
			for (var i = 0; i < keys.length; i += 1) {
				var initKey = String(keys[i]);
				if (scopeName === "local" && initKey.indexOf(IDB_STORAGE_PREFIX) === 0) {
					continue;
				}
				store.set(initKey, String(initialObj[keys[i]]));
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
				if (scopeName === "local") {
					var toDelete = Array.from(store.keys());
					store.clear();
					for (var idx = 0; idx < toDelete.length; idx += 1) {
						emitOp("remove", toDelete[idx]);
					}
					return;
				}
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

	function createIndexedDbProxy(initialObj) {
		var dbs = new Map();
		var IDB_META_PREFIX = IDB_STORAGE_PREFIX + "meta:";
		var IDB_STORE_PREFIX = IDB_STORAGE_PREFIX + "store:";

		function idbMetaKey(dbName) {
			return IDB_META_PREFIX + encodeURIComponent(dbName);
		}
		function idbStoreKey(dbName, storeName) {
			return IDB_STORE_PREFIX + encodeURIComponent(dbName) + ":" + encodeURIComponent(storeName);
		}
		function makeDomError(name, message) {
			var err = new Error(message || name);
			err.name = name;
			return err;
		}
		function cloneVal(value) {
			if (value === undefined) return undefined;
			try {
				if (typeof structuredClone === "function") return structuredClone(value);
			} catch (_ignored) {}
			return JSON.parse(JSON.stringify(value));
		}
		function keyTypeRank(k) {
			if (typeof k === "number") return 0;
			if (k instanceof Date) return 1;
			if (typeof k === "string") return 2;
			if (Array.isArray(k)) return 3;
			return 4;
		}
		function cmpKeys(a, b) {
			var ra = keyTypeRank(a);
			var rb = keyTypeRank(b);
			if (ra !== rb) return ra < rb ? -1 : 1;
			if (ra === 0) return a === b ? 0 : (a < b ? -1 : 1);
			if (ra === 1) {
				var ta = a.getTime();
				var tb = b.getTime();
				return ta === tb ? 0 : (ta < tb ? -1 : 1);
			}
			if (ra === 2) return a === b ? 0 : (a < b ? -1 : 1);
			if (ra === 3) {
				var len = Math.min(a.length, b.length);
				for (var i = 0; i < len; i += 1) {
					var d = cmpKeys(a[i], b[i]);
					if (d !== 0) return d;
				}
				return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
			}
			var sa = String(a);
			var sb = String(b);
			return sa === sb ? 0 : (sa < sb ? -1 : 1);
		}
		function readKeyPath(obj, keyPath) {
			if (keyPath === null || keyPath === undefined || obj === null || typeof obj !== "object") {
				return undefined;
			}
			if (Array.isArray(keyPath)) {
				var out = [];
				for (var i = 0; i < keyPath.length; i += 1) {
					var v = readKeyPath(obj, keyPath[i]);
					if (v === undefined) return undefined;
					out.push(v);
				}
				return out;
			}
			var parts = String(keyPath).split(".");
			var cur = obj;
			for (var p = 0; p < parts.length; p += 1) {
				if (cur === null || typeof cur !== "object") return undefined;
				cur = cur[parts[p]];
			}
			return cur;
		}
		function writeKeyPath(obj, keyPath, value) {
			if (typeof keyPath !== "string" || obj === null || typeof obj !== "object") return;
			var parts = keyPath.split(".");
			var cur = obj;
			for (var p = 0; p < parts.length - 1; p += 1) {
				var seg = parts[p];
				if (cur[seg] === null || typeof cur[seg] !== "object") cur[seg] = {};
				cur = cur[seg];
			}
			cur[parts[parts.length - 1]] = value;
		}
		function makeKeyRange(lower, upper, lowerOpen, upperOpen) {
			return {
				__isIdbKeyRange: true,
				lower: lower,
				upper: upper,
				lowerOpen: Boolean(lowerOpen),
				upperOpen: Boolean(upperOpen),
				includes: function (key) {
					if (lower !== undefined) {
						var cLow = cmpKeys(key, lower);
						if (cLow < 0 || (lowerOpen && cLow === 0)) return false;
					}
					if (upper !== undefined) {
						var cUp = cmpKeys(key, upper);
						if (cUp > 0 || (upperOpen && cUp === 0)) return false;
					}
					return true;
				}
			};
		}
		var KeyRangeCtor = {
			only: function (val) { return makeKeyRange(val, val, false, false); },
			lowerBound: function (lower, open) { return makeKeyRange(lower, undefined, Boolean(open), true); },
			upperBound: function (upper, open) { return makeKeyRange(undefined, upper, true, Boolean(open)); },
			bound: function (lower, upper, lowerOpen, upperOpen) {
				return makeKeyRange(lower, upper, Boolean(lowerOpen), Boolean(upperOpen));
			}
		};
		function matchesQuery(key, query) {
			if (query === undefined || query === null) return true;
			if (typeof query === "object" && (query.__isIdbKeyRange || typeof query.includes === "function")) {
				return Boolean(query.includes(key));
			}
			return cmpKeys(key, query) === 0;
		}
		function makeStringList(items) {
			var list = items.slice();
			list.contains = function (name) { return list.indexOf(name) >= 0; };
			list.item = function (index) { return index >= 0 && index < list.length ? list[index] : null; };
			return list;
		}
		function attachEventTarget(target) {
			var map = Object.create(null);
			target.addEventListener = function (type, listener) {
				if (typeof listener !== "function") return;
				var arr = map[type] || (map[type] = []);
				if (arr.indexOf(listener) < 0) arr.push(listener);
			};
			target.removeEventListener = function (type, listener) {
				var arr = map[type];
				if (!arr) return;
				var idx = arr.indexOf(listener);
				if (idx >= 0) arr.splice(idx, 1);
			};
			target.dispatchEvent = function (event) {
				var evt = event && typeof event === "object" ? event : { type: String(event) };
				if (!evt.target) evt.target = target;
				var direct = target["on" + evt.type];
				if (typeof direct === "function") direct.call(target, evt);
				var arr = (map[evt.type] || []).slice();
				for (var i = 0; i < arr.length; i += 1) {
					arr[i].call(target, evt);
				}
				return true;
			};
			return target;
		}
		function makeRequest(source, tx) {
			return attachEventTarget({
				result: undefined,
				error: null,
				source: source || null,
				transaction: tx || null,
				readyState: "pending",
				onsuccess: null,
				onerror: null
			});
		}
		function persistMeta(dbRecord) {
			var storesMeta = Object.create(null);
			dbRecord.stores.forEach(function (st, name) {
				storesMeta[name] = {
					keyPath: st.keyPath,
					autoIncrement: st.autoIncrement,
					nextKey: st.nextKey,
					indexes: st.indexes
				};
			});
			post({
				type: "floor:storage",
				scope: "local",
				op: "set",
				key: idbMetaKey(dbRecord.name),
				value: JSON.stringify({
					name: dbRecord.name,
					version: dbRecord.version,
					stores: storesMeta
				})
			});
		}
		function persistStore(dbName, storeRecord) {
			var payload = storeRecord.entries.map(function (entry) {
				return [entry.key, entry.value];
			});
			post({
				type: "floor:storage",
				scope: "local",
				op: "set",
				key: idbStoreKey(dbName, storeRecord.name),
				value: JSON.stringify(payload)
			});
		}
		function hydrateStoreEntries(storeRecord, rawJson) {
			storeRecord.entries = [];
			try {
				var parsed = JSON.parse(rawJson);
				if (Array.isArray(parsed)) {
					for (var i = 0; i < parsed.length; i += 1) {
						var pair = parsed[i];
						if (Array.isArray(pair) && pair.length >= 2) {
							storeRecord.entries.push({ key: pair[0], value: pair[1] });
						}
					}
					storeRecord.entries.sort(function (a, b) { return cmpKeys(a.key, b.key); });
				}
			} catch (_ignored) {}
		}
		function ensureDbRecord(name) {
			var existing = dbs.get(name);
			if (existing) return existing;
			var rec = { name: name, version: 0, stores: new Map() };
			dbs.set(name, rec);
			return rec;
		}
		function hydrateFromSnapshot(snapshot) {
			if (!snapshot || typeof snapshot !== "object") return;
			var keys = Object.keys(snapshot);
			for (var i = 0; i < keys.length; i += 1) {
				var k = keys[i];
				if (k.indexOf(IDB_META_PREFIX) === 0) {
					try {
						var meta = JSON.parse(String(snapshot[k]));
						if (!meta || typeof meta.name !== "string") continue;
						var rec = ensureDbRecord(meta.name);
						rec.version = typeof meta.version === "number" ? meta.version : 1;
						var sMap = meta.stores && typeof meta.stores === "object" ? meta.stores : {};
						Object.keys(sMap).forEach(function (sName) {
							var info = sMap[sName] || {};
							var st = rec.stores.get(sName) || {
								name: sName,
								keyPath: info.keyPath !== undefined ? info.keyPath : null,
								autoIncrement: Boolean(info.autoIncrement),
								nextKey: typeof info.nextKey === "number" ? info.nextKey : 1,
								indexes: info.indexes && typeof info.indexes === "object" ? info.indexes : Object.create(null),
								entries: []
							};
							st.keyPath = info.keyPath !== undefined ? info.keyPath : null;
							st.autoIncrement = Boolean(info.autoIncrement);
							st.nextKey = typeof info.nextKey === "number" ? info.nextKey : st.nextKey;
							st.indexes = info.indexes && typeof info.indexes === "object" ? info.indexes : Object.create(null);
							rec.stores.set(sName, st);
						});
					} catch (_ignored) {}
				}
			}
			for (var j = 0; j < keys.length; j += 1) {
				var sk = keys[j];
				if (sk.indexOf(IDB_STORE_PREFIX) === 0) {
					var rest = sk.slice(IDB_STORE_PREFIX.length);
					var sep = rest.indexOf(":");
					if (sep < 0) continue;
					var dbName = decodeURIComponent(rest.slice(0, sep));
					var storeName = decodeURIComponent(rest.slice(sep + 1));
					var dbRec = ensureDbRecord(dbName);
					var stRec = dbRec.stores.get(storeName);
					if (!stRec) {
						stRec = {
							name: storeName,
							keyPath: null,
							autoIncrement: false,
							nextKey: 1,
							indexes: Object.create(null),
							entries: []
						};
						dbRec.stores.set(storeName, stRec);
					}
					hydrateStoreEntries(stRec, String(snapshot[sk]));
				}
			}
		}
		hydrateFromSnapshot(initialObj);

		function makeTransaction(dbRecord, dbHandle, storeNames, mode) {
			var names = Array.isArray(storeNames) ? storeNames.slice() : [String(storeNames)];
			var pendingCount = 0;
			var finished = false;
			var aborted = false;
			var tx = attachEventTarget({
				db: dbHandle,
				mode: mode || "readonly",
				error: null,
				objectStoreNames: makeStringList(names),
				oncomplete: null,
				onerror: null,
				onabort: null,
				commit: function () { scheduleFinish(); },
				abort: function () {
					if (finished) return;
					aborted = true;
					finished = true;
					Promise.resolve().then(function () {
						tx.dispatchEvent({ type: "abort", target: tx });
					});
				},
				objectStore: function (storeName) {
					if (tx.mode !== "versionchange" && names.indexOf(storeName) < 0) {
						throw makeDomError("NotFoundError", "事务不包含存储对象：" + storeName);
					}
					var stRec = dbRecord.stores.get(storeName);
					if (!stRec) {
						throw makeDomError("NotFoundError", "对象存储不存在：" + storeName);
					}
					return makeObjectStore(dbRecord, stRec, tx);
				}
			});
			function scheduleFinish() {
				if (finished || aborted) return;
				Promise.resolve().then(function () {
					if (finished || aborted || pendingCount > 0) return;
					finished = true;
					tx.dispatchEvent({ type: "complete", target: tx });
				});
			}
			tx.__runOp = function (source, fn) {
				var req = makeRequest(source, tx);
				pendingCount += 1;
				Promise.resolve().then(function () {
					if (aborted) {
						pendingCount -= 1;
						req.readyState = "done";
						req.error = makeDomError("AbortError", "事务已中止");
						req.dispatchEvent({ type: "error", target: req });
						return;
					}
					try {
						var result = fn();
						req.readyState = "done";
						req.result = result;
						req.dispatchEvent({ type: "success", target: req });
					} catch (error) {
						req.readyState = "done";
						req.error = error;
						tx.error = error;
						req.dispatchEvent({ type: "error", target: req });
						tx.dispatchEvent({ type: "error", target: tx });
					} finally {
						pendingCount -= 1;
						if (pendingCount === 0) scheduleFinish();
					}
				});
				return req;
			};
			if (tx.mode !== "versionchange") scheduleFinish();
			return tx;
		}

		function makeObjectStore(dbRecord, stRec, tx) {
			function ensureWritable() {
				if (tx.mode === "readonly") {
					throw makeDomError("ReadOnlyError", "只读事务禁止写入");
				}
			}
			function resolveEntryKey(val, explicitKey) {
				var key = explicitKey;
				if (key === undefined && stRec.keyPath !== null && stRec.keyPath !== undefined) {
					key = readKeyPath(val, stRec.keyPath);
				}
				if (key === undefined && stRec.autoIncrement) {
					key = stRec.nextKey;
					stRec.nextKey += 1;
					if (typeof stRec.keyPath === "string") {
						writeKeyPath(val, stRec.keyPath, key);
					}
					persistMeta(dbRecord);
				} else if (typeof key === "number" && Number.isFinite(key) && key >= stRec.nextKey) {
					stRec.nextKey = Math.floor(key) + 1;
				}
				if (key === undefined) {
					throw makeDomError("DataError", "缺少主键");
				}
				return key;
			}
			function writeRecord(value, explicitKey, failIfExists) {
				ensureWritable();
				var cloned = cloneVal(value);
				var key = resolveEntryKey(cloned, explicitKey);
				var idx = -1;
				for (var i = 0; i < stRec.entries.length; i += 1) {
					if (cmpKeys(stRec.entries[i].key, key) === 0) {
						idx = i;
						break;
					}
				}
				if (idx >= 0) {
					if (failIfExists) {
						throw makeDomError("ConstraintError", "主键已存在");
					}
					stRec.entries[idx] = { key: key, value: cloned };
				} else {
					stRec.entries.push({ key: key, value: cloned });
					stRec.entries.sort(function (a, b) { return cmpKeys(a.key, b.key); });
				}
				persistStore(dbRecord.name, stRec);
				return key;
			}
			function runCursor(sourceObj, items, keysOnly) {
				var req = makeRequest(sourceObj, tx);
				var pos = 0;
				function emitCurrent() {
					Promise.resolve().then(function () {
						if (pos >= items.length) {
							req.readyState = "done";
							req.result = null;
							req.dispatchEvent({ type: "success", target: req });
							return;
						}
						var current = items[pos];
						var cursor = {
							source: sourceObj,
							direction: "next",
							key: current.indexKey !== undefined ? current.indexKey : current.key,
							primaryKey: current.key,
							continue: function () {
								pos += 1;
								emitCurrent();
							},
							advance: function (count) {
								pos += Math.max(1, Number(count) || 1);
								emitCurrent();
							},
							update: function (newVal) {
								return tx.__runOp(sourceObj, function () {
									return writeRecord(newVal, current.key, false);
								});
							},
							delete: function () {
								return tx.__runOp(sourceObj, function () {
									ensureWritable();
									stRec.entries = stRec.entries.filter(function (e) {
										return cmpKeys(e.key, current.key) !== 0;
									});
									persistStore(dbRecord.name, stRec);
									return undefined;
								});
							}
						};
						if (!keysOnly) cursor.value = cloneVal(current.value);
						req.readyState = "done";
						req.result = cursor;
						req.dispatchEvent({ type: "success", target: req });
					});
				}
				emitCurrent();
				return req;
			}
			var storeObj = {
				name: stRec.name,
				keyPath: stRec.keyPath,
				autoIncrement: stRec.autoIncrement,
				transaction: tx,
				get indexNames() { return makeStringList(Object.keys(stRec.indexes)); },
				put: function (value, key) {
					return tx.__runOp(storeObj, function () { return writeRecord(value, key, false); });
				},
				add: function (value, key) {
					return tx.__runOp(storeObj, function () { return writeRecord(value, key, true); });
				},
				get: function (query) {
					return tx.__runOp(storeObj, function () {
						for (var i = 0; i < stRec.entries.length; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								return cloneVal(stRec.entries[i].value);
							}
						}
						return undefined;
					});
				},
				getKey: function (query) {
					return tx.__runOp(storeObj, function () {
						for (var i = 0; i < stRec.entries.length; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								return cloneVal(stRec.entries[i].key);
							}
						}
						return undefined;
					});
				},
				getAll: function (query, count) {
					return tx.__runOp(storeObj, function () {
						var out = [];
						var limit = typeof count === "number" && count >= 0 ? count : Infinity;
						for (var i = 0; i < stRec.entries.length && out.length < limit; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								out.push(cloneVal(stRec.entries[i].value));
							}
						}
						return out;
					});
				},
				getAllKeys: function (query, count) {
					return tx.__runOp(storeObj, function () {
						var out = [];
						var limit = typeof count === "number" && count >= 0 ? count : Infinity;
						for (var i = 0; i < stRec.entries.length && out.length < limit; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								out.push(cloneVal(stRec.entries[i].key));
							}
						}
						return out;
					});
				},
				delete: function (query) {
					return tx.__runOp(storeObj, function () {
						ensureWritable();
						stRec.entries = stRec.entries.filter(function (e) {
							return !matchesQuery(e.key, query);
						});
						persistStore(dbRecord.name, stRec);
						return undefined;
					});
				},
				clear: function () {
					return tx.__runOp(storeObj, function () {
						ensureWritable();
						stRec.entries = [];
						persistStore(dbRecord.name, stRec);
						return undefined;
					});
				},
				count: function (query) {
					return tx.__runOp(storeObj, function () {
						var n = 0;
						for (var i = 0; i < stRec.entries.length; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) n += 1;
						}
						return n;
					});
				},
				openCursor: function (query, direction) {
					var matched = stRec.entries.filter(function (e) { return matchesQuery(e.key, query); });
					if (direction === "prev" || direction === "prevunique") matched = matched.slice().reverse();
					return runCursor(storeObj, matched, false);
				},
				openKeyCursor: function (query, direction) {
					var matched = stRec.entries.filter(function (e) { return matchesQuery(e.key, query); });
					if (direction === "prev" || direction === "prevunique") matched = matched.slice().reverse();
					return runCursor(storeObj, matched, true);
				},
				createIndex: function (name, keyPath, options) {
					stRec.indexes[String(name)] = {
						keyPath: keyPath,
						unique: Boolean(options && options.unique),
						multiEntry: Boolean(options && options.multiEntry)
					};
					persistMeta(dbRecord);
					return storeObj.index(String(name));
				},
				deleteIndex: function (name) {
					delete stRec.indexes[String(name)];
					persistMeta(dbRecord);
				},
				index: function (name) {
					var def = stRec.indexes[String(name)];
					if (!def) throw makeDomError("NotFoundError", "索引不存在：" + name);
					function collectIndexItems(query) {
						var out = [];
						for (var i = 0; i < stRec.entries.length; i += 1) {
							var entry = stRec.entries[i];
							var kVal = readKeyPath(entry.value, def.keyPath);
							if (kVal === undefined) continue;
							if (matchesQuery(kVal, query)) {
								out.push({ key: entry.key, indexKey: kVal, value: entry.value });
							}
						}
						out.sort(function (a, b) { return cmpKeys(a.indexKey, b.indexKey); });
						return out;
					}
					var idxObj = {
						name: String(name),
						objectStore: storeObj,
						keyPath: def.keyPath,
						unique: def.unique,
						multiEntry: def.multiEntry,
						get: function (query) {
							return tx.__runOp(idxObj, function () {
								var list = collectIndexItems(query);
								return list.length > 0 ? cloneVal(list[0].value) : undefined;
							});
						},
						getAll: function (query, count) {
							return tx.__runOp(idxObj, function () {
								var list = collectIndexItems(query);
								var limit = typeof count === "number" && count >= 0 ? count : list.length;
								return list.slice(0, limit).map(function (item) { return cloneVal(item.value); });
							});
						},
						getAllKeys: function (query, count) {
							return tx.__runOp(idxObj, function () {
								var list = collectIndexItems(query);
								var limit = typeof count === "number" && count >= 0 ? count : list.length;
								return list.slice(0, limit).map(function (item) { return cloneVal(item.key); });
							});
						},
						count: function (query) {
							return tx.__runOp(idxObj, function () {
								return collectIndexItems(query).length;
							});
						},
						openCursor: function (query, direction) {
							var list = collectIndexItems(query);
							if (direction === "prev" || direction === "prevunique") list = list.slice().reverse();
							return runCursor(idxObj, list, false);
						}
					};
					return idxObj;
				}
			};
			return storeObj;
		}

		function makeDbHandle(dbRecord) {
			var dbHandle = attachEventTarget({
				name: dbRecord.name,
				get version() { return dbRecord.version; },
				get objectStoreNames() { return makeStringList(Array.from(dbRecord.stores.keys())); },
				createObjectStore: function (name, options) {
					var sName = String(name);
					if (dbRecord.stores.has(sName)) {
						throw makeDomError("ConstraintError", "对象存储已存在：" + sName);
					}
					var stRec = {
						name: sName,
						keyPath: options && options.keyPath !== undefined ? options.keyPath : null,
						autoIncrement: Boolean(options && options.autoIncrement),
						nextKey: 1,
						indexes: Object.create(null),
						entries: []
					};
					dbRecord.stores.set(sName, stRec);
					persistMeta(dbRecord);
					persistStore(dbRecord.name, stRec);
					var tx = makeTransaction(dbRecord, dbHandle, [sName], "versionchange");
					return makeObjectStore(dbRecord, stRec, tx);
				},
				deleteObjectStore: function (name) {
					var sName = String(name);
					if (!dbRecord.stores.has(sName)) {
						throw makeDomError("NotFoundError", "对象存储不存在：" + sName);
					}
					dbRecord.stores.delete(sName);
					persistMeta(dbRecord);
					post({
						type: "floor:storage",
						scope: "local",
						op: "remove",
						key: idbStoreKey(dbRecord.name, sName)
					});
				},
				transaction: function (storeNames, mode) {
					return makeTransaction(dbRecord, dbHandle, storeNames, mode || "readonly");
				},
				close: function () {},
				onversionchange: null,
				onabort: null,
				onerror: null,
				onclose: null
			});
			return dbHandle;
		}

		var factory = {
			open: function (name, version) {
				var dbName = String(name);
				var req = makeRequest(null, null);
				req.onupgradeneeded = null;
				req.onblocked = null;
				Promise.resolve().then(function () {
					var existing = dbs.get(dbName);
					var oldVersion = existing ? existing.version : 0;
					var targetVersion = version === undefined
						? (oldVersion > 0 ? oldVersion : 1)
						: Math.floor(Number(version));
					if (!Number.isFinite(targetVersion) || targetVersion < 1) {
						req.readyState = "done";
						req.error = makeDomError("TypeError", "数据库版本号必须是正整数");
						req.dispatchEvent({ type: "error", target: req });
						return;
					}
					if (oldVersion > 0 && targetVersion < oldVersion) {
						req.readyState = "done";
						req.error = makeDomError("VersionError", "请求版本低于当前数据库版本");
						req.dispatchEvent({ type: "error", target: req });
						return;
					}
					var dbRecord = existing || { name: dbName, version: 0, stores: new Map() };
					dbs.set(dbName, dbRecord);
					var dbHandle = makeDbHandle(dbRecord);
					if (targetVersion > oldVersion) {
						dbRecord.version = targetVersion;
						persistMeta(dbRecord);
						var upgradeTx = makeTransaction(
							dbRecord,
							dbHandle,
							Array.from(dbRecord.stores.keys()),
							"versionchange"
						);
						req.result = dbHandle;
						req.transaction = upgradeTx;
						try {
							req.dispatchEvent({
								type: "upgradeneeded",
								oldVersion: oldVersion,
								newVersion: targetVersion,
								target: req
							});
							persistMeta(dbRecord);
							upgradeTx.commit();
						} catch (error) {
							req.readyState = "done";
							req.error = error;
							req.transaction = null;
							req.dispatchEvent({ type: "error", target: req });
							return;
						}
					}
					req.readyState = "done";
					req.result = dbHandle;
					req.transaction = null;
					req.dispatchEvent({ type: "success", target: req });
				});
				return req;
			},
			deleteDatabase: function (name) {
				var dbName = String(name);
				var req = makeRequest(null, null);
				req.onupgradeneeded = null;
				req.onblocked = null;
				Promise.resolve().then(function () {
					var existing = dbs.get(dbName);
					var oldVersion = existing ? existing.version : 0;
					if (existing) {
						existing.stores.forEach(function (_st, sName) {
							post({
								type: "floor:storage",
								scope: "local",
								op: "remove",
								key: idbStoreKey(dbName, sName)
							});
						});
						dbs.delete(dbName);
					}
					post({
						type: "floor:storage",
						scope: "local",
						op: "remove",
						key: idbMetaKey(dbName)
					});
					req.readyState = "done";
					req.result = undefined;
					req.dispatchEvent({
						type: "success",
						oldVersion: oldVersion,
						newVersion: null,
						target: req
					});
				});
				return req;
			},
			databases: function () {
				var out = [];
				dbs.forEach(function (rec) {
					out.push({ name: rec.name, version: rec.version });
				});
				return Promise.resolve(out);
			},
			cmp: cmpKeys
		};

		function applyExternalOp(payload) {
			if (!payload || typeof payload.key !== "string") return;
			if (payload.key.indexOf(IDB_STORAGE_PREFIX) !== 0) return;
			if (payload.op === "set") {
				var patch = Object.create(null);
				patch[payload.key] = String(payload.value || "");
				hydrateFromSnapshot(patch);
			} else if (payload.op === "remove") {
				if (payload.key.indexOf(IDB_META_PREFIX) === 0) {
					var dbName = decodeURIComponent(payload.key.slice(IDB_META_PREFIX.length));
					dbs.delete(dbName);
				} else if (payload.key.indexOf(IDB_STORE_PREFIX) === 0) {
					var rest = payload.key.slice(IDB_STORE_PREFIX.length);
					var sep = rest.indexOf(":");
					if (sep >= 0) {
						var dName = decodeURIComponent(rest.slice(0, sep));
						var sName = decodeURIComponent(rest.slice(sep + 1));
						var rec = dbs.get(dName);
						if (rec) rec.stores.delete(sName);
					}
				}
			}
		}

		return { factory: factory, KeyRangeCtor: KeyRangeCtor, applyExternalOp: applyExternalOp };
	}

	var localStorageBox = createStorageProxy("local", config.storageSnapshot && config.storageSnapshot.local);
	var sessionStorageBox = createStorageProxy("session", config.storageSnapshot && config.storageSnapshot.session);
	var indexedDbBox = createIndexedDbProxy(config.storageSnapshot && config.storageSnapshot.local);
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
	try {
		Object.defineProperty(window, "indexedDB", {
			configurable: true,
			get: function () { return indexedDbBox.factory; }
		});
	} catch (_ignored) {}
	if (typeof window.IDBKeyRange === "undefined") {
		try {
			window.IDBKeyRange = indexedDbBox.KeyRangeCtor;
		} catch (_ignored) {}
	}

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

	function sandboxRefusalError(target, label) {
		post({
			type: "floor:violation",
			kind: "network",
			target: String(target).slice(0, 500),
			reason: "沙箱仅允许自定义 API 分组联网：" + (label || target)
		});
		return new Error("沙箱拒绝联网请求：" + target);
	}

	function checkAllowedError(url) {
		var info = extractTarget(url);
		if (info.kind === "ignore") return null;
		if (info.kind === "forbidden-local") {
			return sandboxRefusalError(url, info.hostPort);
		}
		if (info.kind === "external") {
			if (allowedApi.has(info.hostPort) || allowedApi.has(info.host)) return null;
		}
		return sandboxRefusalError(url, info.hostPort || info.host);
	}

	function assertAllowed(url) {
		var err = checkAllowedError(url);
		if (err !== null) throw err;
	}

	var nativeFetch = window.fetch;
	window.fetch = function (input) {
		var targetUrl = typeof input === "string" ? input : (input && input.url) || String(input);
		// 拦截常见只读版本探针 /version 返回本地模拟 JSON，避免 about:srcdoc 回落到宿主源触发无意义 CSP 报错
		if (/^\\/version(?:[?#]|$)/.test(String(targetUrl || "").trim())) {
			var versionBody = JSON.stringify({ pkgVersion: "1.12.11", gitBranch: "release" });
			if (typeof Response === "function") {
				return Promise.resolve(new Response(versionBody, {
					status: 200,
					headers: { "Content-Type": "application/json" }
				}));
			}
			return Promise.resolve({
				ok: true,
				status: 200,
				json: function () { return Promise.resolve(JSON.parse(versionBody)); },
				text: function () { return Promise.resolve(versionBody); }
			});
		}
		// 按 Fetch 标准返回 rejected Promise（而非同步 throw），确保调用方 .catch() 可正常处理拒绝且不产生未捕获同步异常
		var err = checkAllowedError(targetUrl);
		if (err !== null) {
			return Promise.reject(err);
		}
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
		if (
			blocked === "" ||
			blocked === "about" ||
			blocked === "inline" ||
			blocked.indexOf("https://sandbox.local/") === 0 ||
			blocked.indexOf("http://sandbox.local/") === 0
		) {
			return;
		}
		post({
			type: "floor:violation",
			kind: "network",
			target: blocked.slice(0, 500),
			reason: String(event.violatedDirective || "CSP").slice(0, 500)
		});
	});
	function classifyRuntimeErrorCode(message, err) {
		var msg = String(message || "");
		if (/unsafe-eval|EvalError|Content Security Policy/i.test(msg)) return "eval";
		if ((err && err.name === "SecurityError") || /SecurityError|Blocked a frame/i.test(msg)) {
			return "security";
		}
		return "script";
	}
	window.addEventListener("error", function (event) {
		var err = event && event.error;
		var msg = (event && event.message) || (err && err.message) || "沙箱脚本运行异常";
		var scriptName = event && event.filename ? String(event.filename) : "";
		post({
			type: "floor:runtime-error",
			scriptName: scriptName.slice(0, 120),
			message: String(msg).slice(0, 500),
			code: classifyRuntimeErrorCode(msg, err)
		});
	});
	window.addEventListener("unhandledrejection", function (event) {
		var reason = event && event.reason;
		var msg = reason && reason.message ? String(reason.message) : String(reason || "未处理的异步异常");
		post({
			type: "floor:runtime-error",
			scriptName: "",
			message: msg.slice(0, 500),
			code: classifyRuntimeErrorCode(msg, reason)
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
			if (
				data.payload.scope === "local" &&
				typeof data.payload.key === "string" &&
				data.payload.key.indexOf(IDB_STORAGE_PREFIX) === 0
			) {
				indexedDbBox.applyExternalOp(data.payload);
				return;
			}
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
	// 防止卡片脚本在 window/document 事件监听中同步重入 dispatchEvent 引发调用栈溢出
	function installDispatchReentrancyGuard(target) {
		if (!target || typeof target.dispatchEvent !== "function") return;
		var nativeDispatch = target.dispatchEvent.bind(target);
		var depthByType = Object.create(null);
		var totalDepth = 0;
		try {
			target.dispatchEvent = function (event) {
				var evtType = event && typeof event.type === "string" ? event.type : "*";
				var depth = depthByType[evtType] || 0;
				if (depth >= 8 || totalDepth >= 24) return false;
				depthByType[evtType] = depth + 1;
				totalDepth += 1;
				try {
					return nativeDispatch(event);
				} finally {
					depthByType[evtType] = depth;
					totalDepth -= 1;
				}
			};
		} catch (_ignored) {}
	}
	installDispatchReentrancyGuard(window);
	installDispatchReentrancyGuard(document);

	var nativeAddEventListener = document.addEventListener.bind(document);
	var deferredReadyCallbacks = [];
	var deferDomContentLoaded = true;
	document.addEventListener = function (type, listener, options) {
		if (type === "DOMContentLoaded" && typeof listener === "function") {
			if (deferDomContentLoaded) {
				deferredReadyCallbacks.push(listener);
				return;
			}
			if (
				document.readyState === "interactive" ||
				document.readyState === "complete"
			) {
				Promise.resolve().then(function () {
					try {
						listener.call(document, new Event("DOMContentLoaded"));
					} catch (error) {
						console.error("[floor-sandbox] DOMContentLoaded 回调失败", error);
					}
				});
				return;
			}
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

	var lastUiMounted = null;
	function hasMountedVisibleUi() {
		var ignoredTags = { SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TEMPLATE: 1 };
		var hostRoot = document.getElementById("st-host-root");
		if (hostRoot) {
			var hostKids = hostRoot.children || [];
			for (var i = 0; i < hostKids.length; i += 1) {
				var el = hostKids[i];
				if (!el || ignoredTags[el.tagName]) continue;
				if (el.getAttribute && el.getAttribute("data-st-virtual-dom") === "true") continue;
				if (el.style && el.style.display === "none") continue;
				return true;
			}
			if (typeof hostRoot.textContent === "string" && hostRoot.textContent.trim().length > 0) {
				return true;
			}
		}
		var bodyKids = document.body ? document.body.children || [] : [];
		for (var j = 0; j < bodyKids.length; j += 1) {
			var child = bodyKids[j];
			if (!child || ignoredTags[child.tagName]) continue;
			if (child.id === "floor-root") continue;
			if (child.getAttribute && child.getAttribute("data-st-virtual-dom") === "true") {
				if (child.id === "sheld") {
					var sheldKids = child.children || [];
					for (var k = 0; k < sheldKids.length; k += 1) {
						var sk = sheldKids[k];
						if (!sk || ignoredTags[sk.tagName]) continue;
						if (sk.id === "chat" && sk.style && sk.style.display !== "none") {
							var chatSub = sk.querySelectorAll ? sk.querySelectorAll(":not([data-st-virtual-dom='true'])") : [];
							for (var c = 0; c < chatSub.length; c += 1) {
								var cs = chatSub[c];
								if (!cs || ignoredTags[cs.tagName]) continue;
								if (cs.style && cs.style.display === "none") continue;
								return true;
							}
							continue;
						}
						if (sk.id === "form_sheld") {
							var formSub = sk.querySelectorAll ? sk.querySelectorAll(":not([data-st-virtual-dom='true'])") : [];
							for (var f = 0; f < formSub.length; f += 1) {
								var fs = formSub[f];
								if (!fs || ignoredTags[fs.tagName]) continue;
								if (fs.style && fs.style.display === "none") continue;
								return true;
							}
							continue;
						}
						if (sk.getAttribute && sk.getAttribute("data-st-virtual-dom") === "true") continue;
						if (sk.style && sk.style.display === "none") continue;
						return true;
					}
				}
				continue;
			}
			if (child.style && child.style.display === "none") continue;
			return true;
		}
		var htmlKids = document.documentElement ? document.documentElement.children || [] : [];
		for (var h = 0; h < htmlKids.length; h += 1) {
			var hk = htmlKids[h];
			if (!hk || hk.tagName === "HEAD" || hk.tagName === "BODY" || ignoredTags[hk.tagName]) continue;
			if (hk.style && hk.style.display === "none") continue;
			if ((hk.children && hk.children.length > 0) || (typeof hk.textContent === "string" && hk.textContent.trim().length > 0)) {
				return true;
			}
		}
		return false;
	}
	function reportVisibleUi() {
		var mounted = hasMountedVisibleUi();
		if (mounted !== lastUiMounted) {
			lastUiMounted = mounted;
			post({ type: "floor:ui-mounted", mounted: mounted });
		}
	}

	var EXECUTABLE_SCRIPT_TYPES = {
		"": 1,
		"text/javascript": 1,
		"application/javascript": 1,
		"application/ecmascript": 1,
		"text/ecmascript": 1,
		"text/jscript": 1,
		"text/livescript": 1,
		"application/x-javascript": 1,
		"text/javascript1.0": 1,
		"text/javascript1.1": 1,
		"text/javascript1.2": 1,
		"text/javascript1.3": 1,
		"text/javascript1.4": 1,
		"text/javascript1.5": 1,
		"module": 1
	};
	function isExecutableScriptType(rawType) {
		var normalized = String(rawType || "").split(";")[0].trim().toLowerCase();
		return Boolean(EXECUTABLE_SCRIPT_TYPES[normalized]);
	}
	function reportInlineScriptError(scriptName, error) {
		var msg = error && error.message ? String(error.message) : String(error || "内联脚本执行失败");
		console.error("[floor-sandbox] 内联脚本执行失败：" + scriptName, error);
		post({
			type: "floor:runtime-error",
			scriptName: String(scriptName || "inline-script").slice(0, 120),
			message: msg.slice(0, 500),
			code: /unsafe-eval|EvalError|Content Security Policy/i.test(msg)
				? "eval"
				: (error && error.name === "SecurityError" ? "security" : "script")
		});
	}

	function runInlineAndReady() {
		if (config.script) {
			try {
				var script = document.createElement("script");
				script.__stInternalScript = true;
				script.textContent = config.script;
				document.body.appendChild(script);
			} catch (error) {
				reportInlineScriptError("bootstrap-script", error);
			}
		}
		if (config.html) {
			var floorRoot = document.getElementById("floor-root");
			var inlineScripts = floorRoot ? floorRoot.querySelectorAll("script") : [];
			for (var scriptIndex = 0; scriptIndex < inlineScripts.length; scriptIndex += 1) {
				var oldScript = inlineScripts[scriptIndex];
				if (!oldScript || !isExecutableScriptType(oldScript.getAttribute("type"))) {
					continue;
				}
				try {
					var nextScript = document.createElement("script");
					nextScript.__stInternalScript = true;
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
				} catch (error) {
					reportInlineScriptError(
						oldScript.id || ("floor-inline#" + (scriptIndex + 1)),
						error
					);
				}
			}
		}
		if (Array.isArray(config.inlineScripts)) {
			for (var inlineIdx = 0; inlineIdx < config.inlineScripts.length; inlineIdx += 1) {
				var inlineEntry = config.inlineScripts[inlineIdx];
				if (!inlineEntry || typeof inlineEntry.content !== "string") continue;
				try {
					var inlineEl = document.createElement("script");
					inlineEl.__stInternalScript = true;
					if (inlineEntry.isModule) inlineEl.type = "module";
					inlineEl.textContent = inlineEntry.content;
					document.body.appendChild(inlineEl);
				} catch (error) {
					reportInlineScriptError(
						inlineEntry.name || inlineEntry.id || ("inline#" + (inlineIdx + 1)),
						error
					);
				}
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
		reportVisibleUi();
		if (typeof setTimeout === "function") {
			setTimeout(reportVisibleUi, 350);
			setTimeout(reportVisibleUi, 1200);
		}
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
		var mutationFlushScheduled = false;
		var flushMutationMetrics = function () {
			mutationFlushScheduled = false;
			postHeight();
			reportVisibleUi();
		};
		new MutationObserver(function () {
			if (mutationFlushScheduled) return;
			mutationFlushScheduled = true;
			if (typeof requestAnimationFrame === "function") {
				requestAnimationFrame(flushMutationMetrics);
			} else {
				Promise.resolve().then(flushMutationMetrics);
			}
		}).observe(document.body, {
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
	  }
	| {
			readonly kind: "runtime-error";
			readonly scriptName: string;
			readonly message: string;
			readonly code: "security" | "eval" | "script";
	  }
	| { readonly kind: "ui-mounted"; readonly mounted: boolean };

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
