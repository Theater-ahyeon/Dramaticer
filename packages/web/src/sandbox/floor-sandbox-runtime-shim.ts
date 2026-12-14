import { FLOOR_SANDBOX_UI_PROBE_SHIM } from "./floor-sandbox-ui-probe";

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
		if (data.type === "floor:capture-snapshot") {
			postFrozenSnapshot();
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
		if (data.type === "host:trigger-slash" && typeof data.id === "number") {
			var slashId = data.id;
			var slashCmd = typeof data.command === "string" ? data.command : "";
			var triggerFn =
				typeof window.triggerSlash === "function"
					? window.triggerSlash
					: window.TavernHelper && typeof window.TavernHelper.triggerSlash === "function"
						? window.TavernHelper.triggerSlash
						: null;
			if (!triggerFn) {
				post({
					type: "floor:slash-result",
					id: slashId,
					ok: false,
					error: "当前沙箱未挂载 STScript 执行器（triggerSlash）"
				});
				return;
			}
			Promise.resolve()
				.then(function () {
					return triggerFn(slashCmd);
				})
				.then(
					function (res) {
						post({
							type: "floor:slash-result",
							id: slashId,
							ok: true,
							value: res === undefined || res === null ? "" : String(res)
						});
					},
					function (err) {
						post({
							type: "floor:slash-result",
							id: slashId,
							ok: false,
							error: err && err.message ? String(err.message) : String(err || "STScript 执行失败")
						});
					}
				);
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

${FLOOR_SANDBOX_UI_PROBE_SHIM}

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
		postFrozenSnapshot();
		if (typeof setTimeout === "function") {
			setTimeout(reportVisibleUi, 350);
			setTimeout(postFrozenSnapshot, 400);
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
