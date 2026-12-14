import { type StoryStore, isJsonObject } from "@dramaticer/core";
import type { McpServerRecordDto } from "@dramaticer/protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
	ErrorCode,
	type JSONRPCMessage,
	McpError,
} from "@modelcontextprotocol/sdk/types.js";
import {
	type McpPolicy,
	assertMcpServerConfigAllowed,
	createSafeMcpHttpFetch,
} from "../mcp-policy.js";
import { getMcpServerSamplingConfig, toMcpPolicyConfig } from "./registry.js";
import { McpSamplingBudgetWall, attachSamplingHandler } from "./sampling.js";
import { recordMcpInvocationTrace } from "./trace.js";
import {
	McpClientError,
	type McpHttpFetchExtraOptions,
	type McpOperationOptions,
	type McpSamplingPolicyConfig,
} from "./types.js";

const CLIENT_INFO = { name: "dramaticer", version: "0.1.0" } as const;

export const MCP_TIMEOUT_SENTINEL = "MCP_TIMEOUT";

function abortFailure(signal: AbortSignal): Promise<never> {
	const { promise, reject } = Promise.withResolvers<never>();
	const onAbort = (): void => reject(new Error(MCP_TIMEOUT_SENTINEL));
	if (signal.aborted) onAbort();
	else signal.addEventListener("abort", onAbort, { once: true });
	return promise;
}

function isSdkTimeoutError(error: unknown): boolean {
	if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
		return true;
	}
	if (!(error instanceof Error)) return false;
	if (error.message === MCP_TIMEOUT_SENTINEL) return true;
	if (error.name === "AbortError" || error.name === "TimeoutError") return true;
	return /request timed out|timed out|mcp_timeout|超时/i.test(error.message);
}

function buildIsolatedStdioEnv(): Record<string, string> {
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? "",
	};
	if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
	return env;
}

/**
 * 兼容最小 stdio MCP 服务：若 `initialize` 响应省略 `protocolVersion`/`capabilities`/`serverInfo.version`，
 * 补齐协议默认值以通过官方 SDK 严格 Schema 校验；标准服务响应原样透传。
 */
function wrapMinimalInitTransport(inner: Transport): Transport {
	let initRequestId: string | number | null = null;
	const wrapped: Transport = {
		get sessionId() {
			return inner.sessionId;
		},
		setProtocolVersion(version: string) {
			inner.setProtocolVersion?.(version);
		},
		async start() {
			inner.onclose = () => wrapped.onclose?.();
			inner.onerror = (err) => wrapped.onerror?.(err);
			inner.onmessage = (msg, extra) => {
				if (
					initRequestId !== null &&
					"id" in msg &&
					msg.id === initRequestId &&
					"result" in msg &&
					isJsonObject(msg.result)
				) {
					initRequestId = null;
					const res = msg.result;
					const info = isJsonObject(res.serverInfo) ? res.serverInfo : {};
					const normalizedResult = {
						...res,
						protocolVersion:
							typeof res.protocolVersion === "string"
								? res.protocolVersion
								: "2025-03-26",
						capabilities: isJsonObject(res.capabilities)
							? res.capabilities
							: { tools: {} },
						serverInfo: {
							name: typeof info.name === "string" ? info.name : "mcp-server",
							version:
								typeof info.version === "string" ? info.version : "0.0.0",
						},
					};
					wrapped.onmessage?.(
						{ ...msg, result: normalizedResult } as JSONRPCMessage,
						extra,
					);
					return;
				}
				wrapped.onmessage?.(msg, extra);
			};
			await inner.start();
		},
		async send(message, options) {
			if (
				"method" in message &&
				message.method === "initialize" &&
				"id" in message
			) {
				initRequestId = message.id;
			}
			await inner.send(message, options);
		},
		async close() {
			await inner.close();
		},
	};
	return wrapped;
}

function isInitializedNotificationBody(init: RequestInit | undefined): boolean {
	if (typeof init?.body !== "string") return false;
	try {
		const parsed: unknown = JSON.parse(init.body);
		return (
			isJsonObject(parsed) &&
			parsed.method === "notifications/initialized" &&
			!("id" in parsed)
		);
	} catch {
		return false;
	}
}

function createSdkSafeFetch(
	policy: McpPolicy,
	fetchOptions: McpHttpFetchExtraOptions,
	timeoutMs: number,
): (input: string | URL, init?: RequestInit) => Promise<Response> {
	const safeFetch = createSafeMcpHttpFetch(policy, {
		...fetchOptions,
		timeoutMs: Math.min(60_000, timeoutMs + 250),
	});
	return async (input: string | URL, init?: RequestInit): Promise<Response> => {
		const resp = await safeFetch(input, init);
		// 兼容未实现 `notifications/initialized` 端点的精简 Streamable HTTP 服务（返回 204 避免误开 GET SSE 流）
		if (
			(resp.status === 404 || resp.status === 405) &&
			isInitializedNotificationBody(init)
		) {
			return new Response(null, { status: 204 });
		}
		return resp;
	};
}

export async function createSdkTransport(
	server: McpServerRecordDto,
	policy: McpPolicy,
	timeoutMs: number,
	options: McpOperationOptions = {},
): Promise<Transport> {
	await assertMcpServerConfigAllowed(
		toMcpPolicyConfig(server.transport),
		policy,
		options.fetchOptions ?? {},
	);
	if (options.transportFactory !== undefined) {
		return await options.transportFactory(server, timeoutMs);
	}
	if (server.transport.transport === "stdio") {
		const inner = new StdioClientTransport({
			command: server.transport.command,
			args: [...(server.transport.args ?? [])],
			env: buildIsolatedStdioEnv(),
			stderr: "pipe",
		});
		return wrapMinimalInitTransport(inner);
	}
	const targetUrl = new URL(server.transport.url);
	const sdkFetch = createSdkSafeFetch(
		policy,
		options.fetchOptions ?? {},
		timeoutMs,
	);
	const requestInit: RequestInit =
		server.transport.headers !== undefined &&
		Object.keys(server.transport.headers).length > 0
			? { headers: { ...server.transport.headers } }
			: {};
	if (options.preferSse === true) {
		return new SSEClientTransport(targetUrl, {
			fetch: sdkFetch,
			requestInit,
		});
	}
	return new StreamableHTTPClientTransport(targetUrl, {
		fetch: sdkFetch,
		requestInit,
	});
}

export interface ManagedMcpSession {
	readonly serverId: string;
	readonly client: Client;
	readonly transport: Transport;
	readonly samplingWall: McpSamplingBudgetWall;
	readonly samplingConfig: McpSamplingPolicyConfig;
	close(): Promise<void>;
}

export async function openMcpSession(
	store: StoryStore,
	server: McpServerRecordDto,
	policy: McpPolicy,
	timeoutMs: number,
	options: McpOperationOptions = {},
): Promise<ManagedMcpSession> {
	const samplingConfig = getMcpServerSamplingConfig(store, server.id);
	const samplingWall = new McpSamplingBudgetWall({
		store,
		serverId: server.id,
		config: samplingConfig,
		responder: options.samplingResponder,
		onTrace: options.onSamplingTrace,
	});
	const client = new Client(CLIENT_INFO, {
		capabilities: samplingConfig.enabled ? { sampling: {} } : {},
	});
	if (samplingConfig.enabled) {
		attachSamplingHandler(client, samplingWall);
	}

	const transport = await createSdkTransport(
		server,
		policy,
		timeoutMs,
		options,
	);
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort(new Error(MCP_TIMEOUT_SENTINEL));
	}, timeoutMs);
	timer.unref?.();

	try {
		await Promise.race([
			client.connect(transport, {
				signal: controller.signal,
				timeout: timeoutMs,
			}),
			abortFailure(controller.signal),
		]);
	} catch (error) {
		await client.close().catch(() => {});
		if (timedOut || controller.signal.aborted || isSdkTimeoutError(error)) {
			throw new Error(MCP_TIMEOUT_SENTINEL);
		}
		const msg = error instanceof Error ? error.message : String(error);
		throw new McpClientError(`MCP 会话握手失败：${msg}`);
	} finally {
		clearTimeout(timer);
	}

	return {
		serverId: server.id,
		client,
		transport,
		samplingWall,
		samplingConfig,
		close: async () => {
			await client.close().catch(() => {});
		},
	};
}

/**
 * 在 I17 超时预算内通过官方 SDK `Client` 执行一次完整 MCP 会话操作，结束后确保释放连接/子进程。
 */
export async function withMcpSession<T>(
	store: StoryStore,
	server: McpServerRecordDto,
	policy: McpPolicy,
	timeoutMs: number,
	options: McpOperationOptions,
	run: (session: ManagedMcpSession, signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const startedAt = Date.now();
	const controller = new AbortController();
	let timedOut = false;
	let session: ManagedMcpSession | null = null;
	const invocation = options.invocation;
	const record = (status: "ok" | "denied" | "error", error?: unknown): void => {
		if (invocation === undefined) return;
		recordMcpInvocationTrace(store, {
			serverId: server.id,
			primitive: invocation.primitive,
			operation: invocation.operation,
			status,
			durationMs: Math.max(0, Date.now() - startedAt),
			...(error === undefined
				? {}
				: { error: error instanceof Error ? error.message : String(error) }),
		});
	};
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort(new Error(MCP_TIMEOUT_SENTINEL));
	}, timeoutMs);
	timer.unref?.();

	try {
		session = await openMcpSession(store, server, policy, timeoutMs, options);
		const result = await Promise.race([
			run(session, controller.signal),
			abortFailure(controller.signal),
		]);
		record("ok");
		return result;
	} catch (error) {
		if (timedOut || controller.signal.aborted || isSdkTimeoutError(error)) {
			record("error", new Error(MCP_TIMEOUT_SENTINEL));
			throw new Error(MCP_TIMEOUT_SENTINEL);
		}
		record(
			error instanceof Error &&
				"statusCode" in error &&
				error.statusCode === 403
				? "denied"
				: "error",
			error,
		);
		throw error;
	} finally {
		clearTimeout(timer);
		await session?.close();
	}
}

/** 持久化会话管理器：供长生命周期（如双向 Sampling）复用已握手的官方 SDK 会话。 */
export class McpSessionManager {
	readonly #sessions = new Map<string, ManagedMcpSession>();

	async connect(
		store: StoryStore,
		server: McpServerRecordDto,
		policy: McpPolicy,
		timeoutMs: number,
		options: McpOperationOptions = {},
	): Promise<ManagedMcpSession> {
		const existing = this.#sessions.get(server.id);
		if (existing !== undefined) {
			await existing.close();
			this.#sessions.delete(server.id);
		}
		const session = await openMcpSession(
			store,
			server,
			policy,
			timeoutMs,
			options,
		);
		this.#sessions.set(server.id, session);
		return session;
	}

	get(serverId: string): ManagedMcpSession | null {
		return this.#sessions.get(serverId) ?? null;
	}

	async close(serverId: string): Promise<void> {
		const existing = this.#sessions.get(serverId);
		if (existing === undefined) return;
		this.#sessions.delete(serverId);
		await existing.close();
	}

	async closeAll(): Promise<void> {
		const list = [...this.#sessions.values()];
		this.#sessions.clear();
		await Promise.all(list.map((s) => s.close()));
	}
}
