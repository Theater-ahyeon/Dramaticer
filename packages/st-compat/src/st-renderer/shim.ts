import type { JsonValue } from "@dramaticer/core";
import type { StHelperScript } from "../st-helper-host/scripts.js";

export interface StCardUiFloorWindowItem {
	readonly message_id: number;
	readonly nodeId?: string;
	readonly role: "system" | "user" | "assistant";
	readonly name: string;
	readonly message: string;
	readonly is_hidden: boolean;
	readonly swipe_id: number;
	readonly swipes?: readonly string[];
}

export interface StCardUiLoreItem {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly edited?: boolean;
	readonly disabled?: boolean;
	readonly locked?: boolean;
}

/**
 * 楼层沙箱与故事级常驻沙箱共用的酒馆前端垫片：
 * - 变量落 `mvu.*` 经受守网关校验（I16），`$native` 与 `SillyTavern.getContext()` 严格只读冻结；
 * - 提供 `window.Mvu`、只读 `SillyTavern.getContext()`、`getChatMessages`/`setChatMessages`/`createChatMessages`、
 *   `getLorebookEntries`/`setLorebookEntries` 与 `overlay` 声明式浮层入口；
 * - 每个脚本独立隔离执行，捕获 `SecurityError`（如访问 `parent.document`/`top.document`）不波及同页其它脚本。
 */
export interface StCardUiScriptInput {
	readonly storyId?: string;
	readonly rendererId?: string;
	readonly nodeId: string;
	readonly characterName: string;
	readonly raw: string;
	readonly mvu: JsonValue;
	readonly nativeState?: JsonValue;
	readonly floorsWindow?: readonly StCardUiFloorWindowItem[];
	readonly loreEntries?: readonly StCardUiLoreItem[];
	readonly scripts: readonly Pick<StHelperScript, "id" | "name" | "content">[];
	readonly events: Readonly<Record<string, string>>;
}

export function buildStCardUiScript(input: StCardUiScriptInput): string {
	const fallbackMessage: StCardUiFloorWindowItem = {
		message_id: 0,
		nodeId: input.nodeId,
		role: "assistant",
		name: input.characterName,
		message: input.raw,
		is_hidden: false,
		swipe_id: 0,
		swipes: [input.raw],
	};
	const initialFloors =
		input.floorsWindow && input.floorsWindow.length > 0
			? input.floorsWindow
			: [fallbackMessage];
	const bootstrap = JSON.stringify({
		storyId: input.storyId ?? "",
		rendererId: input.rendererId ?? "st-helper-host",
		nodeId: input.nodeId,
		characterName: input.characterName,
		raw: input.raw,
		mvu: input.mvu,
		nativeState: input.nativeState ?? {},
		floorsWindow: initialFloors,
		loreEntries: input.loreEntries ?? [],
		events: input.events,
	}).replaceAll("<", "\\u003c");
	const scriptsJson = JSON.stringify(
		input.scripts.map((script) => ({
			id: script.id,
			name: script.name,
			content: script.content,
			isModule: isEsModuleScript(script.content),
		})),
	).replaceAll("<", "\\u003c");
	return String.raw`(function () {
	"use strict";
	var boot = ${bootstrap};
	var local = isObject(boot.mvu) ? clone(boot.mvu) : {};
	var listeners = Object.create(null);
	var floorsCache = Array.isArray(boot.floorsWindow) ? clone(boot.floorsWindow) : [];
	var loreCache = Array.isArray(boot.loreEntries) ? clone(boot.loreEntries) : [];

	function isObject(value) {
		return value !== null && typeof value === "object" && !Array.isArray(value);
	}
	function clone(value) {
		if (value === undefined) return undefined;
		return JSON.parse(JSON.stringify(value));
	}
	function deepFreeze(value) {
		if (Array.isArray(value)) {
			for (var i = 0; i < value.length; i += 1) deepFreeze(value[i]);
			return Object.freeze(value);
		}
		if (isObject(value)) {
			Object.keys(value).forEach(function (k) { deepFreeze(value[k]); });
			return Object.freeze(value);
		}
		return value;
	}
	var nativeView = deepFreeze(isObject(boot.nativeState) ? clone(boot.nativeState) : {});
	function report(error) {
		console.error("[st-compat]", error);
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
	}

	function removeListener(type, entry) {
		var list = listeners[type];
		if (!list) return;
		var index = list.indexOf(entry);
		if (index >= 0) list.splice(index, 1);
	}
	function addListener(type, listener, once) {
		var list = listeners[type] || (listeners[type] = []);
		var entry = { listener: listener, once: once };
		list.push(entry);
		return { stop: function () { removeListener(type, entry); } };
	}
	function eventOn(type, listener, options) {
		return addListener(type, listener, Boolean(options && options.once));
	}
	function eventOnce(type, listener) {
		return addListener(type, listener, true);
	}
	function eventEmit(type) {
		var args = Array.prototype.slice.call(arguments, 1);
		var list = (listeners[type] || []).slice();
		for (var index = 0; index < list.length; index += 1) {
			var entry = list[index];
			if (entry.once) removeListener(type, entry);
			try {
				entry.listener.apply(undefined, args);
			} catch (error) {
				report(error);
			}
		}
	}
	function eventRemoveListener(type, listener) {
		var list = (listeners[type] || []).slice();
		for (var index = 0; index < list.length; index += 1) {
			if (list[index].listener === listener) removeListener(type, list[index]);
		}
	}
	function eventClearEvent(type) {
		listeners[type] = [];
	}
	function eventClearAll() {
		listeners = Object.create(null);
	}

	function resolveIndex(index, len) {
		return index < 0 ? len + index : index;
	}
	function resolveRange(range, len) {
		if (len === 0) return [0, -1];
		if (range === undefined || range === null) return [0, len - 1];
		if (typeof range === "number") {
			if (range <= 0) return [0, -1];
			return [Math.max(0, len - range), len - 1];
		}
		if (typeof range === "string") {
			var text = range.trim();
			if (text === "latest") return [len - 1, len - 1];
			var match = /^(-?\d+)-(-?\d+|latest)$/.exec(text);
			if (match !== null) {
				var start = resolveIndex(Number(match[1]), len);
				var end = match[2] === "latest" ? len - 1 : resolveIndex(Number(match[2]), len);
				return [Math.max(0, start), Math.min(len - 1, end)];
			}
			var single = Number(text);
			if (Number.isInteger(single)) {
				var idx = resolveIndex(single, len);
				return [idx, idx];
			}
		}
		if (isObject(range)) {
			var s = range.start === undefined ? 0 : resolveIndex(range.start, len);
			var e = range.end === undefined ? len - 1 : resolveIndex(range.end, len);
			return [Math.max(0, s), Math.min(len - 1, e)];
		}
		return [0, len - 1];
	}
	function getChatMessages(range, options) {
		var bounds = resolveRange(range, floorsCache.length);
		var out = [];
		for (var i = bounds[0]; i <= bounds[1]; i += 1) {
			var item = floorsCache[i];
			if (!item) continue;
			if (options && options.role && options.role !== "all" && item.role !== options.role) continue;
			if (options && options.hide_state && options.hide_state !== "all") {
				if (item.is_hidden !== (options.hide_state === "hidden")) continue;
			}
			out.push(clone(item));
		}
		return out;
	}
	function getChatMessage(messageId) {
		var target = floorsCache[messageId];
		if (!target) return null;
		return clone(target);
	}
	function getLastMessageId() {
		return floorsCache.length > 0 ? floorsCache.length - 1 : 0;
	}
	function getCurrentMessageId() {
		return getLastMessageId();
	}
	function refreshChatMessages(query) {
		return callBridge("readFloors", query || {}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
			}
			return getChatMessages();
		});
	}
	function setChatMessages(updates) {
		if (!Array.isArray(updates)) {
			return Promise.reject(new Error("setChatMessages 的参数必须是数组"));
		}
		var operations = updates.map(function (item) {
			return {
				op: "set",
				message_id: item.message_id,
				...(item.message !== undefined ? { message: item.message } : {}),
				...(item.is_hidden !== undefined ? { is_hidden: item.is_hidden } : {}),
				...(item.swipe_id !== undefined ? { swipe_id: item.swipe_id } : {})
			};
		});
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
			}
			return result;
		});
	}
	function createChatMessages(messages) {
		if (!Array.isArray(messages)) {
			return Promise.reject(new Error("createChatMessages 的参数必须是数组"));
		}
		var operations = messages.map(function (item) {
			return {
				op: "create",
				role: item.role || "assistant",
				message: String(item.message || "")
			};
		});
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
			}
			return result;
		});
	}
	function getLorebookEntries() {
		return callBridge("readLore", {}).then(function (result) {
			if (result && Array.isArray(result.entries)) {
				loreCache = clone(result.entries);
			}
			return clone(loreCache);
		});
	}
	function setLorebookEntries(entries) {
		if (!Array.isArray(entries)) {
			return Promise.reject(new Error("setLorebookEntries 的参数必须是数组"));
		}
		return callBridge("writeLore", {
			renderer: boot.rendererId,
			entries: entries
		}).then(function (result) {
			if (result && Array.isArray(result.entries)) {
				loreCache = clone(result.entries);
			}
			return result;
		});
	}
	function registerOverlay(descriptor) {
		return callBridge("overlay", descriptor);
	}

	function triggerSlash(command) {
		var text = String(command === null || command === undefined ? "" : command).trim();
		var match = /^\/([A-Za-z0-9_-]+)\s*([\s\S]*)$/.exec(text);
		if (match === null) {
			return Promise.reject(new Error("只接受 /send、/setinput 这类指令：" + text));
		}
		var name = match[1].toLowerCase();
		var argument = match[2] || "";
		if (name === "send") {
			if (argument.trim().length === 0) {
				return Promise.reject(new Error("/send 后面要有消息内容"));
			}
			return callBridge("sendMessage", argument).then(function () {
				return "";
			});
		}
		if (name === "setinput" || name === "input") {
			return callBridge("fillInput", argument).then(function () {
				return "";
			});
		}
		if (name === "trigger") {
			eventEmit(argument.trim(), "");
			return Promise.resolve("");
		}
		return Promise.reject(new Error("不支持的指令：/" + name));
	}
	function openImage(source) {
		return callBridge("openImage", source);
	}

	var mvuGlobal = Object.freeze({
		getMvuData: function () { return { stat_data: getVariables() }; },
		getVariable: getVariable,
		setVariable: insertOrAssignVariable,
		insertOrAssignVariable: insertOrAssignVariable,
		insertOrAssignVariables: insertOrAssignVariables,
		replaceVariables: replaceVariables,
		updateVariablesWith: updateVariablesWith,
		deleteVariable: deleteVariable
	});
	window.Mvu = mvuGlobal;

	function buildReadOnlyStContext() {
		return deepFreeze({
			chat: clone(floorsCache),
			name1: "你",
			name2: boot.characterName,
			characterId: 0,
			chatId: boot.storyId || boot.nodeId,
			characters: [{ name: boot.characterName }],
			chatMetadata: {},
			extensionSettings: {},
			eventSource: {
				on: eventOn,
				once: eventOnce,
				emit: eventEmit,
				removeListener: eventRemoveListener
			},
			event_types: clone(boot.events),
			$native: clone(nativeView),
			nativeProjection: clone(nativeView)
		});
	}
	var frozenSillyTavern = Object.freeze({
		getContext: buildReadOnlyStContext
	});
	window.SillyTavern = frozenSillyTavern;

	if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
		window.addEventListener("message", function (event) {
			if (typeof parent !== "undefined" && event.source !== parent) return;
			var data = event.data;
			if (!data || typeof data !== "object" || data.type !== "sandbox:event") return;
			var evtName = data.event;
			var payload = data.payload;
			if (evtName === "state:changed" && isObject(payload)) {
				if (isObject(payload.mvu)) local = clone(payload.mvu);
				if (isObject(payload.nativeState)) nativeView = deepFreeze(clone(payload.nativeState));
			}
			if (evtName === "floor:added" || evtName === "floor:updated" || evtName === "branch:switched") {
				if (payload && Array.isArray(payload.floorsWindow)) {
					floorsCache = clone(payload.floorsWindow);
				}
				if (evtName === "floor:added") eventEmit(boot.events.MESSAGE_RECEIVED || "message_received", getLastMessageId());
				if (evtName === "floor:updated") eventEmit(boot.events.MESSAGE_UPDATED || "message_updated", getLastMessageId());
				if (evtName === "branch:switched") eventEmit(boot.events.CHAT_CHANGED || "chat_changed", boot.storyId || boot.nodeId);
			}
			eventEmit(evtName, payload);
		});
	}

	var api = {
		getVariables: getVariables,
		getNativeVariables: getNativeVariables,
		getNativeVariable: getNativeVariable,
		getVariable: getVariable,
		insertOrAssignVariable: insertOrAssignVariable,
		insertOrAssignVariables: insertOrAssignVariables,
		replaceVariables: replaceVariables,
		updateVariablesWith: updateVariablesWith,
		deleteVariable: deleteVariable,
		eventOn: eventOn,
		eventOnce: eventOnce,
		eventEmit: eventEmit,
		eventRemoveListener: eventRemoveListener,
		eventClearEvent: eventClearEvent,
		eventClearAll: eventClearAll,
		getChatMessages: getChatMessages,
		getChatMessage: getChatMessage,
		getLastMessageId: getLastMessageId,
		getCurrentMessageId: getCurrentMessageId,
		refreshChatMessages: refreshChatMessages,
		setChatMessages: setChatMessages,
		createChatMessages: createChatMessages,
		getLorebookEntries: getLorebookEntries,
		setLorebookEntries: setLorebookEntries,
		registerOverlay: registerOverlay,
		triggerSlash: triggerSlash,
		openImage: openImage,
		tavern_events: boot.events
	};
	Object.keys(api).forEach(function (name) {
		window[name] = api[name];
	});
	window.TavernHelper = api;
	window.tavern_events = boot.events;

	window.__stReportSecurityError = reportSecurityError;

	var scripts = ${scriptsJson};
	scripts.forEach(function (entry) {
		if (typeof document !== "undefined" && document.body) {
			var element = document.createElement("script");
			if (entry.isModule) {
				element.type = "module";
				element.textContent = entry.content;
				element.addEventListener("error", function (event) {
					console.error("[st-compat] 模块脚本「" + entry.name + "」加载失败", event);
				});
			} else {
				element.textContent =
					"try {\n\t(function () {\n\t\treturn (async function () {\n" +
					entry.content +
					"\n\t\t})();\n\t})().catch(function (error) {\n\t\tif (error && error.name === 'SecurityError' && typeof window.__stReportSecurityError === 'function') {\n\t\t\twindow.__stReportSecurityError(" +
					JSON.stringify(entry.name) +
					", error);\n\t\t} else {\n\t\t\tconsole.error(" +
					JSON.stringify("[st-compat] 脚本「" + entry.name + "」失败：") +
					" + error);\n\t\t}\n\t});\n} catch (error) {\n\tif (error && error.name === 'SecurityError' && typeof window.__stReportSecurityError === 'function') {\n\t\twindow.__stReportSecurityError(" +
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
			var runner = new Function("return (async function () {\n" + entry.content + "\n})();");
			Promise.resolve(runner()).catch(function (error) {
				if (error && error.name === "SecurityError") {
					reportSecurityError(entry.name, error);
				} else {
					console.error("[st-compat] 脚本「" + entry.name + "」失败：" + error);
				}
			});
		} catch (error) {
			if (error && error.name === "SecurityError") {
				reportSecurityError(entry.name, error);
			} else {
				console.error("[st-compat] 脚本「" + entry.name + "」无法执行：" + error);
			}
		}
	});
})();`;
}

function isEsModuleScript(content: string): boolean {
	return /^\s*(?:import(?:\s+[\s\S]*?\s+from\s+|\s*["'])|export\s+)/m.test(
		content,
	);
}
