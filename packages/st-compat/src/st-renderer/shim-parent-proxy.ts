// 酒馆沙箱垫片：跨源安全虚拟父窗口代理（__stParentShim）、VirtualParentFunction/eval 与 lodash 防越界守卫。

export function buildShimParentProxyRuntime(): string {
	return String.raw`	// 提供沙箱内安全可读可写父窗口代理（绝不触碰真实跨域父窗口，同时支持读写自定义标记与转发沙箱全局 API）
	var parentStore = Object.create(null);
	var boundWindowMethods = Object.create(null);
	var BOUND_WINDOW_METHOD_NAMES = {
		addEventListener: 1,
		removeEventListener: 1,
		dispatchEvent: 1,
		getComputedStyle: 1,
		matchMedia: 1,
		requestAnimationFrame: 1,
		cancelAnimationFrame: 1,
		requestIdleCallback: 1,
		cancelIdleCallback: 1,
		setTimeout: 1,
		clearTimeout: 1,
		setInterval: 1,
		clearInterval: 1,
		queueMicrotask: 1,
		scrollTo: 1,
		scrollBy: 1,
		scroll: 1,
		focus: 1,
		blur: 1,
		atob: 1,
		btoa: 1,
		fetch: 1,
		structuredClone: 1,
		getSelection: 1
	};
	var PROTECTED_PARENT_KEYS = {
		isVirtualParent: 1,
		__stParentShim: 1,
		parent: 1,
		top: 1,
		window: 1,
		self: 1,
		globalThis: 1,
		frames: 1
	};
	var FORWARDED_WINDOW_GLOBALS = Object.create(null);
	[
		"SillyTavern", "TavernHelper", "Mvu", "tavern_events", "POPUP_TYPE", "POPUP_RESULT",
		"errorCatched", "SlashCommandParser", "SlashCommand", "SlashCommandArgument",
		"SlashCommandNamedArgument", "ARGUMENT_TYPE", "EjsTemplate", "showdown", "Pinia", "VueRouter",
		"__VUE_PROD_DEVTOOLS__", "__VUE_OPTIONS_API__", "__VUE_PROD_HYDRATION_MISMATCH_DETAILS__",
		"power_user", "powerUserSettings", "extension_settings", "chat_metadata",
		"saveChat", "saveChatConditional", "saveChatDebounced",
		"saveSettings", "saveSettingsDebounced", "saveMetadata", "saveMetadataDebounced",
		"reloadCurrentChat", "updateMessageBlock",
		"$", "jQuery", "_", "Vue", "toastr", "z", "Zod",
		"marked", "DOMPurify", "hljs", "Handlebars", "ejs", "YAML", "jsyaml", "moment", "dayjs",
		"localStorage", "sessionStorage", "indexedDB", "IDBKeyRange", "caches", "crypto", "performance",
		"innerWidth", "innerHeight", "outerWidth", "outerHeight", "devicePixelRatio", "screen",
		"scrollX", "scrollY", "pageXOffset", "pageYOffset", "visualViewport", "history", "CSS", "console",
		"Event", "CustomEvent", "MessageEvent", "KeyboardEvent", "MouseEvent", "PointerEvent",
		"MutationObserver", "ResizeObserver", "IntersectionObserver", "PerformanceObserver",
		"Node", "NodeFilter", "TreeWalker", "NodeIterator", "DOMTokenList", "NamedNodeMap", "Attr",
		"CharacterData", "Element", "HTMLElement", "SVGElement", "Document", "DocumentFragment",
		"Text", "Comment", "NodeList", "HTMLCollection", "DOMParser", "XMLSerializer", "Range", "Selection",
		"CSSStyleDeclaration", "CSSRule", "MediaQueryList",
		"URL", "URLSearchParams", "Blob", "File", "FileReader", "FormData", "Headers", "Request", "Response",
		"AbortController", "AbortSignal", "TextEncoder", "TextDecoder", "Image", "Audio", "Option",
		"DecompressionStream", "CompressionStream", "ReadableStream", "WritableStream", "TransformStream",
		"XMLHttpRequest", "WebSocket", "EventSource", "DOMException", "DOMRect", "FileList",
		"HTMLCanvasElement", "HTMLImageElement", "HTMLInputElement", "HTMLTextAreaElement",
		"HTMLButtonElement", "HTMLDivElement", "HTMLIFrameElement", "HTMLStyleElement",
		"HTMLScriptElement", "HTMLAudioElement", "HTMLVideoElement", "SVGSVGElement",
		"HTMLAnchorElement", "HTMLFormElement", "HTMLSelectElement", "HTMLOptionElement",
		"HTMLSpanElement", "HTMLParagraphElement", "HTMLTemplateElement", "HTMLDialogElement",
		"ShadowRoot", "CSSStyleSheet", "FontFace", "Worker", "MessageChannel", "BroadcastChannel",
		"AudioContext", "Notification", "isSecureContext", "origin",
		"DragEvent", "FocusEvent", "InputEvent", "TouchEvent", "WheelEvent", "ClipboardEvent", "StorageEvent", "ErrorEvent",
		"Object", "Array", "Function", "String", "Number", "Boolean", "Symbol", "BigInt", "Math", "Date",
		"RegExp", "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "URIError", "EvalError",
		"Promise", "Map", "Set", "WeakMap", "WeakSet", "Proxy", "Reflect", "JSON", "Intl",
		"ArrayBuffer", "DataView", "Uint8Array", "Int8Array", "Uint16Array", "Int16Array",
		"Uint32Array", "Int32Array", "Float32Array", "Float64Array",
		"isNaN", "isFinite", "parseInt", "parseFloat",
		"encodeURI", "decodeURI", "encodeURIComponent", "decodeURIComponent"
	].concat(Object.keys(api)).forEach(function (key) {
		FORWARDED_WINDOW_GLOBALS[key] = 1;
	});
	// 固化启动时原生窗口方法与垫片 API 引用，防止卡片猴补 window[x] 转发给 window.parent[x] 时引发无限递归爆栈
	var pinnedNativeMethods = Object.create(null);
	Object.keys(BOUND_WINDOW_METHOD_NAMES).forEach(function (methodName) {
		if (typeof window[methodName] === "function") {
			pinnedNativeMethods[methodName] = window[methodName];
		}
	});
	var pinnedPostMessage = typeof window.postMessage === "function" ? window.postMessage : null;
	var parentDispatchDepth = Object.create(null);
	var parentDispatchTotal = 0;
	function guardedParentDispatch(nativeFn, args) {
		var evtObj = args && args[0];
		var evtType = evtObj && typeof evtObj.type === "string" ? evtObj.type : "*";
		var depth = parentDispatchDepth[evtType] || 0;
		if (depth >= 1 || parentDispatchTotal >= 16) return false;
		parentDispatchDepth[evtType] = depth + 1;
		parentDispatchTotal += 1;
		try {
			return nativeFn.apply(window, args);
		} finally {
			parentDispatchDepth[evtType] = depth;
			parentDispatchTotal -= 1;
		}
	}
	var parentFnDepth = Object.create(null);
	var guardedParentFnCache = typeof WeakMap === "function" ? new WeakMap() : null;
	function wrapGuardedParentFn(prop, rawFn) {
		if (typeof rawFn !== "function" || typeof Proxy !== "function") return rawFn;
		var key = String(prop);
		if (guardedParentFnCache) {
			var byProp = guardedParentFnCache.get(rawFn);
			if (byProp && byProp[key]) return byProp[key];
		}
		var wrapped = new Proxy(rawFn, {
			apply: function (fn, thisArg, argList) {
				var depth = parentFnDepth[key] || 0;
				if (depth >= 24) return undefined;
				parentFnDepth[key] = depth + 1;
				try {
					return Reflect.apply(fn, thisArg, argList);
				} finally {
					parentFnDepth[key] = depth;
				}
			}
		});
		if (guardedParentFnCache) {
			var map = guardedParentFnCache.get(rawFn);
			if (!map) {
				map = Object.create(null);
				guardedParentFnCache.set(rawFn, map);
			}
			map[key] = wrapped;
		}
		return wrapped;
	}
	var pinnedApiGlobals = Object.create(null);
	[
		"SillyTavern", "TavernHelper", "Mvu", "tavern_events",
		"saveChat", "saveChatConditional", "saveChatDebounced",
		"saveSettings", "saveSettingsDebounced", "saveMetadata", "saveMetadataDebounced",
		"reloadCurrentChat", "updateMessageBlock", "updateChatMetadata",
		"$", "jQuery", "_", "Vue", "Pinia", "VueRouter", "showdown", "marked", "toastr", "z", "Zod", "YAML", "jsyaml"
	].concat(Object.keys(api)).forEach(function (key) {
		if (window[key] !== undefined) {
			pinnedApiGlobals[key] = window[key];
		}
	});
	var virtualLocation = Object.freeze({
		href: "https://sandbox.local/",
		origin: "https://sandbox.local",
		protocol: "https:",
		host: "sandbox.local",
		hostname: "sandbox.local",
		port: "",
		pathname: "/",
		search: "",
		hash: "",
		assign: function () {},
		replace: function () {},
		reload: function () {},
		toString: function () { return "https://sandbox.local/"; }
	});
	function resolveSafeParentLocation() {
		var loc = typeof location !== "undefined" ? location : window.location;
		if (
			loc &&
			typeof loc.href === "string" &&
			/^https?:\/\//i.test(loc.href) &&
			loc.origin !== "null"
		) {
			return loc;
		}
		return virtualLocation;
	}
	var mirroredToWindow = Object.create(null);
	var mirroredValues = Object.create(null);
	var virtualEvalDepth = 0;
	var NativeFunction = Function;
	var NativeEval = eval;
	function VirtualParentFunction() {
		var args = Array.prototype.slice.call(arguments);
		var body = args.length > 0 ? String(args[args.length - 1]) : "";
		var paramArgs = args.slice(0, -1).map(String);
		var factory = new NativeFunction(
			"window",
			"self",
			"parent",
			"top",
			"globalThis",
			"location",
			"return function (" + paramArgs.join(", ") + ") {\n" + body + "\n};"
		);
		var safeLoc = resolveSafeParentLocation();
		var innerFn = factory(parentProxy, parentProxy, parentProxy, parentProxy, parentProxy, safeLoc);
		return function wrappedParentFn() {
			if (virtualEvalDepth >= 24) return undefined;
			virtualEvalDepth += 1;
			try {
				if (new.target) {
					return Reflect.construct(innerFn, arguments, new.target);
				}
				var recv = (this === undefined || this === null || this === window) ? parentProxy : this;
				return innerFn.apply(recv, arguments);
			} finally {
				virtualEvalDepth -= 1;
			}
		};
	}
	VirtualParentFunction.prototype = NativeFunction.prototype;
	function virtualParentEval(code) {
		if (typeof code !== "string") return code;
		if (virtualEvalDepth >= 24) return undefined;
		virtualEvalDepth += 1;
		try {
			var factory = new NativeFunction(
				"window",
				"self",
				"parent",
				"top",
				"globalThis",
				"location",
				"__stNativeEval",
				"return (function () { var eval = __stNativeEval; return eval(arguments[0]); });"
			);
			var safeLoc = resolveSafeParentLocation();
			return factory(
				parentProxy,
				parentProxy,
				parentProxy,
				parentProxy,
				parentProxy,
				safeLoc,
				NativeEval
			).call(parentProxy, code);
		} finally {
			virtualEvalDepth -= 1;
		}
	}
	function safeLocalPostMessage(message, targetOrigin) {
		try {
			if (pinnedPostMessage !== null) {
				pinnedPostMessage.call(window, message, targetOrigin || "*");
			}
		} catch (_ignored) {}
	}
	function safeBlockedOpen() {
		return null;
	}
	var parentProxy;
	if (typeof Proxy === "function") {
		parentProxy = new Proxy(parentStore, {
			get: function (target, prop) {
				if (prop === "isVirtualParent") return true;
				if (
					prop === "__stParentShim" ||
					prop === "parent" ||
					prop === "top" ||
					prop === "window" ||
					prop === "self" ||
					prop === "globalThis" ||
					prop === "frames"
				) {
					return parentProxy;
				}
				if (prop === "postMessage") return safeLocalPostMessage;
				if (prop === "open") return safeBlockedOpen;
				if (prop === "Function") return VirtualParentFunction;
				if (prop === "eval") return virtualParentEval;
				if (prop === "document") {
					return typeof document !== "undefined" ? document : window.document;
				}
				if (prop === "location") {
					return resolveSafeParentLocation();
				}
				if (prop === "navigator") {
					return typeof navigator !== "undefined" ? navigator : window.navigator;
				}
				if (Object.prototype.hasOwnProperty.call(target, prop)) {
					var stored = target[prop];
					return typeof stored === "function" ? wrapGuardedParentFn(prop, stored) : stored;
				}
				if (typeof prop === "string" && BOUND_WINDOW_METHOD_NAMES[prop]) {
					if (!boundWindowMethods[prop]) {
						var nativeFn = pinnedNativeMethods[prop] || (typeof window[prop] === "function" ? window[prop] : null);
						if (nativeFn !== null) {
							if (prop === "dispatchEvent") {
								boundWindowMethods[prop] = function () {
									return guardedParentDispatch(nativeFn, arguments);
								};
							} else {
								boundWindowMethods[prop] = (function (fn) {
									return function () {
										return fn.apply(window, arguments);
									};
								})(nativeFn);
							}
						}
					}
					return boundWindowMethods[prop];
				}
				if (prop === "frameElement" || prop === "opener") {
					return null;
				}
				if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(pinnedApiGlobals, prop)) {
					return pinnedApiGlobals[prop];
				}
				if (typeof prop === "string" && FORWARDED_WINDOW_GLOBALS[prop]) {
					return window[prop];
				}
				return undefined;
			},
			set: function (target, prop, value) {
				if (typeof prop === "string" && PROTECTED_PARENT_KEYS[prop]) {
					return true;
				}
				target[prop] = value;
				if (prop === "Mvu" && isObject(value)) {
					if (!isObject(value.events)) {
						try { value.events = mvuEvents; } catch (_ignored) {}
					}
					var prevPinnedMvu = pinnedApiGlobals.Mvu;
					pinnedApiGlobals.Mvu = value;
					if (window.Mvu === prevPinnedMvu || window.Mvu === undefined) {
						try {
							window.Mvu = value;
						} catch (_ignored) {}
					}
					return true;
				}
				// 宿主跳板写 host.<PROP> 时同步镜像至同帧 window（仅限非内置且未被卡片单独覆写的键，避免失步与自调用递归）
				if (
					typeof prop === "string" &&
					!BOUND_WINDOW_METHOD_NAMES[prop] &&
					!FORWARDED_WINDOW_GLOBALS[prop] &&
					prop !== "Function" &&
					prop !== "eval" &&
					(!(prop in window) || (mirroredToWindow[prop] && window[prop] === mirroredValues[prop]))
				) {
					try {
						window[prop] = value;
						mirroredToWindow[prop] = 1;
						mirroredValues[prop] = value;
					} catch (_ignored) {}
				}
				return true;
			},
			has: function (target, prop) {
				if (
					typeof prop === "string" &&
					(PROTECTED_PARENT_KEYS[prop] ||
						prop === "document" ||
						prop === "location" ||
						prop === "navigator" ||
						prop === "postMessage" ||
						prop === "open" ||
						prop === "Function" ||
						prop === "eval")
				) {
					return true;
				}
				if (prop === "frameElement" || prop === "opener") return false;
				if (Object.prototype.hasOwnProperty.call(target, prop)) return true;
				if (
					typeof prop === "string" &&
					(BOUND_WINDOW_METHOD_NAMES[prop] || FORWARDED_WINDOW_GLOBALS[prop])
				) {
					return prop in window;
				}
				return false;
			},
			deleteProperty: function (target, prop) {
				if (typeof prop === "string" && PROTECTED_PARENT_KEYS[prop]) {
					return false;
				}
				delete target[prop];
				if (typeof prop === "string" && mirroredToWindow[prop]) {
					delete mirroredToWindow[prop];
					var prevMirrored = mirroredValues[prop];
					delete mirroredValues[prop];
					try {
						if (window[prop] === prevMirrored) delete window[prop];
					} catch (_ignored) {}
				}
				return true;
			}
		});
	} else {
		parentProxy = {
			isVirtualParent: true,
			document: typeof document !== "undefined" ? document : null,
			location: typeof location !== "undefined" ? location : null,
			navigator: typeof navigator !== "undefined" ? navigator : null,
			get localStorage() { return window.localStorage; },
			get sessionStorage() { return window.sessionStorage; },
			get indexedDB() { return window.indexedDB; },
			get $() { return window.$; },
			get jQuery() { return window.jQuery; },
			get _() { return window._; },
			get Vue() { return window.Vue; },
			get z() { return window.z; },
			get Zod() { return window.Zod; },
			get toastr() { return window.toastr; },
			get SillyTavern() { return window.SillyTavern; },
			get TavernHelper() { return window.TavernHelper; },
			get Mvu() { return window.Mvu; },
			get getTavernRegexes() { return window.getTavernRegexes; },
			postMessage: safeLocalPostMessage,
			open: safeBlockedOpen,
			addEventListener: function () {
				return typeof window.addEventListener === "function"
					? window.addEventListener.apply(window, arguments)
					: undefined;
			},
			removeEventListener: function () {
				return typeof window.removeEventListener === "function"
					? window.removeEventListener.apply(window, arguments)
					: undefined;
			},
			dispatchEvent: function () {
				var nativeDispatch = pinnedNativeMethods.dispatchEvent || window.dispatchEvent;
				return typeof nativeDispatch === "function"
					? guardedParentDispatch(nativeDispatch, arguments)
					: false;
			}
		};
		parentProxy.window = parentProxy;
		parentProxy.self = parentProxy;
		parentProxy.parent = parentProxy;
		parentProxy.top = parentProxy;
		parentProxy.__stParentShim = parentProxy;
	}
	window.__stParentShim = parentProxy;
	// 卡片云加载器（如 (0, window.eval)(bundle)）在沙箱内直接执行远端脚本时，
	// 通过虚拟父域 eval 遮蔽 window/parent/top，消除裸 window.parent.document 跨域崩溃（保持不透明源隔离）。
	try {
		window.eval = virtualParentEval;
	} catch (_ignored) {}
	window.__stSafeWin = function (value) {
		return (value === realParent || value === realTop) ? parentProxy : value;
	};
	// 外部 CDN 脚本（如 MagVarUpdate）未被静态改写，调用 _.update(window.parent, ...) 会直触真实跨域父窗口抛 SecurityError；
	// 在本地 lodash 入口按指针身份将真实 parent/top 安全重定向到 parentProxy。
	(function installLodashParentGuard() {
		var lodash = window._;
		if (!lodash || (typeof lodash !== "function" && typeof lodash !== "object") || lodash.__stParentGuardInstalled) {
			return;
		}
		lodash.__stParentGuardInstalled = true;
		var guardedMethods = [
			"update", "updateWith", "set", "setWith", "get", "has", "hasIn", "unset",
			"assign", "assignIn", "merge", "mergeWith", "defaults", "defaultsDeep",
			"extend", "extendWith", "result", "invoke", "at", "pick", "omit"
		];
		for (var m = 0; m < guardedMethods.length; m += 1) {
			var methodName = guardedMethods[m];
			var orig = lodash[methodName];
			if (typeof orig !== "function") continue;
			lodash[methodName] = (function (fn) {
				return function () {
					var changed = false;
					var nextArgs = new Array(arguments.length);
					for (var a = 0; a < arguments.length; a += 1) {
						var arg = arguments[a];
						if (arg === realParent || arg === realTop) {
							nextArgs[a] = parentProxy;
							changed = true;
						} else {
							nextArgs[a] = arg;
						}
					}
					return fn.apply(this, changed ? nextArgs : arguments);
				};
			})(orig);
		}
	})();`;
}
