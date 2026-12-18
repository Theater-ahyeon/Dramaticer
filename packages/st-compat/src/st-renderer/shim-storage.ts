// 酒馆沙箱垫片：引导状态、基础工具、安全/运行错误上报、桥接通信与真四层作用域变量读写（global/character/chat/message，I16 / 只读 $native）。

export function buildShimStorageRuntime(bootstrapJson: string): string {
	return String.raw`	"use strict";
	var realParent = (function () {
		try { return window.parent; } catch (_e) { return null; }
	})();
	var realTop = (function () {
		try { return window.top; } catch (_e) { return null; }
	})();
	var boot = ${bootstrapJson};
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

	// 真四层作用域变量池：global / character / chat / message（按 message_id + swipe_id + nodeId 严格隔离）。
	var scopedVars = {
		global: {},
		character: {},
		chat: {},
		message: Object.create(null),
		script: Object.create(null)
	};
	function loadScopes(data) {
		if (!isObject(data)) return;
		for (var type of ["global", "character"]) {
			if (isObject(data[type])) scopedVars[type] = clone(data[type]);
		}
		if (isObject(data.message)) {
			Object.keys(data.message).forEach(function (key) {
				if (isObject(data.message[key])) scopedVars.message[key] = clone(data.message[key]);
			});
		}
	}
	function hydrateScopedVarsFromMvu(data) {
		var { __scopes, ...chat } = isObject(data) ? data : {};
		loadScopes(__scopes);
		scopedVars.chat = clone(chat);
	}
	hydrateScopedVarsFromMvu(boot.mvu);
	loadScopes({ global: boot.globalVariables, character: boot.characterVariables, message: boot.messageVariables });
	var mvuNodeId = boot.nodeId;
	function syncChatScopeFromMvu(nextMvu, nodeId) {
		if (typeof nodeId === "string") mvuNodeId = nodeId;
		hydrateScopedVarsFromMvu(nextMvu);
	}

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
	var UNSAFE_VAR_KEYS = { __proto__: 1, constructor: 1, prototype: 1 };
	function splitPath(path) {
		if (Array.isArray(path)) return path.map(String);
		return String(path === null || path === undefined ? "" : path)
			.replace(/\[(\d+)\]/g, ".$1")
			.split(".")
			.filter(function (segment) { return segment.length > 0; });
	}
	function assertSafeSegments(segments) {
		for (var i = 0; i < segments.length; i += 1) {
			if (UNSAFE_VAR_KEYS[segments[i]]) {
				throw new Error("变量路径禁止使用受限键：" + segments[i]);
			}
		}
	}
	function readPath(root, path) {
		var current = root;
		for (var index = 0; index < path.length; index += 1) {
			if (current === null || typeof current !== "object") return undefined;
			var seg = path[index];
			if (UNSAFE_VAR_KEYS[seg]) return undefined;
			current = Object.prototype.hasOwnProperty.call(current, seg) ? current[seg] : undefined;
		}
		return current;
	}
	function writePath(root, path, value) {
		assertSafeSegments(path);
		var current = root;
		for (var index = 0; index < path.length - 1; index += 1) {
			var key = path[index];
			if (!isObject(current[key])) current[key] = {};
			current = current[key];
		}
		current[path[path.length - 1]] = value;
	}
	function deletePath(root, path) {
		assertSafeSegments(path);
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

	function resolveMessageFloorItem(rawMessageId) {
		var len = floorsCache.length;
		if (rawMessageId === undefined || rawMessageId === null || rawMessageId === "latest") {
			var latestIdx = len > 0 ? len - 1 : 0;
			return { index: latestIdx, floor: len > 0 ? floorsCache[latestIdx] : null };
		}
		var numeric = Number(rawMessageId);
		if (!Number.isInteger(numeric)) {
			var fallbackIdx = len > 0 ? len - 1 : 0;
			return { index: fallbackIdx, floor: len > 0 ? floorsCache[fallbackIdx] : null };
		}
		var resolved = numeric < 0 ? len + numeric : numeric;
		if (resolved >= 0 && resolved < len) {
			return { index: resolved, floor: floorsCache[resolved] };
		}
		for (var i = 0; i < len; i += 1) {
			if (floorsCache[i] && floorsCache[i].message_id === numeric) {
				return { index: numeric, floor: floorsCache[i] };
			}
		}
		return { index: Math.max(0, resolved), floor: null };
	}

	function resolveMessageScopeKey(option) {
		var resolved = resolveMessageFloorItem(option ? option.message_id : undefined);
		var floor = resolved.floor;
		var msgId = floor && typeof floor.message_id === "number" ? floor.message_id : resolved.index;
		var swipeId = option && typeof option.swipe_id === "number"
			? option.swipe_id
			: (floor && typeof floor.swipe_id === "number" ? floor.swipe_id : 0);
		var nodeId = option && typeof option.node_id === "string"
			? option.node_id
			: (floor && typeof floor.nodeId === "string" ? floor.nodeId : "");
		return String(msgId) + ":" + String(swipeId) + ":" + nodeId;
	}

	function resolveVariableScope(option) {
		var opt = isObject(option) ? option : {};
		var rawType = typeof opt.type === "string" ? opt.type.trim().toLowerCase() : "chat";
		if (rawType === "global") {
			return {
				type: "global",
				bucket: scopedVars.global,
				setBucket: function (next) { scopedVars.global = next; },
				ledgerPrefix: ["mvu", "__scopes", "global"]
			};
		}
		if (rawType === "character") {
			return {
				type: "character",
				bucket: scopedVars.character,
				setBucket: function (next) { scopedVars.character = next; },
				ledgerPrefix: ["mvu", "__scopes", "character"]
			};
		}
		if (rawType === "message") {
			var scopeKey = resolveMessageScopeKey(opt);
			if (!isObject(scopedVars.message[scopeKey])) {
				scopedVars.message[scopeKey] = {};
			}
			return {
				type: "message",
				key: scopeKey,
				bucket: scopedVars.message[scopeKey],
				setBucket: function (next) { scopedVars.message[scopeKey] = next; },
				ledgerPrefix: ["mvu", "__scopes", "message", scopeKey]
			};
		}
		if (rawType === "script") {
			var scriptKey = typeof opt.script_id === "string" && opt.script_id.length > 0
				? opt.script_id
				: String(window.__stCurrentScriptId || boot.rendererId || "default");
			if (!isObject(scopedVars.script[scriptKey])) {
				scopedVars.script[scriptKey] = {};
			}
			return {
				type: "script",
				key: scriptKey,
				bucket: scopedVars.script[scriptKey],
				setBucket: function (next) { scopedVars.script[scriptKey] = next; },
				ledgerPrefix: ["mvu", "__scopes", "script", scriptKey]
			};
		}
		return {
			type: "chat",
			bucket: scopedVars.chat,
			setBucket: function (next) {
				scopedVars.chat = next;
			},
			ledgerPrefix: ["mvu"]
		};
	}

	function mvuStatData(values) {
		return isObject(values.stat_data) ? values.stat_data : values;
	}
	function currentMvuScope(scope) {
		if (scope.type !== "message") return scope.type === "chat";
		var last = floorsCache[floorsCache.length - 1];
		return last && last.nodeId && last.nodeId === mvuNodeId && scope.key === resolveMessageScopeKey();
	}
	function checkedMvu(scope, data) {
		return currentMvuScope(scope) && typeof window.__stParseMvu === "function" ? window.__stParseMvu(clone(data)) : data;
	}
	// 末楼只从同一节点和版本派生。校验器的默认值和转换不能改写台账。
	function variableView(scope) {
		var values = scope.bucket;
		if (!currentMvuScope(scope)) return values;
		if (scope.type === "message" && Object.keys(values).length === 0) {
			if (!Object.keys(scopedVars.chat).length && !window.__stParseMvu) return values;
			values = { stat_data: mvuStatData(scopedVars.chat) };
		}
		if (!window.__stParseMvu) return values;
		var parsed = checkedMvu(scope, mvuStatData(values));
		if (!parsed) return values;
		return isObject(values.stat_data) ? { ...values, stat_data: parsed } : parsed;
	}
	function getVariables(option) {
		return clone(variableView(resolveVariableScope(option)));
	}
	function getMvuSnapshot(option) {
		var values = getVariables(option);
		return { stat_data: mvuStatData(values), initialized_lorebooks: values.initialized_lorebooks || {} };
	}
	function getNativeVariables() {
		return clone(nativeView);
	}
	function getNativeVariable(path) {
		return clone(readPath(nativeView, splitPath(path)));
	}
	function getVariable(path, option) {
		var segments = splitPath(path);
		if (segments[0] === "$native") {
			return clone(readPath(nativeView, segments.slice(1)));
		}
		var scope = resolveVariableScope(option);
		return clone(readPath(variableView(scope), segments));
	}
	function insertOrAssignVariable(path, value, option) {
		var segments = splitPath(path);
		if (segments.length === 0) throw new Error("变量路径不能为空");
		if (segments[0] === "$native") throw new Error("禁止写入只读原生投影 $native");
		var scope = resolveVariableScope(option);
		writePath(scope.bucket, segments, clone(value));
		writeState(scope.ledgerPrefix.concat(segments), "set", clone(value));
	}
	function insertOrAssignVariables(values, option) {
		if (!isObject(values)) throw new Error("变量必须是对象");
		var scope = resolveVariableScope(option);
		Object.keys(values).forEach(function (key) {
			if (key === "$native" || key === "__scopes" || UNSAFE_VAR_KEYS[key]) return;
			writePath(scope.bucket, [key], clone(values[key]));
			writeState(scope.ledgerPrefix.concat([key]), "set", clone(values[key]));
		});
		return clone(scope.bucket);
	}
	function deleteVariable(path, option) {
		var segments = splitPath(path);
		if (segments.length === 0) return;
		if (segments[0] === "$native") throw new Error("禁止修改只读原生投影 $native");
		var scope = resolveVariableScope(option);
		deletePath(scope.bucket, segments);
		writeState(scope.ledgerPrefix.concat(segments), "delete");
	}
	function replaceVariables(values, option) {
		var scope = resolveVariableScope(option);
		var before = scope.bucket;
		var after = isObject(values) ? clone(values) : {};
		if (isObject(after)) {
			delete after.$native;
			delete after.__scopes;
		}
		scope.setBucket(after);
		Object.keys(after).forEach(function (key) {
			if (UNSAFE_VAR_KEYS[key]) return;
			writeState(scope.ledgerPrefix.concat([key]), "set", clone(after[key]));
		});
		Object.keys(before).forEach(function (key) {
			if (!Object.prototype.hasOwnProperty.call(after, key)) {
				writeState(scope.ledgerPrefix.concat([key]), "delete");
			}
		});
		return clone(after);
	}
	function updateVariablesWith(updater, option) {
		var draft = clone(resolveVariableScope(option).bucket);
		var returned = updater(draft);
		var next = returned === undefined ? draft : returned;
		replaceVariables(next, option);
		return isObject(next) ? clone(next) : {};
	}`;
}
