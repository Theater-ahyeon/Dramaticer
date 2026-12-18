// 酒馆沙箱垫片：window.Mvu、只读冻结 SillyTavern.getContext() 与 TavernHelper 全局 API 暴露。

export function buildShimStContextRuntime(): string {
	return String.raw`	var mvuEvents = {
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
		getMvuData: getMvuSnapshot,
		replaceMvuData: function (data, option) {
			if (!isObject(data)) return Promise.resolve();
			var scope = resolveVariableScope(option);
			var next = checkedMvu(scope, mvuStatData(data));
			if (next) {
				var nested = scope.type === "message" || isObject(scope.bucket.stat_data);
				replaceVariables(nested ? { ...scope.bucket, stat_data: next } : next, option);
			}
			return Promise.resolve();
		},
		getMvuVariable: function (mvuData, path, options) {
			var root = isObject(mvuData) && isObject(mvuData.stat_data) ? mvuData.stat_data : getMvuSnapshot().stat_data;
			var val = readPath(root, splitPath(path));
			return val === undefined && isObject(options) ? options.default_value : clone(val);
		},
		setMvuVariable: function (mvuData, path, newValue, option) {
			var segments = splitPath(path);
			if (segments.length === 0) return Promise.resolve(false);
			var scope = resolveVariableScope(option);
			var supplied = isObject(mvuData) && isObject(mvuData.stat_data);
			var draft = supplied ? clone(mvuData.stat_data) : getMvuSnapshot(option).stat_data;
			writePath(draft, segments, clone(newValue));
			var parsed = checkedMvu(scope, draft);
			if (!parsed) return Promise.resolve(false);
			var value = readPath(parsed, segments);
			if (value === undefined) return Promise.resolve(false);
			var nested = isObject(scope.bucket.stat_data);
			if (scope.type === "message" && !Object.keys(scope.bucket).length) insertOrAssignVariable("stat_data", parsed, option);
			else insertOrAssignVariable(nested ? ["stat_data"].concat(segments) : segments, value, option);
			if (supplied) writePath(mvuData.stat_data, segments, clone(value));
			return Promise.resolve(true);
		},
		getVariable: getVariable,
		setVariable: insertOrAssignVariable,
		insertOrAssignVariable: insertOrAssignVariable,
		insertOrAssignVariables: insertOrAssignVariables,
		replaceVariables: replaceVariables,
		updateVariablesWith: updateVariablesWith,
		deleteVariable: deleteVariable,
		parseMessage: function (message, oldData, option) {
			var text = typeof message === "string" ? message : "";
			var match = /<JSONPatch>([\s\S]*?)<\/JSONPatch>/i.exec(text);
			var prev = isObject(oldData) && isObject(oldData.stat_data) ? clone(oldData) : getMvuSnapshot(option);
			if (!match) return Promise.resolve(prev);
			var base = clone(prev.stat_data);
			try {
				var ops = JSON.parse(match[1].trim().replace(/^\x60{3}[a-zA-Z0-9_-]*\s*\n/, "").replace(/\n\x60{3}$/, ""));
				if (Array.isArray(ops)) {
					for (var i = 0; i < ops.length; i += 1) {
						var op = ops[i];
						if (!isObject(op) || typeof op.path !== "string" || op.path.indexOf("/") !== 0) continue;
						var segs = op.path.slice(1).split("/").map(function (s) { return s.replace(/~1/g, "/").replace(/~0/g, "~"); });
						if (segs.length === 0) continue;
						if (op.op === "replace" || op.op === "add" || op.op === "insert") {
							writePath(base, segs, clone(op.value));
						} else if (op.op === "delta" && typeof op.value === "number") {
							var cur = readPath(base, segs);
							if (typeof cur === "number") writePath(base, segs, cur + op.value);
						} else if (op.op === "remove") {
							deletePath(base, segs);
						}
					}
					var next = checkedMvu(resolveVariableScope(option), base);
					if (next) prev.stat_data = next;
				}
			} catch (error) {
				reportRuntimeError("Mvu.parseMessage", error);
			}
			return Promise.resolve(prev);
		},
		isDuringExtraAnalysis: function () { return false; }
	};
	window.Mvu = mvuGlobal;

	var DEFAULT_AVATAR_DATA_URI = "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2064%2064%27%3E%3Crect%20width%3D%2764%27%20height%3D%2764%27%20rx%3D%2732%27%20fill%3D%27%23334155%27%2F%3E%3Ccircle%20cx%3D%2732%27%20cy%3D%2724%27%20r%3D%2712%27%20fill%3D%27%23cbd5e1%27%2F%3E%3Cpath%20d%3D%27M14%2056c2-11%2010-16%2018-16s16%205%2018%2016%27%20fill%3D%27%23cbd5e1%27%2F%3E%3C%2Fsvg%3E";
	function substituteParams(text) {
		return String(text === null || text === undefined ? "" : text)
			.replace(/\{\{char\}\}/gi, boot.characterName)
			.replace(/\{\{user\}\}/gi, boot.userName || "你")
			.replace(/\{\{(?:userAvatarPath|charAvatarPath|user_avatar|char_avatar)\}\}/gi, DEFAULT_AVATAR_DATA_URI);
	}
	var stEventSource = Object.freeze({
		on: eventOn,
		once: eventOnce,
		emit: eventEmit,
		removeListener: eventRemoveListener,
		makeFirst: eventMakeFirst,
		makeLast: eventMakeLast
	});
	var cachedFrozenEvents = deepFreeze(clone(boot.events));
	var cachedFrozenPopup = deepFreeze({
		show: {
			confirm: callPopup,
			input: function () { return Promise.resolve(""); },
			text: callPopup
		}
	});
	var cachedStChatSource = null;
	var cachedStChat = [];
	function getCachedStChat() {
		if (cachedStChatSource !== floorsCache) {
			cachedStChat = floorsCache.map(toStChatMessage);
			cachedStChatSource = floorsCache;
		}
		return cachedStChat;
	}
	var cachedCharacterEntry = null;
	var cachedCharactersArr = null;
	function getCachedCharacters() {
		var firstMes = floorsCache.length > 0 ? String(floorsCache[0].message || "") : "";
		if (cachedCharacterEntry === null) {
			var worldName = typeof boot.worldbookName === "string" && boot.worldbookName.length > 0
				? boot.worldbookName
				: (boot.characterName || "");
			cachedCharacterEntry = {
				name: boot.characterName,
				description: typeof boot.characterDescription === "string" ? boot.characterDescription : "",
				first_mes: firstMes,
				data: {
					name: boot.characterName,
					description: typeof boot.characterDescription === "string" ? boot.characterDescription : "",
					extensions: {
						world: worldName,
						regex_scripts: Array.isArray(boot.tavernRegexes) ? clone(boot.tavernRegexes) : [],
						tavern_helper: {
							scripts: Array.isArray(boot.cardScriptsMeta) ? clone(boot.cardScriptsMeta) : []
						}
					}
				}
			};
			cachedCharactersArr = [cachedCharacterEntry];
		} else if (cachedCharacterEntry.first_mes !== firstMes) {
			cachedCharacterEntry.first_mes = firstMes;
		}
		return cachedCharactersArr;
	}
	var cachedReadOnlyStContext = Object.freeze({
		get chat() { return getCachedStChat(); },
		get name1() { return boot.userName || "你"; },
		get name2() { return boot.characterName; },
		characterId: 0,
		groupId: null,
		get chatId() { return boot.storyId || boot.nodeId; },
		get characters() { return getCachedCharacters(); },
		get chatMetadata() {
			if (!isObject(window.chat_metadata)) window.chat_metadata = {};
			return window.chat_metadata;
		},
		get extensionSettings() {
			if (!isObject(window.extension_settings)) window.extension_settings = {};
			return window.extension_settings;
		},
		get powerUserSettings() {
			if (!isObject(window.power_user)) window.power_user = clone(defaultPowerUserSettings);
			return window.power_user;
		},
		get power_user() {
			if (!isObject(window.power_user)) window.power_user = clone(defaultPowerUserSettings);
			return window.power_user;
		},
		chatCompletionSettings: {},
		mainApi: "openai",
		maxContext: boot.maxContext || 8192,
		onlineStatus: "connected",
		eventSource: stEventSource,
		event_types: cachedFrozenEvents,
		getCurrentChatId: function () { return boot.storyId || boot.nodeId; },
		getCharacterCardFields: function () {
			var firstMes = floorsCache.length > 0 ? String(floorsCache[0].message || "") : "";
			return {
				name: boot.characterName,
				description: typeof boot.characterDescription === "string" ? boot.characterDescription : "",
				first_mes: firstMes
			};
		},
		substituteParams: substituteParams,
		executeSlashCommands: function (cmd) { return triggerSlash(cmd); },
		executeSlashCommandsWithOptions: function (cmd) { return triggerSlash(cmd); },
		SlashCommandParser: SlashCommandParser,
		SlashCommand: SlashCommand,
		SlashCommandArgument: SlashCommandArgument,
		SlashCommandNamedArgument: SlashCommandNamedArgument,
		ARGUMENT_TYPE: ARGUMENT_TYPE,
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
		selected_group: null,
		Popup: cachedFrozenPopup,
		get $native() { return nativeView; },
		get nativeProjection() { return nativeView; }
	});
	function buildReadOnlyStContext() {
		return cachedReadOnlyStContext;
	}
	var frozenSillyTavern = Object.freeze({
		getContext: buildReadOnlyStContext,
		get chat() { return getCachedStChat(); },
		get name1() { return boot.userName || "你"; },
		get name2() { return boot.characterName; },
		characterId: 0,
		groupId: null,
		get chatId() { return boot.storyId || boot.nodeId; },
		get characters() { return getCachedCharacters(); },
		get chatMetadata() { return isObject(window.chat_metadata) ? window.chat_metadata : {}; },
		get extensionSettings() { return isObject(window.extension_settings) ? window.extension_settings : {}; },
		get powerUserSettings() { return isObject(window.power_user) ? window.power_user : defaultPowerUserSettings; },
		get power_user() { return isObject(window.power_user) ? window.power_user : defaultPowerUserSettings; },
		get eventSource() { return stEventSource; },
		get event_types() { return cachedFrozenEvents; },
		getCurrentChatId: function () { return boot.storyId || boot.nodeId; },
		substituteParams: substituteParams,
		executeSlashCommands: function (cmd) { return triggerSlash(cmd); },
		executeSlashCommandsWithOptions: function (cmd) { return triggerSlash(cmd); },
		SlashCommandParser: SlashCommandParser,
		SlashCommand: SlashCommand,
		SlashCommandArgument: SlashCommandArgument,
		SlashCommandNamedArgument: SlashCommandNamedArgument,
		ARGUMENT_TYPE: ARGUMENT_TYPE,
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
	window.SillyTavern = frozenSillyTavern;`;
}

export function buildShimApiExportRuntime(): string {
	return String.raw`	var api = {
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
		eventEmitAndWait: eventEmitAndWait,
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
		formatAsDisplayedMessage: formatAsDisplayedMessage,
		getLoadedPresetName: getLoadedPresetName,
		getPreset: getPreset,
		getCharData: getCharData,
		getCharacterNames: getCharacterNames,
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
		errorCatched: errorCatched,
		registerMacroLike: registerMacro,
		unregisterMacroLike: unregisterMacro,
		isAdmin: isAdmin,
		initializeGlobal: initializeGlobal,
		waitGlobalInitialized: waitGlobalInitialized,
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
	syncVirtualStDom();`;
}
