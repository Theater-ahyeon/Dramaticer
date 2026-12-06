((global) => {
	if (typeof global.YAML === "object" && global.YAML !== null) {
		if (typeof global.jsyaml === "undefined") {
			global.jsyaml = {
				load: global.YAML.parse,
				safeLoad: global.YAML.parse,
				dump: global.YAML.stringify,
				safeDump: global.YAML.stringify,
			};
		}
		return;
	}

	function isPlainObject(value) {
		return value !== null && typeof value === "object" && !Array.isArray(value);
	}

	function stripInlineComment(line) {
		let inSingle = false;
		let inDouble = false;
		for (let i = 0; i < line.length; i += 1) {
			const ch = line[i];
			if (inDouble) {
				if (ch === "\\") {
					i += 1;
					continue;
				}
				if (ch === '"') inDouble = false;
				continue;
			}
			if (inSingle) {
				if (ch === "'" && line[i + 1] === "'") {
					i += 1;
					continue;
				}
				if (ch === "'") inSingle = false;
				continue;
			}
			if (ch === '"') {
				inDouble = true;
			} else if (ch === "'") {
				inSingle = true;
			} else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
				return line.slice(0, i).trimEnd();
			}
		}
		return line.trimEnd();
	}

	function parseDoubleQuoted(raw) {
		try {
			return JSON.parse(raw);
		} catch {
			return raw
				.slice(1, -1)
				.replace(/\\n/g, "\n")
				.replace(/\\r/g, "\r")
				.replace(/\\t/g, "\t")
				.replace(/\\"/g, '"')
				.replace(/\\\\/g, "\\");
		}
	}

	function parseSingleQuoted(raw) {
		return raw.slice(1, -1).replace(/''/g, "'");
	}

	function parseFlowCollection(text) {
		let i = 0;
		const len = text.length;

		const skipWs = () => {
			while (i < len && /\s/.test(text[i])) i += 1;
		};

		const parseVal = () => {
			skipWs();
			if (i >= len) return null;
			const ch = text[i];
			if (ch === "[") return parseArr();
			if (ch === "{") return parseObj();
			if (ch === '"') return parseStr('"');
			if (ch === "'") return parseStr("'");
			const start = i;
			while (i < len && !/[,\]\}:]/.test(text[i])) {
				if (text[i] === ":" && i + 1 < len && !/[\s,\]\}]/.test(text[i + 1])) {
					i += 1;
					continue;
				}
				i += 1;
			}
			return parseScalar(text.slice(start, i).trim());
		};

		const parseStr = (quote) => {
			const start = i;
			i += 1;
			while (i < len) {
				if (quote === '"' && text[i] === "\\") {
					i += 2;
					continue;
				}
				if (quote === "'" && text[i] === "'" && text[i + 1] === "'") {
					i += 2;
					continue;
				}
				if (text[i] === quote) {
					i += 1;
					break;
				}
				i += 1;
			}
			const slice = text.slice(start, i);
			return quote === '"'
				? parseDoubleQuoted(slice)
				: parseSingleQuoted(slice);
		};

		const parseArr = () => {
			i += 1;
			const out = [];
			skipWs();
			if (text[i] === "]") {
				i += 1;
				return out;
			}
			while (i < len) {
				skipWs();
				if (text[i] === "]") {
					i += 1;
					break;
				}
				out.push(parseVal());
				skipWs();
				if (text[i] === ",") {
					i += 1;
					continue;
				}
				if (text[i] === "]") {
					i += 1;
					break;
				}
				break;
			}
			return out;
		};

		const parseObj = () => {
			i += 1;
			const out = {};
			skipWs();
			if (text[i] === "}") {
				i += 1;
				return out;
			}
			while (i < len) {
				skipWs();
				if (text[i] === "}") {
					i += 1;
					break;
				}
				let key;
				if (text[i] === '"') {
					key = parseStr('"');
				} else if (text[i] === "'") {
					key = parseStr("'");
				} else {
					const kStart = i;
					while (i < len && text[i] !== ":" && text[i] !== "}") i += 1;
					key = text.slice(kStart, i).trim();
				}
				skipWs();
				if (text[i] === ":") {
					i += 1;
					out[String(key)] = parseVal();
				}
				skipWs();
				if (text[i] === ",") {
					i += 1;
					continue;
				}
				if (text[i] === "}") {
					i += 1;
					break;
				}
				break;
			}
			return out;
		};

		return parseVal();
	}

	function parseScalar(raw, anchors) {
		const text = raw.trim();
		if (text.length === 0) return null;
		if (text.startsWith("*") && anchors) {
			const alias = text.slice(1).trim();
			if (Object.prototype.hasOwnProperty.call(anchors, alias)) {
				return anchors[alias];
			}
		}
		if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
			return parseDoubleQuoted(text);
		}
		if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
			return parseSingleQuoted(text);
		}
		if (
			(text.startsWith("{") && text.endsWith("}")) ||
			(text.startsWith("[") && text.endsWith("]"))
		) {
			try {
				return JSON.parse(text);
			} catch {
				return parseFlowCollection(text);
			}
		}
		if (text === "null" || text === "Null" || text === "NULL" || text === "~") {
			return null;
		}
		if (text === "true" || text === "True" || text === "TRUE") return true;
		if (text === "false" || text === "False" || text === "FALSE") return false;
		if (
			text === ".inf" ||
			text === "+.inf" ||
			text === ".Inf" ||
			text === ".INF"
		) {
			return Number.POSITIVE_INFINITY;
		}
		if (text === "-.inf" || text === "-.Inf" || text === "-.INF") {
			return Number.NEGATIVE_INFINITY;
		}
		if (text === ".nan" || text === ".NaN" || text === ".NAN") {
			return Number.NaN;
		}
		if (/^[+-]?0x[0-9a-fA-F]+$/.test(text)) {
			return Number.parseInt(text, 16);
		}
		if (/^0o[0-7]+$/.test(text)) {
			return Number.parseInt(text.slice(2), 8);
		}
		if (/^[+-]?(?:0|[1-9][0-9]*)$/.test(text)) {
			const num = Number(text);
			if (Number.isSafeInteger(num)) return num;
		}
		if (
			/^[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$|^[+-]?\d+[eE][+-]?\d+$/.test(
				text,
			)
		) {
			const num = Number(text);
			if (!Number.isNaN(num)) return num;
		}
		return text;
	}

	function findMappingColon(text) {
		let inSingle = false;
		let inDouble = false;
		let braceDepth = 0;
		let bracketDepth = 0;
		for (let i = 0; i < text.length; i += 1) {
			const ch = text[i];
			if (inDouble) {
				if (ch === "\\") {
					i += 1;
					continue;
				}
				if (ch === '"') inDouble = false;
				continue;
			}
			if (inSingle) {
				if (ch === "'" && text[i + 1] === "'") {
					i += 1;
					continue;
				}
				if (ch === "'") inSingle = false;
				continue;
			}
			if (ch === '"') {
				inDouble = true;
			} else if (ch === "'") {
				inSingle = true;
			} else if (ch === "{") {
				braceDepth += 1;
			} else if (ch === "}") {
				braceDepth = Math.max(0, braceDepth - 1);
			} else if (ch === "[") {
				bracketDepth += 1;
			} else if (ch === "]") {
				bracketDepth = Math.max(0, bracketDepth - 1);
			} else if (
				ch === ":" &&
				braceDepth === 0 &&
				bracketDepth === 0 &&
				(i === text.length - 1 || /\s/.test(text[i + 1]))
			) {
				return i;
			}
		}
		return -1;
	}

	function unquoteKey(rawKey) {
		const trimmed = rawKey.trim();
		if (
			trimmed.startsWith('"') &&
			trimmed.endsWith('"') &&
			trimmed.length >= 2
		) {
			return String(parseDoubleQuoted(trimmed));
		}
		if (
			trimmed.startsWith("'") &&
			trimmed.endsWith("'") &&
			trimmed.length >= 2
		) {
			return parseSingleQuoted(trimmed);
		}
		return trimmed;
	}

	function parseYamlSingleDoc(source) {
		const text = String(source ?? "")
			.replace(/\r\n/g, "\n")
			.replace(/\r/g, "\n");
		const rawLines = text.split("\n");
		const lines = [];
		for (let idx = 0; idx < rawLines.length; idx += 1) {
			const rawLine = rawLines[idx];
			let indent = 0;
			while (indent < rawLine.length && rawLine[indent] === " ") indent += 1;
			const body = stripInlineComment(rawLine.slice(indent));
			if (body.length === 0) {
				lines.push({ indent, body: "", raw: rawLine, blank: true });
				continue;
			}
			if (indent === 0 && (body === "---" || body === "...")) {
				continue;
			}
			lines.push({ indent, body, raw: rawLine, blank: false });
		}

		const anchors = Object.create(null);
		let cursor = 0;

		const skipBlanks = () => {
			while (cursor < lines.length && lines[cursor].blank) cursor += 1;
		};

		const readBlockScalar = (header, parentIndent) => {
			const folded = header.startsWith(">");
			const chomp = header.includes("-")
				? "strip"
				: header.includes("+")
					? "keep"
					: "clip";
			const collected = [];
			let blockIndent = -1;
			while (cursor < lines.length) {
				const entry = lines[cursor];
				if (entry.blank) {
					collected.push("");
					cursor += 1;
					continue;
				}
				if (entry.indent <= parentIndent) break;
				if (blockIndent === -1) blockIndent = entry.indent;
				if (entry.indent < blockIndent) break;
				collected.push(entry.raw.slice(blockIndent));
				cursor += 1;
			}
			let trailingBlanks = 0;
			while (collected.length > 0 && collected[collected.length - 1] === "") {
				collected.pop();
				trailingBlanks += 1;
			}
			let out = "";
			if (folded) {
				for (let i = 0; i < collected.length; i += 1) {
					const cur = collected[i];
					if (i === 0) {
						out += cur;
					} else if (cur === "" || collected[i - 1] === "") {
						out += `\n${cur}`;
					} else {
						out += ` ${cur}`;
					}
				}
			} else {
				out = collected.join("\n");
			}
			if (chomp === "keep") {
				out += "\n".repeat(trailingBlanks + 1);
			} else if (
				chomp === "clip" &&
				(collected.length > 0 || trailingBlanks > 0)
			) {
				out += "\n";
			}
			return out;
		};

		const parseValueAfterInline = (rest, parentIndent) => {
			let trimmed = rest.trim();
			let anchorName = null;
			const anchorMatch = /^&([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
			if (anchorMatch) {
				anchorName = anchorMatch[1];
				trimmed = (anchorMatch[2] || "").trim();
			}
			let val;
			if (/^[|>][+-]?\d*$/.test(trimmed)) {
				val = readBlockScalar(trimmed, parentIndent);
			} else if (trimmed.length > 0) {
				val = parseScalar(trimmed, anchors);
			} else {
				skipBlanks();
				if (cursor < lines.length && lines[cursor].indent > parentIndent) {
					val = parseBlock(lines[cursor].indent);
				} else if (
					cursor < lines.length &&
					lines[cursor].indent === parentIndent &&
					(lines[cursor].body === "-" || lines[cursor].body.startsWith("- "))
				) {
					val = parseSequence(parentIndent);
				} else {
					val = null;
				}
			}
			if (anchorName !== null) {
				anchors[anchorName] = val;
			}
			return val;
		};

		const parseSequence = (seqIndent) => {
			const arr = [];
			while (cursor < lines.length) {
				skipBlanks();
				if (cursor >= lines.length) break;
				const entry = lines[cursor];
				if (entry.indent < seqIndent) break;
				if (entry.indent > seqIndent) break;
				if (entry.body !== "-" && !entry.body.startsWith("- ")) break;
				const afterDash = entry.body.length > 1 ? entry.body.slice(2) : "";
				const itemIndent = seqIndent + 2;
				cursor += 1;
				if (afterDash.trim().length === 0) {
					skipBlanks();
					if (cursor < lines.length && lines[cursor].indent > seqIndent) {
						arr.push(parseBlock(lines[cursor].indent));
					} else {
						arr.push(null);
					}
					continue;
				}
				const colonIdx = findMappingColon(afterDash);
				if (
					colonIdx > 0 &&
					!afterDash.trim().startsWith("{") &&
					!afterDash.trim().startsWith("[")
				) {
					const obj = {};
					const key = unquoteKey(afterDash.slice(0, colonIdx));
					const rest = afterDash.slice(colonIdx + 1);
					const val = parseValueAfterInline(rest, itemIndent);
					if (key === "<<" && isPlainObject(val)) {
						Object.assign(obj, val);
					} else {
						obj[key] = val;
					}
					skipBlanks();
					if (cursor < lines.length && lines[cursor].indent >= itemIndent) {
						const more = parseMapping(lines[cursor].indent, obj);
						arr.push(more);
					} else {
						arr.push(obj);
					}
					continue;
				}
				if (afterDash === "-" || afterDash.startsWith("- ")) {
					// 紧凑嵌套列表：- - item
					lines.splice(cursor, 0, {
						indent: itemIndent,
						body: afterDash.trimStart(),
						raw: " ".repeat(itemIndent) + afterDash.trimStart(),
						blank: false,
					});
					arr.push(parseSequence(itemIndent));
					continue;
				}
				arr.push(parseValueAfterInline(afterDash, seqIndent));
			}
			return arr;
		};

		const parseMapping = (mapIndent, targetObj) => {
			const obj = targetObj || {};
			while (cursor < lines.length) {
				skipBlanks();
				if (cursor >= lines.length) break;
				const entry = lines[cursor];
				if (entry.indent < mapIndent) break;
				if (entry.indent > mapIndent) break;
				if (entry.body === "-" || entry.body.startsWith("- ")) break;
				const colonIdx = findMappingColon(entry.body);
				if (colonIdx === -1) break;
				const key = unquoteKey(entry.body.slice(0, colonIdx));
				const rest = entry.body.slice(colonIdx + 1);
				cursor += 1;
				const val = parseValueAfterInline(rest, mapIndent);
				if (key === "<<" && isPlainObject(val)) {
					for (const mergeKey of Object.keys(val)) {
						if (!Object.prototype.hasOwnProperty.call(obj, mergeKey)) {
							obj[mergeKey] = val[mergeKey];
						}
					}
				} else {
					obj[key] = val;
				}
			}
			return obj;
		};

		const parseBlock = (minIndent) => {
			skipBlanks();
			if (cursor >= lines.length) return null;
			const entry = lines[cursor];
			if (entry.indent < minIndent) return null;
			if (entry.body === "-" || entry.body.startsWith("- ")) {
				return parseSequence(entry.indent);
			}
			const colonIdx = findMappingColon(entry.body);
			if (
				colonIdx > 0 &&
				!entry.body.startsWith("{") &&
				!entry.body.startsWith("[")
			) {
				return parseMapping(entry.indent);
			}
			cursor += 1;
			return parseValueAfterInline(entry.body, entry.indent);
		};

		skipBlanks();
		if (cursor >= lines.length) return null;
		return parseBlock(lines[cursor].indent);
	}

	function needsQuoting(str) {
		if (str.length === 0) return true;
		if (/^\s|\s$/.test(str)) return true;
		if (
			/^(?:true|false|null|yes|no|on|off|~|\.inf|-\.inf|\+\.inf|\.nan)$/i.test(
				str,
			)
		) {
			return true;
		}
		if (
			/^[+-]?(?:0x[0-9a-f]+|0o[0-7]+|\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)$/i.test(
				str,
			)
		) {
			return true;
		}
		if (/^[-?:,\[\]{}#&*!|>'"%@`]/.test(str)) return true;
		if (/(?::\s|\s#|[\r\n\t])/.test(str) || str.endsWith(":")) return true;
		return false;
	}

	function formatKey(key) {
		const str = String(key);
		return needsQuoting(str) ? JSON.stringify(str) : str;
	}

	function stringifyYaml(value, options) {
		const indentSize =
			isPlainObject(options) &&
			typeof options.indent === "number" &&
			options.indent > 0
				? Math.floor(options.indent)
				: 2;
		const seen = new WeakSet();

		const render = (val, depth) => {
			const pad = " ".repeat(depth * indentSize);
			if (val === null || val === undefined) return "null";
			if (typeof val === "boolean") return val ? "true" : "false";
			if (typeof val === "number") {
				if (Number.isNaN(val)) return ".nan";
				if (val === Number.POSITIVE_INFINITY) return ".inf";
				if (val === Number.NEGATIVE_INFINITY) return "-.inf";
				return String(val);
			}
			if (typeof val === "string") {
				if (val.includes("\n")) {
					const lines = val.split("\n");
					const childPad = " ".repeat((depth + 1) * indentSize);
					return `|\n${lines.map((l) => `${childPad}${l}`).join("\n")}`;
				}
				return needsQuoting(val) ? JSON.stringify(val) : val;
			}
			if (val instanceof Date) {
				return JSON.stringify(val.toISOString());
			}
			if (typeof val !== "object") {
				return JSON.stringify(String(val));
			}
			if (seen.has(val)) return "null";
			seen.add(val);
			try {
				if (Array.isArray(val)) {
					if (val.length === 0) return "[]";
					return val
						.map((item) => {
							if (
								item !== null &&
								typeof item === "object" &&
								!(item instanceof Date) &&
								((Array.isArray(item) && item.length > 0) ||
									(isPlainObject(item) && Object.keys(item).length > 0))
							) {
								const nested = render(item, depth + 1);
								return `${pad}-\n${nested}`;
							}
							return `${pad}- ${render(item, depth + 1)}`;
						})
						.join("\n");
				}
				const keys = Object.keys(val).filter(
					(k) => val[k] !== undefined && typeof val[k] !== "function",
				);
				if (keys.length === 0) return "{}";
				return keys
					.map((key) => {
						const item = val[key];
						const kText = formatKey(key);
						if (
							item !== null &&
							typeof item === "object" &&
							!(item instanceof Date) &&
							((Array.isArray(item) && item.length > 0) ||
								(isPlainObject(item) && Object.keys(item).length > 0))
						) {
							return `${pad}${kText}:\n${render(item, depth + 1)}`;
						}
						return `${pad}${kText}: ${render(item, depth + 1)}`;
					})
					.join("\n");
			} finally {
				seen.delete(val);
			}
		};

		const body = render(value, 0);
		return body.endsWith("\n") ? body : `${body}\n`;
	}

	class YamlDocument {
		constructor(value, errors = []) {
			this._value = value;
			this.errors = errors;
			this.warnings = [];
			this.contents = {
				value,
				toJSON: () => this._value,
			};
		}

		toJS() {
			return this._value;
		}

		toJSON() {
			return this._value;
		}

		toString(options) {
			return stringifyYaml(this._value, options);
		}

		get(key) {
			return isPlainObject(this._value) ? this._value[key] : undefined;
		}

		has(key) {
			return (
				isPlainObject(this._value) &&
				Object.prototype.hasOwnProperty.call(this._value, key)
			);
		}

		set(key, val) {
			if (!isPlainObject(this._value)) this._value = {};
			this._value[key] = val;
			this.contents.value = this._value;
		}

		delete(key) {
			if (!isPlainObject(this._value)) return false;
			const had = Object.prototype.hasOwnProperty.call(this._value, key);
			delete this._value[key];
			return had;
		}

		getIn(path) {
			const segs = Array.isArray(path) ? path : [path];
			let cur = this._value;
			for (const seg of segs) {
				if (cur === null || typeof cur !== "object") return undefined;
				cur = cur[seg];
			}
			return cur;
		}

		hasIn(path) {
			return this.getIn(path) !== undefined;
		}

		setIn(path, val) {
			const segs = Array.isArray(path) ? path : [path];
			if (segs.length === 0) {
				this._value = val;
				this.contents.value = val;
				return;
			}
			if (!isPlainObject(this._value) && !Array.isArray(this._value)) {
				this._value = {};
			}
			let cur = this._value;
			for (let i = 0; i < segs.length - 1; i += 1) {
				const seg = segs[i];
				if (cur[seg] === null || typeof cur[seg] !== "object") {
					cur[seg] = typeof segs[i + 1] === "number" ? [] : {};
				}
				cur = cur[seg];
			}
			cur[segs[segs.length - 1]] = val;
			this.contents.value = this._value;
		}

		deleteIn(path) {
			const segs = Array.isArray(path) ? path : [path];
			if (segs.length === 0) return false;
			let cur = this._value;
			for (let i = 0; i < segs.length - 1; i += 1) {
				if (cur === null || typeof cur !== "object") return false;
				cur = cur[segs[i]];
			}
			if (cur === null || typeof cur !== "object") return false;
			const last = segs[segs.length - 1];
			const had = Object.prototype.hasOwnProperty.call(cur, last);
			delete cur[last];
			return had;
		}
	}

	function parse(source) {
		return parseYamlSingleDoc(source);
	}

	function stringify(value, options) {
		return stringifyYaml(value, options);
	}

	function parseDocument(source) {
		try {
			return new YamlDocument(parseYamlSingleDoc(source), []);
		} catch (error) {
			return new YamlDocument(null, [error]);
		}
	}

	function parseAllDocuments(source) {
		const text = String(source ?? "").replace(/\r\n/g, "\n");
		const parts = text
			.split(/^---\s*$/m)
			.filter((part) => part.trim().length > 0);
		if (parts.length === 0) return [new YamlDocument(null, [])];
		return parts.map((part) => parseDocument(part));
	}

	const YAML = {
		__dramaticerShim: true,
		Document: YamlDocument,
		parse,
		stringify,
		parseDocument,
		parseAllDocuments,
		isMap: (node) => isPlainObject(node),
		isSeq: (node) => Array.isArray(node),
		isScalar: (node) => node === null || typeof node !== "object",
		isNode: (node) => node !== undefined,
		isPair: (node) => isPlainObject(node) && "key" in node && "value" in node,
	};
	YAML.default = YAML;

	const jsyaml = {
		__dramaticerShim: true,
		load: parse,
		safeLoad: parse,
		loadAll: (src) => parseAllDocuments(src).map((doc) => doc.toJS()),
		dump: stringify,
		safeDump: stringify,
	};

	global.YAML = YAML;
	if (typeof global.jsyaml === "undefined") {
		global.jsyaml = jsyaml;
	}
})(typeof globalThis !== "undefined" ? globalThis : window);
