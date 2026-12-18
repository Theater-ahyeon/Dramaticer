// 酒馆沙箱垫片：动态 <script> DOM 注入守卫、原卡脚本隔离运行器与经典/模块脚本包装器。
import { rewriteStCompatParentRefs } from "./parent-rewrite.js";

export function buildShimScriptRunnerRuntime(
	scriptsJson: string | null,
): string {
	const guard = String.raw`	// 拦截通过 host.document.createElement("script") + head/body.appendChild 注入的跨帧跳板脚本：
	// 将其包装进与 VirtualParentFunction 一致的虚拟父域（使 host === window 一次完成安装），并加同步注入深度上限防爆栈。
	var CLASSIC_SCRIPT_TYPES = {
		"": 1,
		"text/javascript": 1,
		"application/javascript": 1,
		"application/ecmascript": 1,
		"text/ecmascript": 1,
		"text/jscript": 1,
		"text/livescript": 1,
		"application/x-javascript": 1
	};
	var VIRTUAL_PARENT_SCRIPT_RE = /__stParentShim|\b(?:window|self|globalThis)\s*\.\s*(?:parent|top)\b|\b(?:parent|top)\s*\.\s*(?:document|SillyTavern|TavernHelper|Mvu|window|Function|eval)\b/;
	var dynamicScriptInjectDepth = 0;
	function prepareDynamicInlineScript(node) {
		if (!node || typeof node !== "object") return false;
		if (node.nodeType === 11 && node.childNodes) {
			var anyScript = false;
			for (var f = 0; f < node.childNodes.length; f += 1) {
				if (prepareDynamicInlineScript(node.childNodes[f])) anyScript = true;
			}
			return anyScript;
		}
		if (node.nodeType !== 1 || String(node.tagName || "").toUpperCase() !== "SCRIPT") return false;
		if (node.__stInternalScript) return false;
		if (node.src || (typeof node.getAttribute === "function" && node.getAttribute("src"))) return false;
		var rawType = typeof node.getAttribute === "function" ? node.getAttribute("type") : node.type;
		var normType = String(rawType || "").split(";")[0].trim().toLowerCase();
		if (!CLASSIC_SCRIPT_TYPES[normType]) return false;
		if (dynamicScriptInjectDepth >= 8) {
			try {
				node.type = "application/x-st-blocked-recursion";
				if (typeof node.setAttribute === "function") {
					node.setAttribute("type", "application/x-st-blocked-recursion");
				}
			} catch (_ignored) {}
			return false;
		}
		if (!node.__stWrappedVirtualParent) {
			var code = typeof node.textContent === "string"
				? node.textContent
				: (typeof node.text === "string" ? node.text : "");
			if (code.length > 0 && VIRTUAL_PARENT_SCRIPT_RE.test(code)) {
				node.__stWrappedVirtualParent = true;
				node.textContent =
					"(function (window, self, parent, top, globalThis, location) {\n" +
					code +
					"\n}).call(window.__stParentShim, window.__stParentShim, window.__stParentShim, window.__stParentShim, window.__stParentShim, window.__stParentShim, window.__stParentShim.location);";
			}
		}
		return true;
	}
	function wrapDomScriptInsert(hostObj, methodName, multiArg) {
		if (!hostObj || typeof hostObj[methodName] !== "function") return;
		var original = hostObj[methodName];
		if (original.__stScriptInsertWrapped) return;
		var wrapped = function () {
			var hasDynamicScript = false;
			if (multiArg) {
				for (var idx = 0; idx < arguments.length; idx += 1) {
					if (prepareDynamicInlineScript(arguments[idx])) hasDynamicScript = true;
				}
			} else if (arguments.length > 0) {
				hasDynamicScript = prepareDynamicInlineScript(arguments[0]);
			}
			if (!hasDynamicScript) {
				return original.apply(this, arguments);
			}
			if (dynamicScriptInjectDepth >= 8) {
				return multiArg ? undefined : arguments[0];
			}
			dynamicScriptInjectDepth += 1;
			try {
				return original.apply(this, arguments);
			} finally {
				dynamicScriptInjectDepth -= 1;
			}
		};
		wrapped.__stScriptInsertWrapped = true;
		try {
			hostObj[methodName] = wrapped;
		} catch (_ignored) {}
	}
	if (!window.__stScriptInjectGuardInstalled) {
		window.__stScriptInjectGuardInstalled = true;
		var nodeProto = typeof Node === "function" && Node.prototype ? Node.prototype : null;
		var elementProto = typeof Element === "function" && Element.prototype ? Element.prototype : null;
		if (nodeProto) {
			wrapDomScriptInsert(nodeProto, "appendChild", false);
			wrapDomScriptInsert(nodeProto, "insertBefore", false);
			wrapDomScriptInsert(nodeProto, "replaceChild", false);
		} else if (typeof document !== "undefined") {
			if (document.head) {
				wrapDomScriptInsert(document.head, "appendChild", false);
				wrapDomScriptInsert(document.head, "insertBefore", false);
				wrapDomScriptInsert(document.head, "replaceChild", false);
			}
			if (document.body) {
				wrapDomScriptInsert(document.body, "appendChild", false);
				wrapDomScriptInsert(document.body, "insertBefore", false);
				wrapDomScriptInsert(document.body, "replaceChild", false);
			}
		}
		if (elementProto) {
			wrapDomScriptInsert(elementProto, "append", true);
			wrapDomScriptInsert(elementProto, "prepend", true);
		} else if (typeof document !== "undefined") {
			if (document.head) {
				wrapDomScriptInsert(document.head, "append", true);
				wrapDomScriptInsert(document.head, "prepend", true);
			}
			if (document.body) {
				wrapDomScriptInsert(document.body, "append", true);
				wrapDomScriptInsert(document.body, "prepend", true);
			}
		}
	}`;
	// 常驻宿主的脚本由外部资产队列装载，仅需要动态注入守卫。
	if (scriptsJson === null) return guard;
	return (
		guard +
		String.raw`
	var scripts = ${scriptsJson};
	scripts.forEach(function (entry) {
		if (typeof document !== "undefined" && document.body) {
			var element = document.createElement("script");
			element.__stInternalScript = true;
			if (entry.isModule) {
				element.type = "module";
				element.textContent = entry.content;
				element.addEventListener("error", function (event) {
					reportRuntimeError(entry.name, new Error("模块脚本加载失败"));
					console.error("[st-compat] 模块脚本「" + entry.name + "」加载失败", event);
				});
			} else {
				element.textContent =
					"try {\n\twindow.__stCurrentScriptId = " +
					JSON.stringify(entry.id || entry.name) +
					";\n\twindow.__stCurrentScriptName = " +
					JSON.stringify(entry.name) +
					";\n\t(function (parent, top) {\n\t\treturn (async function () {\n" +
					entry.content +
					"\n\t\t})();\n\t})(window.__stParentShim || window, window.__stParentShim || window).catch(function (error) {\n\t\tif (error && error.name === 'SecurityError' && typeof window.__stReportSecurityError === 'function') {\n\t\t\twindow.__stReportSecurityError(" +
					JSON.stringify(entry.name) +
					", error);\n\t\t} else if (typeof window.__stReportRuntimeError === 'function') {\n\t\t\twindow.__stReportRuntimeError(" +
					JSON.stringify(entry.name) +
					", error);\n\t\t} else {\n\t\t\tconsole.error(" +
					JSON.stringify("[st-compat] 脚本「" + entry.name + "」失败：") +
					" + error);\n\t\t}\n\t});\n} catch (error) {\n\tif (error && error.name === 'SecurityError' && typeof window.__stReportSecurityError === 'function') {\n\t\twindow.__stReportSecurityError(" +
					JSON.stringify(entry.name) +
					", error);\n\t} else if (typeof window.__stReportRuntimeError === 'function') {\n\t\twindow.__stReportRuntimeError(" +
					JSON.stringify(entry.name) +
					", error);\n\t} else {\n\t\tconsole.error(" +
					JSON.stringify("[st-compat] 脚本「" + entry.name + "」无法执行：") +
					" + error);\n\t}\n}";
			}
			document.body.appendChild(element);
			return;
		}
		if (entry.isModule) return;
		try {
			var runner = new Function("parent", "top", "return (async function () {\n" + entry.content + "\n})();");
			Promise.resolve(runner(window.__stParentShim || window, window.__stParentShim || window)).catch(function (error) {
				if (error && error.name === "SecurityError") {
					reportSecurityError(entry.name, error);
				} else {
					reportRuntimeError(entry.name, error);
				}
			});
		} catch (error) {
			if (error && error.name === "SecurityError") {
				reportSecurityError(entry.name, error);
			} else {
				reportRuntimeError(entry.name, error);
			}
		}
	});`
	);
}

/**
 * 包装经典非模块原卡脚本：
 * - 将词法 `parent` / `top` 绑定至安全降级代理 `window.__stParentShim`（不暴露真实宿主窗口，避免只读挂件因读 `parent.document` 崩溃）；
 * - 允许脚本内使用顶层 `await`；
 * - 捕获 `SecurityError` 与运行期异常并回报面板诊断，避免单个脚本拖垮同页其它脚本。
 */
export function wrapStCompatClassicScript(
	scriptName: string,
	content: string,
	scriptId?: string,
): string {
	const nameLiteral = JSON.stringify(scriptName);
	const idLiteral = JSON.stringify(scriptId ?? scriptName);
	const rewritten = rewriteStCompatParentRefs(content);
	return [
		"try {",
		`\twindow.__stCurrentScriptId = ${idLiteral};`,
		`\twindow.__stCurrentScriptName = ${nameLiteral};`,
		"\t(function (parent, top) {",
		"\t\treturn (async function () {",
		rewritten,
		"\t\t})();",
		"\t})(window.__stParentShim || window, window.__stParentShim || window).catch(function (error) {",
		`\t\tif (error && error.name === "SecurityError" && typeof window.__stReportSecurityError === "function") {`,
		`\t\t\twindow.__stReportSecurityError(${nameLiteral}, error);`,
		`\t\t} else if (typeof window.__stReportRuntimeError === "function") {`,
		`\t\t\twindow.__stReportRuntimeError(${nameLiteral}, error);`,
		"\t\t} else {",
		`\t\t\tconsole.error("[st-compat] 脚本「" + ${nameLiteral} + "」失败：" + error);`,
		"\t\t}",
		"\t});",
		"} catch (error) {",
		`\tif (error && error.name === "SecurityError" && typeof window.__stReportSecurityError === "function") {`,
		`\t\twindow.__stReportSecurityError(${nameLiteral}, error);`,
		`\t} else if (typeof window.__stReportRuntimeError === "function") {`,
		`\t\twindow.__stReportRuntimeError(${nameLiteral}, error);`,
		"\t} else {",
		`\t\tconsole.error("[st-compat] 脚本「" + ${nameLiteral} + "」无法执行：" + error);`,
		"\t}",
		"}",
	].join("\n");
}

export function wrapStCompatModuleScript(
	content: string,
	scriptName?: string,
	scriptId?: string,
): string {
	const rewritten = rewriteStCompatParentRefs(content, {
		rewriteBareParentKnownProps: true,
	});
	if (scriptName === undefined && scriptId === undefined) return rewritten;
	const idLiteral = JSON.stringify(scriptId ?? scriptName ?? "card-script");
	const nameLiteral = JSON.stringify(scriptName ?? scriptId ?? "card-script");
	return `window.__stCurrentScriptId = ${idLiteral};\nwindow.__stCurrentScriptName = ${nameLiteral};\n${rewritten}`;
}

/**
 * 识别需要 `<script type="module">` 执行的原卡脚本：
 * 兼容 Vite / Rollup / esbuild 压缩产物中无空格的 `import{...}from"..."`、`import*as x from"..."`、
 * `export{...}` 以及行中分号/花括号后的静态 import/export，同时避免把动态 `import(...)` 误判为静态模块。
 */
const ES_MODULE_IMPORT_EXPORT_RE =
	/(?:^|[;}\n])\s*(?:import(?:\s*(?:\*|\{|["'])|\s+[A-Za-z_$][\w$]*(?:\s*,\s*(?:\*|\{)|\s+from\b))|export(?:\s*(?:\*|\{)|\s+(?:default|const|let|var|function|async\s+function|class)\b))/m;

export function isEsModuleScript(content: string): boolean {
	// 去除单行/多行注释后再匹配，避免注释里出现 `import ... from ...` 造成误判。
	const stripped = content
		.replace(/\/\*[\s\S]*?\*\//g, " ")
		.replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
	return ES_MODULE_IMPORT_EXPORT_RE.test(stripped);
}
