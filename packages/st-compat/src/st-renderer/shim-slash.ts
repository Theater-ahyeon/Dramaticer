// 酒馆沙箱垫片：Slash/STScript 指令执行器及图片打开桥接。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const requireFromHere = createRequire(import.meta.url);
const DROLL_SOURCE = readFileSync(
	requireFromHere.resolve("droll/droll.min.js"),
	"utf8",
);

export function buildShimSlashRuntime(): string {
	return `(function () {${DROLL_SOURCE}}).call(window);\n${String.raw`	var customSlashCommands = Object.create(null);
	var STSCRIPT_BREAK = { stScriptFlow: "break", value: "" };
	var STSCRIPT_CONTINUE = { stScriptFlow: "continue" };
	var createStScriptFrameBase = createStScriptFrame;
	createStScriptFrame = function (parent) {
		var frame = createStScriptFrameBase(parent);
		frame.inClosure = false; frame.loopDepth = parent ? parent.loopDepth || 0 : 0;
		return frame;
	};
	var ARGUMENT_TYPE = Object.freeze({ STRING: "string", NUMBER: "number", BOOLEAN: "boolean", LIST: "list", DICTIONARY: "dictionary", RANGE: "range", SUBCOMMAND: "subcommand", VARIABLE_NAME: "variable_name", CLOSURE: "closure" });
	function SlashCommandArgument(props) {
		var src = isObject(props) ? props : {};
		this.description = typeof src.description === "string" ? src.description : "";
		this.typeList = Array.isArray(src.typeList) ? src.typeList.slice() : [ARGUMENT_TYPE.STRING];
		this.isRequired = Boolean(src.isRequired);
		this.acceptsMultiple = Boolean(src.acceptsMultiple);
		this.defaultValue = src.defaultValue;
		this.enumList = Array.isArray(src.enumList) ? src.enumList.slice() : [];
	}
	SlashCommandArgument.fromProps = function (props) { return new SlashCommandArgument(props); };
	function SlashCommandNamedArgument(props) {
		SlashCommandArgument.call(this, props);
		var src = isObject(props) ? props : {};
		this.name = typeof src.name === "string" ? src.name : "";
		this.forceEnum = Boolean(src.forceEnum);
	}
	SlashCommandNamedArgument.prototype = Object.create(SlashCommandArgument.prototype);
	SlashCommandNamedArgument.prototype.constructor = SlashCommandNamedArgument;
	SlashCommandNamedArgument.fromProps = function (props) { return new SlashCommandNamedArgument(props); };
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
	SlashCommand.fromProps = function (props) { return new SlashCommand(props); };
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
		if (isStScriptClosure(value)) return "{: " + value.body + " :}";
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			return String(value);
		}
		return JSON.stringify(value);
	}
	function parseSlashScalar(text) {
		if (typeof text !== "string") return text;
		var closure = parseClosureLiteral(text);
		if (closure !== null) return closure;
		if (text === "true") return true;
		if (text === "false") return false;
		if (text.length > 0 && !isNaN(Number(text))) return Number(text);
		return text;
	}
	function resolveSlashVarScope(commandName, named) {
		if (named && typeof named.scope === "string" && named.scope.length > 0) {
			var opt = { type: named.scope };
			if (named.message_id !== undefined) opt.message_id = named.message_id;
			return opt;
		}
		if (commandName.indexOf("global") >= 0) return { type: "global" };
		return { type: "chat" };
	}

	function findLorebookEntry(entries, target) {
		var needle = String(target === undefined || target === null ? "" : target).trim();
		if (!needle) return null;
		for (var i = 0; i < entries.length; i += 1) {
			var entry = entries[i];
			if (!entry) continue;
			if (String(entry.id) === needle || String(entry.uid) === needle || String(i) === needle) {
				return entry;
			}
			if (String(entry.name || "").trim() === needle || String(entry.comment || "").trim() === needle) {
				return entry;
			}
		}
		return null;
	}

	function readLoreField(entry, field) {
		var f = String(field || "content").trim().toLowerCase();
		if (f === "content") return String(entry.content || "");
		if (f === "comment" || f === "name") return String(entry.name || entry.comment || "");
		if (f === "key" || f === "keys" || f === "keywords") {
			return Array.isArray(entry.keywords) ? entry.keywords.join(", ") : "";
		}
		if (f === "disable" || f === "disabled") return String(Boolean(entry.disabled));
		if (f === "constant") return String(Boolean(entry.constant));
		if (f === "uid" || f === "id") return String(entry.id || entry.uid || "");
		return entry[f] !== undefined ? formatSlashValue(entry[f]) : "";
	}

	function runClosureBody(closureOrText, pipe, parentFrame, depth, withinLoop) {
		var body = isStScriptClosure(closureOrText)
			? closureOrText.body
			: String(closureOrText || "").trim();
		var parsed = parseClosureLiteral(body);
		if (parsed !== null) body = parsed.body;
		if (!body) return Promise.resolve(pipe);
		if (depth >= STSCRIPT_MAX_CALL_DEPTH) {
			return Promise.reject(new Error("STScript 闭包嵌套深度超过上限（" + STSCRIPT_MAX_CALL_DEPTH + "）"));
		}
		var frame = createStScriptFrame(parentFrame);
		frame.inClosure = true;
		if (withinLoop) frame.loopDepth += 1;
		return executeSlashPipeline(body, pipe, frame, depth + 1).catch(function (error) {
			var isBreak = error === STSCRIPT_BREAK || (error && error.stScriptFlow === "break");
			if (isBreak && !withinLoop && frame.loopDepth === 0) {
				return Promise.resolve(error.value === undefined ? pipe : error.value);
			}
			return Promise.reject(error);
		});
	}

	function continueGeneration(instruction) {
		var visible = floorsCache.filter(function (item) { return !item.is_hidden; });
		var last = visible[visible.length - 1];
		if (!last || last.role !== "assistant" || String(last.message || "").trim().length === 0) {
			return Promise.reject(new Error("/continue 没有可续写的助手正文"));
		}
		var orderedPrompts = [];
		var remaining = 16000;
		for (var index = visible.length - 1, count = 0; index >= 0 && count < 10 && remaining > 0; index -= 1, count += 1) {
			var content = String(visible[index].message || "").slice(-remaining);
			remaining -= content.length;
			orderedPrompts.unshift({ role: visible[index].role, content: content });
		}
		var prompt = String(instruction || "").trim() || "接着上面的内容继续写，不要重复已经写过的部分，直接从断开的地方开始。";
		return callBridge("backgroundGenerate", {
			renderer: boot.rendererId,
			mode: "quiet",
			prompt: prompt,
			orderedPrompts: orderedPrompts
		}).then(function (result) {
			if (typeof result === "string") return result;
			if (isObject(result) && typeof result.text === "string") return result.text;
			throw new Error("/continue 生成结果缺少正文");
		});
	}

	function executeSlashStage(stageText, pipe, frame, depth) {
		var stage = parseSlashStage(stageText, pipe, frame);
		var name = stage.name;
		var named = stage.named;
		var rawArg = stage.unnamed.join(" ");
		var argument = rawArg.length > 0 ? rawArg : pipe;

		if (stage.isClosureCall) {
			var closureTarget = readStScriptVar(frame, name);
			if (!isStScriptClosure(closureTarget)) {
				return Promise.reject(new Error("未找到可执行的 STScript 闭包：/:" + name));
			}
			return runClosureBody(closureTarget, argument, frame, depth);
		}
		if (name === "let") {
			var letKey = named.key;
			var letValRaw;
			if (letKey) {
				letValRaw = rawArg.length > 0 ? rawArg : pipe;
			} else if (stage.unnamed.length >= 2) {
				letKey = stage.unnamed[0];
				letValRaw = stage.unnamed.slice(1).join(" ");
			} else if (stage.unnamed.length === 1) {
				letKey = stage.unnamed[0];
				letValRaw = pipe;
			} else {
				var namedKeys = Object.keys(named);
				if (namedKeys.length > 0) {
					letKey = namedKeys[0];
					letValRaw = named[letKey];
				}
			}
			if (!letKey) return Promise.reject(new Error("/let 需要变量名"));
			var letVal = parseSlashScalar(letValRaw);
			writeStScriptLet(frame, letKey, letVal);
			return Promise.resolve(formatSlashValue(letVal));
		}
		if (name === "continue") {
			if (frame.loopDepth > 0) return Promise.reject(STSCRIPT_CONTINUE);
			return continueGeneration(argument);
		}
		if (name === "break") {
			if (!frame.inClosure) {
				return Promise.reject(new Error("/break 只能在闭包内使用"));
			}
			var signal = { stScriptFlow: "break", value: argument };
			return Promise.reject(signal);
		}
		if (name === "var") {
			var varKey = named.key;
			var hasExplicitValue = false;
			var varValRaw = "";
			if (varKey) {
				if (rawArg.length > 0) {
					hasExplicitValue = true;
					varValRaw = rawArg;
				}
			} else if (stage.unnamed.length >= 2) {
				varKey = stage.unnamed[0];
				varValRaw = stage.unnamed.slice(1).join(" ");
				hasExplicitValue = true;
			} else if (stage.unnamed.length === 1) {
				varKey = stage.unnamed[0];
			} else {
				var varNamedKeys = Object.keys(named).filter(function (k) { return k !== "index"; });
				if (varNamedKeys.length > 0) {
					varKey = varNamedKeys[0];
					varValRaw = named[varKey];
					hasExplicitValue = true;
				}
			}
			if (!varKey) return Promise.reject(new Error("/var 需要变量名"));
			if (hasExplicitValue) {
				var nextVarVal = parseSlashScalar(varValRaw);
				writeStScriptVar(frame, varKey, nextVarVal);
				return Promise.resolve(formatSlashValue(nextVarVal));
			}
			return Promise.resolve(formatSlashValue(readStScriptVar(frame, varKey)));
		}
		if (name === "run") {
			var runTarget = stage.unnamed[0] || argument;
			var inlineClosure = parseClosureLiteral(runTarget);
			if (inlineClosure !== null) {
				return runClosureBody(inlineClosure, pipe, frame, depth);
			}
			var storedClosure = readStScriptVar(frame, runTarget.trim());
			if (isStScriptClosure(storedClosure)) {
				return runClosureBody(storedClosure, pipe, frame, depth);
			}
			return Promise.reject(new Error("/run 目标不是合法闭包：" + runTarget));
		}
		if (name === "if") {
			var thenToken = "";
			for (var ui = stage.unnamed.length - 1; ui >= 0; ui -= 1) {
				if (parseClosureLiteral(stage.unnamed[ui]) !== null) {
					thenToken = stage.unnamed[ui];
					break;
				}
			}
			var elseToken = named.else || "";
			var leftRaw = named.left !== undefined ? named.left : (stage.unnamed.length >= 2 ? stage.unnamed[0] : pipe);
			var rightRaw = named.right !== undefined ? named.right : (stage.unnamed.length >= 4 ? stage.unnamed[2] : "");
			var ruleRaw = named.rule !== undefined ? named.rule : (stage.unnamed.length >= 4 ? stage.unnamed[1] : (named.right !== undefined ? "eq" : "truthy"));
			var condPass;
			if (ruleRaw === "truthy" && named.right === undefined && stage.unnamed.length < 4) {
				var singleVal = resolveConditionOperand(leftRaw, frame);
				condPass = Boolean(singleVal) && singleVal !== "false" && singleVal !== "0";
			} else {
				condPass = evaluateStScriptCondition(
					resolveConditionOperand(leftRaw, frame),
					resolveConditionOperand(rightRaw, frame),
					ruleRaw
				);
			}
			if (condPass) {
				return thenToken ? runClosureBody(thenToken, pipe, frame, depth) : Promise.resolve(pipe);
			}
			return elseToken ? runClosureBody(elseToken, pipe, frame, depth) : Promise.resolve(pipe);
		}
		if (name === "while") {
			var loopBodyToken = "";
			for (var wi = stage.unnamed.length - 1; wi >= 0; wi -= 1) {
				if (parseClosureLiteral(stage.unnamed[wi]) !== null) {
					loopBodyToken = stage.unnamed[wi];
					break;
				}
			}
			if (!loopBodyToken) return Promise.reject(new Error("/while 缺少循环体闭包 {: :}"));
			var maxIter = STSCRIPT_MAX_WHILE_ITERATIONS;
			if (named.max && !isNaN(Number(named.max))) {
				maxIter = Math.max(1, Math.min(STSCRIPT_HARD_WHILE_LIMIT, Math.floor(Number(named.max))));
			}
			// 保留原始未展开的 left/right 表达式以便每轮循环重新读取变化后的变量。
			var rawWhileTokens = tokenizeSlashStage(stageText);
			var rawLeft = named.left;
			var rawRight = named.right;
			for (var rt = 1; rt < rawWhileTokens.length; rt += 1) {
				var rtok = rawWhileTokens[rt];
				if (rtok.indexOf("left=") === 0) rawLeft = rtok.slice(5);
				else if (rtok.indexOf("right=") === 0) rawRight = rtok.slice(6);
			}
			var whileRule = named.rule || "eq";
			var iterCount = 0;
			var currentPipe = pipe;
			var stepWhile = function () {
				var pass = evaluateStScriptCondition(
					resolveConditionOperand(rawLeft, frame),
					resolveConditionOperand(rawRight, frame),
					whileRule
				);
				if (!pass) return Promise.resolve(currentPipe);
				if (iterCount >= maxIter) {
					return Promise.reject(new Error("/while 循环次数超过安全上限（" + maxIter + "）"));
				}
				iterCount += 1;
				return runClosureBody(loopBodyToken, currentPipe, frame, depth, true).then(function (res) {
					currentPipe = res;
					return stepWhile();
				}, function (error) {
					if (error === STSCRIPT_CONTINUE || (error && error.stScriptFlow === "continue")) {
						return stepWhile();
					}
					if (error && error.stScriptFlow === "break") {
						return Promise.resolve(error.value === undefined ? currentPipe : error.value);
					}
					return Promise.reject(error);
				});
			};
			return stepWhile();
		}
		if (name === "roll") {
			var formula = String(argument || "").trim();
			if (!globalThis.droll || !globalThis.droll.validate(formula)) {
				return Promise.reject(new Error("/roll 的骰子公式非法：" + formula));
			}
			var rolled = globalThis.droll.roll(formula);
			return Promise.resolve(String(rolled.total));
		}
		if (name === "regex") {
			var regexText = String(argument || "");
			if (regexText.length > 65536) {
				return Promise.reject(new Error("/regex 的输入超过 64 KiB 上限"));
			}
			var regexName = named.name;
			if (!regexName) {
				return Promise.reject(new Error("/regex 需要已启用的正则名称 name"));
			}
			var regexFound = null;
			var regexScripts = getTavernRegexes({ enable_state: "enabled" });
			for (var ri = 0; ri < regexScripts.length; ri += 1) {
				var candidate = regexScripts[ri];
				if (candidate.script_name === regexName || candidate.name === regexName) {
					regexFound = candidate;
					break;
				}
			}
			if (!regexFound) {
				return Promise.reject(new Error("未找到已启用的正则：" + regexName));
			}
			try {
				return Promise.resolve(regexText.replace(new RegExp(regexFound.find_regex, "g"), regexFound.replace_string || ""));
			} catch (error) {
				return Promise.reject(new Error("/regex 替换失败：" + error.message));
			}
		}
		if (name === "getwi" || name === "getlorebookentry") {
			var wiTarget = named.uid || named.name || (stage.unnamed.length >= 2 ? stage.unnamed[1] : stage.unnamed[0]) || argument;
			var wiField = named.field || "content";
			if (!wiTarget) return Promise.reject(new Error("/" + name + " 需要条目 UID 或名称"));
			var loadList = (window.dramaticerBridge && typeof window.dramaticerBridge.readLore === "function")
				? getLorebookEntries()
				: Promise.resolve(loreCache.map(toWorldbookEntry));
			return loadList.then(function (entries) {
				var hit = findLorebookEntry(entries, wiTarget);
				return hit ? readLoreField(hit, wiField) : "";
			});
		}
		if (name === "setwi" || name === "setlorebookentry") {
			var setTarget = named.uid || named.name || (stage.unnamed.length >= 2 ? stage.unnamed[0] : "");
			var setField = String(named.field || "content").trim().toLowerCase();
			var setWiValue = named.value !== undefined
				? named.value
				: (named.uid || named.name ? argument : stage.unnamed.slice(1).join(" "));
			if (!setTarget) return Promise.reject(new Error("/" + name + " 需要条目 UID 或名称"));
			var readBefore = (window.dramaticerBridge && typeof window.dramaticerBridge.readLore === "function")
				? getLorebookEntries()
				: Promise.resolve(loreCache.map(toWorldbookEntry));
			return readBefore.then(function (entries) {
				var hit = findLorebookEntry(entries, setTarget);
				var mutation = hit ? { id: String(hit.id) } : { name: String(setTarget) };
				if (setField === "content") mutation.content = String(setWiValue);
				else if (setField === "comment" || setField === "name") mutation.name = String(setWiValue);
				else if (setField === "key" || setField === "keys" || setField === "keywords") {
					mutation.keywords = String(setWiValue).split(",").map(function (s) { return s.trim(); }).filter(Boolean);
				} else if (setField === "disable" || setField === "disabled") {
					mutation.disabled = setWiValue === "true" || setWiValue === "1";
				} else if (setField === "constant") {
					mutation.constant = setWiValue === "true" || setWiValue === "1";
				} else {
					mutation.content = String(setWiValue);
				}
				return setLorebookEntries([mutation]).then(function () {
					return String(setWiValue);
				});
			});
		}
		if (name === "setvar" || name === "setchatvar" || name === "setglobalvar") {
			var setKey = named.key;
			var setVal = argument;
			if (!setKey && stage.unnamed.length >= 2) {
				setKey = stage.unnamed[0];
				setVal = stage.unnamed.slice(1).join(" ");
			}
			if (!setKey) return Promise.reject(new Error("/" + name + " 需要参数 key"));
			insertOrAssignVariable(setKey, setVal, resolveSlashVarScope(name, named));
			return Promise.resolve(setVal);
		}
		if (name === "getvar" || name === "getchatvar" || name === "getglobalvar") {
			var getKey = named.key || argument;
			if (!getKey) return Promise.reject(new Error("/" + name + " 需要变量名"));
			return Promise.resolve(formatSlashValue(getVariable(getKey, resolveSlashVarScope(name, named))));
		}
		if (
			name === "addvar" || name === "addchatvar" || name === "addglobalvar" ||
			name === "incvar" || name === "incchatvar" || name === "incglobalvar" ||
			name === "decvar" || name === "decchatvar" || name === "decglobalvar"
		) {
			var scopeOpt = resolveSlashVarScope(name, named);
			var isInc = name.indexOf("inc") === 0;
			var isDec = name.indexOf("dec") === 0;
			var addKey = isInc || isDec ? (named.key || argument) : (named.key || (stage.unnamed.length >= 2 ? stage.unnamed[0] : ""));
			var deltaStr = isInc ? "1" : (isDec ? "-1" : (named.key ? argument : stage.unnamed.slice(1).join(" ")));
			if (!addKey) return Promise.reject(new Error("/" + name + " 需要变量名"));
			var current = getVariable(addKey, scopeOpt);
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
			insertOrAssignVariable(addKey, nextVal, scopeOpt);
			return Promise.resolve(formatSlashValue(nextVal));
		}
		if (name === "flushvar" || name === "flushchatvar" || name === "flushglobalvar") {
			var flushKey = named.key || argument;
			if (!flushKey) return Promise.reject(new Error("/" + name + " 需要变量名"));
			deleteVariable(flushKey, resolveSlashVarScope(name, named));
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
			var promptContent = named.prompt || argument;
			if (String(promptContent).trim().length === 0) {
				return Promise.reject(new Error("/" + name + " 需要提示词内容"));
			}
			var genOpts = { prompt: String(promptContent) };
			if (named.system) genOpts.systemPrompt = named.system;
			if (named.prefill) genOpts.prefill = named.prefill;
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
	function executeSlashPipeline(text, initialPipe, frame, depth) {
		var stages;
		try {
			stages = splitSlashPipeline(text);
		} catch (error) {
			return Promise.reject(error);
		}
		if (stages.length === 0) {
			return Promise.reject(new Error("指令不能为空"));
		}
		var chain = Promise.resolve(initialPipe);
		for (var i = 0; i < stages.length; i += 1) {
			(function (entry) {
				chain = chain.then(function (prevPipe) {
					return executeSlashStage(entry.text, entry.receivePipe ? prevPipe : "", frame, depth);
				});
			})(stages[i]);
		}
		return chain;
	}
	function triggerSlash(command) {
		var text = String(command === null || command === undefined ? "" : command).trim();
		if (text.length === 0) {
			return Promise.reject(new Error("指令不能为空"));
		}
		return executeSlashPipeline(text, "", createStScriptFrame(null), 0);
	}
	function openImage(source) {
		return callBridge("openImage", source);
	}`}`;
}
