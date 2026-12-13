// 酒馆沙箱垫片：正则列表查询、脚本元信息与宿主按钮栏、ST 全局兼容存根与默认偏好对象。

export function buildShimHostGlobalsRuntime(): string {
	return String.raw`	function getTavernRegexes(option) {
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
		return "4.13.0";
	}
	function getTavernVersion() {
		return "1.18.0";
	}
	function getLoadedPresetName() {
		return typeof boot.presetName === "string" && boot.presetName.length > 0 ? boot.presetName : "default";
	}
	function getPreset(name) {
		var target = typeof name === "string" && name.length > 0 ? name : getLoadedPresetName();
		return {
			name: target,
			prompts: Array.isArray(boot.presetPrompts) ? clone(boot.presetPrompts) : [],
			extensions: isObject(boot.presetExtensions) ? clone(boot.presetExtensions) : {}
		};
	}
	function formatAsDisplayedMessage(text, _option) {
		var rawText = text === undefined || text === null ? "" : String(text);
		return typeof substituteParams === "function" ? substituteParams(rawText) : rawText;
	}
	function getCharData(name) {
		var charName = typeof name === "string" && name.length > 0 ? name : String(boot.characterName || "");
		return {
			name: charName,
			description: typeof boot.characterDescription === "string" ? boot.characterDescription : "",
			personality: "",
			scenario: "",
			first_mes: ""
		};
	}
	function getCharacterNames() {
		var charName = String(boot.characterName || "").trim();
		return charName.length > 0 ? [charName] : [];
	}
	// Pinia 4 / Vue 3 运行时必需全局标志（对齐 JS-Slash-Runner predefine.js）
	if (typeof window.__VUE_PROD_DEVTOOLS__ === "undefined") window.__VUE_PROD_DEVTOOLS__ = false;
	if (typeof window.__VUE_OPTIONS_API__ === "undefined") window.__VUE_OPTIONS_API__ = true;
	if (typeof window.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ === "undefined") window.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ = false;
	function errorCatched(fn) {
		if (typeof fn !== "function") return fn;
		return function () {
			try {
				var result = fn.apply(this, arguments);
				if (result && typeof result.catch === "function") {
					return result.catch(function (error) {
						reportRuntimeError(getScriptName(), error);
						return undefined;
					});
				}
				return result;
			} catch (error) {
				reportRuntimeError(getScriptName(), error);
				return undefined;
			}
		};
	}
	window.errorCatched = errorCatched;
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
		var bridgedToParent = false;
		if (typeof parent !== "undefined" && parent && parent !== window && typeof parent.postMessage === "function") {
			try {
				parent.postMessage({ type: "floor:script-buttons", buttons: entries }, "*");
				bridgedToParent = true;
			} catch (_ignored) {}
		}
		var hostRoot = document.getElementById("st-host-root");
		if (!hostRoot) return;
		var existing = document.getElementById("st-script-buttons-bar");
		if (entries.length === 0) {
			if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
			return;
		}
		if (!existing) {
			existing = document.createElement("div");
			existing.id = "st-script-buttons-bar";
			existing.className = "st-script-buttons-bar";
			if (bridgedToParent) {
				// 按钮栏已由宿主渲染在输入台上方（等价 #qr--bar），iframe 内仅保留隐藏虚拟镜像以兼容脚本 DOM 查询。
				existing.setAttribute("data-st-virtual-dom", "true");
				existing.style.display = "none";
			} else {
				existing.style.display = "flex";
				existing.style.flexWrap = "wrap";
				existing.style.gap = "8px";
				existing.style.padding = "10px 12px";
				existing.style.borderBottom = "1px solid var(--line, rgba(128,128,128,0.22))";
			}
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
	var globalWaiters = Object.create(null);
	function readGlobalSlot(name) {
		if (window[name] !== undefined) return window[name];
		if (window.__stParentShim && window.__stParentShim[name] !== undefined) {
			return window.__stParentShim[name];
		}
		return undefined;
	}
	function initializeGlobal(name, value) {
		if (typeof name === "string") {
			if (window[name] === undefined) window[name] = value;
			var resolved = window[name];
			var waiters = globalWaiters[name];
			if (waiters) {
				delete globalWaiters[name];
				for (var i = 0; i < waiters.length; i += 1) {
					try { waiters[i](resolved); } catch (_ignored) {}
				}
			}
			return resolved;
		}
		return value;
	}
	function waitGlobalInitialized(name, timeoutMs) {
		var key = typeof name === "string" ? name : "";
		if (!key) return Promise.resolve(undefined);
		var existing = readGlobalSlot(key);
		if (existing !== undefined) return Promise.resolve(existing);
		return new Promise(function (resolve) {
			var done = false;
			var timer = null;
			var poll = null;
			function finish(val) {
				if (done) return;
				done = true;
				if (timer !== null) clearTimeout(timer);
				if (poll !== null) clearInterval(poll);
				resolve(val);
			}
			(globalWaiters[key] || (globalWaiters[key] = [])).push(finish);
			poll = setInterval(function () {
				var cur = readGlobalSlot(key);
				if (cur !== undefined) finish(cur);
			}, 40);
			var maxWait = typeof timeoutMs === "number" && isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000;
			timer = setTimeout(function () { finish(readGlobalSlot(key)); }, maxWait);
		});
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
	if (!Array.isArray(window.extension_settings.regex)) {
		window.extension_settings.regex = [];
	}
	if (!Array.isArray(window.extension_settings.disabledExtensions)) {
		window.extension_settings.disabledExtensions = [];
	}
	// 仅在当前故事真实启用对应兼容子插件时，如实声明运行期能力供原卡自检读取，绝不虚报。
	if (boot.ejsActive === true && !isObject(window.extension_settings.EjsTemplate)) {
		window.extension_settings.EjsTemplate = {
			enabled: true,
			debug: false
		};
	}
	if (boot.mvuActive === true && !isObject(window.extension_settings.mvu_settings)) {
		window.extension_settings.mvu_settings = {
			"更新方式": "随AI输出",
			"通知": {
				"变量更新出错": true,
				"额外模型解析中": false
			},
			"自动清理变量": {
				"启用": false
			}
		};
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
	window.updateChatMetadata = updateChatMetadata;`;
}
