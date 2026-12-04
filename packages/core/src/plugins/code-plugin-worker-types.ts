import { sep } from "node:path";
import type { Worker } from "node:worker_threads";
import type { LlmModelRole } from "../domain/llm.js";
import { assertJsonValue } from "../json.js";
import type { JsonValue } from "../json.js";
import type {
	CodePluginManifest,
	CodePluginPermission,
	CodePluginPermissionKind,
} from "./code-plugins.js";
import type { ExtensionRegistry } from "./registry.js";

/** 代码插件 worker 的当前状态；失败后不再产生任何扩展点输出。 */
export type CodePluginRuntimeState =
	| "starting"
	| "active"
	| "failed"
	| "disposed";

/** Trace 记录的类别：权限判定、生命周期、协议与扩展点注册。 */
export type CodePluginTraceKind =
	| "permission"
	| "lifecycle"
	| "protocol"
	| "registration";

export type CodePluginTraceOutcome =
	| "allowed"
	| "denied"
	| "rejected"
	| "failed"
	| "registered"
	| "unregistered"
	| "disposed";

/**
 * 一条代码插件 Trace。权限拒绝、非法消息、崩溃与超时都写在这里；
 * `capability` 只在权限判定与能力调用时出现。
 */
export interface CodePluginTraceEntry {
	readonly plugin: string;
	readonly kind: CodePluginTraceKind;
	/** 具体动作：network、files.read、model、ledger-write、slot 等。 */
	readonly action: string;
	readonly capability: CodePluginPermissionKind | null;
	/** 被请求的主机、文件路径、模型角色或台账命名空间。 */
	readonly target: string | null;
	readonly outcome: CodePluginTraceOutcome;
	readonly reason: string | null;
	readonly durationMs: number;
	readonly at: string;
}

export interface CodePluginRuntimeStatus {
	readonly name: string;
	readonly state: CodePluginRuntimeState;
	readonly reason: string | null;
}

/** 模型能力请求；模型角色已在主线程按已授予权限校验。 */
export interface CodePluginModelRequest {
	readonly plugin: string;
	readonly role: LlmModelRole;
	readonly messages: readonly JsonValue[];
	readonly options: JsonValue;
}

export type CodePluginModelHandler = (
	request: CodePluginModelRequest,
) => unknown;

/**
 * 待校验台账 diff 的接收器。宿主只能通过这个函数提交 diff，不能接触
 * `StoryStore`；写入仍然由结算器校验与落地（I12、I16）。
 */
export type CodePluginLedgerSink = (
	diffs: readonly import("../ledger/schema.js").LedgerDiffInput[],
	plugin: string,
) => void | Promise<void>;

export interface CodePluginRuntimeOptions {
	/** 插件目录；入口与文件权限的相对路径都从这里解析。 */
	readonly pluginDir: string;
	readonly manifest: CodePluginManifest;
	/** 安装记录里的已授予权限；必须是清单声明权限的子集。 */
	readonly grantedPermissions: readonly CodePluginPermission[];
	readonly config?: JsonValue;
	/** 提供后，插件注册的槽位、工具与块类型进入这个注册表。 */
	readonly registry?: ExtensionRegistry;
	/** 网络实现；默认使用全局 fetch。 */
	readonly fetch?: typeof fetch;
	/** 声明 model 权限后必须提供，否则模型调用记失败。 */
	readonly model?: CodePluginModelHandler;
	/** 声明 ledger-write 权限后必须提供，否则台账写入记失败。 */
	readonly ledger?: CodePluginLedgerSink;
	readonly onTrace?: (entry: CodePluginTraceEntry) => void;
	/** 激活的等待上限；超时按插件失败处理。 */
	readonly activationTimeoutMs?: number;
	/** 一次槽位或工具调用的等待上限；超时终止插件。 */
	readonly invokeTimeoutMs?: number;
	/** 单条 worker 消息与返回值的字节上限。 */
	readonly maxMessageBytes?: number;
	/** 保留的 Trace 条数上限；超出后丢弃最旧的记录。 */
	readonly maxTraceEntries?: number;
}

export class CapabilityError extends Error {
	readonly outcome: "denied" | "rejected" | "failed";

	constructor(message: string, outcome: "denied" | "rejected" | "failed") {
		super(message);
		this.name = "CapabilityError";
		this.outcome = outcome;
	}
}

export interface PendingInvoke {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly timer: NodeJS.Timeout;
}

export interface Registration {
	readonly action: string;
	readonly target: string;
	readonly remove: () => void;
}

export function isInside(root: string, candidate: string): boolean {
	return candidate === root || candidate.startsWith(`${root}${sep}`);
}

export function readText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new CapabilityError(`${label} 必须是非空字符串`, "rejected");
	}
	return value;
}

export function readMessageText(value: unknown, label: string): string {
	return typeof value === "string" && value.length > 0 ? value : `${label}缺失`;
}

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function messageBytes(value: unknown): number | null {
	try {
		const json = JSON.stringify(value);
		return json === undefined ? null : Buffer.byteLength(json, "utf8");
	} catch {
		return null;
	}
}

export function onceExit(worker: Worker): Promise<void> {
	const deferred = Promise.withResolvers<void>();
	worker.once("exit", () => deferred.resolve());
	return deferred.promise;
}

export function delay(ms: number): Promise<void> {
	const deferred = Promise.withResolvers<void>();
	setTimeout(deferred.resolve, ms);
	return deferred.promise;
}

export function buildCapabilityResponseMessage(
	id: number,
	ok: boolean,
	value: unknown,
	error: string | undefined,
	maxMessageBytes: number,
):
	| { readonly ok: true; readonly message: Record<string, unknown> }
	| { readonly ok: false; readonly reason: string } {
	let message: Record<string, unknown>;
	if (!ok) {
		message = { type: "response", id, ok: false, error: error ?? "失败" };
	} else {
		try {
			assertJsonValue(value, "capability.result");
		} catch (caught) {
			return {
				ok: false,
				reason: `能力返回值不是 JSON：${errorText(caught)}`,
			};
		}
		message = { type: "response", id, ok: true, value };
	}
	const bytes = messageBytes(message);
	if (bytes === null || bytes > maxMessageBytes) {
		return {
			ok: false,
			reason:
				bytes === null
					? "返回值无法序列化"
					: `返回值 ${bytes} 字节超过上限 ${maxMessageBytes}`,
		};
	}
	return { ok: true, message };
}
