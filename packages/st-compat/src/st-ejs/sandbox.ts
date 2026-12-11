import { type ChildProcess, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import {
	type StEjsExecutionRun,
	type StEjsRuntime,
	StEjsTemplateError,
	type StEjsTemplateExecution,
	type StEjsTemplateExecutor,
	type StEjsTemplateTraceEntry,
} from "./runtime.js";
import { SANDBOX_WORKER_SOURCE } from "./sandbox-worker.js";
import { StEjsVariableError } from "./variables.js";

/**
 * 模板执行沙箱：每次执行启动一个零权限独立子进程，模板函数在 `node:vm`
 * 上下文里调用；上下文只拿到序列化后的变量快照，函数调用经同步 RPC 回到主线程。
 * 子进程使用空环境、64 MB 堆与最多 5 秒寿命，超时或完成都会立即回收。
 */

export const DEFAULT_SANDBOX_BUDGET_MS = 5_000;
export const DEFAULT_SANDBOX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const SERVER_EJS_ALLOW_ENV = "DRAMATICER_ALLOW_SERVER_EJS";
const MAX_CHILD_STDERR_BYTES = 64 * 1024;

const UNDEFINED_KEY = "__st_ejs_undefined__";
const REGEXP_KEY = "__st_ejs_regexp__";
const RPC_HEADER_BYTES = 4;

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

/** 沙箱里执行一段模板时用的上下文代码；主线程只通过 `host` 传入隐藏的句柄。 */
const SANDBOX_BOOTSTRAP = String.raw`
(function (host) {
	"use strict";
	const maxCallBytes = host.maxCallBytes;
	const compile = host.compile;
	const callHost = host.callHost;
	const allowed = new Set(host.allowedNames);
	const RESERVED = new Set(["print", "__append", "define", "evalTemplate", "variables"]);
	const UNDEFINED_KEY = "__st_ejs_undefined__";
	const REGEXP_KEY = "__st_ejs_regexp__";
	const UNSAFE_NAMES = ["__proto__", "constructor", "prototype", "print"];
	const MAX_DEPTH = 16;

	const definitions = new Map();
	const variables = {};
	let escapeMode = "string";
	let callCounter = 0;
	let depth = 0;

	function isPlainObject(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}

	function encode(value) {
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
		if (Array.isArray(value)) {
			return value.map(encode);
		}
		if (isPlainObject(value)) {
			const output = {};
			for (const key of Object.keys(value)) {
				output[key] = encode(value[key]);
			}
			return output;
		}
		return value;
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

	function callSync(name, args) {
		if (name !== "__escape" && !allowed.has(name)) {
			throw new Error("模板函数 " + name + " 不在允许清单里");
		}
		callCounter += 1;
		const id = callCounter;
		let argsJson;
		try {
			argsJson = JSON.stringify(encode(args));
		} catch (error) {
			throw new Error("模板参数无法发送：" + (error && error.message ? error.message : String(error)));
		}
		if (argsJson.length > maxCallBytes) {
			throw new Error("模板调用参数超过沙箱缓冲区上限");
		}
		const payload = callHost(id, name, argsJson);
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
				return callSync(name, Array.prototype.slice.call(arguments));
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
			const compiled = compile(text);
			const factory = (0, eval)("(" + compiled + ")");
			const chunks = [];
			const locals = makeLocals(chunks);
			for (const key of Object.keys(data || {})) {
				locals[key] = data[key];
			}
			const escapeFn = escapeMode === "remote"
				? function (value) { return callSync("__escape", [stringifyOutput(value)]); }
				: function (value) { return stringifyOutput(value); };
			const include = function () { throw new Error("沙箱里不支持 include"); };
			const rendered = await factory(locals, escapeFn, include, undefined);
			return chunks.length > 0 ? chunks.join("") : rendered;
		} finally {
			depth -= 1;
		}
	}

	return {
		run: async function (text, variablesJson, source, mode) {
			escapeMode = mode === "remote" ? "remote" : "string";
			replaceVariables(JSON.parse(variablesJson));
			return await render(text, {});
		},
	};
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
	readonly terminationSignal = "SIGKILL" as const;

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

export interface StEjsSandboxOptions {
	readonly runtime: StEjsRuntime;
	/** 单次执行的时间预算；上限 5 秒，超时以 SIGKILL 终止子进程。 */
	readonly budgetMs?: number;
	/** 允许模板调用的函数名；缺省是运行时的全部沙箱函数。 */
	readonly allowedFunctions?: readonly string[];
	/** 一次远程调用返回值的大小上限。 */
	readonly responseBytes?: number;
	/** 服务端监听地址；缺省读取 DRAMATICER_SERVER_HOST，再缺省为回环地址。 */
	readonly serverHost?: string;
	/** 显式授权服务端 EJS；缺省仅允许回环监听地址。 */
	readonly allowServerEjs?: boolean;
	/** 兼容既有调用方；子进程按执行短命回收，不再保留空闲进程。 */
	readonly maxIdleWorkers?: number;
}

interface PendingExecution {
	readonly executionId: number;
	readonly source: string;
	readonly functions: string[];
	readonly resolve: (output: string) => void;
	readonly reject: (error: unknown) => void;
	readonly timer: NodeJS.Timeout;
}

interface SandboxProcessHandle {
	readonly child: ChildProcess;
	readonly rpc: Duplex;
	readonly stderr: string[];
	rpcBuffer: Buffer;
	stderrBytes: number;
	current: PendingExecution | null;
	alive: boolean;
}

interface SandboxCallMessage {
	readonly executionId: number;
	readonly id: number;
	readonly name: string;
	readonly argsJson: string;
}

function assertPositiveInt(value: number, label: string): void {
	if (!Number.isInteger(value) || value <= 0) {
		throw new Error(`${label}必须是正整数，实际为 ${String(value)}`);
	}
}

function isLoopbackHost(host: string): boolean {
	const normalized = host.trim().toLowerCase();
	if (normalized === "localhost") return true;
	const version = isIP(normalized);
	if (version === 4) return normalized.startsWith("127.");
	return version === 6 && normalized === "::1";
}

function readAllowServerEjs(value: string | undefined): boolean | undefined {
	if (value === undefined) return undefined;
	const normalized = value.trim().toLowerCase();
	if (normalized === "1" || normalized === "true") return true;
	if (normalized === "0" || normalized === "false") return false;
	throw new Error(`${SERVER_EJS_ALLOW_ENV} 必须是 true、false、1 或 0`);
}

export class StEjsSandbox implements StEjsTemplateExecutor {
	readonly #runtime: StEjsRuntime;
	readonly #budgetMs: number;
	readonly #allowedFunctions: readonly string[];
	readonly #responseBytes: number;
	readonly #ejsPath: string;
	readonly #ejsReadPattern: string;
	readonly #securityReason: string | null;
	readonly #encoder = new TextEncoder();
	readonly #live = new Set<SandboxProcessHandle>();
	#executionCounter = 0;
	#disposed = false;

	constructor(options: StEjsSandboxOptions) {
		this.#runtime = options.runtime;
		this.#budgetMs = options.budgetMs ?? DEFAULT_SANDBOX_BUDGET_MS;
		this.#responseBytes =
			options.responseBytes ?? DEFAULT_SANDBOX_RESPONSE_BYTES;
		assertPositiveInt(this.#budgetMs, "沙箱时间预算");
		if (this.#budgetMs > DEFAULT_SANDBOX_BUDGET_MS) {
			throw new Error(`沙箱时间预算不能超过 ${DEFAULT_SANDBOX_BUDGET_MS} 毫秒`);
		}
		assertPositiveInt(this.#responseBytes, "沙箱返回值上限");
		this.#ejsPath = createRequire(import.meta.url).resolve("ejs");
		this.#ejsReadPattern = join(dirname(dirname(this.#ejsPath)), "**");
		const serverHost =
			options.serverHost ?? process.env.DRAMATICER_SERVER_HOST ?? "127.0.0.1";
		const allowServerEjs =
			options.allowServerEjs ??
			readAllowServerEjs(process.env[SERVER_EJS_ALLOW_ENV]) ??
			isLoopbackHost(serverHost);
		this.#securityReason = allowServerEjs
			? null
			: `服务端 EJS 已被安全策略禁用（监听地址 ${serverHost}）；可显式设置 ${SERVER_EJS_ALLOW_ENV}=true 授权`;
		const available = options.runtime.listSandboxFunctions();
		if (options.allowedFunctions === undefined) {
			this.#allowedFunctions = available;
		} else {
			for (const name of options.allowedFunctions) {
				if (!available.includes(name)) {
					throw new StEjsVariableError(
						`沙箱函数 ${name} 不存在；可用函数：${available.join("、")}`,
					);
				}
			}
			this.#allowedFunctions = [...new Set(options.allowedFunctions)];
		}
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
	 * 执行一段模板并返回执行记录；只有超时走 `output: null`。
	 * `budgetMs` 覆盖构造时的预算，用于回合内按剩余时间执行。
	 */
	async run(
		execution: StEjsTemplateExecution,
		options: { readonly budgetMs?: number } = {},
	): Promise<StEjsSandboxRun> {
		if (this.#disposed) {
			throw new Error("沙箱已经释放");
		}
		if (this.#securityReason !== null) {
			throw new StEjsSecurityError(this.#securityReason);
		}
		const budgetMs = options.budgetMs ?? this.#budgetMs;
		assertPositiveInt(budgetMs, "沙箱时间预算");
		if (budgetMs > DEFAULT_SANDBOX_BUDGET_MS) {
			throw new Error(`沙箱时间预算不能超过 ${DEFAULT_SANDBOX_BUDGET_MS} 毫秒`);
		}
		const handle = this.#spawn();
		this.#executionCounter += 1;
		const executionId = this.#executionCounter;
		const startedAt = performance.now();
		try {
			const result = await this.#dispatch(
				handle,
				executionId,
				execution,
				budgetMs,
			);
			return {
				output: result.output,
				trace: {
					source: execution.source,
					durationMs: Math.round(performance.now() - startedAt),
					outcome: "ok",
					reason: null,
					functions: result.functions,
				},
			};
		} catch (error) {
			if (!(error instanceof StEjsSandboxTimeoutError)) throw error;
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
	}

	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		const handles = [...this.#live];
		this.#live.clear();
		await Promise.all(
			handles.map(async (handle) => {
				handle.alive = false;
				const pending = handle.current;
				handle.current = null;
				if (pending !== null) {
					clearTimeout(pending.timer);
					pending.reject(new Error("沙箱已经释放"));
				}
				await this.#terminate(handle);
			}),
		);
	}

	#spawn(): SandboxProcessHandle {
		const child = spawn(
			process.execPath,
			[
				"--permission",
				`--allow-fs-read=${this.#ejsReadPattern}`,
				"--max-old-space-size=64",
				"--input-type=commonjs",
				"--eval",
				SANDBOX_WORKER_SOURCE,
			],
			{
				env: {},
				windowsHide: true,
				stdio: ["ignore", "ignore", "pipe", "pipe", "ipc"],
			},
		);
		const rpc = child.stdio[3] as Duplex;
		const handle: SandboxProcessHandle = {
			child,
			rpc,
			stderr: [],
			rpcBuffer: Buffer.alloc(0),
			stderrBytes: 0,
			current: null,
			alive: true,
		};
		child.on("message", (message: unknown) => {
			this.#handleMessage(handle, message);
		});
		rpc.on("data", (chunk: Buffer | string) => {
			this.#handleRpcData(handle, Buffer.from(chunk));
		});
		rpc.on("error", (error: Error) => {
			this.#failHandle(handle, error);
		});
		child.on("error", (error: Error) => {
			this.#failHandle(handle, error);
		});
		child.on("close", (code, signal) => {
			handle.alive = false;
			this.#live.delete(handle);
			if (handle.current !== null) {
				const detail = handle.stderr.join("").trim();
				const exit = signal === null ? `退出码 ${code}` : `信号 ${signal}`;
				this.#failHandle(
					handle,
					new Error(
						`沙箱子进程提前退出（${exit}）${detail ? `：${detail}` : ""}`,
					),
				);
			}
		});
		child.stderr?.on("data", (chunk: Buffer | string) => {
			const text = chunk.toString();
			const remaining = MAX_CHILD_STDERR_BYTES - handle.stderrBytes;
			if (remaining <= 0) return;
			handle.stderr.push(text.slice(0, remaining));
			handle.stderrBytes += Math.min(text.length, remaining);
		});
		this.#live.add(handle);
		return handle;
	}

	#terminate(handle: SandboxProcessHandle): Promise<void> {
		if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
			return Promise.resolve();
		}
		handle.child.kill("SIGKILL");
		const { promise, resolve } = Promise.withResolvers<void>();
		handle.child.once("close", () => resolve());
		return promise;
	}

	#dispatch(
		handle: SandboxProcessHandle,
		executionId: number,
		execution: StEjsTemplateExecution,
		budgetMs: number,
	): Promise<{ output: string; functions: string[] }> {
		let variablesJson: string;
		try {
			variablesJson = JSON.stringify(
				encodeSandboxValue(this.#runtime.variables.variables),
			);
		} catch (error) {
			void this.#release(handle);
			return Promise.reject(error);
		}
		const { promise, resolve, reject } = Promise.withResolvers<{
			output: string;
			functions: string[];
		}>();
		const startedAt = performance.now();
		const functions: string[] = [];
		const timer = setTimeout(() => {
			if (handle.current === null) return;
			handle.current = null;
			handle.alive = false;
			this.#live.delete(handle);
			const timeoutError = new StEjsSandboxTimeoutError({
				source: execution.source,
				durationMs: Math.round(performance.now() - startedAt),
				budgetMs,
				functions: [...functions],
			});
			void this.#terminate(handle).then(() => reject(timeoutError));
		}, budgetMs);
		handle.current = {
			executionId,
			source: execution.source,
			functions,
			resolve: (output) => {
				clearTimeout(timer);
				resolve({ output, functions: [...functions] });
			},
			reject: (error) => {
				clearTimeout(timer);
				reject(error);
			},
			timer,
		};
		try {
			handle.child.send(
				{
					type: "execute",
					executionId,
					template: execution.template,
					source: execution.source,
					escape: execution.escape,
					variablesJson,
					ejsPath: this.#ejsPath,
					bootstrap: SANDBOX_BOOTSTRAP,
					allowedNames: this.#allowedFunctions,
					maxCallBytes: this.#responseBytes,
					responseBytes: this.#responseBytes,
				},
				(error: Error | null) => {
					if (error !== null) this.#failHandle(handle, error);
				},
			);
		} catch (error) {
			this.#failHandle(
				handle,
				error instanceof Error ? error : new Error(String(error)),
			);
		}
		return promise;
	}

	#handleRpcData(handle: SandboxProcessHandle, chunk: Buffer): void {
		handle.rpcBuffer =
			handle.rpcBuffer.length === 0
				? chunk
				: Buffer.concat([handle.rpcBuffer, chunk]);
		while (handle.rpcBuffer.length >= RPC_HEADER_BYTES) {
			const length = handle.rpcBuffer.readUInt32BE(0);
			if (length > this.#responseBytes) {
				this.#failHandle(handle, new Error("沙箱 RPC 消息超过缓冲区上限"));
				return;
			}
			const frameLength = RPC_HEADER_BYTES + length;
			if (handle.rpcBuffer.length < frameLength) return;
			const payload = handle.rpcBuffer.subarray(RPC_HEADER_BYTES, frameLength);
			handle.rpcBuffer =
				handle.rpcBuffer.length === frameLength
					? Buffer.alloc(0)
					: handle.rpcBuffer.subarray(frameLength);
			let message: unknown;
			try {
				message = JSON.parse(payload.toString("utf8"));
			} catch (error) {
				this.#failHandle(
					handle,
					error instanceof Error ? error : new Error(String(error)),
				);
				return;
			}
			this.#handleMessage(handle, message);
		}
	}

	#handleMessage(handle: SandboxProcessHandle, message: unknown): void {
		if (typeof message !== "object" || message === null) return;
		const record = message as Record<string, unknown>;
		if (record.type === "call") {
			const call = record as unknown as SandboxCallMessage;
			const pending = handle.current;
			if (pending === null || pending.executionId !== call.executionId) return;
			if (
				typeof call.id !== "number" ||
				!Number.isInteger(call.id) ||
				typeof call.name !== "string" ||
				typeof call.argsJson !== "string" ||
				call.argsJson.length > this.#responseBytes
			) {
				this.#failHandle(handle, new Error("沙箱子进程发送了非法调用消息"));
				return;
			}
			if (
				call.name !== "__escape" &&
				!this.#allowedFunctions.includes(call.name)
			) {
				this.#failHandle(
					handle,
					new Error(`沙箱试图调用未授权函数 ${call.name}`),
				);
				return;
			}
			if (!pending.functions.includes(call.name)) {
				pending.functions.push(call.name);
			}
			void this.#serveCall(handle, call);
			return;
		}
		if (record.type !== "done") return;
		const pending = handle.current;
		if (
			pending === null ||
			pending.executionId !== record.executionId ||
			!handle.alive
		) {
			return;
		}
		if (
			record.error === undefined &&
			typeof record.output === "string" &&
			Buffer.byteLength(record.output, "utf8") > this.#responseBytes
		) {
			this.#failHandle(handle, new Error("沙箱子进程输出超过缓冲区上限"));
			return;
		}
		handle.current = null;
		clearTimeout(pending.timer);
		const failure = record.error;
		if (typeof failure === "object" && failure !== null) {
			const detail = failure as Record<string, unknown>;
			const text =
				typeof detail.message === "string" ? detail.message : "模板执行失败";
			pending.reject(new StEjsTemplateError(pending.source, null, text));
		} else {
			pending.resolve(typeof record.output === "string" ? record.output : "");
		}
		void this.#release(handle);
	}

	async #serveCall(
		handle: SandboxProcessHandle,
		call: SandboxCallMessage,
	): Promise<void> {
		let payload: Record<string, unknown>;
		try {
			const args = decodeSandboxValue(JSON.parse(call.argsJson));
			if (!Array.isArray(args)) {
				throw new StEjsVariableError("沙箱调用参数必须是数组");
			}
			const value = await this.#runtime.invokeSandboxFunction(call.name, args);
			payload = {
				ok: true,
				value: encodeSandboxValue(value),
				variables: encodeSandboxValue(this.#runtime.variables.variables),
			};
		} catch (error) {
			payload = {
				ok: false,
				error: {
					name: error instanceof Error ? error.name : "Error",
					message: error instanceof Error ? error.message : String(error),
				},
			};
		}
		const pending = handle.current;
		if (pending === null || pending.executionId !== call.executionId) return;
		if (!handle.alive) return;
		try {
			this.#writeResponse(handle, payload);
		} catch (error) {
			this.#failHandle(
				handle,
				error instanceof Error ? error : new Error(String(error)),
			);
		}
	}

	#writeResponse(
		handle: SandboxProcessHandle,
		payload: Record<string, unknown>,
	): void {
		let bytes = this.#encoder.encode(JSON.stringify(payload));
		if (bytes.length > this.#responseBytes) {
			bytes = this.#encoder.encode(
				JSON.stringify({
					ok: false,
					error: {
						name: "StEjsSandboxError",
						message: `返回值 ${bytes.length} 字节，超过沙箱缓冲区 ${this.#responseBytes} 字节`,
					},
				}),
			);
			if (bytes.length > this.#responseBytes) {
				throw new Error("沙箱缓冲区太小，无法写回错误信息");
			}
		}
		const frame = Buffer.allocUnsafe(RPC_HEADER_BYTES + bytes.length);
		frame.writeUInt32BE(bytes.length, 0);
		frame.set(bytes, RPC_HEADER_BYTES);
		handle.rpc.write(frame);
	}

	#failHandle(handle: SandboxProcessHandle, error: Error): void {
		const pending = handle.current;
		handle.current = null;
		handle.alive = false;
		this.#live.delete(handle);
		if (pending !== null) {
			clearTimeout(pending.timer);
			pending.reject(error);
		}
		if (handle.child.exitCode === null && handle.child.signalCode === null) {
			handle.child.kill("SIGKILL");
		}
	}

	#release(handle: SandboxProcessHandle): Promise<void> {
		if (!handle.alive) return Promise.resolve();
		handle.alive = false;
		this.#live.delete(handle);
		return this.#terminate(handle);
	}
}

export function createStEjsSandbox(options: StEjsSandboxOptions): StEjsSandbox {
	return new StEjsSandbox(options);
}
