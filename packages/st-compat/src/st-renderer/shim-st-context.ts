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
			.replace(/\{\{user\}\}/gi, boot.userName || "你");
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
			name1: boot.userName || "你",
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
		get name1() { return boot.userName || "你"; },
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
	syncVirtualStDom();`;
}
