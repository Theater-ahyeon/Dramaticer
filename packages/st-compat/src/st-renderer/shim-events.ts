// 酒馆沙箱垫片：事件总线（含递归深度守卫）、提示词注入队列与宿主 postMessage 事件同步。

export function buildShimEventsRuntime(): string {
	return String.raw`	function removeListener(type, entry) {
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
	function eventEmitAndWait(type) {
		var depth = emitDepth[type] || 0;
		if (depth >= 8 || totalEmitDepth >= 24) return Promise.resolve();
		emitDepth[type] = depth + 1;
		totalEmitDepth += 1;
		var args = Array.prototype.slice.call(arguments, 1);
		var list = (listeners[type] || []).slice();
		var tasks = [];
		try {
			for (var index = 0; index < list.length; index += 1) {
				var entry = list[index];
				if (entry.once) removeListener(type, entry);
				try {
					tasks.push(Promise.resolve(entry.listener.apply(undefined, args)));
				} catch (error) {
					report(error);
				}
			}
		} finally {
			emitDepth[type] = depth;
			totalEmitDepth -= 1;
		}
		return Promise.all(tasks).then(function () {});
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
	}`;
}

export function buildShimHostMessageListenerRuntime(): string {
	return String.raw`	if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
		window.addEventListener("message", function (event) {
			if (typeof parent !== "undefined" && event.source !== parent) return;
			var data = event.data;
			if (!data || typeof data !== "object" || data.type !== "sandbox:event") return;
			var evtName = data.event;
			var payload = data.payload;
			if (evtName === "script-button:click" && isObject(payload)) {
				var btnScriptId = typeof payload.scriptId === "string" ? payload.scriptId : "";
				var btnName = typeof payload.name === "string" ? payload.name : "";
				if (btnName) {
					eventEmit("st_button:" + btnScriptId + ":" + btnName);
				}
				return;
			}
			if (evtName === "state:changed" && isObject(payload)) {
				var mvuUpdated = false;
				if (isObject(payload.mvu)) {
					syncChatScopeFromMvu(payload.mvu);
					mvuUpdated = true;
				}
				if (isObject(payload.nativeState)) nativeView = deepFreeze(clone(payload.nativeState));
				if (mvuUpdated) {
					var mvuSnapshot = { stat_data: getVariables(), initialized_lorebooks: {} };
					eventEmit("mag_variable_update_ended", mvuSnapshot);
					eventEmit("VARIABLE_UPDATE_ENDED", mvuSnapshot);
				}
			}
			if (evtName === "floor:sent") {
				eventEmit(boot.events.MESSAGE_SENT || "message_sent", getLastMessageId());
				eventEmit(evtName, payload);
				return;
			}
			if (evtName === "floor:added" || evtName === "floor:updated" || evtName === "branch:switched") {
				var emitFloorSyncEvents = function () {
					if (evtName === "floor:added") {
						var latestId = getLastMessageId();
						eventEmit(boot.events.MESSAGE_RECEIVED || "message_received", latestId);
						eventEmit(boot.events.GENERATION_STOPPED || "generation_stopped", latestId);
						eventEmit(boot.events.GENERATION_ENDED || "generation_ended", latestId);
					}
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
	}`;
}
