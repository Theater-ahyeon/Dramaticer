/** 沙箱内部高度握手、网络拦截、桥接 RPC、事件重入护栏与脚本执行装配片段。 */
export const FLOOR_SANDBOX_HEIGHT_SHIM = `	var postingHeight = false;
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
			var outOfFlowH = 0;
			var stRoot = document.getElementById("st-floor-root");
			if (stRoot && stRoot.children && typeof window.getComputedStyle === "function") {
				for (var fi = 0; fi < stRoot.children.length; fi += 1) {
					var child = stRoot.children[fi];
					if (!child || child.tagName === "STYLE" || child.tagName === "SCRIPT" || child.tagName === "LINK") continue;
					var cs = window.getComputedStyle(child);
					if (cs.display === "none" || cs.visibility === "hidden") continue;
					var cr = typeof child.getBoundingClientRect === "function" ? child.getBoundingClientRect() : null;
					var ch = Math.max(child.scrollHeight || 0, cr ? Math.ceil(cr.bottom) : 0);
					if (cs.position === "fixed" || cs.position === "absolute") {
						var fallbackVp = typeof config.viewportHeightPx === "number" && config.viewportHeightPx > 0 ? Math.round(config.viewportHeightPx * 0.82) : 720;
						ch = Math.max(ch, fallbackVp);
					}
					if (ch > outOfFlowH) outOfFlowH = ch;
				}
			}
			var height = Math.ceil(
				Math.max(
					document.documentElement ? document.documentElement.scrollHeight : 0,
					document.body ? document.body.scrollHeight : 0,
					floorScroll,
					rectHeight,
					outOfFlowH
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
	}`;

export const FLOOR_SANDBOX_RUNTIME_SHIM = `	var allowedApi = new Set(config.allowedApiDomains || []);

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
		if (info.kind === "forbidden-local") return sandboxRefusalError(url, info.hostPort);
		if (info.kind === "external" && (allowedApi.has(info.hostPort) || allowedApi.has(info.host))) {
			return null;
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
			var versionBody = JSON.stringify({ pkgVersion: "1.18.0", gitBranch: "release" });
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
		if (data.type === "floor:viewport" || data.type === "TH_UPDATE_VIEWPORT_HEIGHT") {
			var nextVh = typeof data.vhPx === "number" ? data.vhPx : (typeof data.height === "number" ? data.height / 100 : 0);
			applyViewportHeight(nextVh);
			postHeight();
			return;
		}
		if (data.type === "host:focus-widget" && typeof data.widgetId === "string") {
			var wid = data.widgetId;
			var targetEl = document.getElementById(wid) || document.querySelector('[data-st-widget-id="' + wid.replace(/"/g, "") + '"]');
			if (targetEl) {
				try {
					var rect = typeof targetEl.getBoundingClientRect === "function" ? targetEl.getBoundingClientRect() : null;
					var isTrigger =
						targetEl.tagName === "BUTTON" ||
						targetEl.tagName === "A" ||
						/(?:btn|button|orb|trigger|handle|toggle|fab|icon)/i.test(wid) ||
						(rect !== null && rect.width > 0 && rect.width <= 140 && rect.height > 0 && rect.height <= 140);
					if (isTrigger && typeof targetEl.click === "function") {
						targetEl.click();
					} else if (typeof targetEl.scrollIntoView === "function") {
						targetEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
					}
				} catch (_ignored) {}
			}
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
	if (typeof config.viewportHeightPx === "number") {
		applyViewportHeight(config.viewportHeightPx / 100);
	}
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

	// 预定义 Vue 3 / Pinia 生产编译标志，确保离线 pinia.iife.prod.js 与 vue-router.global.prod.js 零报错初始化
	if (typeof window.__VUE_PROD_DEVTOOLS__ === "undefined") window.__VUE_PROD_DEVTOOLS__ = false;
	if (typeof window.__VUE_OPTIONS_API__ === "undefined") window.__VUE_OPTIONS_API__ = true;
	if (typeof window.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ === "undefined") {
		window.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ = false;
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
	var lastWidgetsSig = "[]";
	var WIDGET_IGNORED_IDS = { "floor-root": 1, "toast-container": 1, "st-toast-container": 1 };
	var WIDGET_IGNORED_ID_RE = /(?:svg-?filter|lightbox|backdrop|cg-root|mask|overlay-bg|modal-bg|^wxhl\d+-root$)/i;
	function hasVisibleNonVirtualDescendant(container, ignoredTags) {
		var sub = container.querySelectorAll ? container.querySelectorAll(":not([data-st-virtual-dom='true'])") : [];
		for (var i = 0; i < sub.length; i += 1) {
			var node = sub[i];
			if (!node || ignoredTags[node.tagName]) continue;
			if (node.style && node.style.display === "none") continue;
			return true;
		}
		return false;
	}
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
			if (!child || ignoredTags[child.tagName] || WIDGET_IGNORED_IDS[child.id]) continue;
			if (child.getAttribute && child.getAttribute("data-st-virtual-dom") === "true") {
				if (child.id === "sheld") {
					var sheldKids = child.children || [];
					for (var k = 0; k < sheldKids.length; k += 1) {
						var sk = sheldKids[k];
						if (!sk || ignoredTags[sk.tagName]) continue;
						if (sk.id === "chat" && sk.style && sk.style.display !== "none") {
							if (hasVisibleNonVirtualDescendant(sk, ignoredTags)) return true;
							continue;
						}
						if (sk.id === "form_sheld") {
							if (hasVisibleNonVirtualDescendant(sk, ignoredTags)) return true;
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
	function inferWidgetLabel(el, fallbackId) {
		var raw =
			(el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("data-label"))) ||
			"";
		if (!raw && typeof el.querySelector === "function") {
			var heading = el.querySelector("h1,h2,h3,.title,[class*='title'],[class*='header']");
			if (heading && typeof heading.textContent === "string") raw = heading.textContent;
		}
		if (!raw && typeof el.textContent === "string") {
			raw = el.textContent;
		}
		var cleaned = String(raw || "").replace(/[\\r\\n\\t]+/g, " ").replace(/\\s{2,}/g, " ").trim();
		cleaned = cleaned.replace(/[（(][^）)]{4,}[）)]/g, "").trim();
		if (cleaned.length >= 1 && cleaned.length <= 12) return cleaned;
		if (cleaned.length > 12) {
			var firstToken = cleaned.split(/[|·\\-–—•:：]/)[0].trim();
			if (firstToken.length >= 1 && firstToken.length <= 12) return firstToken;
		}
		var idLower = String(fallbackId || "").toLowerCase();
		if (idLower.indexOf("forum") >= 0) return "论坛";
		if (idLower.indexOf("mobile") >= 0 || idLower.indexOf("phone") >= 0) return "手机";
		if (idLower.indexOf("dock") >= 0) return "扩展面板";
		if (idLower.indexOf("terminal") >= 0 || idLower.indexOf("panel") >= 0) return "控制面板";
		return "原卡浮件";
	}
	function collectFloatingWidgets() {
		var ignoredTags = { SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TEMPLATE: 1, SVG: 1 };
		var candidates = [];
		var bodyKids = document.body ? document.body.children || [] : [];
		for (var i = 0; i < bodyKids.length; i += 1) {
			var child = bodyKids[i];
			if (!child || ignoredTags[child.tagName] || WIDGET_IGNORED_IDS[child.id]) continue;
			if (child.getAttribute && child.getAttribute("data-st-virtual-dom") === "true") {
				if (child.id === "sheld") {
					var sheldKids = child.children || [];
					for (var k = 0; k < sheldKids.length; k += 1) {
						var sk = sheldKids[k];
						if (!sk || ignoredTags[sk.tagName] || sk.id === "chat" || sk.id === "form_sheld") continue;
						if (sk.getAttribute && sk.getAttribute("data-st-virtual-dom") === "true") continue;
						candidates.push(sk);
					}
				}
				continue;
			}
			candidates.push(child);
		}
		var widgets = [];
		var seen = Object.create(null);
		for (var c = 0; c < candidates.length && widgets.length < 6; c += 1) {
			var node = candidates[c];
			if (node.style && (node.style.display === "none" || node.style.visibility === "hidden" || node.style.opacity === "0")) continue;
			if (typeof window.getComputedStyle === "function") {
				try {
					var cs = window.getComputedStyle(node);
					if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0" || cs.pointerEvents === "none") continue;
				} catch (_ignored) {}
			}
			var wid = node.id || (node.getAttribute && node.getAttribute("data-st-widget-id")) || ("st-widget-" + (c + 1));
			if (WIDGET_IGNORED_ID_RE.test(wid)) continue;
			if (!node.id && node.setAttribute) {
				try { node.setAttribute("data-st-widget-id", wid); } catch (_ignored) {}
			}
			if (seen[wid]) continue;
			seen[wid] = 1;
			var label = inferWidgetLabel(node, wid);
			if (label === "原卡浮件" && !/(?:btn|orb|handle|dock|panel|terminal|mobile|phone|forum)/i.test(wid)) continue;
			var badgeEl = typeof node.querySelector === "function" ? node.querySelector(".badge,[class*='badge'],[class*='count']") : null;
			var badge = badgeEl && typeof badgeEl.textContent === "string" ? badgeEl.textContent.trim().slice(0, 8) : "";
			widgets.push(badge ? { id: wid, label: label, badge: badge } : { id: wid, label: label });
		}
		return widgets;
	}
	function reportVisibleUi() {
		if (typeof window.__stRevealChatUi === "function") {
			try { window.__stRevealChatUi(); } catch (_ignored) {}
		}
		var mounted = hasMountedVisibleUi();
		if (mounted !== lastUiMounted) {
			lastUiMounted = mounted;
			post({ type: "floor:ui-mounted", mounted: mounted });
		}
		var widgets = collectFloatingWidgets();
		var wSig = JSON.stringify(widgets);
		if (wSig !== lastWidgetsSig) {
			lastWidgetsSig = wSig;
			post({ type: "floor:floating-widgets", widgets: widgets });
		}
	}

	var EXECUTABLE_SCRIPT_TYPES = {
		"": 1, "text/javascript": 1, "application/javascript": 1, "application/ecmascript": 1,
		"text/ecmascript": 1, "text/jscript": 1, "text/livescript": 1, "application/x-javascript": 1,
		"text/javascript1.0": 1, "text/javascript1.1": 1, "text/javascript1.2": 1,
		"text/javascript1.3": 1, "text/javascript1.4": 1, "text/javascript1.5": 1, "module": 1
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
		// 兼容旧版酒馆卡直接调用 marked(md) 以及新版 marked.parse(md)
		if (
			window.marked &&
			typeof window.marked === "object" &&
			typeof window.marked.parse === "function"
		) {
			var markedApi = window.marked;
			var callableMarked = function (src, opt) {
				return markedApi.parse(src, opt);
			};
			try {
				Object.assign(callableMarked, markedApi);
				window.marked = callableMarked;
			} catch (_ignored) {}
		}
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
				if (oldScript.getAttribute("data-st-vendor-preloaded") === "true") {
					try {
						oldScript.dispatchEvent(new Event("load"));
					} catch (_ignored) {}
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
	window.addEventListener("resize", postHeight);`;
