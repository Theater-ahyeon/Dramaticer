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
	window.updateChatMetadata = updateChatMetadata;`;
}
