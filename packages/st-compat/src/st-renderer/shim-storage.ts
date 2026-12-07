// 酒馆沙箱垫片：引导状态、基础工具、安全/运行错误上报、桥接通信与 MVU 变量读写（I16 / 只读 $native）。

export function buildShimStorageRuntime(bootstrapJson: string): string {
	return String.raw`	"use strict";
	var realParent = (function () {
		try { return window.parent; } catch (_e) { return null; }
	})();
	var realTop = (function () {
		try { return window.top; } catch (_e) { return null; }
	})();
	var boot = ${bootstrapJson};
	var local = isObject(boot.mvu) ? clone(boot.mvu) : {};
	var listeners = Object.create(null);
	var floorsCache = Array.isArray(boot.floorsWindow) ? clone(boot.floorsWindow) : [];
	var loreCache = Array.isArray(boot.loreEntries) ? clone(boot.loreEntries) : [];
	var injectedPromptsCache = [];

	function isObject(value) {
		return value !== null && typeof value === "object" && !Array.isArray(value);
	}
	function clone(value) {
		if (value === undefined) return undefined;
		return JSON.parse(JSON.stringify(value));
	}
	function deepFreeze(value, seen) {
		if (value === null || typeof value !== "object") return value;
		if (!seen && typeof WeakSet === "function") seen = new WeakSet();
		if (seen) {
			if (seen.has(value)) return value;
			seen.add(value);
		}
		if (Array.isArray(value)) {
			for (var i = 0; i < value.length; i += 1) deepFreeze(value[i], seen);
			return Object.freeze(value);
		}
		if (isObject(value)) {
			Object.keys(value).forEach(function (k) {
				if (typeof value[k] !== "function") deepFreeze(value[k], seen);
			});
			return Object.freeze(value);
		}
		return value;
	}
	var nativeView = deepFreeze(isObject(boot.nativeState) ? clone(boot.nativeState) : {});
	function report(error) {
		console.error("[st-compat]", error);
	}
	function postRuntimeError(scriptName, error, code) {
		var message = error && error.message ? String(error.message) : String(error || "未知脚本错误");
		var resolvedCode = code || "script";
		if (resolvedCode === "script" && /unsafe-eval|EvalError|Content Security Policy/i.test(message)) {
			resolvedCode = "eval";
		} else if (resolvedCode === "script" && error && error.name === "SecurityError") {
			resolvedCode = "security";
		}
		try {
			if (typeof parent !== "undefined" && parent && typeof parent.postMessage === "function") {
				parent.postMessage({
					type: "floor:runtime-error",
					scriptName: String(scriptName || "").slice(0, 120),
					message: message.slice(0, 500),
					code: resolvedCode
				}, "*");
			}
		} catch (_ignored) {}
	}
	function reportRuntimeError(scriptName, error) {
		var message = error && error.message ? error.message : String(error);
		report("脚本「" + scriptName + "」运行失败：" + message);
		postRuntimeError(scriptName, error, "script");
	}
	function reportSecurityError(scriptName, error) {
		var message = error && error.message ? error.message : String(error);
		report("脚本「" + scriptName + "」触发安全隔离：" + message);
		try {
			if (typeof parent !== "undefined" && parent && typeof parent.postMessage === "function") {
				parent.postMessage({
					type: "floor:violation",
					kind: "bridge",
					target: "parent.document",
					reason: "安全沙箱已隔离跨域 DOM 访问（" + scriptName + "）：" + message
				}, "*");
			}
		} catch (_ignored) {}
		postRuntimeError(scriptName, error, "security");
	}
	function splitPath(path) {
		if (Array.isArray(path)) return path.map(String);
		return String(path === null || path === undefined ? "" : path)
			.replace(/\[(\d+)\]/g, ".$1")
			.split(".")
			.filter(function (segment) { return segment.length > 0; });
	}
	function readPath(root, path) {
		var current = root;
		for (var index = 0; index < path.length; index += 1) {
			if (current === null || typeof current !== "object") return undefined;
			current = current[path[index]];
		}
		return current;
	}
	function writePath(root, path, value) {
		var current = root;
		for (var index = 0; index < path.length - 1; index += 1) {
			var key = path[index];
			if (!isObject(current[key])) current[key] = {};
			current = current[key];
		}
		current[path[path.length - 1]] = value;
	}
	function deletePath(root, path) {
		var current = root;
		for (var index = 0; index < path.length - 1; index += 1) {
			if (!isObject(current[path[index]])) return;
			current = current[path[index]];
		}
		delete current[path[path.length - 1]];
	}
	function callBridge(method, arg) {
		if (!window.dramaticerBridge || typeof window.dramaticerBridge[method] !== "function") {
			return Promise.reject(new Error("沙箱未开放交互桥能力：" + method));
		}
		return window.dramaticerBridge[method](arg);
	}
	function writeState(path, op, value) {
		var write = { path: path, op: op };
		if (op === "set") write.value = value;
		return callBridge("writeState", write).catch(function (error) {
			report(error);
			return null;
		});
	}

	function getVariables() {
		return clone(local);
	}
	function getNativeVariables() {
		return clone(nativeView);
	}
	function getNativeVariable(path) {
		return clone(readPath(nativeView, splitPath(path)));
	}
	function getVariable(path) {
		var segments = splitPath(path);
		if (segments[0] === "$native") {
			return clone(readPath(nativeView, segments.slice(1)));
		}
		return clone(readPath(local, segments));
	}
	function insertOrAssignVariable(path, value) {
		var segments = splitPath(path);
		if (segments.length === 0) throw new Error("变量路径不能为空");
		if (segments[0] === "$native") throw new Error("禁止写入只读原生投影 $native");
		writePath(local, segments, clone(value));
		writeState(["mvu"].concat(segments), "set", clone(value));
	}
	function insertOrAssignVariables(values) {
		if (!isObject(values)) throw new Error("变量必须是对象");
		Object.keys(values).forEach(function (key) {
			if (key === "$native") return;
			writePath(local, [key], clone(values[key]));
			writeState(["mvu", key], "set", clone(values[key]));
		});
	}
	function deleteVariable(path) {
		var segments = splitPath(path);
		if (segments.length === 0) return;
		if (segments[0] === "$native") throw new Error("禁止修改只读原生投影 $native");
		deletePath(local, segments);
		writeState(["mvu"].concat(segments), "delete");
	}
	function replaceVariables(values) {
		var before = local;
		var after = isObject(values) ? clone(values) : {};
		if (isObject(after) && Object.prototype.hasOwnProperty.call(after, "$native")) {
			delete after.$native;
		}
		local = after;
		Object.keys(after).forEach(function (key) {
			writeState(["mvu", key], "set", clone(after[key]));
		});
		Object.keys(before).forEach(function (key) {
			if (!Object.prototype.hasOwnProperty.call(after, key)) {
				writeState(["mvu", key], "delete");
			}
		});
	}
	function updateVariablesWith(updater) {
		var draft = getVariables();
		var returned = updater(draft);
		var next = returned === undefined ? draft : returned;
		replaceVariables(next);
		return isObject(next) ? clone(next) : {};
	}`;
}
