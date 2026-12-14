import { type StoryStore, isJsonObject } from "@dramaticer/core";
import type {
	McpCallToolRequest,
	McpCallToolResponse,
	McpDiscoverToolsResponse,
	McpServerRecordDto,
	McpToolCallTraceDto,
	McpToolContentItemDto,
} from "@dramaticer/protocol";
import type { McpPolicy } from "../mcp-policy.js";
import {
	clampMcpTimeout,
	parseMcpTools,
	requireRegisteredMcpServer,
	saveRegisteredMcpServers,
} from "./registry.js";
import { MCP_TIMEOUT_SENTINEL, withMcpSession } from "./session.js";
import { recordMcpDeniedInvocation } from "./trace.js";
import {
	McpClientError,
	type McpGetPromptRequest,
	type McpGetPromptResponse,
	type McpHttpFetchExtraOptions,
	type McpListPromptsResponse,
	type McpListResourcesResponse,
	type McpOperationOptions,
	type McpPromptDefinition,
	type McpPromptMessageItem,
	type McpReadResourceResponse,
	type McpResourceContentItem,
	type McpResourceDefinition,
	type McpResourceTemplateDefinition,
	McpToolApprovalError,
	McpToolTimeoutError,
} from "./types.js";

function normalizeOperationOptions(
	input?: McpHttpFetchExtraOptions | McpOperationOptions,
): McpOperationOptions {
	if (input === undefined) return {};
	if (
		"fetchOptions" in input ||
		"samplingResponder" in input ||
		"transportFactory" in input ||
		"onSamplingTrace" in input ||
		"invocation" in input ||
		"preferSse" in input
	) {
		return input as McpOperationOptions;
	}
	return { fetchOptions: input as McpHttpFetchExtraOptions };
}

function normalizeToolContent(raw: unknown): McpToolContentItemDto[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((it) =>
		isJsonObject(it) && typeof it.type === "string"
			? [
					{
						type: it.type,
						...(typeof it.text === "string" ? { text: it.text } : {}),
						...(typeof it.data === "string" ? { data: it.data } : {}),
						...(typeof it.mimeType === "string"
							? { mimeType: it.mimeType }
							: {}),
					},
				]
			: [],
	);
}

function withInvocation(
	options: McpOperationOptions,
	primitive: "tools" | "resources" | "prompts",
	operation: string,
): McpOperationOptions {
	return { ...options, invocation: { primitive, operation } };
}

/** 1) Tools 发现（官方 SDK `client.listTools()` + 持久化已发现清单）。 */
export async function discoverMcpServerTools(
	store: StoryStore,
	id: string,
	policy: McpPolicy,
	fetchOrOptions: McpHttpFetchExtraOptions | McpOperationOptions = {},
): Promise<McpDiscoverToolsResponse> {
	const opOpts = normalizeOperationOptions(fetchOrOptions);
	const { servers, idx, server } = requireRegisteredMcpServer(store, id);
	const timeoutMs = clampMcpTimeout(opOpts.timeoutMs ?? server.timeoutMs);

	const { tools, serverInfo } = await withMcpSession(
		store,
		server,
		policy,
		timeoutMs,
		withInvocation(opOpts, "tools", "discover"),
		async (session, signal) => {
			const res = await session.client.listTools(undefined, {
				signal,
				timeout: timeoutMs,
			});
			const info = session.client.getServerVersion();
			return {
				tools: parseMcpTools(res.tools),
				serverInfo:
					info !== undefined
						? {
								...(typeof info.name === "string" ? { name: info.name } : {}),
								...(typeof info.version === "string"
									? { version: info.version }
									: {}),
							}
						: undefined,
			};
		},
	);

	const now = new Date().toISOString();
	const updated: McpServerRecordDto = {
		...server,
		discoveredTools: tools,
		lastDiscoveredAt: now,
		updatedAt: now,
	};
	saveRegisteredMcpServers(
		store,
		servers.map((s, i) => (i === idx ? updated : s)),
	);
	return { server: updated, tools, ...(serverInfo ? { serverInfo } : {}) };
}

/** 1b) Tools 调用（强制 I18 逐项授权 + I17 超时熔断 + Trace）。 */
export async function callMcpServerTool(
	store: StoryStore,
	id: string,
	request: McpCallToolRequest,
	policy: McpPolicy,
	options: McpOperationOptions & {
		readonly onTrace?: (trace: McpToolCallTraceDto) => void;
	} = {},
): Promise<McpCallToolResponse> {
	const { server } = requireRegisteredMcpServer(store, id);
	if (!server.enabled) {
		recordMcpDeniedInvocation(store, id, "tools", "call", "server_disabled");
		throw new McpClientError(`MCP 服务器已停用：${server.name}`, 400);
	}
	const toolName = request.toolName.trim();
	if (!toolName) throw new McpClientError("缺少 MCP 工具名 toolName", 400);
	if (!server.approvedTools.includes(toolName)) {
		const found = server.discoveredTools.find((t) => t.name === toolName);
		const manifest = {
			serverId: server.id,
			serverName: server.name,
			toolName,
			description: found?.description ?? "",
			approvedTools: server.approvedTools,
			requiredPermission: `mcp.tool.call:${server.id}:${toolName}`,
		};
		recordMcpDeniedInvocation(
			store,
			server.id,
			"tools",
			"call",
			manifest.requiredPermission,
		);
		throw new McpToolApprovalError(manifest);
	}
	const timeoutMs = clampMcpTimeout(request.timeoutMs ?? server.timeoutMs);
	const t0 = Date.now();
	const mkTrace = (
		ok: boolean,
		timedOut: boolean,
		error?: string,
	): McpToolCallTraceDto => ({
		serverId: server.id,
		toolName,
		transport: server.transport.transport,
		durationMs: Math.max(0, Date.now() - t0),
		timeoutMs,
		timedOut,
		ok,
		...(error ? { error } : {}),
	});

	try {
		const result = await withMcpSession(
			store,
			server,
			policy,
			timeoutMs,
			withInvocation(options, "tools", "call"),
			async (session, signal) =>
				await session.client.callTool(
					{ name: toolName, arguments: request.arguments ?? {} },
					undefined,
					{ signal, timeout: timeoutMs },
				),
		);
		const isError = result.isError === true;
		const content = normalizeToolContent(result.content);
		const trace = mkTrace(!isError, false);
		options.onTrace?.(trace);
		return {
			serverId: server.id,
			toolName,
			isError,
			content,
			...(result.structuredContent !== undefined
				? { structuredContent: result.structuredContent }
				: {}),
			trace,
		};
	} catch (error) {
		const timedOut =
			error instanceof Error && error.message === MCP_TIMEOUT_SENTINEL;
		const msg = timedOut
			? `工具调用超过 I17 超时预算（${timeoutMs}ms）`
			: error instanceof Error
				? error.message
				: String(error);
		const trace = mkTrace(false, timedOut, msg);
		options.onTrace?.(trace);
		if (timedOut) throw new McpToolTimeoutError(trace);
		throw error instanceof McpClientError ? error : new McpClientError(msg);
	}
}

/** 2a) Resources 列表（`resources/list` + 可选 `resources/templates/list`）。 */
export async function listMcpServerResources(
	store: StoryStore,
	id: string,
	policy: McpPolicy,
	options: McpOperationOptions = {},
): Promise<McpListResourcesResponse> {
	const { server } = requireRegisteredMcpServer(store, id);
	if (!server.enabled) {
		recordMcpDeniedInvocation(
			store,
			id,
			"resources",
			"list",
			"server_disabled",
		);
		throw new McpClientError(`MCP 服务器已停用：${server.name}`, 400);
	}
	const timeoutMs = clampMcpTimeout(options.timeoutMs ?? server.timeoutMs);
	try {
		return await withMcpSession(
			store,
			server,
			policy,
			timeoutMs,
			withInvocation(options, "resources", "list"),
			async (session, signal) => {
				const listed = await session.client.listResources(undefined, {
					signal,
					timeout: timeoutMs,
				});
				const resources: McpResourceDefinition[] = listed.resources.map(
					(r) => ({
						uri: r.uri,
						name: r.name,
						...(r.title === undefined ? {} : { title: r.title }),
						...(r.description === undefined
							? {}
							: { description: r.description }),
						...(r.mimeType === undefined ? {} : { mimeType: r.mimeType }),
						...(typeof r.size === "number" ? { size: r.size } : {}),
					}),
				);
				let resourceTemplates: McpResourceTemplateDefinition[] = [];
				try {
					const tplRes = await session.client.listResourceTemplates(undefined, {
						signal,
						timeout: timeoutMs,
					});
					resourceTemplates = tplRes.resourceTemplates.map((t) => ({
						uriTemplate: t.uriTemplate,
						name: t.name,
						...(t.title === undefined ? {} : { title: t.title }),
						...(t.description === undefined
							? {}
							: { description: t.description }),
						...(t.mimeType === undefined ? {} : { mimeType: t.mimeType }),
					}));
				} catch {
					// 服务器未声明模板能力时返回空模板数组
				}
				return { serverId: server.id, resources, resourceTemplates };
			},
		);
	} catch (error) {
		if (error instanceof Error && error.message === MCP_TIMEOUT_SENTINEL) {
			throw new McpClientError(`MCP 读取资源列表超时（${timeoutMs}ms）`, 504);
		}
		throw error instanceof McpClientError
			? error
			: new McpClientError(
					error instanceof Error ? error.message : String(error),
				);
	}
}

/** 2b) Resources 读取（`resources/read`）。 */
export async function readMcpServerResource(
	store: StoryStore,
	id: string,
	uri: string,
	policy: McpPolicy,
	options: McpOperationOptions = {},
): Promise<McpReadResourceResponse> {
	const { server } = requireRegisteredMcpServer(store, id);
	if (!server.enabled) {
		recordMcpDeniedInvocation(
			store,
			id,
			"resources",
			"read",
			"server_disabled",
		);
		throw new McpClientError(`MCP 服务器已停用：${server.name}`, 400);
	}
	const cleanUri = uri.trim();
	if (!cleanUri) throw new McpClientError("缺少资源 URI", 400);
	const timeoutMs = clampMcpTimeout(options.timeoutMs ?? server.timeoutMs);
	try {
		return await withMcpSession(
			store,
			server,
			policy,
			timeoutMs,
			withInvocation(options, "resources", "read"),
			async (session, signal) => {
				const res = await session.client.readResource(
					{ uri: cleanUri },
					{ signal, timeout: timeoutMs },
				);
				const contents: McpResourceContentItem[] = res.contents.map((c) => ({
					uri: c.uri,
					...(c.mimeType === undefined ? {} : { mimeType: c.mimeType }),
					...("text" in c && typeof c.text === "string"
						? { text: c.text }
						: {}),
					...("blob" in c && typeof c.blob === "string"
						? { blob: c.blob }
						: {}),
				}));
				return { serverId: server.id, uri: cleanUri, contents };
			},
		);
	} catch (error) {
		if (error instanceof Error && error.message === MCP_TIMEOUT_SENTINEL) {
			throw new McpClientError(`MCP 读取资源超时（${timeoutMs}ms）`, 504);
		}
		throw error instanceof McpClientError
			? error
			: new McpClientError(
					error instanceof Error ? error.message : String(error),
				);
	}
}

/** 3a) Prompts 列表（`prompts/list`）。 */
export async function listMcpServerPrompts(
	store: StoryStore,
	id: string,
	policy: McpPolicy,
	options: McpOperationOptions = {},
): Promise<McpListPromptsResponse> {
	const { server } = requireRegisteredMcpServer(store, id);
	if (!server.enabled) {
		recordMcpDeniedInvocation(store, id, "prompts", "list", "server_disabled");
		throw new McpClientError(`MCP 服务器已停用：${server.name}`, 400);
	}
	const timeoutMs = clampMcpTimeout(options.timeoutMs ?? server.timeoutMs);
	try {
		return await withMcpSession(
			store,
			server,
			policy,
			timeoutMs,
			withInvocation(options, "prompts", "list"),
			async (session, signal) => {
				const res = await session.client.listPrompts(undefined, {
					signal,
					timeout: timeoutMs,
				});
				const prompts: McpPromptDefinition[] = res.prompts.map((p) => ({
					name: p.name,
					...(p.title === undefined ? {} : { title: p.title }),
					...(p.description === undefined
						? {}
						: { description: p.description }),
					arguments: (p.arguments ?? []).map((a) => ({
						name: a.name,
						...(a.description === undefined
							? {}
							: { description: a.description }),
						...(a.required === undefined ? {} : { required: a.required }),
					})),
				}));
				return { serverId: server.id, prompts };
			},
		);
	} catch (error) {
		if (error instanceof Error && error.message === MCP_TIMEOUT_SENTINEL) {
			throw new McpClientError(
				`MCP 读取提示模板列表超时（${timeoutMs}ms）`,
				504,
			);
		}
		throw error instanceof McpClientError
			? error
			: new McpClientError(
					error instanceof Error ? error.message : String(error),
				);
	}
}

/** 3b) Prompts 展开（`prompts/get`）。 */
export async function getMcpServerPrompt(
	store: StoryStore,
	id: string,
	request: McpGetPromptRequest,
	policy: McpPolicy,
	options: McpOperationOptions = {},
): Promise<McpGetPromptResponse> {
	const { server } = requireRegisteredMcpServer(store, id);
	if (!server.enabled) {
		recordMcpDeniedInvocation(store, id, "prompts", "get", "server_disabled");
		throw new McpClientError(`MCP 服务器已停用：${server.name}`, 400);
	}
	const promptName = request.name.trim();
	if (!promptName) throw new McpClientError("缺少 MCP Prompt 名称 name", 400);
	const timeoutMs = clampMcpTimeout(
		request.timeoutMs ?? options.timeoutMs ?? server.timeoutMs,
	);
	try {
		return await withMcpSession(
			store,
			server,
			policy,
			timeoutMs,
			withInvocation(options, "prompts", "get"),
			async (session, signal) => {
				const res = await session.client.getPrompt(
					{
						name: promptName,
						...(request.arguments === undefined
							? {}
							: { arguments: { ...request.arguments } }),
					},
					{ signal, timeout: timeoutMs },
				);
				const messages: McpPromptMessageItem[] = res.messages.map((m) => {
					const c = m.content;
					return {
						role: m.role,
						contentType: c.type,
						...("text" in c && typeof c.text === "string"
							? { text: c.text }
							: {}),
						...("data" in c && typeof c.data === "string"
							? { data: c.data }
							: {}),
						...("mimeType" in c && typeof c.mimeType === "string"
							? { mimeType: c.mimeType }
							: {}),
					};
				});
				return {
					serverId: server.id,
					name: promptName,
					...(res.description === undefined
						? {}
						: { description: res.description }),
					messages,
				};
			},
		);
	} catch (error) {
		if (error instanceof Error && error.message === MCP_TIMEOUT_SENTINEL) {
			throw new McpClientError(`MCP 获取 Prompt 超时（${timeoutMs}ms）`, 504);
		}
		throw error instanceof McpClientError
			? error
			: new McpClientError(
					error instanceof Error ? error.message : String(error),
				);
	}
}
