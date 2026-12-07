// 酒馆沙箱垫片：世界书 / Lorebook 读写桥接、浮层注册与后台静默生成（generate/generateRaw/generateQuiet）。

export function buildShimLoreRuntime(): string {
	return String.raw`	function toWorldbookEntry(entry, index) {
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
	}`;
}
