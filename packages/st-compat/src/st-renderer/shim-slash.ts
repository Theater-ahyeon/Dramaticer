// 酒馆沙箱垫片：带 `|` / `||` 管道的 Slash 指令解析与执行器（triggerSlash）及图片打开桥接。

export function buildShimSlashRuntime(): string {
	return String.raw`	var customSlashCommands = Object.create(null);
	var ARGUMENT_TYPE = Object.freeze({
		STRING: "string",
		NUMBER: "number",
		BOOLEAN: "boolean",
		LIST: "list",
		DICTIONARY: "dictionary",
		RANGE: "range",
		SUBCOMMAND: "subcommand",
		VARIABLE_NAME: "variable_name",
		CLOSURE: "closure"
	});
	function SlashCommandArgument(props) {
		var src = isObject(props) ? props : {};
		this.description = typeof src.description === "string" ? src.description : "";
		this.typeList = Array.isArray(src.typeList) ? src.typeList.slice() : [ARGUMENT_TYPE.STRING];
		this.isRequired = Boolean(src.isRequired);
		this.acceptsMultiple = Boolean(src.acceptsMultiple);
		this.defaultValue = src.defaultValue;
		this.enumList = Array.isArray(src.enumList) ? src.enumList.slice() : [];
	}
	SlashCommandArgument.fromProps = function (props) {
		return new SlashCommandArgument(props);
	};
	function SlashCommandNamedArgument(props) {
		SlashCommandArgument.call(this, props);
		var src = isObject(props) ? props : {};
		this.name = typeof src.name === "string" ? src.name : "";
		this.forceEnum = Boolean(src.forceEnum);
	}
	SlashCommandNamedArgument.prototype = Object.create(SlashCommandArgument.prototype);
	SlashCommandNamedArgument.prototype.constructor = SlashCommandNamedArgument;
	SlashCommandNamedArgument.fromProps = function (props) {
		return new SlashCommandNamedArgument(props);
	};
	function SlashCommand(props) {
		var src = isObject(props) ? props : {};
		this.name = typeof src.name === "string" ? src.name.trim() : "";
		this.callback = typeof src.callback === "function" ? src.callback : function () { return ""; };
		this.aliases = Array.isArray(src.aliases) ? src.aliases.map(String) : [];
		this.namedArgumentList = Array.isArray(src.namedArgumentList) ? src.namedArgumentList.slice() : [];
		this.unnamedArgumentList = Array.isArray(src.unnamedArgumentList) ? src.unnamedArgumentList.slice() : [];
		this.returns = typeof src.returns === "string" ? src.returns : "";
		this.helpString = typeof src.helpString === "string" ? src.helpString : "";
	}
	SlashCommand.fromProps = function (props) {
		return new SlashCommand(props);
	};
	var SlashCommandParser = {
		commands: customSlashCommands,
		addCommandObject: function (command) {
			if (!command || typeof command.name !== "string" || !command.name.trim()) return;
			var key = command.name.trim().toLowerCase();
			customSlashCommands[key] = command;
			if (Array.isArray(command.aliases)) {
				for (var i = 0; i < command.aliases.length; i += 1) {
					var alias = String(command.aliases[i] || "").trim().toLowerCase();
					if (alias) customSlashCommands[alias] = command;
				}
			}
		},
		addCommand: function (name, callback, aliases, helpString) {
			if (typeof name === "object" && name !== null) {
				SlashCommandParser.addCommandObject(name);
				return;
			}
			SlashCommandParser.addCommandObject(
				new SlashCommand({
					name: name,
					callback: callback,
					aliases: Array.isArray(aliases) ? aliases : [],
					helpString: typeof helpString === "string" ? helpString : ""
				})
			);
		},
		removeCommand: function (name) {
			var key = String(name || "").trim().toLowerCase();
			if (key) delete customSlashCommands[key];
		}
	};
	window.ARGUMENT_TYPE = ARGUMENT_TYPE;
	window.SlashCommandArgument = SlashCommandArgument;
	window.SlashCommandNamedArgument = SlashCommandNamedArgument;
	window.SlashCommand = SlashCommand;
	window.SlashCommandParser = SlashCommandParser;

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
		var customCmd = customSlashCommands[name];
		if (customCmd && typeof customCmd.callback === "function") {
			try {
				return Promise.resolve(customCmd.callback(named, argument)).then(formatSlashValue);
			} catch (error) {
				return Promise.reject(error);
			}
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
	}`;
}
