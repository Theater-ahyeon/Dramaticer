import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { assertJsonValue, isJsonObject } from "../json.js";
import {
	CAPABILITY_KINDS,
	DEFAULT_ACTIVATION_TIMEOUT_MS,
	DEFAULT_INVOKE_TIMEOUT_MS,
	DEFAULT_MAX_MESSAGE_BYTES,
	DEFAULT_MAX_TRACE_ENTRIES,
	WORKER_SOURCE,
} from "./code-plugin-worker-bootstrap.js";
import {
	type CapabilityBrokerContext,
	brokerFiles,
	brokerLedgerWrite,
	brokerModel,
	brokerNetwork,
	capabilityAction,
	capabilityTarget,
} from "./code-plugin-worker-broker.js";
import { dispatchRegistrationMessage } from "./code-plugin-worker-registrations.js";
import {
	CapabilityError,
	type CodePluginRuntimeOptions,
	type CodePluginRuntimeState,
	type CodePluginRuntimeStatus,
	type CodePluginTraceEntry,
	type CodePluginTraceKind,
	type CodePluginTraceOutcome,
	type PendingInvoke,
	type Registration,
	buildCapabilityResponseMessage,
	delay,
	errorText,
	isInside,
	messageBytes,
	onceExit,
	readMessageText,
} from "./code-plugin-worker-types.js";
import {
	type CodePluginPermission,
	type CodePluginPermissionKind,
	codePluginPermissionKey,
	parseCodePluginPermissions,
} from "./code-plugins.js";

export type {
	CodePluginLedgerSink,
	CodePluginModelHandler,
	CodePluginModelRequest,
	CodePluginRuntimeOptions,
	CodePluginRuntimeState,
	CodePluginRuntimeStatus,
	CodePluginTraceEntry,
	CodePluginTraceKind,
	CodePluginTraceOutcome,
} from "./code-plugin-worker-types.js";

/** 运行时把插件目录、已授予权限与 worker 生命周期绑在一起。 */
export class CodePluginRuntime {
	readonly name: string;
	private readonly options: CodePluginRuntimeOptions;
	private readonly pluginDir: string;
	private readonly granted: readonly CodePluginPermission[];
	private readonly fetchImpl: typeof fetch;
	private readonly activationTimeoutMs: number;
	private readonly invokeTimeoutMs: number;
	private readonly maxMessageBytes: number;
	private readonly maxTraceEntries: number;
	private readonly entries: CodePluginTraceEntry[] = [];
	private readonly registrations: Registration[] = [];
	private readonly pendingInvokes = new Map<number, PendingInvoke>();
	private readonly ready = Promise.withResolvers<CodePluginRuntimeStatus>();
	private pluginRoot: string | null = null;
	private worker: Worker | null = null;
	private nextInvokeId = 1;
	private activationTimer: NodeJS.Timeout | null = null;
	private runtimeState: CodePluginRuntimeState = "starting";
	private failureReason: string | null = null;

	constructor(options: CodePluginRuntimeOptions) {
		this.options = options;
		const manifest = options.manifest;
		this.name = manifest.name;
		this.pluginDir = resolve(options.pluginDir);
		this.fetchImpl = options.fetch ?? globalThis.fetch;
		this.activationTimeoutMs =
			options.activationTimeoutMs ?? DEFAULT_ACTIVATION_TIMEOUT_MS;
		this.invokeTimeoutMs = options.invokeTimeoutMs ?? DEFAULT_INVOKE_TIMEOUT_MS;
		this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
		this.maxTraceEntries = options.maxTraceEntries ?? DEFAULT_MAX_TRACE_ENTRIES;
		if (
			!Number.isFinite(this.activationTimeoutMs) ||
			this.activationTimeoutMs <= 0
		) {
			throw new Error("activationTimeoutMs 必须是正整数毫秒");
		}
		if (!Number.isFinite(this.invokeTimeoutMs) || this.invokeTimeoutMs <= 0) {
			throw new Error("invokeTimeoutMs 必须是正整数毫秒");
		}
		if (!Number.isInteger(this.maxMessageBytes) || this.maxMessageBytes <= 0) {
			throw new Error("maxMessageBytes 必须是正整数");
		}
		if (!Number.isInteger(this.maxTraceEntries) || this.maxTraceEntries <= 0) {
			throw new Error("maxTraceEntries 必须是正整数");
		}
		if (options.config !== undefined) {
			assertJsonValue(options.config, "config");
		}
		this.granted = parseCodePluginPermissions(
			options.grantedPermissions,
			"grantedPermissions",
		);
		const declared = new Set(
			manifest.permissions.map((permission) =>
				codePluginPermissionKey(permission),
			),
		);
		for (const permission of this.granted) {
			const key = codePluginPermissionKey(permission);
			if (!declared.has(key)) {
				throw new Error(
					`插件 ${manifest.name} 的已授予权限没有在清单里声明：${key}`,
				);
			}
		}
	}

	get state(): CodePluginRuntimeState {
		return this.runtimeState;
	}

	get status(): CodePluginRuntimeStatus {
		return {
			name: this.name,
			state: this.runtimeState,
			reason: this.failureReason,
		};
	}

	/** 权限判定、崩溃与注册的完整记录；按发生顺序排列。 */
	get trace(): readonly CodePluginTraceEntry[] {
		return this.entries;
	}

	/** 取走当前 Trace 并清空，方便把一批记录接到回合报告上。 */
	takeTrace(): CodePluginTraceEntry[] {
		return this.entries.splice(0);
	}

	async start(): Promise<CodePluginRuntimeStatus> {
		if (this.runtimeState !== "starting") {
			throw new Error(`插件 ${this.name} 已经启动或已经结束`);
		}
		try {
			const info = await stat(this.pluginDir);
			if (!info.isDirectory()) {
				throw new Error("不是目录");
			}
			this.pluginRoot = await realpath(this.pluginDir);
		} catch (error) {
			this.fail(`插件目录不可读：${errorText(error)}`, "lifecycle", "activate");
			return this.status;
		}
		const entryPath = resolve(this.pluginRoot, this.options.manifest.entry);
		if (!isInside(this.pluginRoot, entryPath)) {
			this.fail("入口文件不在插件目录内", "lifecycle", "activate");
			return this.status;
		}
		let worker: Worker;
		try {
			worker = new Worker(WORKER_SOURCE, {
				eval: true,
				execArgv: [],
				workerData: {
					pluginName: this.name,
					pluginVersion: this.options.manifest.version,
					entryUrl: pathToFileURL(entryPath).href,
					config: this.options.config,
				},
			});
		} catch (error) {
			this.fail(
				`插件 worker 无法启动：${errorText(error)}`,
				"lifecycle",
				"activate",
			);
			return this.status;
		}
		this.worker = worker;
		worker.on("message", (message: unknown) => this.handleMessage(message));
		worker.on("error", (error: Error) => {
			this.fail(`插件 worker 出错：${error.message}`, "lifecycle", "crash");
		});
		worker.on("exit", (code: number) => {
			if (this.runtimeState === "starting" || this.runtimeState === "active") {
				this.fail(
					`插件 worker 提前退出（退出码 ${code}）`,
					"lifecycle",
					"crash",
				);
			}
		});
		this.activationTimer = setTimeout(() => {
			this.fail(
				`插件激活超过 ${this.activationTimeoutMs} 毫秒`,
				"lifecycle",
				"activate",
			);
		}, this.activationTimeoutMs);
		return this.ready.promise;
	}

	/** 停止 worker 并撤销所有扩展点；失败状态下调用是安全的。 */
	async dispose(): Promise<void> {
		if (this.runtimeState === "disposed") return;
		const wasActive = this.runtimeState === "active";
		this.runtimeState = "disposed";
		this.clearActivationTimer();
		this.cleanupRegistrations();
		this.rejectPending("插件已经卸载");
		const worker = this.worker;
		this.worker = null;
		if (worker !== null) {
			if (wasActive && worker.threadId !== -1) {
				worker.postMessage({ type: "dispose" });
				await Promise.race([onceExit(worker), delay(1_000)]);
			}
			await worker.terminate();
		}
		this.record({
			kind: "lifecycle",
			action: "dispose",
			outcome: "disposed",
			reason: null,
		});
		this.ready.resolve(this.status);
	}

	private handleMessage(message: unknown): void {
		if (this.runtimeState === "failed" || this.runtimeState === "disposed") {
			return;
		}
		if (!isJsonObject(message) || typeof message.type !== "string") {
			this.fail("插件 worker 发送了非法消息", "protocol", "message");
			return;
		}
		const bytes = messageBytes(message);
		if (bytes === null) {
			this.fail("插件 worker 发送了无法序列化的消息", "protocol", "message");
			return;
		}
		if (bytes > this.maxMessageBytes) {
			this.fail(
				`插件 worker 的消息大小 ${bytes} 超过上限 ${this.maxMessageBytes}`,
				"protocol",
				"message",
			);
			return;
		}
		switch (message.type) {
			case "ready":
				this.handleReady();
				return;
			case "activation-failed":
				this.fail(
					`插件激活失败：${readMessageText(message.reason, "激活失败原因")}`,
					"lifecycle",
					"activate",
				);
				return;
			case "protocol-error":
				this.fail(
					`插件 worker 协议错误：${readMessageText(message.reason, "协议错误原因")}`,
					"protocol",
					"message",
				);
				return;
			case "log":
				return;
			case "capability":
				void this.handleCapability(message);
				return;
			case "register":
				dispatchRegistrationMessage(
					{
						pluginName: this.name,
						registry: this.options.registry,
						registrations: this.registrations,
						isActive: () => this.runtimeState === "active",
						invokeWorker: (call, name, payload) =>
							this.invokeWorker(call, name, payload),
						record: (entry) => this.record(entry),
						fail: (reason, kind, action) => this.fail(reason, kind, action),
					},
					message,
				);
				return;
			case "invoke-result":
				this.handleInvokeResult(message);
				return;
			case "disposed":
				return;
			default:
				this.fail(
					`插件 worker 发送了未知消息类型：${message.type}`,
					"protocol",
					"message",
				);
		}
	}

	private handleReady(): void {
		if (this.runtimeState !== "starting") return;
		this.clearActivationTimer();
		this.runtimeState = "active";
		this.record({
			kind: "lifecycle",
			action: "activate",
			outcome: "allowed",
			reason: null,
		});
		this.ready.resolve(this.status);
	}

	private async handleCapability(
		message: Record<string, unknown>,
	): Promise<void> {
		const id = message.id;
		if (!Number.isInteger(id) || (id as number) <= 0) {
			this.fail("插件 worker 发送了非法的能力请求 id", "protocol", "message");
			return;
		}
		const request = message.request;
		if (!isJsonObject(request) || typeof request.kind !== "string") {
			this.fail("插件 worker 发送了非法的能力请求", "protocol", "message");
			return;
		}
		if (!CAPABILITY_KINDS.has(request.kind)) {
			this.fail(
				`插件 worker 请求了未知能力：${request.kind}`,
				"protocol",
				"message",
			);
			return;
		}
		const capability = request.kind as CodePluginPermissionKind;
		const action = capabilityAction(capability, request);
		const target = capabilityTarget(capability, request);
		const startedAt = performance.now();
		try {
			const value = await this.dispatchCapability(capability, request);
			this.record({
				kind: "permission",
				action,
				capability,
				target,
				outcome: "allowed",
				reason: null,
				durationMs: Math.round(performance.now() - startedAt),
			});
			this.sendResponse(id as number, true, value);
		} catch (error) {
			const outcome =
				error instanceof CapabilityError ? error.outcome : "failed";
			const reason = errorText(error);
			this.record({
				kind: "permission",
				action,
				capability,
				target,
				outcome,
				reason,
				durationMs: Math.round(performance.now() - startedAt),
			});
			this.sendResponse(id as number, false, undefined, reason);
		}
	}

	private dispatchCapability(
		capability: CodePluginPermissionKind,
		request: Record<string, unknown>,
	): unknown | Promise<unknown> {
		const ctx: CapabilityBrokerContext = {
			pluginName: this.name,
			pluginRoot: this.pluginRoot,
			granted: this.granted,
			fetchImpl: this.fetchImpl,
			maxMessageBytes: this.maxMessageBytes,
			model: this.options.model,
			ledger: this.options.ledger,
		};
		switch (capability) {
			case "network":
				return brokerNetwork(ctx, request);
			case "files":
				return brokerFiles(ctx, request);
			case "model":
				return brokerModel(ctx, request);
			case "ledger-write":
				return brokerLedgerWrite(ctx, request);
		}
	}

	private handleInvokeResult(message: Record<string, unknown>): void {
		const id = message.id;
		if (!Number.isInteger(id)) {
			this.fail("插件 worker 发送了非法的调用结果 id", "protocol", "message");
			return;
		}
		const pending = this.pendingInvokes.get(id as number);
		if (pending === undefined) {
			this.record({
				kind: "protocol",
				action: "invoke",
				outcome: "rejected",
				target: null,
				reason: `收到未知调用 id ${String(id)} 的结果`,
			});
			return;
		}
		clearTimeout(pending.timer);
		this.pendingInvokes.delete(id as number);
		if (message.ok === true) {
			pending.resolve(message.value);
			return;
		}
		pending.reject(
			new Error(readMessageText(message.error, "插件调用失败原因")),
		);
	}

	private invokeWorker(
		call: "slot" | "tool",
		name: string,
		payload: unknown,
	): Promise<unknown> {
		if (this.runtimeState !== "active" || this.worker === null) {
			return Promise.reject(
				new Error(`插件 ${this.name} 当前状态为 ${this.runtimeState}`),
			);
		}
		const id = this.nextInvokeId++;
		const message = { type: "invoke", id, call, name, payload };
		const bytes = messageBytes(message);
		if (bytes === null || bytes > this.maxMessageBytes) {
			return Promise.reject(
				new Error(
					`调用 ${call}:${name} 的消息大小 ${bytes ?? "未知"} 超过上限 ${this.maxMessageBytes}`,
				),
			);
		}
		const deferred = Promise.withResolvers<unknown>();
		const timer = setTimeout(() => {
			this.pendingInvokes.delete(id);
			const reason = `插件 ${call}:${name} 超过 ${this.invokeTimeoutMs} 毫秒没有返回`;
			this.fail(reason, "lifecycle", call);
			deferred.reject(new Error(reason));
		}, this.invokeTimeoutMs);
		this.pendingInvokes.set(id, {
			resolve: deferred.resolve,
			reject: deferred.reject,
			timer,
		});
		try {
			this.worker.postMessage(message);
		} catch (error) {
			clearTimeout(timer);
			this.pendingInvokes.delete(id);
			return Promise.reject(new Error(`调用消息无法发送：${errorText(error)}`));
		}
		return deferred.promise;
	}

	private sendResponse(
		id: number,
		ok: boolean,
		value?: unknown,
		error?: string,
	): void {
		const worker = this.worker;
		if (worker === null) return;
		const built = buildCapabilityResponseMessage(
			id,
			ok,
			value,
			error,
			this.maxMessageBytes,
		);
		if (!built.ok) {
			this.record({
				kind: "protocol",
				action: "response",
				outcome: "rejected",
				target: null,
				reason: built.reason,
			});
			worker.postMessage({
				type: "response",
				id,
				ok: false,
				error: built.reason,
			});
			return;
		}
		worker.postMessage(built.message);
	}

	private fail(
		reason: string,
		kind: CodePluginTraceKind,
		action: string,
	): void {
		if (this.runtimeState === "failed" || this.runtimeState === "disposed") {
			return;
		}
		this.runtimeState = "failed";
		this.failureReason = reason;
		this.clearActivationTimer();
		this.record({
			kind,
			action,
			outcome: "failed",
			reason,
		});
		this.cleanupRegistrations();
		this.rejectPending(reason);
		this.ready.resolve(this.status);
		const worker = this.worker;
		this.worker = null;
		if (worker !== null) void worker.terminate();
	}

	private cleanupRegistrations(): void {
		for (const registration of this.registrations.splice(0).reverse()) {
			registration.remove();
			this.record({
				kind: "registration",
				action: registration.action,
				outcome: "unregistered",
				target: registration.target,
				reason: null,
			});
		}
	}

	private rejectPending(reason: string): void {
		for (const [id, pending] of this.pendingInvokes) {
			clearTimeout(pending.timer);
			pending.reject(new Error(reason));
			this.pendingInvokes.delete(id);
		}
	}

	private clearActivationTimer(): void {
		if (this.activationTimer !== null) {
			clearTimeout(this.activationTimer);
			this.activationTimer = null;
		}
	}

	private record(input: {
		readonly kind: CodePluginTraceKind;
		readonly action: string;
		readonly capability?: CodePluginPermissionKind | null;
		readonly target?: string | null;
		readonly outcome: CodePluginTraceOutcome;
		readonly reason: string | null;
		readonly durationMs?: number;
	}): void {
		const entry: CodePluginTraceEntry = {
			plugin: this.name,
			kind: input.kind,
			action: input.action,
			capability: input.capability ?? null,
			target: input.target ?? null,
			outcome: input.outcome,
			reason: input.reason,
			durationMs: input.durationMs ?? 0,
			at: new Date().toISOString(),
		};
		this.entries.push(entry);
		if (this.entries.length > this.maxTraceEntries) {
			this.entries.splice(0, this.entries.length - this.maxTraceEntries);
		}
		this.options.onTrace?.(entry);
	}
}

/** 启动一个代码插件；插件激活失败时返回 failed 状态的运行时，不抛错。 */
export async function startCodePluginRuntime(
	options: CodePluginRuntimeOptions,
): Promise<CodePluginRuntime> {
	const runtime = new CodePluginRuntime(options);
	await runtime.start();
	return runtime;
}
