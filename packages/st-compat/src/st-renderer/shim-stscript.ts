// 酒馆沙箱垫片：STScript 统一词法/闭包解析器（{: :} 闭包、词法作用域帧、/let /var /if /while 条件与循环求值）。

export function buildShimStScriptRuntime(): string {
	return String.raw`	var STSCRIPT_MAX_WHILE_ITERATIONS = 100;
	var STSCRIPT_HARD_WHILE_LIMIT = 1000;
	var STSCRIPT_MAX_CALL_DEPTH = 24;

	function createStScriptFrame(parent) {
		return {
			parent: parent || null,
			vars: Object.create(null)
		};
	}
	function lookupLocalFrame(frame, key) {
		var cur = frame;
		while (cur) {
			if (Object.prototype.hasOwnProperty.call(cur.vars, key)) return cur;
			cur = cur.parent;
		}
		return null;
	}
	function readStScriptVar(frame, key) {
		var owner = lookupLocalFrame(frame, key);
		if (owner) return owner.vars[key];
		return getVariable(key, { type: "chat" });
	}
	function writeStScriptLet(frame, key, value) {
		if (!frame) return value;
		frame.vars[key] = value;
		return value;
	}
	function writeStScriptVar(frame, key, value) {
		var owner = lookupLocalFrame(frame, key);
		if (owner) {
			owner.vars[key] = value;
			return value;
		}
		insertOrAssignVariable(key, value, { type: "chat" });
		return value;
	}
	function isStScriptClosure(value) {
		return isObject(value) && value.__stClosure === true && typeof value.body === "string";
	}
	function parseClosureLiteral(raw) {
		var trimmed = String(raw || "").trim();
		if (trimmed.indexOf("{:") !== 0 || trimmed.lastIndexOf(":}") !== trimmed.length - 2) {
			return null;
		}
		var inner = trimmed.slice(2, -2).trim();
		return { __stClosure: true, body: inner };
	}

	function splitSlashPipeline(script) {
		var stages = [];
		var current = "";
		var quoted = false;
		var closureDepth = 0;
		var passPipe = true;
		for (var i = 0; i < script.length; i += 1) {
			var ch = script[i];
			if (ch === "\\" && i + 1 < script.length) {
				current += ch + script[i + 1];
				i += 1;
				continue;
			}
			if (ch === '"' && closureDepth === 0) {
				quoted = !quoted;
				current += ch;
				continue;
			}
			if (!quoted && ch === "{" && script[i + 1] === ":") {
				closureDepth += 1;
				current += "{:";
				i += 1;
				continue;
			}
			if (!quoted && closureDepth > 0 && ch === ":" && script[i + 1] === "}") {
				closureDepth -= 1;
				current += ":}";
				i += 1;
				continue;
			}
			if (ch === "|" && !quoted && closureDepth === 0) {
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
		if (closureDepth !== 0) throw new Error("STScript 闭包 {: :} 未闭合");
		if (current.trim().length > 0) {
			stages.push({ text: current.trim(), receivePipe: passPipe });
		}
		return stages;
	}

	function tokenizeSlashStage(text) {
		var tokens = [];
		var current = "";
		var quoted = false;
		var closureDepth = 0;
		var started = false;
		for (var i = 0; i < text.length; i += 1) {
			var ch = text[i];
			if (ch === "\\" && i + 1 < text.length && closureDepth === 0) {
				current += text[i + 1];
				started = true;
				i += 1;
				continue;
			}
			if (ch === '"' && closureDepth === 0) {
				quoted = !quoted;
				started = true;
				continue;
			}
			if (!quoted && ch === "{" && text[i + 1] === ":") {
				closureDepth += 1;
				current += "{:";
				started = true;
				i += 1;
				continue;
			}
			if (!quoted && closureDepth > 0 && ch === ":" && text[i + 1] === "}") {
				closureDepth -= 1;
				current += ":}";
				started = true;
				i += 1;
				continue;
			}
			if (!quoted && closureDepth === 0 && /\s/.test(ch)) {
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
		if (closureDepth !== 0) throw new Error("STScript 闭包 {: :} 未闭合");
		if (started) tokens.push(current);
		return tokens;
	}

	function expandStScriptMacros(text, pipeValue, frame) {
		var out = String(text === null || text === undefined ? "" : text);
		out = out.replace(/\{\{pipe\}\}/gi, pipeValue);
		out = out.replace(/\{\{(var|getvar|getglobalvar)::([^}]+)\}\}/gi, function (_m, kind, rawName) {
			var key = String(rawName || "").trim();
			var k = String(kind || "").toLowerCase();
			if (k === "getglobalvar") {
				return formatSlashValue(getVariable(key, { type: "global" }));
			}
			if (k === "var") {
				return formatSlashValue(readStScriptVar(frame, key));
			}
			return formatSlashValue(getVariable(key, { type: "chat" }));
		});
		return out;
	}

	function parseSlashStage(text, pipeValue, frame) {
		// 先分词保留 {: :} 闭包体不被外层提前展开，再对非闭包 token 展开宏。
		var rawTokens = tokenizeSlashStage(text);
		var tokens = rawTokens.map(function (tok) {
			if (tok.indexOf("{:") === 0 && tok.lastIndexOf(":}") === tok.length - 2) {
				return tok;
			}
			var eqIdx = tok.indexOf("=");
			if (eqIdx > 0) {
				var lhs = tok.slice(0, eqIdx);
				var rhs = tok.slice(eqIdx + 1);
				if (rhs.indexOf("{:") === 0 && rhs.lastIndexOf(":}") === rhs.length - 2) {
					return lhs + "=" + rhs;
				}
			}
			return expandStScriptMacros(tok, pipeValue, frame);
		});
		var cmdToken = tokens.shift();
		if (!cmdToken) throw new Error("指令不能为空");
		var cmdMatch = /^\/(:)?([A-Za-z0-9_-]+)$/.exec(cmdToken);
		if (cmdMatch === null) {
			throw new Error("只接受 / 开头的指令：" + cmdToken);
		}
		var isClosureCall = cmdMatch[1] === ":";
		var named = Object.create(null);
		var unnamed = [];
		for (var i = 0; i < tokens.length; i += 1) {
			var tok = tokens[i];
			if (tok.indexOf("{:") === 0 && tok.lastIndexOf(":}") === tok.length - 2) {
				unnamed.push(tok);
				continue;
			}
			var namedMatch = /^([A-Za-z_][\w-]*)=([\s\S]*)$/.exec(tok);
			if (namedMatch !== null) {
				named[namedMatch[1].toLowerCase()] = namedMatch[2];
			} else {
				unnamed.push(tok);
			}
		}
		return {
			name: cmdMatch[2].toLowerCase(),
			isClosureCall: isClosureCall,
			named: named,
			unnamed: unnamed
		};
	}

	function resolveConditionOperand(raw, frame) {
		if (raw === undefined || raw === null) return "";
		var text = String(raw);
		var expanded = expandStScriptMacros(text, "", frame);
		if (expanded !== text) return parseSlashScalar(expanded);
		var trimmed = text.trim();
		if (/^[A-Za-z_][\w.-]*$/.test(trimmed)) {
			var owner = lookupLocalFrame(frame, trimmed);
			if (owner) return owner.vars[trimmed];
			var chatVal = getVariable(trimmed, { type: "chat" });
			if (chatVal !== undefined) return chatVal;
		}
		return parseSlashScalar(trimmed);
	}

	function evaluateStScriptCondition(leftVal, rightVal, rule) {
		var r = String(rule || "eq").trim().toLowerCase();
		if (r === "not" || r === "!") {
			return !Boolean(leftVal) || leftVal === "false" || leftVal === "0" || leftVal === "";
		}
		var ln = Number(leftVal);
		var rn = Number(rightVal);
		var bothNum =
			leftVal !== "" && rightVal !== "" &&
			typeof leftVal !== "boolean" && typeof rightVal !== "boolean" &&
			!isNaN(ln) && !isNaN(rn);
		switch (r) {
			case "eq":
			case "==":
			case "===":
				return bothNum ? ln === rn : String(leftVal) === String(rightVal);
			case "neq":
			case "!=":
			case "!==":
				return bothNum ? ln !== rn : String(leftVal) !== String(rightVal);
			case "gt":
			case ">":
				return bothNum ? ln > rn : String(leftVal) > String(rightVal);
			case "gte":
			case ">=":
				return bothNum ? ln >= rn : String(leftVal) >= String(rightVal);
			case "lt":
			case "<":
				return bothNum ? ln < rn : String(leftVal) < String(rightVal);
			case "lte":
			case "<=":
				return bothNum ? ln <= rn : String(leftVal) <= String(rightVal);
			case "in":
				return Array.isArray(rightVal)
					? rightVal.indexOf(leftVal) >= 0
					: String(rightVal).indexOf(String(leftVal)) >= 0;
			case "nin":
				return Array.isArray(rightVal)
					? rightVal.indexOf(leftVal) < 0
					: String(rightVal).indexOf(String(leftVal)) < 0;
			case "and":
				return Boolean(leftVal) && Boolean(rightVal);
			case "or":
				return Boolean(leftVal) || Boolean(rightVal);
			default:
				return bothNum ? ln === rn : String(leftVal) === String(rightVal);
		}
	}`;
}
