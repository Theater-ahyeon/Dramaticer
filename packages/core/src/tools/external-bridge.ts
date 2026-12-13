import type { DeepToolDefinition, StoryToolContext } from "../domain/tools.js";
import type { JsonObject } from "../json.js";
import { isJsonObject } from "../json.js";

/**
 * 领域中性的外部工具桥接端口（I1 / I15 / I17 / I18）：
 * - `core` 零外部协议或 SDK 依赖，仅声明工具描述、超时熔断与调用契约；
 * - 由宿主层（如 `server` 的 MCP 平台）注入已获玩家显式授权的外部工具；
 * - 每次外部调用均受 I17 超时预算约束并产出结构化 Trace。
 */

export const DEFAULT_EXTERNAL_TOOL_TIMEOUT_MS = 5_000;
export const MIN_EXTERNAL_TOOL_TIMEOUT_MS = 50;
export const MAX_EXTERNAL_TOOL_TIMEOUT_MS = 60_000;

export interface ExternalToolDescriptor {
	/** 暴露给模型的工具名（宿主需保证跨来源唯一且不含空白）。 */
	readonly name: string;
	readonly description: string;
	/** JSON Schema 对象，缺省时规范化为 `{ type: "object", properties: {} }`。 */
	readonly parameters?: JsonObject;
	/** 来源标识（如外部服务 id），仅用于 Trace 归因与去重。 */
	readonly sourceId: string;
	readonly sourceLabel?: string;
	/** I17 单次调用超时预算（ms）。 */
	readonly timeoutMs?: number;
	readonly progressLabel?: string;
}

export interface ExternalToolInvocationInput {
	readonly toolName: string;
	readonly args: JsonObject;
	readonly storyId: string;
	readonly beforeNodeId: string;
	readonly timeoutMs: number;
	readonly signal?: AbortSignal;
}

export interface ExternalToolInvocationResult {
	readonly content: string;
	readonly isError?: boolean;
	readonly timedOut?: boolean;
	readonly error?: string;
	readonly durationMs?: number;
}

export interface ExternalToolTraceEntry {
	readonly sourceId: string;
	readonly toolName: string;
	readonly ok: boolean;
	readonly timedOut: boolean;
	readonly durationMs: number;
	readonly timeoutMs: number;
	readonly error?: string;
}

export interface ExternalToolBridge {
	listTools(context: {
		readonly storyId: string;
	}):
		| readonly ExternalToolDescriptor[]
		| Promise<readonly ExternalToolDescriptor[]>;
	callTool(
		input: ExternalToolInvocationInput,
	): Promise<ExternalToolInvocationResult>;
	readonly onTrace?: (trace: ExternalToolTraceEntry) => void;
}

export interface ExternalToolBridgeConvertOptions {
	readonly storyId: string;
	readonly beforeNodeId: string;
	readonly defaultTimeoutMs?: number;
	readonly signal?: AbortSignal;
	readonly onTrace?: (trace: ExternalToolTraceEntry) => void;
}

function clampExternalTimeout(raw: number | undefined): number {
	if (raw === undefined || !Number.isFinite(raw)) {
		return DEFAULT_EXTERNAL_TOOL_TIMEOUT_MS;
	}
	return Math.min(
		MAX_EXTERNAL_TOOL_TIMEOUT_MS,
		Math.max(MIN_EXTERNAL_TOOL_TIMEOUT_MS, Math.floor(raw)),
	);
}

/** 规范化外部工具的 JSON Schema 参数定义，确保满足模型函数调用要求。 */
export function normalizeExternalToolSchema(
	raw: JsonObject | undefined,
): JsonObject {
	if (raw === undefined || !isJsonObject(raw)) {
		return { type: "object", properties: {} };
	}
	if (raw.type === "object") {
		return raw;
	}
	return {
		...raw,
		type: "object",
		...(isJsonObject(raw.properties) ? {} : { properties: {} }),
	};
}

class ExternalToolTimeoutError extends Error {
	constructor(toolName: string, timeoutMs: number) {
		super(`外部工具「${toolName}」超过 I17 超时预算（${timeoutMs}ms）`);
		this.name = "ExternalToolTimeoutError";
	}
}

async function invokeWithTimeout(
	bridge: ExternalToolBridge,
	input: ExternalToolInvocationInput,
): Promise<ExternalToolInvocationResult> {
	const controller = new AbortController();
	const onOuterAbort = (): void => {
		controller.abort(input.signal?.reason ?? new Error("EXTERNAL_TOOL_ABORTED"));
	};
	if (input.signal?.aborted) {
		throw new Error("外部工具调用已中止");
	}
	input.signal?.addEventListener("abort", onOuterAbort, { once: true });

	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeoutPromise = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			controller.abort(
				new ExternalToolTimeoutError(input.toolName, input.timeoutMs),
			);
			reject(new ExternalToolTimeoutError(input.toolName, input.timeoutMs));
		}, input.timeoutMs);
		if (typeof timer === "object" && "unref" in timer) {
			timer.unref();
		}
	});

	try {
		return await Promise.race([
			bridge.callTool({ ...input, signal: controller.signal }),
			timeoutPromise,
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		input.signal?.removeEventListener("abort", onOuterAbort);
	}
}

/**
 * 将领域中性的 `ExternalToolBridge` 转为内核可执行工具定义列表，
 * 自动套用 I17 超时熔断并回报 Trace；不侵入内置工具命名空间。
 */
export async function externalToolBridgeToDeepTools(
	bridge: ExternalToolBridge,
	options: ExternalToolBridgeConvertOptions,
): Promise<readonly DeepToolDefinition[]> {
	const descriptors = await bridge.listTools({ storyId: options.storyId });
	const seen = new Set<string>();
	const tools: DeepToolDefinition[] = [];
	const fallbackTimeout = clampExternalTimeout(options.defaultTimeoutMs);

	for (const desc of descriptors) {
		const name = desc.name.trim();
		if (name.length === 0 || seen.has(name)) continue;
		seen.add(name);
		const timeoutMs = clampExternalTimeout(desc.timeoutMs ?? fallbackTimeout);
		const progressLabel =
			desc.progressLabel !== undefined && desc.progressLabel.trim().length > 0
				? desc.progressLabel.trim()
				: desc.sourceLabel
					? `调用外部工具（${desc.sourceLabel}）……`
					: "调用外部工具……";

		tools.push({
			name,
			description: desc.description || `外部工具 ${name}`,
			parameters: normalizeExternalToolSchema(desc.parameters),
			permission: "read",
			progressLabel,
			execute: async (
				args: JsonObject,
				ctx?: StoryToolContext,
			): Promise<string> => {
				const startedAt = Date.now();
				let traced = false;
				const emitTrace = (
					ok: boolean,
					timedOut: boolean,
					error?: string,
					reportedDurationMs?: number,
				): void => {
					if (traced) return;
					traced = true;
					const entry: ExternalToolTraceEntry = {
						sourceId: desc.sourceId,
						toolName: name,
						ok,
						timedOut,
						durationMs:
							reportedDurationMs ?? Math.max(0, Date.now() - startedAt),
						timeoutMs,
						...(error === undefined ? {} : { error }),
					};
					bridge.onTrace?.(entry);
					options.onTrace?.(entry);
				};

				try {
					const outcome = await invokeWithTimeout(bridge, {
						toolName: name,
						args,
						storyId: ctx?.storyId ?? options.storyId,
						beforeNodeId: ctx?.beforeNodeId ?? options.beforeNodeId,
						timeoutMs,
						...(options.signal === undefined ? {} : { signal: options.signal }),
					});
					if (outcome.timedOut === true) {
						const msg =
							outcome.error ??
							`外部工具「${name}」超过 I17 超时预算（${timeoutMs}ms）`;
						emitTrace(false, true, msg, outcome.durationMs);
						throw new Error(msg);
					}
					if (outcome.isError === true) {
						const msg = outcome.error ?? (outcome.content || "外部工具返回错误");
						emitTrace(false, false, msg, outcome.durationMs);
						throw new Error(msg);
					}
					emitTrace(true, false, undefined, outcome.durationMs);
					return outcome.content;
				} catch (error) {
					const timedOut = error instanceof ExternalToolTimeoutError;
					const msg = error instanceof Error ? error.message : String(error);
					emitTrace(false, timedOut, msg);
					throw error;
				}
			},
		});
	}

	return tools;
}

const STORE_EXTERNAL_TOOL_BRIDGES = new WeakMap<object, ExternalToolBridge>();

/** 将一个领域中性外部工具桥绑定到指定存储实例（随实例 GC 回收，隔离多实例测试）。 */
export function registerStoreExternalToolBridge(
	store: object,
	bridge: ExternalToolBridge,
): void {
	STORE_EXTERNAL_TOOL_BRIDGES.set(store, bridge);
}

/** 解除存储实例上的外部工具桥绑定。 */
export function unregisterStoreExternalToolBridge(store: object): void {
	STORE_EXTERNAL_TOOL_BRIDGES.delete(store);
}

/** 读取绑定到指定存储实例的外部工具桥；未绑定返回 null。 */
export function resolveStoreExternalToolBridge(
	store: object,
): ExternalToolBridge | null {
	return STORE_EXTERNAL_TOOL_BRIDGES.get(store) ?? null;
}
