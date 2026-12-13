import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import ngReleaseSync from "@jitl/quickjs-ng-wasmfile-release-sync";
import {
	type QuickJSContext,
	type QuickJSHandle,
	type QuickJSRuntime,
	type QuickJSSyncVariant,
	type QuickJSWASMModule,
	newQuickJSWASMModuleFromVariant,
	newVariant,
} from "quickjs-emscripten-core";

/**
 * QuickJS-WASM Sync 沙箱底座（Stage-0 S-C1 实证硬护栏）：
 * 1. V8 层死锁 WASM 线性内存 `initial: 256` (16 MiB) / `maximum: 512` (32 MiB)，
 *    杜绝分片分配绕过 `setMemoryLimit` 拉高宿主 RSS；发生 OOM 后整模块重建回收线性内存。
 * 2. 栈上限硬锁 `256 KiB`（严禁超过 384 KiB 以免触发 `JS_FreeRuntime` C 断言崩溃），
 *    并在 `dump(error)` 前先清中断处理器与内存限。
 * 3. 默认 `200_000` bytecode ticks / `500ms` 墙钟双重熔断，每次执行独立 `JSRuntime` + `JSContext`
 *    并在 `finally` 释放；按需预加载仓内既有 `lodash.min.js` 与 `ejs.min.js`。
 */

export const QUICKJS_WASM_INITIAL_PAGES = 256;
export const QUICKJS_WASM_MAX_PAGES = 512;
export const QUICKJS_MEMORY_LIMIT_BYTES = 32 * 1024 * 1024;
export const QUICKJS_MAX_STACK_BYTES = 256 * 1024;
/** QuickJS `JS_SetInterruptHandler` 每 10,000 bytecode ops 回调一次。 */
export const QUICKJS_OPS_PER_INTERRUPT = 10_000;
export const DEFAULT_QUICKJS_MAX_TICKS = 200_000;
export const DEFAULT_QUICKJS_TIMEOUT_MS = 500;
export const DEFAULT_QUICKJS_REGEX_TIMEOUT_MS = 45;

const requireFromHere = createRequire(import.meta.url);
const LODASH_BUNDLE_SOURCE = readFileSync(
	requireFromHere.resolve("lodash/lodash.min.js"),
	"utf8",
);
const EJS_BUNDLE_SOURCE = readFileSync(
	requireFromHere.resolve("ejs/ejs.min.js"),
	"utf8",
);

export type QuickJsAbortReason =
	| "timeout"
	| "ticks"
	| "oom"
	| "stack"
	| "error";

export interface QuickJsErrorDetail {
	readonly name: string;
	readonly message: string;
	readonly reason: QuickJsAbortReason;
}

export class QuickJsSandboxError extends Error {
	readonly reason: QuickJsAbortReason;
	readonly durationMs: number;
	readonly opsExecuted: number;

	constructor(input: {
		readonly message: string;
		readonly reason: QuickJsAbortReason;
		readonly durationMs: number;
		readonly opsExecuted: number;
		readonly cause?: unknown;
	}) {
		super(
			input.message,
			input.cause === undefined ? undefined : { cause: input.cause },
		);
		this.name = "QuickJsSandboxError";
		this.reason = input.reason;
		this.durationMs = input.durationMs;
		this.opsExecuted = input.opsExecuted;
	}
}

export interface QuickJsInterruptController {
	readonly arm: () => void;
	readonly disarm: () => void;
	readonly getStats: () => {
		readonly timedOut: boolean;
		readonly tickExceeded: boolean;
		readonly opsExecuted: number;
		readonly elapsedMs: number;
	};
}

export interface QuickJsExecutionGuardOptions {
	/** 墙钟超时上限（毫秒，默认 500）。 */
	readonly timeoutMs?: number;
	/** Bytecode ticks 上限（默认 200_000；传 0 或 Infinity 表示仅按墙钟限制）。 */
	readonly maxTicks?: number;
	/** 内存上限字节数（默认 32 MiB，且受 V8 WASM 32 MiB 硬锁）。 */
	readonly memoryLimitBytes?: number;
	/** 调用栈上限字节数（硬顶 256 KiB）。 */
	readonly maxStackBytes?: number;
	/** 是否在独立 JSContext 预加载 `lodash` 与 `ejs`（默认 true）。 */
	readonly preloadEjsAndLodash?: boolean;
}

export interface QuickJsModuleStats {
	readonly rebuildCount: number;
	readonly wasmMaxBytes: number;
	readonly maxStackBytes: number;
}

function unwrapSyncVariant(
	mod: QuickJSSyncVariant | { readonly default: QuickJSSyncVariant },
): QuickJSSyncVariant {
	return "default" in mod ? mod.default : mod;
}

async function createLockedQuickJsModule(): Promise<QuickJSWASMModule> {
	const baseVariant = unwrapSyncVariant(ngReleaseSync);
	const variant = newVariant(baseVariant, {
		wasmMemory: new WebAssembly.Memory({
			initial: QUICKJS_WASM_INITIAL_PAGES,
			maximum: QUICKJS_WASM_MAX_PAGES,
		}),
	});
	return newQuickJSWASMModuleFromVariant(variant);
}

let activeModule: QuickJSWASMModule = await createLockedQuickJsModule();
let pendingRebuild: Promise<QuickJSWASMModule> | null = null;
let moduleRebuildCount = 0;

/** 发生 OOM 后整模块重建，彻底归还已扩张的 WASM 线性内存。 */
export async function rebuildQuickJsModule(): Promise<QuickJSWASMModule> {
	if (pendingRebuild !== null) {
		return pendingRebuild;
	}
	const task = createLockedQuickJsModule().then((next) => {
		activeModule = next;
		moduleRebuildCount += 1;
		return next;
	});
	pendingRebuild = task;
	try {
		return await task;
	} finally {
		if (pendingRebuild === task) {
			pendingRebuild = null;
		}
	}
}

/** 供诊断与测试核验 WASM 内存锁与 OOM 重建状态。 */
export function getQuickJsModuleStats(): QuickJsModuleStats {
	return {
		rebuildCount: moduleRebuildCount,
		wasmMaxBytes: QUICKJS_WASM_MAX_PAGES * 64 * 1024,
		maxStackBytes: QUICKJS_MAX_STACK_BYTES,
	};
}

export function isQuickJsOomMessage(message: string): boolean {
	return /out of memory|memory limit|allocation failed|memory\.grow|cannot enlarge memory|unreachable/i.test(
		message,
	);
}

export function isQuickJsOomError(error: unknown): boolean {
	if (error instanceof WebAssembly.RuntimeError) return true;
	if (
		error instanceof RangeError &&
		/WebAssembly\.Memory/i.test(error.message)
	) {
		return true;
	}
	const message =
		error instanceof Error
			? `${error.name}: ${error.message}`
			: typeof error === "string"
				? error
				: String(error);
	return isQuickJsOomMessage(message);
}

/**
 * 护栏 2：`dump(error)` 前必须先清中断处理器与内存限，防止错误序列化本身被中断或 OOM。
 */
export function extractQuickJsErrorSafely(
	runtime: QuickJSRuntime,
	context: QuickJSContext,
	errorHandle: QuickJSHandle,
	interruptState?: {
		readonly timedOut: boolean;
		readonly tickExceeded: boolean;
	},
): QuickJsErrorDetail {
	runtime.removeInterruptHandler();
	runtime.setMemoryLimit(-1);
	let dumped: unknown;
	try {
		dumped = context.dump(errorHandle);
	} catch (dumpError) {
		dumped = dumpError instanceof Error ? dumpError.message : String(dumpError);
	} finally {
		errorHandle.dispose();
	}

	let name = "Error";
	let message = "QuickJS 执行失败";
	if (typeof dumped === "string") {
		message = dumped;
	} else if (typeof dumped === "object" && dumped !== null) {
		const record = dumped as Record<string, unknown>;
		if (typeof record.name === "string" && record.name.length > 0) {
			name = record.name;
		}
		if (typeof record.message === "string" && record.message.length > 0) {
			message = record.message;
		} else {
			message = String(dumped);
		}
	} else if (dumped !== undefined && dumped !== null) {
		message = String(dumped);
	}

	if (interruptState?.timedOut === true) {
		return { name, message: `QuickJS 执行超时：${message}`, reason: "timeout" };
	}
	if (interruptState?.tickExceeded === true) {
		return {
			name,
			message: `QuickJS 超出字节码步数上限：${message}`,
			reason: "ticks",
		};
	}
	if (isQuickJsOomMessage(`${name}: ${message}`)) {
		return { name, message, reason: "oom" };
	}
	if (
		/maximum call stack|stack overflow/i.test(message) &&
		name === "RangeError"
	) {
		return { name, message, reason: "stack" };
	}
	if (name === "InternalError" && /interrupted/i.test(message)) {
		return { name, message, reason: "timeout" };
	}
	return { name, message, reason: "error" };
}

export function createQuickJsInterruptController(
	runtime: QuickJSRuntime,
	options: {
		readonly timeoutMs: number;
		readonly maxTicks: number;
	},
): QuickJsInterruptController {
	const startedAt = performance.now();
	const deadline = startedAt + Math.max(1, options.timeoutMs);
	const maxTicks =
		Number.isFinite(options.maxTicks) && options.maxTicks > 0
			? options.maxTicks
			: Number.POSITIVE_INFINITY;
	let opsExecuted = 0;
	let timedOut = false;
	let tickExceeded = false;

	const handler = (): boolean => {
		opsExecuted += QUICKJS_OPS_PER_INTERRUPT;
		if (performance.now() >= deadline) {
			timedOut = true;
			return true;
		}
		if (opsExecuted > maxTicks) {
			tickExceeded = true;
			return true;
		}
		return false;
	};

	return {
		arm(): void {
			runtime.setInterruptHandler(handler);
		},
		disarm(): void {
			runtime.removeInterruptHandler();
		},
		getStats() {
			return {
				timedOut,
				tickExceeded,
				opsExecuted,
				elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100,
			};
		},
	};
}

function evalBundleOrThrow(
	runtime: QuickJSRuntime,
	context: QuickJSContext,
	source: string,
	filename: string,
): void {
	const res = context.evalCode(source, filename);
	if (res.error !== undefined) {
		const detail = extractQuickJsErrorSafely(runtime, context, res.error);
		throw new QuickJsSandboxError({
			message: `预加载 ${filename} 失败：${detail.message}`,
			reason: detail.reason,
			durationMs: 0,
			opsExecuted: 0,
		});
	}
	res.value.dispose();
}

export function preloadQuickJsEjsAndLodash(
	runtime: QuickJSRuntime,
	context: QuickJSContext,
): void {
	evalBundleOrThrow(runtime, context, LODASH_BUNDLE_SOURCE, "lodash.min.js");
	evalBundleOrThrow(runtime, context, EJS_BUNDLE_SOURCE, "ejs.min.js");
}

function configureRuntimeLimits(
	runtime: QuickJSRuntime,
	options: QuickJsExecutionGuardOptions,
): void {
	const memLimit = Math.min(
		QUICKJS_MEMORY_LIMIT_BYTES,
		Math.max(
			1024 * 1024,
			options.memoryLimitBytes ?? QUICKJS_MEMORY_LIMIT_BYTES,
		),
	);
	const stackLimit = Math.min(
		QUICKJS_MAX_STACK_BYTES,
		Math.max(16 * 1024, options.maxStackBytes ?? QUICKJS_MAX_STACK_BYTES),
	);
	runtime.setMemoryLimit(memLimit);
	// 护栏 2：严格锁死 <= 256 KiB，防止击穿 V8 WASM 宿主调用栈引发 JS_FreeRuntime 断言崩溃。
	runtime.setMaxStackSize(stackLimit);
}

/**
 * 在全新独立的 QuickJS `JSRuntime` + `JSContext` 中同步执行任务，结束后无条件 `dispose()`。
 * 若发生 OOM，立即触发后台整模块重建释放 WASM 线性内存。
 */
export function runQuickJsSync<T>(
	options: QuickJsExecutionGuardOptions,
	task: (session: {
		readonly runtime: QuickJSRuntime;
		readonly context: QuickJSContext;
		readonly guard: QuickJsInterruptController;
	}) => T,
): T {
	const startedAt = performance.now();
	const timeoutMs = options.timeoutMs ?? DEFAULT_QUICKJS_TIMEOUT_MS;
	const maxTicks = options.maxTicks ?? DEFAULT_QUICKJS_MAX_TICKS;
	const moduleRef = activeModule;
	const runtime = moduleRef.newRuntime();
	let context: QuickJSContext | null = null;
	let oomTriggered = false;
	try {
		configureRuntimeLimits(runtime, options);
		context = runtime.newContext();
		if (options.preloadEjsAndLodash === true) {
			preloadQuickJsEjsAndLodash(runtime, context);
		}
		const guard = createQuickJsInterruptController(runtime, {
			timeoutMs,
			maxTicks,
		});
		return task({ runtime, context, guard });
	} catch (error) {
		if (
			(error instanceof QuickJsSandboxError && error.reason === "oom") ||
			isQuickJsOomError(error)
		) {
			oomTriggered = true;
			if (!(error instanceof QuickJsSandboxError)) {
				throw new QuickJsSandboxError({
					message: `QuickJS 内存超限：${error instanceof Error ? error.message : String(error)}`,
					reason: "oom",
					durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
					opsExecuted: 0,
					cause: error,
				});
			}
		}
		throw error;
	} finally {
		try {
			runtime.removeInterruptHandler();
			runtime.setMemoryLimit(-1);
		} catch {
			// WASM 已 trap 时忽略收尾调用
		}
		if (context !== null) {
			try {
				context.dispose();
			} catch {
				oomTriggered = true;
			}
		}
		try {
			runtime.dispose();
		} catch {
			oomTriggered = true;
		}
		if (oomTriggered) {
			void rebuildQuickJsModule();
		}
	}
}

/**
 * 在全新独立的 QuickJS `JSRuntime` + `JSContext` 中异步执行任务（支持 `Promise` / 宿主异步回调）。
 * 发生 OOM 时等待整模块重建完成后再抛出，保证下一次调用即刻获得洁净 WASM 实例。
 */
export async function runQuickJsAsync<T>(
	options: QuickJsExecutionGuardOptions,
	task: (session: {
		readonly runtime: QuickJSRuntime;
		readonly context: QuickJSContext;
		readonly guard: QuickJsInterruptController;
	}) => Promise<T>,
): Promise<T> {
	if (pendingRebuild !== null) {
		await pendingRebuild;
	}
	const startedAt = performance.now();
	const timeoutMs = options.timeoutMs ?? DEFAULT_QUICKJS_TIMEOUT_MS;
	const maxTicks = options.maxTicks ?? DEFAULT_QUICKJS_MAX_TICKS;
	const moduleRef = activeModule;
	const runtime = moduleRef.newRuntime();
	let context: QuickJSContext | null = null;
	let oomTriggered = false;
	try {
		configureRuntimeLimits(runtime, options);
		context = runtime.newContext();
		if (options.preloadEjsAndLodash !== false) {
			preloadQuickJsEjsAndLodash(runtime, context);
		}
		const guard = createQuickJsInterruptController(runtime, {
			timeoutMs,
			maxTicks,
		});
		return await task({ runtime, context, guard });
	} catch (error) {
		if (
			(error instanceof QuickJsSandboxError && error.reason === "oom") ||
			isQuickJsOomError(error)
		) {
			oomTriggered = true;
			if (!(error instanceof QuickJsSandboxError)) {
				throw new QuickJsSandboxError({
					message: `QuickJS 内存超限：${error instanceof Error ? error.message : String(error)}`,
					reason: "oom",
					durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
					opsExecuted: 0,
					cause: error,
				});
			}
		}
		throw error;
	} finally {
		try {
			runtime.removeInterruptHandler();
			runtime.setMemoryLimit(-1);
		} catch {
			// WASM 已 trap 时忽略收尾调用
		}
		if (context !== null) {
			try {
				context.dispose();
			} catch {
				oomTriggered = true;
			}
		}
		try {
			runtime.dispose();
		} catch {
			oomTriggered = true;
		}
		if (oomTriggered) {
			await rebuildQuickJsModule();
		}
	}
}

/** 将普通 JS 值（字符串/数字/布尔/null/数组/纯对象）安全转为 QuickJSHandle（经 JSON.parse）。 */
export function jsonToQuickJsHandle(
	runtime: QuickJSRuntime,
	context: QuickJSContext,
	value: unknown,
): QuickJSHandle {
	if (value === undefined) return context.undefined;
	if (value === null) return context.null;
	if (typeof value === "string") return context.newString(value);
	if (typeof value === "number") return context.newNumber(value);
	if (typeof value === "boolean") return value ? context.true : context.false;
	const json = JSON.stringify(value);
	const parseExpr = `JSON.parse(${JSON.stringify(json)})`;
	const res = context.evalCode(parseExpr, "host-value.js");
	if (res.error !== undefined) {
		const detail = extractQuickJsErrorSafely(runtime, context, res.error);
		throw new QuickJsSandboxError({
			message: `宿主值注入失败：${detail.message}`,
			reason: detail.reason,
			durationMs: 0,
			opsExecuted: 0,
		});
	}
	return res.value;
}
