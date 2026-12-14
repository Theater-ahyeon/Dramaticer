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
import { QUICKJS_EJS_BOOTSTRAP } from "./sandbox-bootstrap.js";
import {
	StEjsSandboxTimeoutError,
	StEjsSecurityError,
} from "./sandbox-errors.js";
import {
	formatErrorPayload,
	formatSuccessPayload,
	invokeHostFunction,
} from "./sandbox-host.js";
import { decodeSandboxValue, encodeSandboxValue } from "./sandbox-values.js";
import { StEjsVariableError } from "./variables.js";

/**
 * 模板执行沙箱：独立 QuickJS 上下文零 Node API，沿用时间、ticks、内存与调用栈护栏。
 * 支持 ES2023 与预加载的 lodash/ejs；服务端可显式关闭。
 */

export const DEFAULT_SANDBOX_BUDGET_MS = 5_000;
export const DEFAULT_TURN_HOOK_BUDGET_MS = 2_000;
export const DEFAULT_SANDBOX_IDLE_MS = 60_000;
export const DEFAULT_SANDBOX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const SERVER_EJS_ALLOW_ENV = "DRAMATICER_ALLOW_SERVER_EJS";
/** 执行记录与运行时共用同一个结构，超时跳过时 `output` 为 null。 */
export type StEjsSandboxTraceEntry = StEjsTemplateTraceEntry;
export type StEjsSandboxRun = StEjsExecutionRun;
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
									formatErrorPayload(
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
									formatErrorPayload(
										error instanceof Error ? error.name : "Error",
										error instanceof Error ? error.message : String(error),
									),
								);
							}

							try {
								const rawResult = invokeHostFunction(
									this.#runtime,
									name,
									decodedArgs,
								);
								if (isPromiseLike(rawResult)) {
									const id = ++callSeq;
									const deferred = context.newPromise();
									const settled = Promise.resolve(rawResult).then(
										(resolved) => ({
											id,
											payloadJson: formatSuccessPayload(
												this.#runtime,
												this.#responseBytes,
												resolved,
											),
										}),
										(err: unknown) => ({
											id,
											payloadJson: formatErrorPayload(
												err instanceof Error ? err.name : "Error",
												err instanceof Error ? err.message : String(err),
											),
										}),
									);
									pendingCalls.set(id, { id, deferred, settled });
									return deferred.handle.dup();
								}
								return context.newString(
									formatSuccessPayload(
										this.#runtime,
										this.#responseBytes,
										rawResult,
									),
								);
							} catch (error) {
								return context.newString(
									formatErrorPayload(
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
