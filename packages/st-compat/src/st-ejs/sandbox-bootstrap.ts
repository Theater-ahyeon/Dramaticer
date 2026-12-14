/** QuickJS 上下文内执行的 EJS 启动脚本；依赖预加载的 `globalThis.ejs` 与 `globalThis._`。 */
export const QUICKJS_EJS_BOOTSTRAP = String.raw`
(function (config) {
	"use strict";
	const maxCallBytes = config.maxCallBytes;
	const callHostRaw = globalThis.__stCallHost;
	delete globalThis.__stCallHost;
	const allowed = new Set(config.allowedNames);
	const RESERVED = new Set(["print", "__append", "define", "evalTemplate", "variables"]);
	const UNDEFINED_KEY = "__st_ejs_undefined__";
	const REGEXP_KEY = "__st_ejs_regexp__";
	const UNSAFE_NAMES = ["__proto__", "constructor", "prototype", "print"];
	const MAX_DEPTH = 64;
	const MAX_INCLUDE_DEPTH = 64;

	const definitions = new Map();
	const variables = {};
	let escapeMode = config.escapeMode === "remote" ? "remote" : "string";
	let depth = 0;
	const includeStack = [];
	const includeEdges = new Map();

	function reachesInclude(start, target, visited) {
		if (start === target) return true;
		if (visited.has(start)) return false;
		visited.add(start);
		const children = includeEdges.get(start) || [];
		for (let index = 0; index < children.length; index += 1) {
			if (reachesInclude(children[index], target, visited)) return true;
		}
		return false;
	}

	function includeDepth(name, visited) {
		if (visited.has(name)) return 0;
		visited.add(name);
		const parents = [];
		for (const entry of includeEdges) {
			if (entry[1].includes(name)) parents.push(entry[0]);
		}
		let deepest = 0;
		for (let index = 0; index < parents.length; index += 1) {
			deepest = Math.max(deepest, includeDepth(parents[index], visited));
		}
		return deepest + 1;
	}

	function recordInclude(parent, name) {
		if (typeof parent !== "string" || parent.length === 0) return;
		if (reachesInclude(name, parent, new Set())) {
			throw new Error("include 循环引用：" + parent + " → " + name);
		}
		const children = includeEdges.get(parent) || [];
		if (!children.includes(name)) {
			children.push(name);
			includeEdges.set(parent, children);
		}
		if (includeDepth(parent, new Set()) > MAX_INCLUDE_DEPTH) {
			throw new Error("include 嵌套超过 " + MAX_INCLUDE_DEPTH + " 层");
		}
	}

	function includeValue(name, data) {
		let rendered = false;
		let failed = false;
		let output;
		let failure;
		const read = function () {
			if (!rendered) {
				rendered = true;
				try {
					if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(config.templates, name)) {
						throw new Error("模板 " + String(name) + " 未注册");
					}
					output = renderTemplate(config.templates[name], data, name, true);
				} catch (error) {
					failed = true;
					failure = error;
				}
			}
			if (failed) throw failure;
			return output;
		};
		return {
			toString: read,
			valueOf: read,
			then: function (resolve, reject) {
				try {
					if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(config.templates, name)) {
						throw new Error("模板 " + String(name) + " 未注册");
					}
					resolve(renderTemplate(config.templates[name], data, name, false));
				} catch (error) {
					reject(error);
				}
			}
		};
	}

	function isPlainObject(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}

	function encode(value, seen) {
		if (value === undefined) {
			const marker = {};
			marker[UNDEFINED_KEY] = true;
			return marker;
		}
		if (value instanceof RegExp) {
			const marker = {};
			marker[REGEXP_KEY] = [value.source, value.flags];
			return marker;
		}
		if (typeof value === "function") {
			throw new Error("模板参数里不支持函数");
		}
		if (typeof value === "bigint") {
			throw new Error("模板参数里不支持 bigint");
		}
		if (typeof value !== "object" || value === null) {
			return value;
		}
		const visited = seen || new Set();
		if (visited.has(value)) {
			throw new Error("模板参数里不支持循环引用");
		}
		visited.add(value);
		try {
			if (Array.isArray(value)) {
				return value.map((item) => encode(item, visited));
			}
			const output = {};
			for (const key of Object.keys(value)) {
				output[key] = encode(value[key], visited);
			}
			return output;
		} finally {
			visited.delete(value);
		}
	}

	function decode(value) {
		if (Array.isArray(value)) {
			return value.map(decode);
		}
		if (isPlainObject(value)) {
			const keys = Object.keys(value);
			if (keys.length === 1 && value[UNDEFINED_KEY] === true) {
				return undefined;
			}
			if (keys.length === 1 && Array.isArray(value[REGEXP_KEY])) {
				const parts = value[REGEXP_KEY];
				return new RegExp(parts[0], parts[1] || "");
			}
			const output = {};
			for (const key of keys) {
				output[key] = decode(value[key]);
			}
			return output;
		}
		return value;
	}

	function mergeValue(target, source) {
		if (isPlainObject(target) && isPlainObject(source)) {
			for (const key of Object.keys(source)) {
				target[key] = mergeValue(target[key], source[key]);
			}
			return target;
		}
		if (Array.isArray(target) && Array.isArray(source)) {
			for (let index = 0; index < source.length; index += 1) {
				target[index] = mergeValue(target[index], source[index]);
			}
			return target;
		}
		return source;
	}

	function replaceVariables(tree) {
		for (const key of Object.keys(variables)) {
			delete variables[key];
		}
		if (isPlainObject(tree)) {
			for (const key of Object.keys(tree)) {
				variables[key] = tree[key];
			}
		}
	}

	function unwrapPayload(payloadJson) {
		const payload = JSON.parse(payloadJson);
		if (payload.ok !== true) {
			const failure = payload.error || {};
			const error = new Error(failure.message || "远程调用失败");
			if (failure.name) {
				error.name = failure.name;
			}
			throw error;
		}
		replaceVariables(decode(payload.variables));
		return decode(payload.value);
	}

	function callHost(name, args) {
		if (name !== "__escape" && !allowed.has(name)) {
			throw new Error("模板函数 " + name + " 不在允许清单里");
		}
		let argsJson;
		try {
			argsJson = JSON.stringify(encode(args));
		} catch (error) {
			throw new Error("模板参数无法发送：" + (error && error.message ? error.message : String(error)));
		}
		if (argsJson.length > maxCallBytes) {
			throw new Error("模板调用参数超过沙箱缓冲区上限");
		}
		const raw = callHostRaw(name, argsJson);
		if (raw && typeof raw === "object" && typeof raw.then === "function") {
			return raw.then(unwrapPayload);
		}
		return unwrapPayload(raw);
	}

	function stringifyOutput(value) {
		if (value === undefined || value === null) {
			return "";
		}
		return String(value);
	}

	function makeLocals(chunks) {
		const locals = {};
		for (const entry of definitions) {
			const name = entry[0];
			const value = entry[1];
			locals[name] = typeof value === "function" ? value.bind(locals) : value;
		}
		locals.variables = variables;
		for (const name of allowed) {
			if (RESERVED.has(name)) {
				continue;
			}
			locals[name] = function () {
				return callHost(name, Array.prototype.slice.call(arguments));
			};
		}
		const append = function () {
			for (let index = 0; index < arguments.length; index += 1) {
				const value = arguments[index];
				if (value !== undefined && value !== null) {
					chunks.push(String(value));
				}
			}
		};
		locals.print = append;
		locals.__append = append;
		locals.define = function (name, value, merge) {
			if (typeof name !== "string" || name.length === 0) {
				throw new Error("define 的名称必须是非空字符串");
			}
			if (UNSAFE_NAMES.includes(name)) {
				throw new Error("define 不能使用名称 " + name);
			}
			const existing = definitions.get(name);
			if (merge === true && existing !== undefined) {
				definitions.set(name, mergeValue(existing, value));
				return;
			}
			definitions.set(name, value);
		};
		locals.evalTemplate = function (content, data) {
			return renderTemplate(content, data || {}, undefined, false);
		};
		return locals;
	}

	function renderTemplate(text, data, templateName, synchronous) {
		if (typeof text !== "string") {
			throw new Error("输入必须是字符串");
		}
		if (templateName !== undefined && includeStack.includes(templateName)) {
			throw new Error("include 循环引用：" + includeStack.concat([templateName]).join(" → "));
		}
		if (templateName !== undefined && includeStack.length > MAX_INCLUDE_DEPTH) {
			throw new Error("include 嵌套超过 " + MAX_INCLUDE_DEPTH + " 层");
		}
		if (templateName === undefined && depth >= MAX_DEPTH) {
			throw new Error("evalTemplate 嵌套超过 " + MAX_DEPTH + " 层");
		}
		if (templateName !== undefined) includeStack.push(templateName);
		depth += 1;
		let finished = false;
		const finish = function () {
			if (finished) return;
			finished = true;
			depth -= 1;
			if (templateName !== undefined) includeStack.pop();
		};
		try {
			const chunks = [];
			const locals = makeLocals(chunks);
			for (const key of Object.keys(data || {})) {
				locals[key] = data[key];
			}
			const inherited = {};
			for (const key of Object.keys(locals)) {
				if (key !== "include") inherited[key] = locals[key];
			}
			locals.include = function (name, includeData) {
				return includeValue(name, Object.assign({}, inherited, includeData || {}));
			};
			const escapeFn = escapeMode === "remote"
				? function (value) { return callHost("__escape", [stringifyOutput(value)]); }
				: function (value) { return stringifyOutput(value); };
			let fn;
			try {
				fn = globalThis.ejs.compile(text, {
					async: !synchronous,
					client: false,
					cache: false,
					compileDebug: false,
					localsName: "locals",
					escape: escapeFn,
					includer: function (name, parentFilename) {
						if (!Object.prototype.hasOwnProperty.call(config.templates, name)) {
							throw new Error("模板 " + name + " 未注册");
						}
						recordInclude(parentFilename, name);
						return { filename: name, template: config.templates[name] };
					},
				});
			} catch (error) {
				if (synchronous && error instanceof SyntaxError) {
					finish();
					return renderTemplate(text, data, templateName, false);
				}
				throw error;
			}
			const rendered = fn(locals);
			if (synchronous) {
				const output = chunks.length > 0 ? chunks.join("") : rendered;
				finish();
				return output;
			}
			return rendered.then(function (output) {
				const text = chunks.length > 0 ? chunks.join("") : output;
				finish();
				return text;
			}, function (error) {
				finish();
				throw error;
			});
		} catch (error) {
			finish();
			throw error;
		}
	}

	replaceVariables(decode(JSON.parse(config.variablesJson)));
	return Promise.resolve(renderTemplate(config.template, {}, undefined, true));
})
`;
