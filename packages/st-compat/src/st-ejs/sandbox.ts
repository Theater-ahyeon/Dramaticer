import { performance } from "node:perf_hooks";
import type {
	QuickJSContext,
	QuickJSDeferredPromise,
	QuickJSHandle,
} from "quickjs-emscripten-core";
import {
	DEFAULT_QUICKJS_MAX_TICKS,
	DEFAULT_QUICKJS_TIMEOUT_MS,
	QuickJsSandboxError,
	extractQuickJsErrorSafely,
	runQuickJsAsync,
} from "../runtime/quickjs-sandbox.js";
import {
	type StEjsExecutionRun,
	type StEjsRuntime,
	StEjsTemplateError,
	type StEjsTemplateExecution,
	type StEjsTemplateExecutor,
	type StEjsTemplateTraceEntry,
} from "./runtime.js";
import { StEjsVariableError } from "./variables.js";

/**
 * 模板执行沙箱（QuickJS-WASM Sync）：
 * - 每次执行创建完全独立的 QuickJS `JSRuntime` + `JSContext` 并在 `finally` 释放，
 *   天然零 Node API（无 `process`/`require`/`fs`/`net`/`fetch`/`Buffer`/动态 `import`）。
 * - 继承 `quickjs-sandbox.ts` 双重实证硬护栏：V8 层 32 MiB WASM 线性内存硬锁 + OOM 后整模块重建、
 *   256 KiB 调用栈上限、`dump(error)` 前清中断与内存限、默认 `200_000` ticks / `500ms` 熔断、
 *   并预加载仓内既有 `lodash` (`_`) 与 `ejs`。
 * - 原生支持任意 ES2023 语法（箭头函数、`try/catch`、`async/await`、`_.cloneDeep` 等）与
 *   `0.0.0.0` 局域网部署，彻底摆脱 `ast-subset.ts` 与 `--permission` 子进程。
 */

export const DEFAULT_SANDBOX_BUDGET_MS = 5_000;
export const DEFAULT_TURN_HOOK_BUDGET_MS = 2_000;
export const DEFAULT_SANDBOX_IDLE_MS = 60_000;
export const DEFAULT_SANDBOX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const SERVER_EJS_ALLOW_ENV = "DRAMATICER_ALLOW_SERVER_EJS";

const UNDEFINED_KEY = "__st_ejs_undefined__";
const REGEXP_KEY = "__st_ejs_regexp__";

/**
 * 沙箱与主线程之间的值编码：`undefined` 与正则换成带标记的对象，
 * 其余按 JSON 传递；函数、bigint 与循环引用直接拒绝。
 */
export function encodeSandboxValue(
	value: unknown,
	seen = new WeakSet(),
): unknown {
	if (value === undefined) return { [UNDEFINED_KEY]: true };
	if (value instanceof RegExp)
		return { [REGEXP_KEY]: [value.source, value.flags] };
	if (typeof value === "function") {
		throw new StEjsVariableError("沙箱执行不支持函数参数");
	}
	if (typeof value === "bigint") {
		throw new StEjsVariableError("沙箱执行不支持 bigint");
	}
	if (typeof value !== "object" || value === null) return value;
	if (seen.has(value)) {
		throw new StEjsVariableError("沙箱执行不支持循环引用");
	}
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			return value.map((entry) => encodeSandboxValue(entry, seen));
		}
		const output: Record<string, unknown> = {};
		for (const key of Object.keys(value)) {
			output[key] = encodeSandboxValue(
				(value as Record<string, unknown>)[key],
				seen,
			);
		}
		return output;
	} finally {
		seen.delete(value);
	}
}

export function decodeSandboxValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(decodeSandboxValue);
	if (typeof value !== "object" || value === null) return value;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record);
	if (keys.length === 1 && record[UNDEFINED_KEY] === true) return undefined;
	if (keys.length === 1 && Array.isArray(record[REGEXP_KEY])) {
		const parts = record[REGEXP_KEY] as unknown[];
		const source = typeof parts[0] === "string" ? parts[0] : "";
		const flags = typeof parts[1] === "string" ? parts[1] : "";
		return new RegExp(source, flags);
	}
	const output: Record<string, unknown> = {};
	for (const key of keys) output[key] = decodeSandboxValue(record[key]);
	return output;
}

/** QuickJS 上下文内执行的 EJS 启动脚本；依赖预加载的 `globalThis.ejs` 与 `globalThis._`。 */
const QUICKJS_EJS_BOOTSTRAP = String.raw`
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

	const definitions = new Map();
	const variables = {};
	let escapeMode = config.escapeMode === "remote" ? "remote" : "string";
	let depth = 0;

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
			return render(content, data || {});
		};
		return locals;
	}

	async function render(text, data) {
		if (typeof text !== "string") {
			throw new Error("输入必须是字符串");
		}
		if (depth >= MAX_DEPTH) {
			throw new Error("evalTemplate 嵌套超过 " + MAX_DEPTH + " 层");
		}
		depth += 1;
		try {
			const chunks = [];
			const locals = makeLocals(chunks);
			for (const key of Object.keys(data || {})) {
				locals[key] = data[key];
			}
			const escapeFn = escapeMode === "remote"
				? function (value) { return callHost("__escape", [stringifyOutput(value)]); }
				: function (value) { return stringifyOutput(value); };
			const fn = globalThis.ejs.compile(text, {
				async: true,
				client: false,
				cache: false,
				compileDebug: false,
				localsName: "locals",
				escape: escapeFn,
				includer: function (name) {
					if (!Object.prototype.hasOwnProperty.call(config.templates, name)) {
						throw new Error("模板 " + name + " 未注册");
					}
					return { filename: name, template: config.templates[name] };
				},
			});
			const rendered = await fn(locals);
			return chunks.length > 0 ? chunks.join("") : rendered;
		} finally {
			depth -= 1;
		}
	}

	replaceVariables(decode(JSON.parse(config.variablesJson)));
	return render(config.template, {});
})
`;

/** 执行记录与运行时共用同一个结构，超时跳过时 `output` 为 null。 */
export type StEjsSandboxTraceEntry = StEjsTemplateTraceEntry;
export type StEjsSandboxRun = StEjsExecutionRun;

export class StEjsSecurityError extends Error {
	readonly code = "server_ejs_disabled" as const;
	readonly reason: string;

	constructor(reason: string) {
		super(reason);
		this.name = "StEjsSecurityError";
		this.reason = reason;
	}
}

export class StEjsSandboxTimeoutError extends Error {
	readonly source: string;
	readonly durationMs: number;
	readonly budgetMs: number;
	readonly functions: readonly string[];
	readonly terminationSignal = "WASM_INTERRUPT" as const;

	constructor(input: {
		source: string;
		durationMs: number;
		budgetMs: number;
		functions: readonly string[];
	}) {
		super(
			`模板 ${input.source} 执行超过时间预算 ${input.budgetMs} 毫秒（已执行 ${input.durationMs} 毫秒）`,
		);
		this.name = "StEjsSandboxTimeoutError";
		this.source = input.source;
		this.durationMs = input.durationMs;
		this.budgetMs = input.budgetMs;
		this.functions = input.functions;
	}
}

export type StEjsExecutionMode = "turn" | "display";

export interface StEjsSandboxOptions {
	readonly runtime: StEjsRuntime;
	/** 单次执行的时间预算（毫秒）；缺省 500ms（QuickJS-WASM 熔断默认值），上限 5000ms。 */
	readonly budgetMs?: number;
	/** QuickJS 字节码步数熔断上限；缺省 `200_000` ticks。 */
	readonly maxTicks?: number;
	/** 允许模板调用的函数名；缺省是运行时的全部沙箱函数。 */
	readonly allowedFunctions?: readonly string[];
	/** 一次远程调用返回值与最终输出的大小上限。 */
	readonly responseBytes?: number;
	/** 直接执行时允许 include 的内存模板。 */
	readonly templates?: Readonly<Record<string, string>>;
	/** 服务端监听地址（QuickJS-WASM 沙箱在 `0.0.0.0` 局域网默认安全启用）。 */
	readonly serverHost?: string;
	/** 显式关闭服务端 EJS 时传 `false` 或设 `DRAMATICER_ALLOW_SERVER_EJS=0`。 */
	readonly allowServerEjs?: boolean;
	/** 保留兼容字段（WASM 沙箱无子进程，无需空闲回收）。 */
	readonly idleMs?: number;
	/** 保留兼容字段（WASM 沙箱无子进程池）。 */
	readonly maxIdleWorkers?: number;
}

interface PendingHostCall {
	readonly id: number;
	readonly deferred: QuickJSDeferredPromise;
	readonly settled: Promise<{
		readonly id: number;
		readonly payloadJson: string;
	}>;
}

function assertPositiveInt(value: number, label: string): void {
	if (!Number.isInteger(value) || value <= 0) {
		throw new Error(`${label}必须是正整数，实际为 ${String(value)}`);
	}
}

function readAllowServerEjs(value: string | undefined): boolean | undefined {
	if (value === undefined) return undefined;
	const normalized = value.trim().toLowerCase();
	if (normalized === "1" || normalized === "true") return true;
	if (normalized === "0" || normalized === "false") return false;
	throw new Error(`${SERVER_EJS_ALLOW_ENV} 必须是 true、false、1 或 0`);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		(typeof value === "object" || typeof value === "function") &&
		value !== null &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

function stringifySimple(value: unknown): string {
	if (value === undefined || value === null) return "";
	return String(value);
}

export class StEjsSandbox implements StEjsTemplateExecutor {
	readonly #runtime: StEjsRuntime;
	readonly #budgetMs: number;
	readonly #maxTicks: number;
	readonly #allowedFunctions: readonly string[];
	readonly #effectiveAllowedSet: ReadonlySet<string>;
	readonly #responseBytes: number;
	readonly #templates: Readonly<Record<string, string>>;
	readonly #securityReason: string | null;
	#disposed = false;

	constructor(options: StEjsSandboxOptions) {
		this.#runtime = options.runtime;
		this.#budgetMs = options.budgetMs ?? DEFAULT_QUICKJS_TIMEOUT_MS;
		this.#maxTicks = options.maxTicks ?? DEFAULT_QUICKJS_MAX_TICKS;
		this.#responseBytes =
			options.responseBytes ?? DEFAULT_SANDBOX_RESPONSE_BYTES;
		this.#templates = { ...options.templates };
		assertPositiveInt(this.#budgetMs, "沙箱时间预算");
		if (this.#budgetMs > DEFAULT_SANDBOX_BUDGET_MS) {
			throw new Error(`沙箱时间预算不能超过 ${DEFAULT_SANDBOX_BUDGET_MS} 毫秒`);
		}
		if (
			this.#maxTicks !== Number.POSITIVE_INFINITY &&
			(!Number.isInteger(this.#maxTicks) || this.#maxTicks <= 0)
		) {
			throw new Error(
				`沙箱字节码步数上限必须是正整数，实际为 ${String(this.#maxTicks)}`,
			);
		}
		assertPositiveInt(this.#responseBytes, "沙箱返回值上限");

		// QuickJS-WASM 提供完整内存/栈/指令数/零宿主 API 隔离，`0.0.0.0` 局域网默认放行；
		// 仅当调用方显式传 `allowServerEjs: false` 或设置 `DRAMATICER_ALLOW_SERVER_EJS=0` 时关闭。
		const serverHost =
			options.serverHost ?? process.env.DRAMATICER_SERVER_HOST ?? "127.0.0.1";
		const allowServerEjs =
			options.allowServerEjs ??
			readAllowServerEjs(process.env[SERVER_EJS_ALLOW_ENV]) ??
			true;
		this.#securityReason = allowServerEjs
			? null
			: `服务端 EJS 已被显式策略禁用（监听地址 ${serverHost}）；可设置 ${SERVER_EJS_ALLOW_ENV}=true 重新启用`;

		const available = options.runtime.listSandboxFunctions();
		const baseAllowed: string[] = [];
		if (options.allowedFunctions === undefined) {
			baseAllowed.push(...available);
		} else {
			for (const name of options.allowedFunctions) {
				if (!available.includes(name)) {
					throw new StEjsVariableError(
						`沙箱函数 ${name} 不存在；可用函数：${available.join("、")}`,
					);
				}
			}
			baseAllowed.push(...new Set(options.allowedFunctions));
		}
		// 保留 ST 卡片常用别名 `addvar` / `get_message_variable`（受对应底层函数权限约束）。
		const allowedSet = new Set(baseAllowed);
		if (allowedSet.has("incvar") || allowedSet.has("setvar")) {
			allowedSet.add("addvar");
		}
		if (allowedSet.has("getvar") || allowedSet.has("getMessageVar")) {
			allowedSet.add("get_message_variable");
		}
		this.#allowedFunctions = [...allowedSet];
		this.#effectiveAllowedSet = allowedSet;
	}

	/** 执行一段模板；超时抛 `StEjsSandboxTimeoutError`，模板错误抛 `StEjsTemplateError`。 */
	async execute(execution: StEjsTemplateExecution): Promise<string> {
		const result = await this.run(execution);
		if (result.output === null) {
			throw new StEjsSandboxTimeoutError({
				source: result.trace.source,
				durationMs: result.trace.durationMs,
				budgetMs: this.#budgetMs,
				functions: result.trace.functions,
			});
		}
		return result.output;
	}

	/**
	 * 在独立 QuickJS-WASM `JSContext` 中执行模板并返回执行记录；超时/ticks 熔断返回 `output: null`。
	 */
	async run(
		execution: StEjsTemplateExecution,
		options: {
			readonly budgetMs?: number;
			readonly maxTicks?: number;
			readonly mode?: StEjsExecutionMode;
		} = {},
	): Promise<StEjsSandboxRun> {
		if (this.#disposed) {
			throw new Error("沙箱已经释放");
		}
		if (this.#securityReason !== null) {
			throw new StEjsSecurityError(this.#securityReason);
		}
		const defaultForMode =
			options.mode === "turn"
				? Math.min(this.#budgetMs, DEFAULT_TURN_HOOK_BUDGET_MS)
				: this.#budgetMs;
		const budgetMs = options.budgetMs ?? defaultForMode;
		assertPositiveInt(budgetMs, "沙箱时间预算");
		if (budgetMs > DEFAULT_SANDBOX_BUDGET_MS) {
			throw new Error(`沙箱时间预算不能超过 ${DEFAULT_SANDBOX_BUDGET_MS} 毫秒`);
		}
		const maxTicks = options.maxTicks ?? this.#maxTicks;
		const startedAt = performance.now();
		const functions: string[] = [];

		try {
			const output = await this.#executeInQuickJs(
				execution,
				budgetMs,
				maxTicks,
				functions,
			);
			return {
				output,
				trace: {
					source: execution.source,
					durationMs: Math.round(performance.now() - startedAt),
					outcome: "ok",
					reason: null,
					functions,
				},
			};
		} catch (error) {
			if (error instanceof StEjsSandboxTimeoutError) {
				return {
					output: null,
					trace: {
						source: execution.source,
						durationMs: error.durationMs,
						outcome: "timeout",
						reason: error.message,
						functions: error.functions,
					},
				};
			}
			throw error;
		}
	}

	async dispose(): Promise<void> {
		this.#disposed = true;
	}

	#invokeHostFunction(name: string, args: readonly unknown[]): unknown {
		if (name === "get_message_variable") {
			const rawKey = typeof args[0] === "string" ? args[0] : "";
			const stripped = rawKey.startsWith("stat_data.")
				? rawKey.slice(10)
				: rawKey;
			return this.#runtime.variables.read(
				stripped.length > 0 ? stripped : null,
			);
		}
		if (name === "addvar") {
			const key = typeof args[0] === "string" ? args[0] : "";
			const delta = args[1];
			if (typeof delta === "number" && Number.isFinite(delta)) {
				return this.#runtime.invokeSandboxFunction("incvar", [
					key,
					delta,
					args[2],
				]);
			}
			const prev = this.#runtime.variables.read(key);
			const next = Array.isArray(prev)
				? [...prev, delta]
				: `${stringifySimple(prev)}${stringifySimple(delta)}`;
			return this.#runtime.invokeSandboxFunction("setvar", [
				key,
				next,
				args[2],
			]);
		}
		return this.#runtime.invokeSandboxFunction(name, args);
	}

	#formatSuccessPayload(value: unknown): string {
		const json = JSON.stringify({
			ok: true,
			value: encodeSandboxValue(value),
			variables: encodeSandboxValue(this.#runtime.variables.variables),
		});
		if (Buffer.byteLength(json, "utf8") > this.#responseBytes) {
			return this.#formatErrorPayload(
				"StEjsSandboxError",
				`返回值 ${Buffer.byteLength(json, "utf8")} 字节，超过沙箱缓冲区 ${this.#responseBytes} 字节`,
			);
		}
		return json;
	}

	#formatErrorPayload(name: string, message: string): string {
		return JSON.stringify({ ok: false, error: { name, message } });
	}

	async #executeInQuickJs(
		execution: StEjsTemplateExecution,
		budgetMs: number,
		maxTicks: number,
		functions: string[],
	): Promise<string> {
		const startedAt = performance.now();
		const deadline = startedAt + budgetMs;
		const variablesJson = JSON.stringify(
			encodeSandboxValue(this.#runtime.variables.variables),
		);

		try {
			return await runQuickJsAsync(
				{
					timeoutMs: budgetMs,
					maxTicks,
					preloadEjsAndLodash: true,
				},
				async ({ runtime, context, guard }) => {
					const pendingCalls = new Map<number, PendingHostCall>();
					let callSeq = 0;

					const bridgeFn = context.newFunction(
						"__stCallHost",
						(nameHandle: QuickJSHandle, argsHandle: QuickJSHandle) => {
							const name = context.getString(nameHandle);
							const argsJson = context.getString(argsHandle);
							if (name !== "__escape" && !this.#effectiveAllowedSet.has(name)) {
								return context.newString(
									this.#formatErrorPayload(
										"StEjsVariableError",
										`沙箱试图调用未授权函数 ${name}`,
									),
								);
							}
							if (!functions.includes(name)) {
								functions.push(name);
							}
							let decodedArgs: unknown;
							try {
								decodedArgs = decodeSandboxValue(JSON.parse(argsJson));
								if (!Array.isArray(decodedArgs)) {
									throw new StEjsVariableError("沙箱调用参数必须是数组");
								}
							} catch (error) {
								return context.newString(
									this.#formatErrorPayload(
										error instanceof Error ? error.name : "Error",
										error instanceof Error ? error.message : String(error),
									),
								);
							}

							try {
								const rawResult = this.#invokeHostFunction(name, decodedArgs);
								if (isPromiseLike(rawResult)) {
									const id = ++callSeq;
									const deferred = context.newPromise();
									const settled = Promise.resolve(rawResult).then(
										(resolved) => ({
											id,
											payloadJson: this.#formatSuccessPayload(resolved),
										}),
										(err: unknown) => ({
											id,
											payloadJson: this.#formatErrorPayload(
												err instanceof Error ? err.name : "Error",
												err instanceof Error ? err.message : String(err),
											),
										}),
									);
									pendingCalls.set(id, { id, deferred, settled });
									return deferred.handle.dup();
								}
								return context.newString(this.#formatSuccessPayload(rawResult));
							} catch (error) {
								return context.newString(
									this.#formatErrorPayload(
										error instanceof Error ? error.name : "Error",
										error instanceof Error ? error.message : String(error),
									),
								);
							}
						},
					);
					context.setProp(context.global, "__stCallHost", bridgeFn);
					bridgeFn.dispose();

					const configPayload = JSON.stringify({
						template: execution.template,
						variablesJson,
						escapeMode: execution.escape,
						allowedNames: this.#allowedFunctions,
						maxCallBytes: this.#responseBytes,
						templates: { ...this.#templates, ...execution.templates },
					});

					const invokeScript = `(${QUICKJS_EJS_BOOTSTRAP})(${configPayload})`;
					guard.arm();
					const evalRes = context.evalCode(
						invokeScript,
						`${execution.source}.ejs`,
					);
					if (evalRes.error !== undefined) {
						const stats = guard.getStats();
						guard.disarm();
						const detail = extractQuickJsErrorSafely(
							runtime,
							context,
							evalRes.error,
							stats,
						);
						this.#throwForDetail(
							detail,
							execution.source,
							budgetMs,
							startedAt,
							functions,
						);
					}
					guard.disarm();

					const promiseHandle = evalRes.value;
					try {
						while (true) {
							guard.arm();
							while (runtime.hasPendingJob()) {
								const jobRes = runtime.executePendingJobs(16);
								if (jobRes.error !== undefined) {
									const stats = guard.getStats();
									guard.disarm();
									const detail = extractQuickJsErrorSafely(
										runtime,
										context,
										jobRes.error,
										stats,
									);
									this.#throwForDetail(
										detail,
										execution.source,
										budgetMs,
										startedAt,
										functions,
									);
								}
							}
							const stats = guard.getStats();
							guard.disarm();

							if (stats.timedOut || stats.tickExceeded) {
								throw new StEjsSandboxTimeoutError({
									source: execution.source,
									durationMs: Math.round(performance.now() - startedAt),
									budgetMs,
									functions: [...functions],
								});
							}

							const state = context.getPromiseState(promiseHandle);
							if (state.type === "fulfilled") {
								const dumped = context.dump(state.value);
								state.value.dispose();
								const text = typeof dumped === "string" ? dumped : "";
								if (Buffer.byteLength(text, "utf8") > this.#responseBytes) {
									throw new StEjsTemplateError(
										execution.source,
										null,
										"沙箱输出超过缓冲区上限",
									);
								}
								return text;
							}
							if (state.type === "rejected") {
								const detail = extractQuickJsErrorSafely(
									runtime,
									context,
									state.error,
									stats,
								);
								this.#throwForDetail(
									detail,
									execution.source,
									budgetMs,
									startedAt,
									functions,
								);
							}

							if (pendingCalls.size === 0) {
								throw new StEjsTemplateError(
									execution.source,
									null,
									"模板返回了永不结束的未决 Promise",
								);
							}

							const remainingMs = Math.floor(deadline - performance.now());
							if (remainingMs <= 0) {
								throw new StEjsSandboxTimeoutError({
									source: execution.source,
									durationMs: Math.round(performance.now() - startedAt),
									budgetMs,
									functions: [...functions],
								});
							}

							const nextSettled = await waitNextHostCall(
								pendingCalls,
								remainingMs,
							);
							if (nextSettled === null) {
								throw new StEjsSandboxTimeoutError({
									source: execution.source,
									durationMs: Math.round(performance.now() - startedAt),
									budgetMs,
									functions: [...functions],
								});
							}
							const callEntry = pendingCalls.get(nextSettled.id);
							pendingCalls.delete(nextSettled.id);
							if (callEntry !== undefined) {
								const payloadHandle = context.newString(
									nextSettled.payloadJson,
								);
								try {
									callEntry.deferred.resolve(payloadHandle);
								} finally {
									payloadHandle.dispose();
									callEntry.deferred.dispose();
								}
							}
						}
					} finally {
						for (const entry of pendingCalls.values()) {
							try {
								entry.deferred.dispose();
							} catch {
								// ignore disposal errors on abort
							}
						}
						pendingCalls.clear();
						promiseHandle.dispose();
					}
				},
			);
		} catch (error) {
			if (
				error instanceof StEjsSandboxTimeoutError ||
				error instanceof StEjsTemplateError ||
				error instanceof StEjsSecurityError
			) {
				throw error;
			}
			if (error instanceof QuickJsSandboxError) {
				if (error.reason === "timeout" || error.reason === "ticks") {
					throw new StEjsSandboxTimeoutError({
						source: execution.source,
						durationMs: Math.round(performance.now() - startedAt),
						budgetMs,
						functions: [...functions],
					});
				}
				throw new StEjsTemplateError(
					execution.source,
					null,
					error.message,
					error,
				);
			}
			throw new StEjsTemplateError(
				execution.source,
				null,
				error instanceof Error ? error.message : String(error),
				error,
			);
		}
	}

	#throwForDetail(
		detail: {
			readonly name: string;
			readonly message: string;
			readonly reason: string;
		},
		source: string,
		budgetMs: number,
		startedAt: number,
		functions: readonly string[],
	): never {
		if (detail.reason === "timeout" || detail.reason === "ticks") {
			throw new StEjsSandboxTimeoutError({
				source,
				durationMs: Math.round(performance.now() - startedAt),
				budgetMs,
				functions: [...functions],
			});
		}
		if (detail.reason === "oom") {
			throw new QuickJsSandboxError({
				message: `QuickJS 内存超限：${detail.message}`,
				reason: "oom",
				durationMs: Math.round(performance.now() - startedAt),
				opsExecuted: 0,
			});
		}
		throw new StEjsTemplateError(source, null, detail.message);
	}
}

async function waitNextHostCall(
	pendingCalls: ReadonlyMap<number, PendingHostCall>,
	timeoutMs: number,
): Promise<{ readonly id: number; readonly payloadJson: string } | null> {
	let timer: NodeJS.Timeout | null = null;
	const timeoutPromise = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), Math.max(1, timeoutMs));
	});
	try {
		return await Promise.race([
			...Array.from(pendingCalls.values(), (entry) => entry.settled),
			timeoutPromise,
		]);
	} finally {
		if (timer !== null) clearTimeout(timer);
	}
}

export function createStEjsSandbox(options: StEjsSandboxOptions): StEjsSandbox {
	return new StEjsSandbox(options);
}
