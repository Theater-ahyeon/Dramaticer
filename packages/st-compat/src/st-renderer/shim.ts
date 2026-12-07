import type { JsonValue } from "@dramaticer/core";
import type { StHelperScript } from "../st-helper-host/scripts.js";
import type { StDisplayRegexDiagnostic } from "./display.js";
import { rewriteStCompatParentRefs } from "./parent-rewrite.js";

export { rewriteStCompatParentRefs } from "./parent-rewrite.js";

export interface StCardUiRegexSummary {
	readonly id: string;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimStrings?: readonly string[];
	readonly enabled: boolean;
	readonly scope?: "character" | "global" | "preset";
}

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
 * - 提供 `window.Mvu`、完整只读 `SillyTavern.getContext()`、`injectPrompts`/`uninjectPrompts`、
 *   `getChatMessages`/`setChatMessages`/`createChatMessages`/`deleteChatMessages`（I4 仅隐藏/分支）、
 *   `getLorebookEntries`/`setLorebookEntries`/`createLorebookEntries`/`getWorldbook`/`setWorldbook`、
 *   带 `|` 管道的 `triggerSlash`、`generate`/`generateRaw`/`generateQuiet`（I18 + I11 门控）与 `overlay`；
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
	readonly maxContext?: number;
	readonly regexEnabled?: boolean;
	readonly tavernRegexes?: readonly StCardUiRegexSummary[];
	readonly regexDiagnostics?: readonly StDisplayRegexDiagnostic[];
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
		maxContext: input.maxContext ?? 8192,
		regexEnabled: input.regexEnabled !== false,
		tavernRegexes: (input.tavernRegexes ?? []).map((entry) => ({
			id: entry.id,
			script_name: entry.name,
			name: entry.name,
			enabled: entry.enabled,
			run_on_edit: false,
			scope: entry.scope ?? "character",
			find_regex: entry.findRegex,
			replace_string: entry.replaceString,
			trim_strings: entry.trimStrings ? [...entry.trimStrings] : [],
			source: {
				user_input: false,
				ai_output: true,
				slash_command: false,
				world_info: false,
				reasoning: false,
			},
			destination: {
				display: true,
				prompt: false,
			},
			min_depth: null,
			max_depth: null,
		})),
		regexDiagnostics: input.regexDiagnostics ?? [],
	}).replaceAll("<", "\\u003c");
	const scriptsJson = JSON.stringify(
		input.scripts.map((script) => {
			const isModule = isEsModuleScript(script.content);
			return {
				id: script.id,
				name: script.name,
				content: rewriteStCompatParentRefs(script.content, {
					rewriteBareParentKnownProps: isModule,
				}),
				isModule,
			};
		}),
	).replaceAll("<", "\\u003c");
	return String.raw`(function () {
	"use strict";
	var realParent = (function () {
		try { return window.parent; } catch (_e) { return null; }
	})();
	var realTop = (function () {
		try { return window.top; } catch (_e) { return null; }
	})();
	var boot = ${bootstrap};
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
	}

	function removeListener(type, entry) {
		var list = listeners[type];
		if (!list) return;
		var index = list.indexOf(entry);
		if (index >= 0) list.splice(index, 1);
	}
	function addListener(type, listener, once, position) {
		var list = listeners[type] || (listeners[type] = []);
		var entry = { listener: listener, once: Boolean(once) };
		if (position === "first") list.unshift(entry);
		else list.push(entry);
		return { stop: function () { removeListener(type, entry); } };
	}
	function eventOn(type, listener, options) {
		return addListener(type, listener, Boolean(options && options.once));
	}
	function eventOnce(type, listener) {
		return addListener(type, listener, true);
	}
	function eventMakeFirst(type, listener) {
		return addListener(type, listener, false, "first");
	}
	function eventMakeLast(type, listener) {
		return addListener(type, listener, false, "last");
	}
	var emitDepth = Object.create(null);
	var totalEmitDepth = 0;
	function eventEmit(type) {
		var depth = emitDepth[type] || 0;
		if (depth >= 8 || totalEmitDepth >= 24) return;
		emitDepth[type] = depth + 1;
		totalEmitDepth += 1;
		try {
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
		} finally {
			emitDepth[type] = depth;
			totalEmitDepth -= 1;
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

	function normalizePromptPosition(raw) {
		var text = String(raw === undefined || raw === null ? "in_chat" : raw).toLowerCase();
		if (text === "before" || text === "before_prompt") return "before_prompt";
		if (text === "after" || text === "after_prompt") return "after_prompt";
		if (text === "none") return "none";
		return "in_chat";
	}
	function normalizePromptRole(raw) {
		var text = String(raw === undefined || raw === null ? "system" : raw).toLowerCase();
		if (text === "user" || text === "assistant" || text === "system") return text;
		return "system";
	}
	function normalizeInjectPromptItem(item, index, once) {
		if (!isObject(item)) {
			throw new Error("injectPrompts 的条目必须是对象");
		}
		var id = typeof item.id === "string" && item.id.trim().length > 0
			? item.id.trim()
			: "prompt-" + index;
		return {
			id: id,
			content: String(item.content === undefined || item.content === null ? "" : item.content),
			position: normalizePromptPosition(item.position),
			depth: typeof item.depth === "number" && isFinite(item.depth) ? Math.max(0, Math.floor(item.depth)) : 0,
			role: normalizePromptRole(item.role),
			order: typeof item.order === "number" && isFinite(item.order) ? Math.floor(item.order) : 100,
			ephemeral: Boolean(item.ephemeral || once),
			shouldScan: Boolean(item.should_scan || item.shouldScan)
		};
	}
	function injectPrompts(prompts, options) {
		var list = Array.isArray(prompts) ? prompts : (prompts ? [prompts] : []);
		var once = Boolean(options && options.once);
		var normalized = list.map(function (item, index) {
			return normalizeInjectPromptItem(item, index, once);
		});
		if (normalized.length === 0) {
			return Promise.resolve(clone(injectedPromptsCache));
		}
		var byId = Object.create(null);
		for (var i = 0; i < injectedPromptsCache.length; i += 1) {
			byId[injectedPromptsCache[i].id] = injectedPromptsCache[i];
		}
		for (var j = 0; j < normalized.length; j += 1) {
			byId[normalized[j].id] = normalized[j];
		}
		injectedPromptsCache = Object.keys(byId).map(function (k) { return byId[k]; });
		if (window.dramaticerSandboxPrompts && typeof window.dramaticerSandboxPrompts.inject === "function") {
			return window.dramaticerSandboxPrompts.inject({
				renderer: boot.rendererId,
				prompts: normalized,
				once: once
			}).then(function (result) {
				if (result && Array.isArray(result.injections)) {
					injectedPromptsCache = clone(result.injections);
				}
				return clone(injectedPromptsCache);
			});
		}
		return Promise.resolve(clone(injectedPromptsCache));
	}
	function uninjectPrompts(ids) {
		var idList;
		if (ids === undefined || ids === null) {
			idList = undefined;
			injectedPromptsCache = [];
		} else {
			idList = Array.isArray(ids) ? ids.map(String) : [String(ids)];
			var removeSet = new Set(idList);
			injectedPromptsCache = injectedPromptsCache.filter(function (entry) {
				return !removeSet.has(entry.id);
			});
		}
		if (window.dramaticerSandboxPrompts && typeof window.dramaticerSandboxPrompts.uninject === "function") {
			return window.dramaticerSandboxPrompts.uninject({
				renderer: boot.rendererId,
				ids: idList
			}).then(function (result) {
				if (result && Array.isArray(result.injections)) {
					injectedPromptsCache = clone(result.injections);
				}
				return clone(injectedPromptsCache);
			});
		}
		return Promise.resolve(clone(injectedPromptsCache));
	}
	function getInjectedPrompts() {
		return clone(injectedPromptsCache);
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
	var messageExtrasCache = Object.create(null);
	var messageVarsCache = Object.create(null);
	function ensureMessageExtras(messageId) {
		var key = String(messageId);
		if (!isObject(messageExtrasCache[key])) {
			messageExtrasCache[key] = {};
		}
		return messageExtrasCache[key];
	}
	function toStChatMessage(item) {
		var isUser = item.role === "user";
		var isSystem = item.role === "system";
		var msgId = item.message_id;
		var key = String(msgId);
		var msgObj = {
			message_id: msgId,
			nodeId: item.nodeId || "",
			role: item.role,
			name: item.name,
			message: item.message,
			mes: item.message,
			is_user: isUser,
			is_system: isSystem,
			is_hidden: Boolean(item.is_hidden),
			swipe_id: item.swipe_id || 0,
			swipes: Array.isArray(item.swipes) ? clone(item.swipes) : [item.message],
			send_date: ""
		};
		Object.defineProperty(msgObj, "extra", {
			enumerable: true,
			configurable: true,
			get: function () { return ensureMessageExtras(msgId); },
			set: function (val) {
				messageExtrasCache[key] = isObject(val) ? val : {};
			}
		});
		Object.defineProperty(msgObj, "variables", {
			enumerable: true,
			configurable: true,
			get: function () {
				if (!Array.isArray(messageVarsCache[key])) {
					messageVarsCache[key] = [clone(local)];
				}
				return messageVarsCache[key];
			},
			set: function (val) {
				if (Array.isArray(val)) messageVarsCache[key] = val;
			}
		});
		return msgObj;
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
			out.push(toStChatMessage(item));
		}
		return out;
	}
	function getChatMessage(messageId) {
		var idx = resolveIndex(Number(messageId), floorsCache.length);
		var target = floorsCache[idx];
		if (!target) return null;
		return toStChatMessage(target);
	}
	function getLastMessageId() {
		return floorsCache.length > 0 ? floorsCache.length - 1 : 0;
	}
	function getCurrentMessageId() {
		return getLastMessageId();
	}
	function ensureVirtualStDom() {
		if (typeof document === "undefined" || !document.body) return null;
		var chatEl = document.getElementById("chat");
		if (chatEl) return chatEl;
		var sheld = document.getElementById("sheld");
		if (!sheld) {
			sheld = document.createElement("div");
			sheld.id = "sheld";
			sheld.setAttribute("data-st-virtual-dom", "true");
			document.body.appendChild(sheld);
		}
		chatEl = document.createElement("div");
		chatEl.id = "chat";
		chatEl.setAttribute("data-st-virtual-dom", "true");
		chatEl.setAttribute("aria-hidden", "true");
		chatEl.style.display = "none";
		sheld.appendChild(chatEl);
		if (!document.getElementById("form_sheld")) {
			var formSheld = document.createElement("div");
			formSheld.id = "form_sheld";
			formSheld.setAttribute("data-st-virtual-dom", "true");
			sheld.appendChild(formSheld);
		}
		var formContainer = document.getElementById("form_sheld") || sheld;
		if (!document.getElementById("send_form")) {
			var form = document.createElement("form");
			form.id = "send_form";
			form.setAttribute("data-st-virtual-dom", "true");
			form.setAttribute("aria-hidden", "true");
			form.style.display = "none";
			var textarea = document.createElement("textarea");
			textarea.id = "send_textarea";
			var submitBtn = document.createElement("button");
			submitBtn.id = "send_but";
			submitBtn.type = "submit";
			form.appendChild(textarea);
			form.appendChild(submitBtn);
			form.addEventListener("submit", function (event) {
				if (event && typeof event.preventDefault === "function") {
					event.preventDefault();
				}
				var value = String(textarea.value || "").trim();
				if (value.length === 0) return;
				callBridge("sendMessage", value).then(function () {
					textarea.value = "";
				}).catch(function (err) {
					report(err);
				});
			});
			formContainer.appendChild(form);
		}
		if (!document.getElementById("world_info_sort_order")) {
			var sortSelect = document.createElement("select");
			sortSelect.id = "world_info_sort_order";
			sortSelect.setAttribute("data-st-virtual-dom", "true");
			sortSelect.setAttribute("aria-hidden", "true");
			sortSelect.style.display = "none";
			var defaultOpt = document.createElement("option");
			defaultOpt.value = "0";
			defaultOpt.textContent = "0";
			sortSelect.appendChild(defaultOpt);
			sheld.appendChild(sortSelect);
		}
		return chatEl;
	}
	function createVirtualMesNode(item) {
		var mes = document.createElement("div");
		mes.className = "mes";
		mes.setAttribute("data-st-virtual-dom", "true");
		var block = document.createElement("div");
		block.className = "mes_block";
		block.setAttribute("data-st-virtual-dom", "true");
		var chName = document.createElement("div");
		chName.className = "ch_name";
		chName.setAttribute("data-st-virtual-dom", "true");
		chName.style.display = "none";
		var nameSpan = document.createElement("span");
		nameSpan.className = "name_text";
		nameSpan.setAttribute("data-st-virtual-dom", "true");
		chName.appendChild(nameSpan);
		var mesText = document.createElement("div");
		mesText.className = "mes_text";
		mesText.setAttribute("data-st-virtual-dom", "true");
		block.appendChild(chName);
		block.appendChild(mesText);
		mes.appendChild(block);
		updateVirtualMesNode(mes, item);
		return mes;
	}
	function isNonVirtualElement(node) {
		if (!node || node.nodeType !== 1) return false;
		var tag = String(node.tagName || "").toUpperCase();
		if (tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "META" || tag === "TEMPLATE") {
			return false;
		}
		if (typeof node.getAttribute === "function" && node.getAttribute("data-st-virtual-dom") === "true") {
			return false;
		}
		return true;
	}
	function hasCardMountedChildren(container) {
		var kids = container && (container.children || container.childNodes) ? (container.children || container.childNodes) : [];
		for (var i = 0; i < kids.length; i += 1) {
			if (isNonVirtualElement(kids[i])) return true;
		}
		return false;
	}
	var revealingChatUi = false;
	function revealCardMountedChatUi() {
		if (revealingChatUi || typeof document === "undefined") return;
		var chatEl = document.getElementById("chat");
		if (!chatEl) return;
		revealingChatUi = true;
		try {
			var anyMounted = false;
			var chatKids = chatEl.children || chatEl.childNodes || [];
			for (var i = 0; i < chatKids.length; i += 1) {
				var child = chatKids[i];
				if (!child || child.nodeType !== 1) continue;
				if (isNonVirtualElement(child)) {
					anyMounted = true;
					continue;
				}
				var mesText = typeof child.querySelector === "function" ? child.querySelector(".mes_text") : null;
				var hasUi = Boolean(mesText && hasCardMountedChildren(mesText));
				if (hasUi) {
					anyMounted = true;
					if (child.style && child.style.display === "none") child.style.display = "";
					// 若卡片把 UI 追加到含有虚拟文本节点的 .mes_text，把裸文本节点包进隐藏镜像，避免原文重复外露
					if (mesText && mesText.childNodes) {
						var nodes = Array.prototype.slice.call(mesText.childNodes);
						for (var n = 0; n < nodes.length; n += 1) {
							var tn = nodes[n];
							if (tn && tn.nodeType === 3 && String(tn.nodeValue || "").trim().length > 0) {
								var wrap = document.createElement("span");
								wrap.className = "st-virtual-raw-mirror";
								wrap.setAttribute("data-st-virtual-dom", "true");
								wrap.setAttribute("aria-hidden", "true");
								wrap.style.display = "none";
								wrap.textContent = tn.nodeValue;
								mesText.insertBefore(wrap, tn);
								mesText.removeChild(tn);
							}
						}
					}
				} else if (child.style && child.style.display !== "none") {
					child.style.display = "none";
				}
			}
			if (anyMounted) {
				if (chatEl.style.display === "none") chatEl.style.display = "";
				if (
					typeof chatEl.removeAttribute === "function" &&
					(typeof chatEl.getAttribute !== "function" || chatEl.getAttribute("aria-hidden") !== null)
				) {
					chatEl.removeAttribute("aria-hidden");
				}
			} else {
				if (chatEl.style.display !== "none") chatEl.style.display = "none";
				if (
					typeof chatEl.setAttribute === "function" &&
					(typeof chatEl.getAttribute !== "function" || chatEl.getAttribute("aria-hidden") !== "true")
				) {
					chatEl.setAttribute("aria-hidden", "true");
				}
			}
		} finally {
			revealingChatUi = false;
		}
	}
	var chatUiObserverInstalled = false;
	function ensureChatUiObserver() {
		if (chatUiObserverInstalled || typeof MutationObserver !== "function" || typeof document === "undefined") {
			return;
		}
		var chatEl = document.getElementById("chat");
		if (!chatEl) return;
		chatUiObserverInstalled = true;
		var scheduled = false;
		var flush = function () {
			scheduled = false;
			revealCardMountedChatUi();
		};
		try {
			new MutationObserver(function () {
				if (revealingChatUi || scheduled) return;
				scheduled = true;
				Promise.resolve().then(flush);
			}).observe(chatEl, { childList: true, subtree: true });
		} catch (_ignored) {}
	}
	function updateVirtualMesNode(mes, item) {
		var msgId = String(item.message_id);
		var isUser = item.role === "user" ? "true" : "false";
		var isSystem = item.role === "system" ? "true" : "false";
		var name = String(item.name || "");
		var nodeId = String(item.nodeId || "");
		var isHidden = item.is_hidden ? "true" : "false";
		var text = String(item.message || "");
		var textChanged = mes.__stLastRawText !== text;
		if (mes.getAttribute("mesid") !== msgId) mes.setAttribute("mesid", msgId);
		if (mes.getAttribute("is_user") !== isUser) mes.setAttribute("is_user", isUser);
		if (mes.getAttribute("is_system") !== isSystem) mes.setAttribute("is_system", isSystem);
		if (mes.getAttribute("ch_name") !== name) mes.setAttribute("ch_name", name);
		if (mes.getAttribute("data-node-id") !== nodeId) mes.setAttribute("data-node-id", nodeId);
		if (mes.getAttribute("data-hidden") !== isHidden) mes.setAttribute("data-hidden", isHidden);
		var nameSpan = mes.querySelector(".name_text");
		if (nameSpan && nameSpan.textContent !== name) {
			nameSpan.textContent = name;
		}
		var mesText = mes.querySelector(".mes_text");
		if (mesText && textChanged) {
			if (hasCardMountedChildren(mesText)) {
				var rawMirror = typeof mesText.querySelector === "function" ? mesText.querySelector(".st-virtual-raw-mirror") : null;
				if (rawMirror && rawMirror.textContent !== text) {
					rawMirror.textContent = text;
				}
			} else if (mesText.textContent !== text) {
				mesText.textContent = text;
			}
		}
		mes.__stLastRawText = text;
	}
	var syncingVirtualDom = false;
	function syncVirtualStDom() {
		if (syncingVirtualDom) return;
		syncingVirtualDom = true;
		try {
			var chatEl = ensureVirtualStDom();
			if (!chatEl) return;
			var existing = [];
			var children = chatEl.children || chatEl.childNodes || [];
			for (var c = 0; c < children.length; c += 1) {
				var child = children[c];
				if (!child || child.nodeType !== 1) continue;
				var cls = String(child.className || "");
				if (cls === "mes" || cls.indexOf("mes ") === 0 || cls.indexOf(" mes") >= 0) {
					existing.push(child);
				}
			}
			for (var i = 0; i < floorsCache.length; i += 1) {
				var item = floorsCache[i];
				var node = existing[i];
				if (node) {
					updateVirtualMesNode(node, item);
				} else {
					chatEl.appendChild(createVirtualMesNode(item));
				}
			}
			for (var j = existing.length - 1; j >= floorsCache.length; j -= 1) {
				if (existing[j] && existing[j].parentNode === chatEl) {
					chatEl.removeChild(existing[j]);
				}
			}
			ensureChatUiObserver();
			revealCardMountedChatUi();
		} finally {
			syncingVirtualDom = false;
		}
	}

	function refreshChatMessages(query) {
		return callBridge("readFloors", query || {}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
			}
			return getChatMessages();
		});
	}
	function setChatMessages(updates) {
		if (!Array.isArray(updates)) {
			return Promise.reject(new Error("setChatMessages 的参数必须是数组"));
		}
		var operations = updates.map(function (item) {
			var op = {
				op: "set",
				message_id: item.message_id
			};
			if (item.message !== undefined) op.message = item.message;
			else if (item.mes !== undefined) op.message = item.mes;
			if (item.is_hidden !== undefined) op.is_hidden = Boolean(item.is_hidden);
			if (item.swipe_id !== undefined) op.swipe_id = item.swipe_id;
			return op;
		});
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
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
				role: item.role || (item.is_user ? "user" : (item.is_system ? "system" : "assistant")),
				message: String(item.message !== undefined ? item.message : (item.mes || ""))
			};
		});
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
			}
			return result;
		});
	}
	function deleteChatMessages(messageIds, options) {
		var mode = options && options.branch ? "branch" : "hide";
		var targets = [];
		if (typeof messageIds === "number") {
			targets = [resolveIndex(messageIds, floorsCache.length)];
		} else if (typeof messageIds === "string") {
			var bounds = resolveRange(messageIds, floorsCache.length);
			for (var i = bounds[0]; i <= bounds[1]; i += 1) targets.push(i);
		} else if (Array.isArray(messageIds)) {
			for (var j = 0; j < messageIds.length; j += 1) {
				var rawId = messageIds[j];
				var idNum = typeof rawId === "object" && rawId !== null ? Number(rawId.message_id) : Number(rawId);
				if (Number.isInteger(idNum)) targets.push(resolveIndex(idNum, floorsCache.length));
			}
		} else {
			return Promise.reject(new Error("deleteChatMessages 需要楼层下标或下标数组"));
		}
		var operations = targets
			.filter(function (id) { return Number.isInteger(id) && id >= 0; })
			.map(function (id) {
				return { op: "delete", message_id: id, mode: mode };
			});
		if (operations.length === 0) return Promise.resolve({ messages: getChatMessages() });
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
			}
			return result;
		});
	}

	function toWorldbookEntry(entry, index) {
		var keywords = Array.isArray(entry.keywords) ? clone(entry.keywords) : [];
		var disabled = Boolean(entry.disabled);
		var constant = Boolean(entry.constant);
		return {
			id: entry.id,
			uid: entry.id || index,
			name: entry.name,
			comment: entry.name,
			content: entry.content,
			constant: constant,
			keywords: keywords,
			keys: clone(keywords),
			disabled: disabled,
			enabled: !disabled,
			edited: Boolean(entry.edited),
			locked: Boolean(entry.locked),
			strategy: {
				type: constant ? "constant" : "selective",
				keys: clone(keywords)
			},
			position: {
				type: "before_character_definition",
				order: 100 + index
			}
		};
	}
	function toLoreMutationItem(entry, forceCreate) {
		if (!isObject(entry)) {
			throw new Error("世界书条目必须是对象");
		}
		var item = {};
		if (!forceCreate) {
			if (typeof entry.id === "string" && entry.id.length > 0) item.id = entry.id;
			else if (typeof entry.uid === "string" && entry.uid.length > 0) item.id = entry.uid;
		}
		var title = entry.name !== undefined ? entry.name : entry.comment;
		if (title !== undefined) item.name = String(title);
		if (entry.content !== undefined) item.content = String(entry.content);
		if (entry.constant !== undefined) {
			item.constant = Boolean(entry.constant);
		} else if (isObject(entry.strategy) && entry.strategy.type !== undefined) {
			item.constant = entry.strategy.type === "constant";
		}
		var rawKeys = Array.isArray(entry.keywords)
			? entry.keywords
			: (Array.isArray(entry.keys)
				? entry.keys
				: (isObject(entry.strategy) && Array.isArray(entry.strategy.keys) ? entry.strategy.keys : undefined));
		if (rawKeys !== undefined) {
			item.keywords = rawKeys.map(String);
		}
		if (entry.disabled !== undefined) {
			item.disabled = Boolean(entry.disabled);
		} else if (entry.enabled !== undefined) {
			item.disabled = !entry.enabled;
		}
		return item;
	}
	function resolveWorldbookArgs(nameOrEntries, maybeEntries) {
		if (Array.isArray(nameOrEntries)) return nameOrEntries;
		if (Array.isArray(maybeEntries)) return maybeEntries;
		if (isObject(nameOrEntries) && maybeEntries === undefined) return [nameOrEntries];
		if (isObject(maybeEntries)) return [maybeEntries];
		return null;
	}
	function getWorldbookNames() {
		return [boot.characterName || "story-lore"];
	}
	function getCharWorldbookNames() {
		var primary = boot.characterName || "story-lore";
		return { primary: primary, additional: [] };
	}
	function getChatWorldbookName() {
		return boot.characterName || "story-lore";
	}
	function getLorebookEntries() {
		return callBridge("readLore", {}).then(function (result) {
			if (result && Array.isArray(result.entries)) {
				loreCache = clone(result.entries);
			}
			return loreCache.map(toWorldbookEntry);
		});
	}
	function getWorldbook() {
		return getLorebookEntries();
	}
	function loadWorldInfo(name) {
		return getLorebookEntries().then(function (list) {
			var entries = Object.create(null);
			for (var i = 0; i < list.length; i += 1) {
				var item = list[i];
				entries[String(i)] = {
					uid: i,
					key: Array.isArray(item.keywords) ? clone(item.keywords) : [],
					keysecondary: [],
					comment: String(item.name || ""),
					content: String(item.content || ""),
					constant: Boolean(item.constant),
					selective: !item.constant,
					selectiveLogic: 0,
					addMemo: true,
					order: item.position && typeof item.position.order === "number" ? item.position.order : 100 + i,
					position: 0,
					disable: Boolean(item.disabled),
					probability: 100,
					useProbability: true,
					depth: 4
				};
			}
			return {
				name: typeof name === "string" && name.length > 0 ? name : getChatWorldbookName(),
				entries: entries
			};
		});
	}
	function saveWorldInfo() {
		return Promise.resolve();
	}
	function setLorebookEntries(entries) {
		if (!Array.isArray(entries)) {
			return Promise.reject(new Error("setLorebookEntries 的参数必须是数组"));
		}
		var normalized = entries.map(function (entry) {
			return toLoreMutationItem(entry, false);
		});
		return callBridge("writeLore", {
			renderer: boot.rendererId,
			entries: normalized
		}).then(function (result) {
			if (result && Array.isArray(result.entries)) {
				loreCache = clone(result.entries);
			}
			return result;
		});
	}
	function setWorldbook(nameOrEntries, maybeEntries) {
		var entries = resolveWorldbookArgs(nameOrEntries, maybeEntries);
		if (entries === null) {
			return Promise.reject(new Error("setWorldbook 需要世界书条目数组"));
		}
		return setLorebookEntries(entries);
	}
	function createLorebookEntries(nameOrEntries, maybeEntries) {
		var entries = resolveWorldbookArgs(nameOrEntries, maybeEntries);
		if (entries === null) {
			return Promise.reject(new Error("createLorebookEntries 需要世界书条目数组"));
		}
		var normalized = entries.map(function (entry) {
			return toLoreMutationItem(entry, true);
		});
		return callBridge("writeLore", {
			renderer: boot.rendererId,
			entries: normalized
		}).then(function (result) {
			if (result && Array.isArray(result.entries)) {
				loreCache = clone(result.entries);
			}
			return result;
		});
	}
	var lorebookSettingsCache = {
		selected_global_lorebooks: [],
		scan_depth: 2,
		context_percentage: 25,
		budget_cap: 0,
		min_activations: 0,
		max_depth: 0,
		max_recursion_steps: 0,
		include_names: true,
		recursive: true,
		case_sensitive: false,
		match_whole_words: false,
		use_group_scoring: false,
		overflow_alert: false,
		insertion_strategy: "character_first"
	};
	function getLorebookSettings() {
		return clone(lorebookSettingsCache);
	}
	function setLorebookSettings(partial) {
		if (isObject(partial)) {
			Object.keys(partial).forEach(function (k) {
				lorebookSettingsCache[k] = clone(partial[k]);
			});
		}
		return clone(lorebookSettingsCache);
	}
	function deleteLorebookEntries(nameOrIds, maybeIds) {
		var rawIds = Array.isArray(nameOrIds)
			? nameOrIds
			: (Array.isArray(maybeIds) ? maybeIds : (typeof maybeIds === "string" ? [maybeIds] : (typeof nameOrIds === "string" ? [nameOrIds] : [])));
		if (rawIds.length === 0) return Promise.resolve({ updated: 0, created: 0, entries: loreCache.map(toWorldbookEntry) });
		var mutations = rawIds.map(function (id) {
			return { id: String(id), disabled: true };
		});
		return setLorebookEntries(mutations);
	}
	function registerOverlay(descriptor) {
		return callBridge("overlay", descriptor);
	}

	function runBackgroundGenerate(mode, options) {
		var req = { renderer: boot.rendererId, mode: mode };
		if (typeof options === "string") {
			req.prompt = options;
		} else if (isObject(options)) {
			var promptText = options.user_input !== undefined
				? options.user_input
				: (options.prompt !== undefined ? options.prompt : options.inject_prompt);
			if (promptText !== undefined && promptText !== null) req.prompt = String(promptText);
			var sysText = options.system_prompt !== undefined ? options.system_prompt : options.systemPrompt;
			if (sysText !== undefined && sysText !== null) req.systemPrompt = String(sysText);
			if (Array.isArray(options.ordered_prompts)) {
				req.orderedPrompts = options.ordered_prompts
					.filter(function (item) { return isObject(item) && typeof item.content === "string"; })
					.map(function (item) {
						return {
							role: normalizePromptRole(item.role),
							content: item.content
						};
					});
			}
			var maxTok = options.max_tokens !== undefined ? options.max_tokens : options.maxTokens;
			if (typeof maxTok === "number" && isFinite(maxTok) && maxTok > 0) {
				req.maxTokens = Math.floor(maxTok);
			}
		}
		return callBridge("backgroundGenerate", req).then(function (result) {
			if (typeof result === "string") return result;
			if (isObject(result) && typeof result.text === "string") return result.text;
			return "";
		});
	}
	function generate(options) {
		return runBackgroundGenerate("generate", options);
	}
	function generateRaw(options) {
		return runBackgroundGenerate("raw", options);
	}
	function generateQuiet(options) {
		return runBackgroundGenerate("quiet", options);
	}

	function formatSlashValue(value) {
		if (value === undefined || value === null) return "";
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			return String(value);
		}
		return JSON.stringify(value);
	}
	function parseSlashScalar(text) {
		if (text === "true") return true;
		if (text === "false") return false;
		if (text.length > 0 && !isNaN(Number(text))) return Number(text);
		return text;
	}
	function splitSlashPipeline(script) {
		var stages = [];
		var current = "";
		var quoted = false;
		var passPipe = true;
		for (var i = 0; i < script.length; i += 1) {
			var ch = script[i];
			if (ch === "\\" && i + 1 < script.length) {
				current += ch + script[i + 1];
				i += 1;
				continue;
			}
			if (ch === '"') {
				quoted = !quoted;
				current += ch;
				continue;
			}
			if (ch === "|" && !quoted) {
				var nextIsBar = script[i + 1] === "|";
				stages.push({ text: current.trim(), receivePipe: passPipe });
				current = "";
				passPipe = !nextIsBar;
				if (nextIsBar) i += 1;
				continue;
			}
			current += ch;
		}
		if (quoted) throw new Error("指令引号未闭合");
		if (current.trim().length > 0) {
			stages.push({ text: current.trim(), receivePipe: passPipe });
		}
		return stages;
	}
	function tokenizeSlashStage(text) {
		var tokens = [];
		var current = "";
		var quoted = false;
		var started = false;
		for (var i = 0; i < text.length; i += 1) {
			var ch = text[i];
			if (ch === "\\" && i + 1 < text.length) {
				current += text[i + 1];
				started = true;
				i += 1;
				continue;
			}
			if (ch === '"') {
				quoted = !quoted;
				started = true;
				continue;
			}
			if (!quoted && /\s/.test(ch)) {
				if (started) {
					tokens.push(current);
					current = "";
					started = false;
				}
				continue;
			}
			current += ch;
			started = true;
		}
		if (quoted) throw new Error("指令引号未闭合");
		if (started) tokens.push(current);
		return tokens;
	}
	function parseSlashStage(text, pipeValue) {
		var expanded = text.replace(/\{\{pipe\}\}/gi, pipeValue);
		var tokens = tokenizeSlashStage(expanded);
		var cmdToken = tokens.shift();
		if (!cmdToken) throw new Error("指令不能为空");
		var cmdMatch = /^\/([A-Za-z0-9_-]+)$/.exec(cmdToken);
		if (cmdMatch === null) {
			throw new Error("只接受 / 开头的指令：" + cmdToken);
		}
		var named = Object.create(null);
		var unnamed = [];
		for (var i = 0; i < tokens.length; i += 1) {
			var tok = tokens[i];
			var namedMatch = /^([A-Za-z_][\w-]*)=([\s\S]*)$/.exec(tok);
			if (namedMatch !== null) {
				named[namedMatch[1].toLowerCase()] = namedMatch[2];
			} else {
				unnamed.push(tok);
			}
		}
		return {
			name: cmdMatch[1].toLowerCase(),
			named: named,
			unnamed: unnamed
		};
	}
	function executeSlashStage(stageText, pipe) {
		var stage = parseSlashStage(stageText, pipe);
		var name = stage.name;
		var named = stage.named;
		var rawArg = stage.unnamed.join(" ");
		var argument = rawArg.length > 0 ? rawArg : pipe;

		if (name === "setvar" || name === "setchatvar" || name === "setglobalvar") {
			var setKey = named.key;
			var setVal = argument;
			if (!setKey && stage.unnamed.length >= 2) {
				setKey = stage.unnamed[0];
				setVal = stage.unnamed.slice(1).join(" ");
			}
			if (!setKey) return Promise.reject(new Error("/" + name + " 需要参数 key"));
			insertOrAssignVariable(setKey, setVal);
			return Promise.resolve(setVal);
		}
		if (name === "getvar" || name === "getchatvar" || name === "getglobalvar") {
			var getKey = named.key || argument;
			if (!getKey) return Promise.reject(new Error("/" + name + " 需要变量名"));
			return Promise.resolve(formatSlashValue(getVariable(getKey)));
		}
		if (
			name === "addvar" || name === "addchatvar" || name === "addglobalvar" ||
			name === "incvar" || name === "incchatvar" || name === "incglobalvar" ||
			name === "decvar" || name === "decchatvar" || name === "decglobalvar"
		) {
			var isInc = name.indexOf("inc") === 0;
			var isDec = name.indexOf("dec") === 0;
			var addKey = isInc || isDec ? (named.key || argument) : (named.key || (stage.unnamed.length >= 2 ? stage.unnamed[0] : ""));
			var deltaStr = isInc ? "1" : (isDec ? "-1" : (named.key ? argument : stage.unnamed.slice(1).join(" ")));
			if (!addKey) return Promise.reject(new Error("/" + name + " 需要变量名"));
			var current = getVariable(addKey);
			var added = parseSlashScalar(deltaStr);
			var nextVal;
			if (Array.isArray(current)) {
				nextVal = current.concat([added]);
			} else {
				var baseNum = Number(current === undefined || current === null || current === "" ? 0 : current);
				var incNum = Number(added);
				nextVal = isNaN(baseNum) || isNaN(incNum)
					? formatSlashValue(current) + deltaStr
					: baseNum + incNum;
			}
			insertOrAssignVariable(addKey, nextVal);
			return Promise.resolve(formatSlashValue(nextVal));
		}
		if (name === "flushvar" || name === "flushchatvar" || name === "flushglobalvar") {
			var flushKey = named.key || argument;
			if (!flushKey) return Promise.reject(new Error("/" + name + " 需要变量名"));
			deleteVariable(flushKey);
			return Promise.resolve("");
		}
		if (name === "echo" || name === "pass" || name === "return") {
			if (name === "echo" && argument && window.toastr && typeof window.toastr.info === "function") {
				try {
					var sev = named.severity || "info";
					var toastFn = typeof window.toastr[sev] === "function" ? window.toastr[sev] : window.toastr.info;
					toastFn(argument);
				} catch (_ignored) {}
			}
			return Promise.resolve(argument);
		}
		if (name === "hide" || name === "unhide") {
			var range = argument.trim().length === 0 ? "latest" : argument.trim();
			var targets = getChatMessages(range);
			if (targets.length === 0) return Promise.resolve("");
			return setChatMessages(targets.map(function (msg) {
				return { message_id: msg.message_id, is_hidden: name === "hide" };
			})).then(function () { return ""; });
		}
		if (name === "send") {
			if (argument.trim().length === 0) {
				return Promise.reject(new Error("/send 后面要有消息内容"));
			}
			return callBridge("sendMessage", argument).then(function () {
				return argument;
			});
		}
		if (name === "sendas") {
			if (argument.trim().length === 0) {
				return Promise.reject(new Error("/sendas 后面要有消息内容"));
			}
			return createChatMessages([{
				role: "assistant",
				name: named.name || boot.characterName,
				message: argument
			}]).then(function () { return argument; });
		}
		if (name === "setinput" || name === "input") {
			return callBridge("fillInput", argument).then(function () {
				return argument;
			});
		}
		if (name === "trigger") {
			eventEmit(argument.trim(), "");
			return Promise.resolve("");
		}
		if (name === "gen" || name === "genraw") {
			if (argument.trim().length === 0) {
				return Promise.reject(new Error("/" + name + " 需要提示词内容"));
			}
			var genOpts = { prompt: argument };
			if (named.system) genOpts.systemPrompt = named.system;
			if (named.length && !isNaN(Number(named.length))) {
				genOpts.maxTokens = Number(named.length);
			}
			return runBackgroundGenerate(name === "genraw" ? "raw" : "generate", genOpts);
		}
		if (name === "inject") {
			return injectPrompts([{
				id: named.id || "slash-inject",
				content: argument,
				position: named.position || "in_chat",
				depth: named.depth !== undefined ? Number(named.depth) : 0,
				role: named.role || "system",
				ephemeral: named.ephemeral === "true" || named.once === "true"
			}]).then(function () { return argument; });
		}
		if (name === "uninject") {
			var targetId = named.id || argument.trim();
			return uninjectPrompts(targetId ? [targetId] : undefined).then(function () { return ""; });
		}
		return Promise.reject(new Error("不支持的指令：/" + name));
	}
	function triggerSlash(command) {
		var text = String(command === null || command === undefined ? "" : command).trim();
		if (text.length === 0) {
			return Promise.reject(new Error("指令不能为空"));
		}
		var stages;
		try {
			stages = splitSlashPipeline(text);
		} catch (error) {
			return Promise.reject(error);
		}
		if (stages.length === 0) {
			return Promise.reject(new Error("指令不能为空"));
		}
		var chain = Promise.resolve("");
		for (var i = 0; i < stages.length; i += 1) {
			(function (entry) {
				chain = chain.then(function (prevPipe) {
					return executeSlashStage(entry.text, entry.receivePipe ? prevPipe : "");
				});
			})(stages[i]);
		}
		return chain;
	}
	function openImage(source) {
		return callBridge("openImage", source);
	}
	function getTavernRegexes(option) {
		var list = Array.isArray(boot.tavernRegexes) ? boot.tavernRegexes : [];
		var opt = isObject(option) ? option : {};
		var scope = typeof opt.scope === "string" ? opt.scope : "all";
		var enableState = typeof opt.enable_state === "string" ? opt.enable_state : "all";
		var out = [];
		for (var i = 0; i < list.length; i += 1) {
			var item = list[i];
			if (!item) continue;
			if (scope !== "all" && item.scope !== scope) continue;
			if (enableState === "enabled" && !item.enabled) continue;
			if (enableState === "disabled" && item.enabled) continue;
			out.push(clone(item));
		}
		return out;
	}
	function isCharacterTavernRegexesEnabled() {
		return boot.regexEnabled !== false;
	}
	function getTavernHelperVersion() {
		return "3.6.0";
	}
	function getTavernVersion() {
		return "1.12.11";
	}
	var scriptButtonsById = Object.create(null);
	var scriptButtonsOrder = [];
	var scriptInfoCache = "";
	function getScriptId() {
		return String(window.__stCurrentScriptId || boot.rendererId || boot.storyId || "st-helper-host");
	}
	function getScriptName() {
		return String(window.__stCurrentScriptName || boot.characterName || "card-script");
	}
	function getScriptInfo() {
		return scriptInfoCache;
	}
	function replaceScriptInfo(info) {
		scriptInfoCache = info === undefined || info === null ? "" : String(info);
		return scriptInfoCache;
	}
	function getIframeName() {
		return String(window.__stCurrentScriptId || boot.nodeId || boot.storyId || "st-frame");
	}
	function resolveScriptButtonsArgs(scriptIdOrButtons, maybeButtons) {
		if (Array.isArray(scriptIdOrButtons)) {
			return { scriptId: getScriptId(), buttons: scriptIdOrButtons };
		}
		if (typeof scriptIdOrButtons === "string" && Array.isArray(maybeButtons)) {
			return { scriptId: scriptIdOrButtons || getScriptId(), buttons: maybeButtons };
		}
		return { scriptId: getScriptId(), buttons: null };
	}
	function renderHostScriptButtonsBar() {
		if (typeof document === "undefined") return;
		var hostRoot = document.getElementById("st-host-root");
		if (!hostRoot) return;
		var entries = [];
		for (var s = 0; s < scriptButtonsOrder.length; s += 1) {
			var sid = scriptButtonsOrder[s];
			var list = scriptButtonsById[sid] || [];
			for (var i = 0; i < list.length; i += 1) {
				var btn = list[i];
				if (!btn || typeof btn.name !== "string" || btn.name.trim().length === 0) continue;
				if (btn.visible === false) continue;
				entries.push({ scriptId: sid, name: btn.name });
			}
		}
		var existing = document.getElementById("st-script-buttons-bar");
		if (entries.length === 0) {
			if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
			return;
		}
		if (!existing) {
			existing = document.createElement("div");
			existing.id = "st-script-buttons-bar";
			existing.className = "st-script-buttons-bar";
			existing.style.display = "flex";
			existing.style.flexWrap = "wrap";
			existing.style.gap = "8px";
			existing.style.padding = "10px 12px";
			existing.style.borderBottom = "1px solid var(--line, rgba(128,128,128,0.22))";
			hostRoot.appendChild(existing);
		}
		while (existing.firstChild) {
			existing.removeChild(existing.firstChild);
		}
		for (var idx = 0; idx < entries.length; idx += 1) {
			(function (entry) {
				var buttonEl = document.createElement("button");
				buttonEl.type = "button";
				buttonEl.className = "st-script-button";
				buttonEl.textContent = entry.name;
				buttonEl.setAttribute("data-script-id", entry.scriptId);
				buttonEl.style.padding = "6px 12px";
				buttonEl.style.borderRadius = "6px";
				buttonEl.style.border = "1px solid var(--line-strong, rgba(128,128,128,0.35))";
				buttonEl.style.background = "var(--raise, rgba(128,128,128,0.1))";
				buttonEl.style.color = "var(--ink, inherit)";
				buttonEl.style.font = "13px/1.4 var(--f-ui, sans-serif)";
				buttonEl.style.cursor = "pointer";
				buttonEl.addEventListener("click", function () {
					eventEmit("st_button:" + entry.scriptId + ":" + entry.name);
				});
				existing.appendChild(buttonEl);
			})(entries[idx]);
		}
	}
	function getScriptButtons(scriptId) {
		var sid = typeof scriptId === "string" && scriptId.length > 0 ? scriptId : getScriptId();
		return clone(scriptButtonsById[sid] || []);
	}
	function getButtonEvent(buttonName, scriptId) {
		var sid = typeof scriptId === "string" && scriptId.length > 0 ? scriptId : getScriptId();
		return "st_button:" + sid + ":" + String(buttonName === undefined || buttonName === null ? "" : buttonName);
	}
	function eventOnButton(buttonName, listener) {
		return eventOn(getButtonEvent(buttonName), listener);
	}
	function replaceScriptButtons(scriptIdOrButtons, maybeButtons) {
		var resolved = resolveScriptButtonsArgs(scriptIdOrButtons, maybeButtons);
		if (resolved.buttons !== null) {
			if (scriptButtonsOrder.indexOf(resolved.scriptId) === -1) {
				scriptButtonsOrder.push(resolved.scriptId);
			}
			scriptButtonsById[resolved.scriptId] = clone(resolved.buttons);
			renderHostScriptButtonsBar();
		}
		return clone(scriptButtonsById[resolved.scriptId] || []);
	}
	function appendInexistentScriptButtons(scriptIdOrButtons, maybeButtons) {
		var resolved = resolveScriptButtonsArgs(scriptIdOrButtons, maybeButtons);
		var sid = resolved.scriptId;
		var current = scriptButtonsById[sid] || (scriptButtonsById[sid] = []);
		if (scriptButtonsOrder.indexOf(sid) === -1) scriptButtonsOrder.push(sid);
		if (resolved.buttons === null) return clone(current);
		var existing = Object.create(null);
		for (var i = 0; i < current.length; i += 1) {
			var item = current[i];
			if (item && typeof item.name === "string") existing[item.name] = 1;
		}
		for (var j = 0; j < resolved.buttons.length; j += 1) {
			var candidate = resolved.buttons[j];
			if (!candidate || typeof candidate !== "object") continue;
			var name = typeof candidate.name === "string" ? candidate.name : "";
			if (name && existing[name]) continue;
			if (name) existing[name] = 1;
			current.push(clone(candidate));
		}
		renderHostScriptButtonsBar();
		return clone(current);
	}
	function saveChat() {
		return Promise.resolve();
	}
	function saveChatConditional() {
		return Promise.resolve();
	}
	function saveChatDebounced() {
		return Promise.resolve();
	}
	function saveSettings() {
		return Promise.resolve();
	}
	function saveSettingsDebounced() {
		return Promise.resolve();
	}
	function saveMetadata() {
		return Promise.resolve();
	}
	function saveMetadataDebounced() {
		return Promise.resolve();
	}
	function reloadCurrentChat() {
		return refreshChatMessages().then(function () {}, function () {});
	}
	function updateMessageBlock() {
		syncVirtualStDom();
	}
	function updateChatMetadata(patch) {
		if (!isObject(window.chat_metadata)) window.chat_metadata = {};
		if (isObject(patch)) {
			Object.keys(patch).forEach(function (k) {
				window.chat_metadata[k] = clone(patch[k]);
			});
		}
		return Promise.resolve();
	}
	function printMessages() {
		syncVirtualStDom();
		return Promise.resolve();
	}
	function getThumbnailUrl() {
		return "";
	}
	function getRequestHeaders() {
		return {};
	}
	function renderExtensionTemplateAsync() {
		return Promise.resolve("");
	}
	function writeExtensionField() {
		return Promise.resolve();
	}
	function addOneMessage() {}
	function registerMacro() {}
	function unregisterMacro() {}
	function callPopup() {
		return Promise.resolve(true);
	}
	var POPUP_TYPE = Object.freeze({
		TEXT: 1,
		CONFIRM: 2,
		INPUT: 3,
		DISPLAY: 4,
		CROP: 5
	});
	var POPUP_RESULT = Object.freeze({
		AFFIRMATIVE: 1,
		NEGATIVE: 0,
		CANCELLED: null
	});
	window.POPUP_TYPE = POPUP_TYPE;
	window.POPUP_RESULT = POPUP_RESULT;
	function reloadIframe() {}
	function refreshOneMessage() {
		return refreshChatMessages();
	}
	function isAdmin() {
		return true;
	}
	function initializeGlobal(name, value) {
		if (typeof name === "string" && window[name] === undefined) {
			window[name] = value;
		}
		return typeof name === "string" ? window[name] : value;
	}
	function setExtensionPrompt(key, value, position, depth, _scan, role) {
		var promptId = String(key || "ext-prompt");
		var text = value === undefined || value === null ? "" : String(value);
		if (text.trim().length === 0) {
			return uninjectPrompts([promptId]);
		}
		var posMap = { 0: "after_prompt", 1: "in_chat", 2: "before_prompt" };
		var roleMap = { 0: "system", 1: "user", 2: "assistant" };
		return injectPrompts([{
			id: promptId,
			content: text,
			position: typeof position === "number" ? (posMap[position] || "in_chat") : normalizePromptPosition(position),
			depth: typeof depth === "number" && isFinite(depth) ? depth : 0,
			role: typeof role === "number" ? (roleMap[role] || "system") : normalizePromptRole(role)
		}]);
	}
	var defaultPowerUserSettings = {
		auto_fix_generated_markdown: false,
		markdown_escape_strings: "",
		collapse_newlines: false,
		render_formulas: false,
		fast_ui_mode: false,
		waifuMode: false,
		movingUI: false,
		noShadows: false,
		theme: "Default",
		persona_description: "",
		persona_description_position: 0,
		personas: {}
	};
	if (!isObject(window.power_user)) {
		window.power_user = clone(defaultPowerUserSettings);
	}
	if (!isObject(window.powerUserSettings)) {
		window.powerUserSettings = window.power_user;
	}
	if (!isObject(window.extension_settings)) {
		window.extension_settings = {};
	}
	if (!isObject(window.chat_metadata)) {
		window.chat_metadata = {};
	}
	window.saveChat = saveChat;
	window.saveChatConditional = saveChatConditional;
	window.saveChatDebounced = saveChatDebounced;
	window.saveSettings = saveSettings;
	window.saveSettingsDebounced = saveSettingsDebounced;
	window.saveMetadata = saveMetadata;
	window.saveMetadataDebounced = saveMetadataDebounced;
	window.reloadCurrentChat = reloadCurrentChat;
	window.updateMessageBlock = updateMessageBlock;
	window.updateChatMetadata = updateChatMetadata;

	var mvuEvents = {
		VARIABLE_INITIALIZED: "mag_variable_initialized",
		VARIABLE_UPDATE_STARTED: "mag_variable_update_started",
		SINGLE_VARIABLE_UPDATED: "mag_single_variable_updated",
		VARIABLE_UPDATE_ENDED: "mag_variable_update_ended",
		BEFORE_MESSAGE_UPDATE: "mag_before_message_update",
		COMMAND_PARSED: "mag_command_parsed",
		UPDATE_VARIABLE: "mag_update_variable"
	};
	var mvuGlobal = {
		events: mvuEvents,
		getMvuData: function () { return { stat_data: getVariables(), initialized_lorebooks: {} }; },
		replaceMvuData: function (data) {
			if (isObject(data) && isObject(data.stat_data)) replaceVariables(data.stat_data);
			else if (isObject(data)) replaceVariables(data);
			return Promise.resolve();
		},
		getMvuVariable: function (mvuData, path, options) {
			var root = isObject(mvuData) && isObject(mvuData.stat_data) ? mvuData.stat_data : local;
			var val = readPath(root, splitPath(path));
			return val === undefined && isObject(options) ? options.default_value : clone(val);
		},
		setMvuVariable: function (mvuData, path, newValue) {
			var segments = splitPath(path);
			if (segments.length === 0) return Promise.resolve(false);
			if (isObject(mvuData) && isObject(mvuData.stat_data)) {
				writePath(mvuData.stat_data, segments, clone(newValue));
			}
			insertOrAssignVariable(segments, newValue);
			return Promise.resolve(true);
		},
		getVariable: getVariable,
		setVariable: insertOrAssignVariable,
		insertOrAssignVariable: insertOrAssignVariable,
		insertOrAssignVariables: insertOrAssignVariables,
		replaceVariables: replaceVariables,
		updateVariablesWith: updateVariablesWith,
		deleteVariable: deleteVariable,
		parseMessage: function () { return Promise.resolve(undefined); },
		isDuringExtraAnalysis: function () { return false; }
	};
	window.Mvu = mvuGlobal;

	function substituteParams(text) {
		return String(text === null || text === undefined ? "" : text)
			.replace(/\{\{char\}\}/gi, boot.characterName)
			.replace(/\{\{user\}\}/gi, "你");
	}
	var stEventSource = Object.freeze({
		on: eventOn,
		once: eventOnce,
		emit: eventEmit,
		removeListener: eventRemoveListener,
		makeFirst: eventMakeFirst,
		makeLast: eventMakeLast
	});
	function buildReadOnlyStContext() {
		var chatSnapshot = floorsCache.map(toStChatMessage);
		var firstMes = chatSnapshot.length > 0 ? chatSnapshot[0].message : "";
		if (!isObject(window.chat_metadata)) window.chat_metadata = {};
		if (!isObject(window.extension_settings)) window.extension_settings = {};
		if (!isObject(window.power_user)) window.power_user = clone(defaultPowerUserSettings);
		return Object.freeze({
			chat: chatSnapshot,
			name1: "你",
			name2: boot.characterName,
			characterId: 0,
			groupId: null,
			chatId: boot.storyId || boot.nodeId,
			characters: [{
				name: boot.characterName,
				description: "",
				first_mes: firstMes,
				data: { name: boot.characterName }
			}],
			chatMetadata: window.chat_metadata,
			extensionSettings: window.extension_settings,
			powerUserSettings: window.power_user,
			power_user: window.power_user,
			chatCompletionSettings: {},
			mainApi: "openai",
			maxContext: boot.maxContext || 8192,
			onlineStatus: "connected",
			eventSource: stEventSource,
			event_types: deepFreeze(clone(boot.events)),
			getCurrentChatId: function () { return boot.storyId || boot.nodeId; },
			getCharacterCardFields: function () {
				return { name: boot.characterName, description: "", first_mes: firstMes };
			},
			substituteParams: substituteParams,
			executeSlashCommands: function (cmd) { return triggerSlash(cmd); },
			executeSlashCommandsWithOptions: function (cmd) { return triggerSlash(cmd); },
			saveChat: saveChat,
			saveChatConditional: saveChatConditional,
			saveChatDebounced: saveChatDebounced,
			saveSettings: saveSettings,
			saveSettingsDebounced: saveSettingsDebounced,
			saveMetadata: saveMetadata,
			saveMetadataDebounced: saveMetadataDebounced,
			updateChatMetadata: updateChatMetadata,
			reloadCurrentChat: reloadCurrentChat,
			updateMessageBlock: updateMessageBlock,
			printMessages: printMessages,
			getThumbnailUrl: getThumbnailUrl,
			getRequestHeaders: getRequestHeaders,
			renderExtensionTemplateAsync: renderExtensionTemplateAsync,
			writeExtensionField: writeExtensionField,
			addOneMessage: addOneMessage,
			setExtensionPrompt: setExtensionPrompt,
			generateQuietPrompt: function (prompt) { return generateQuiet(prompt); },
			generateRaw: generateRaw,
			registerMacro: registerMacro,
			unregisterMacro: unregisterMacro,
			callPopup: callPopup,
			callGenericPopup: callPopup,
			POPUP_TYPE: POPUP_TYPE,
			POPUP_RESULT: POPUP_RESULT,
			loadWorldInfo: loadWorldInfo,
			saveWorldInfo: saveWorldInfo,
			world_names: getWorldbookNames(),
			selected_group: null,
			Popup: deepFreeze({
				show: {
					confirm: callPopup,
					input: function () { return Promise.resolve(""); },
					text: callPopup
				}
			}),
			$native: deepFreeze(clone(nativeView)),
			nativeProjection: deepFreeze(clone(nativeView))
		});
	}
	var frozenSillyTavern = Object.freeze({
		getContext: buildReadOnlyStContext,
		get chat() { return floorsCache.map(toStChatMessage); },
		get name1() { return "你"; },
		get name2() { return boot.characterName; },
		get characterId() { return 0; },
		get groupId() { return null; },
		get chatId() { return boot.storyId || boot.nodeId; },
		get characters() {
			var firstMes = floorsCache.length > 0 ? String(floorsCache[0].message || "") : "";
			return [{
				name: boot.characterName,
				description: "",
				first_mes: firstMes,
				data: { name: boot.characterName }
			}];
		},
		get chatMetadata() { return isObject(window.chat_metadata) ? window.chat_metadata : {}; },
		get extensionSettings() { return isObject(window.extension_settings) ? window.extension_settings : {}; },
		get powerUserSettings() { return isObject(window.power_user) ? window.power_user : defaultPowerUserSettings; },
		get power_user() { return isObject(window.power_user) ? window.power_user : defaultPowerUserSettings; },
		get eventSource() { return stEventSource; },
		get event_types() { return clone(boot.events); },
		getCurrentChatId: function () { return boot.storyId || boot.nodeId; },
		substituteParams: substituteParams,
		executeSlashCommands: function (cmd) { return triggerSlash(cmd); },
		executeSlashCommandsWithOptions: function (cmd) { return triggerSlash(cmd); },
		saveChat: saveChat,
		saveChatConditional: saveChatConditional,
		saveChatDebounced: saveChatDebounced,
		saveSettings: saveSettings,
		saveSettingsDebounced: saveSettingsDebounced,
		saveMetadata: saveMetadata,
		saveMetadataDebounced: saveMetadataDebounced,
		updateChatMetadata: updateChatMetadata,
		reloadCurrentChat: reloadCurrentChat,
		updateMessageBlock: updateMessageBlock,
		printMessages: printMessages,
		getThumbnailUrl: getThumbnailUrl,
		getRequestHeaders: getRequestHeaders,
		renderExtensionTemplateAsync: renderExtensionTemplateAsync,
		writeExtensionField: writeExtensionField,
		addOneMessage: addOneMessage,
		setExtensionPrompt: setExtensionPrompt,
		generateQuietPrompt: function (prompt) { return generateQuiet(prompt); },
		generateRaw: generateRaw,
		registerMacro: registerMacro,
		unregisterMacro: unregisterMacro,
		callPopup: callPopup,
		callGenericPopup: callPopup,
		POPUP_TYPE: POPUP_TYPE,
		POPUP_RESULT: POPUP_RESULT,
		loadWorldInfo: loadWorldInfo,
		saveWorldInfo: saveWorldInfo,
		get world_names() { return getWorldbookNames(); },
		get selected_group() { return null; }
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
				var emitFloorSyncEvents = function () {
					if (evtName === "floor:added") eventEmit(boot.events.MESSAGE_RECEIVED || "message_received", getLastMessageId());
					if (evtName === "floor:updated") eventEmit(boot.events.MESSAGE_UPDATED || "message_updated", getLastMessageId());
					if (evtName === "branch:switched") eventEmit(boot.events.CHAT_CHANGED || "chat_changed", boot.storyId || boot.nodeId);
					eventEmit(evtName, payload);
				};
				if (payload && Array.isArray(payload.floorsWindow)) {
					floorsCache = clone(payload.floorsWindow);
					syncVirtualStDom();
					emitFloorSyncEvents();
					return;
				}
				if (window.dramaticerBridge && typeof window.dramaticerBridge.readFloors === "function") {
					refreshChatMessages().then(emitFloorSyncEvents, emitFloorSyncEvents);
					return;
				}
				syncVirtualStDom();
				emitFloorSyncEvents();
				return;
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
		insertVariables: insertOrAssignVariables,
		replaceVariables: replaceVariables,
		updateVariablesWith: updateVariablesWith,
		deleteVariable: deleteVariable,
		eventOn: eventOn,
		eventOnce: eventOnce,
		eventMakeFirst: eventMakeFirst,
		eventMakeLast: eventMakeLast,
		eventEmit: eventEmit,
		eventOnButton: eventOnButton,
		getButtonEvent: getButtonEvent,
		eventRemoveListener: eventRemoveListener,
		eventClearEvent: eventClearEvent,
		eventClearAll: eventClearAll,
		injectPrompts: injectPrompts,
		uninjectPrompts: uninjectPrompts,
		getInjectedPrompts: getInjectedPrompts,
		getChatMessages: getChatMessages,
		getChatMessage: getChatMessage,
		getLastMessageId: getLastMessageId,
		getCurrentMessageId: getCurrentMessageId,
		refreshChatMessages: refreshChatMessages,
		setChatMessages: setChatMessages,
		updateChatMessages: setChatMessages,
		createChatMessages: createChatMessages,
		deleteChatMessages: deleteChatMessages,
		getLorebookEntries: getLorebookEntries,
		setLorebookEntries: setLorebookEntries,
		createLorebookEntries: createLorebookEntries,
		deleteLorebookEntries: deleteLorebookEntries,
		getWorldbook: getWorldbook,
		setWorldbook: setWorldbook,
		replaceWorldbook: setWorldbook,
		getWorldbookNames: getWorldbookNames,
		getCharWorldbookNames: getCharWorldbookNames,
		getChatWorldbookName: getChatWorldbookName,
		createWorldbookEntries: createLorebookEntries,
		deleteWorldbookEntries: deleteLorebookEntries,
		getLorebookSettings: getLorebookSettings,
		setLorebookSettings: setLorebookSettings,
		getWorldbookSettings: getLorebookSettings,
		setWorldbookSettings: setLorebookSettings,
		generate: generate,
		generateRaw: generateRaw,
		generateQuiet: generateQuiet,
		registerOverlay: registerOverlay,
		triggerSlash: triggerSlash,
		triggerSlashWithResult: triggerSlash,
		openImage: openImage,
		getTavernRegexes: getTavernRegexes,
		isCharacterTavernRegexesEnabled: isCharacterTavernRegexesEnabled,
		getTavernHelperVersion: getTavernHelperVersion,
		getTavernVersion: getTavernVersion,
		getScriptId: getScriptId,
		getScriptName: getScriptName,
		getScriptInfo: getScriptInfo,
		replaceScriptInfo: replaceScriptInfo,
		getIframeName: getIframeName,
		getScriptButtons: getScriptButtons,
		replaceScriptButtons: replaceScriptButtons,
		appendInexistentScriptButtons: appendInexistentScriptButtons,
		reloadIframe: reloadIframe,
		refreshOneMessage: refreshOneMessage,
		registerMacroLike: registerMacro,
		unregisterMacroLike: unregisterMacro,
		isAdmin: isAdmin,
		initializeGlobal: initializeGlobal,
		substitudeMacros: substituteParams,
		substituteMacros: substituteParams,
		tavern_events: boot.events
	};
	Object.keys(api).forEach(function (name) {
		window[name] = api[name];
	});
	window.TavernHelper = api;
	window.tavern_events = boot.events;

	window.__stReportSecurityError = reportSecurityError;
	window.__stReportRuntimeError = reportRuntimeError;
	window.__stSyncVirtualDom = syncVirtualStDom;
	window.__stRegexDiagnostics = deepFreeze(Array.isArray(boot.regexDiagnostics) ? clone(boot.regexDiagnostics) : []);
	if (window.__stRegexDiagnostics.length > 0) {
		try {
			console.warn("[st-compat] 已隔离跳过异常显示正则：", window.__stRegexDiagnostics);
		} catch (_ignored) {}
	}

	// 在跨源隔离沙箱中构建虚拟酒馆 DOM 镜像（#sheld / #chat / .mes > .mes_text / #send_form / #send_textarea）
	syncVirtualStDom();

	// 提供沙箱内安全可读可写父窗口代理（绝不触碰真实跨域父窗口，同时支持读写自定义标记与转发沙箱全局 API）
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
		"MutationObserver", "ResizeObserver", "IntersectionObserver",
		"Node", "Element", "HTMLElement", "SVGElement", "Document", "DocumentFragment",
		"Text", "Comment", "NodeList", "HTMLCollection", "DOMParser", "XMLSerializer", "Range", "Selection",
		"URL", "URLSearchParams", "Blob", "File", "FileReader", "FormData", "Headers", "Request", "Response",
		"AbortController", "AbortSignal", "TextEncoder", "TextDecoder", "Image", "Audio", "Option",
		"DecompressionStream", "CompressionStream", "ReadableStream", "WritableStream", "TransformStream",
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
		"$", "jQuery", "_", "Vue", "toastr", "z", "Zod", "YAML", "jsyaml"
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
				"return (function () { return eval(arguments[0]); });"
			);
			var safeLoc = resolveSafeParentLocation();
			return factory(parentProxy, parentProxy, parentProxy, parentProxy, parentProxy, safeLoc).call(parentProxy, code);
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
	})();

	// 拦截通过 host.document.createElement("script") + head/body.appendChild 注入的跨帧跳板脚本：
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
	}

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
	});
})();`;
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

export function wrapStCompatModuleScript(content: string): string {
	return rewriteStCompatParentRefs(content, {
		rewriteBareParentKnownProps: true,
	});
}

function isEsModuleScript(content: string): boolean {
	return /^\s*(?:import(?:\s+[\s\S]*?\s+from\s+|\s*["'])|export\s+)/m.test(
		content,
	);
}
