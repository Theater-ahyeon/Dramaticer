import type { IncomingMessage, ServerResponse } from "node:http";
import { isJsonObject } from "@dramaticer/core";
import type {
	McpApproveToolsRequest,
	McpApproveToolsResponse,
	McpCallToolRequest,
	McpCallToolResponse,
	McpDeleteServerResponse,
	McpDiscoverToolsResponse,
	McpGetPromptRequest,
	McpGetPromptResponse,
	McpListPromptsResponse,
	McpListResourcesResponse,
	McpReadResourceResponse,
	McpRegisterServerRequest,
	McpSamplingConfigPatchRequest,
	McpSamplingConfigResponse,
	McpSamplingTracesResponse,
	McpServerResponse,
	McpServerTransportDto,
	McpServersListResponse,
} from "@dramaticer/protocol";
import { HttpError, readJsonBody, sendJson } from "./http.js";
import {
	McpClientError,
	McpSamplingBudgetExceededError,
	McpSamplingDeniedError,
	McpToolApprovalError,
	McpToolTimeoutError,
	approveMcpServerTools,
	bindMcpExternalToolBridge,
	callMcpServerTool,
	configureMcpServerSampling,
	deleteRegisteredMcpServer,
	discoverMcpServerTools,
	getMcpServerPrompt,
	getMcpServerSamplingConfig,
	listMcpSamplingTraces,
	listMcpServerPrompts,
	listMcpServerResources,
	listRegisteredMcpServers,
	readMcpServerResource,
	registerMcpServer,
} from "./mcp-client.js";
import { McpPolicyError, resolveMcpPolicy } from "./mcp-policy.js";
import { requireMethod } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { OutboundFetchBlockedError } from "./safe-outbound-fetch.js";

function mapMcpError(error: unknown): never {
	if (error instanceof HttpError) throw error;
	if (error instanceof McpPolicyError) {
		throw new HttpError(403, "forbidden", error.message, { code: error.code });
	}
	if (error instanceof OutboundFetchBlockedError) {
		throw new HttpError(403, "forbidden", error.message, {
			code: error.code,
			targetUrl: error.targetUrl,
		});
	}
	if (error instanceof McpToolApprovalError) {
		throw new HttpError(403, "forbidden", error.message, {
			code: error.code,
			manifest: error.manifest,
		});
	}
	if (error instanceof McpSamplingDeniedError) {
		throw new HttpError(403, "forbidden", error.message, {
			code: error.code,
			trace: error.trace,
		});
	}
	if (error instanceof McpSamplingBudgetExceededError) {
		throw new HttpError(429, "conflict", error.message, {
			code: error.code,
			trace: error.trace,
		});
	}
	if (error instanceof McpToolTimeoutError) {
		throw new HttpError(504, "upstream_error", error.message, {
			code: error.code,
			trace: error.trace,
		});
	}
	if (error instanceof McpClientError) {
		const code =
			error.statusCode === 404
				? "not_found"
				: error.statusCode === 400
					? "bad_request"
					: "upstream_error";
		throw new HttpError(error.statusCode, code, error.message);
	}
	throw error;
}

function parseTransportDto(raw: unknown): McpServerTransportDto {
	if (!isJsonObject(raw) || typeof raw.transport !== "string") {
		throw new HttpError(
			400,
			"bad_request",
			"请求体缺少合法的 transport 对象（stdio 或 streamable-http）",
		);
	}
	if (raw.transport === "stdio") {
		if (typeof raw.command !== "string" || raw.command.trim().length === 0) {
			throw new HttpError(400, "bad_request", "stdio 传输缺少 command");
		}
		if (
			raw.args !== undefined &&
			(!Array.isArray(raw.args) ||
				raw.args.some((item) => typeof item !== "string"))
		) {
			throw new HttpError(400, "bad_request", "stdio args 必须是字符串数组");
		}
		return {
			transport: "stdio",
			command: raw.command,
			...(raw.args === undefined ? {} : { args: raw.args as string[] }),
		};
	}
	if (raw.transport === "streamable-http") {
		if (typeof raw.url !== "string" || raw.url.trim().length === 0) {
			throw new HttpError(400, "bad_request", "streamable-http 传输缺少 url");
		}
		let headers: Record<string, string> | undefined;
		if (raw.headers !== undefined) {
			if (!isJsonObject(raw.headers)) {
				throw new HttpError(400, "bad_request", "headers 必须是字符串键值对象");
			}
			headers = {};
			for (const [k, v] of Object.entries(raw.headers)) {
				if (typeof v !== "string") {
					throw new HttpError(400, "bad_request", `请求头 ${k} 必须是字符串`);
				}
				headers[k] = v;
			}
		}
		return {
			transport: "streamable-http",
			url: raw.url,
			...(headers === undefined ? {} : { headers }),
		};
	}
	throw new HttpError(
		400,
		"bad_request",
		`不支持的 MCP 传输类型：${raw.transport}`,
	);
}

/** 处理 `/api/mcp/**` 路由（覆盖 Tools / Resources / Prompts / Sampling 四原语）；未命中返回 false。 */
export async function handleMcpRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	if (parts[0] !== "mcp" || parts[1] !== "servers") return false;
	const policy = options.mcpPolicy ?? resolveMcpPolicy();
	const fetchOptions = options.mcpHttpFetchOptions ?? {};
	bindMcpExternalToolBridge(options.store, policy, {
		fetchOptions,
		onToolTrace: (trace) => {
			options.log(
				`[mcp-turn-trace] server=${trace.serverId} tool=${trace.toolName} ok=${trace.ok} timedOut=${trace.timedOut} durationMs=${trace.durationMs}/${trace.timeoutMs}`,
			);
		},
	});

	try {
		if (parts.length === 2) {
			if (method === "GET") {
				const body: McpServersListResponse = {
					servers: listRegisteredMcpServers(options.store),
					policy: {
						isLoopbackDeployment: policy.isLoopbackDeployment,
						allowStdio: policy.allowStdio,
						requireHttpAllowlist: policy.requireHttpAllowlist,
						httpAllowlist: policy.httpAllowlist,
					},
				};
				sendJson(res, 200, body);
				return true;
			}
			requireMethod(method, ["GET", "POST"]);
			const raw = await readJsonBody(req, options.maxJsonBodyBytes);
			if (!isJsonObject(raw) || typeof raw.name !== "string") {
				throw new HttpError(400, "bad_request", "请求体缺少字符串字段 name");
			}
			const request: McpRegisterServerRequest = {
				...(typeof raw.id === "string" ? { id: raw.id } : {}),
				name: raw.name,
				transport: parseTransportDto(raw.transport),
				...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
				...(typeof raw.timeoutMs === "number"
					? { timeoutMs: raw.timeoutMs }
					: {}),
			};
			const server = await registerMcpServer(
				options.store,
				request,
				policy,
				fetchOptions,
			);
			const body: McpServerResponse = { server };
			sendJson(res, 201, body);
			return true;
		}

		const serverId = parts[2];
		if (serverId === undefined) return false;

		if (parts.length === 3) {
			requireMethod(method, ["DELETE"]);
			const deleted = deleteRegisteredMcpServer(options.store, serverId);
			if (!deleted) {
				throw new HttpError(404, "not_found", `MCP 服务器不存在：${serverId}`);
			}
			const body: McpDeleteServerResponse = { deleted: true, id: serverId };
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 4 && parts[3] === "discover") {
			requireMethod(method, ["POST"]);
			const body: McpDiscoverToolsResponse = await discoverMcpServerTools(
				options.store,
				serverId,
				policy,
				{ fetchOptions },
			);
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 4 && parts[3] === "approve") {
			requireMethod(method, ["POST"]);
			const raw = await readJsonBody(req, options.maxJsonBodyBytes);
			if (
				!isJsonObject(raw) ||
				!Array.isArray(raw.tools) ||
				raw.tools.some((item) => typeof item !== "string")
			) {
				throw new HttpError(
					400,
					"bad_request",
					"请求体缺少字符串数组字段 tools",
				);
			}
			const mode: McpApproveToolsRequest["mode"] =
				raw.mode === "replace" ? "replace" : "merge";
			const body: McpApproveToolsResponse = approveMcpServerTools(
				options.store,
				serverId,
				raw.tools as string[],
				mode,
			);
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 4 && parts[3] === "call") {
			requireMethod(method, ["POST"]);
			const raw = await readJsonBody(req, options.maxJsonBodyBytes);
			if (!isJsonObject(raw) || typeof raw.toolName !== "string") {
				throw new HttpError(
					400,
					"bad_request",
					"请求体缺少字符串字段 toolName",
				);
			}
			if (raw.arguments !== undefined && !isJsonObject(raw.arguments)) {
				throw new HttpError(400, "bad_request", "arguments 必须是 JSON 对象");
			}
			const callReq: McpCallToolRequest = {
				toolName: raw.toolName,
				...(raw.arguments === undefined
					? {}
					: { arguments: raw.arguments as Record<string, unknown> }),
				...(typeof raw.timeoutMs === "number"
					? { timeoutMs: raw.timeoutMs }
					: {}),
			};
			const body: McpCallToolResponse = await callMcpServerTool(
				options.store,
				serverId,
				callReq,
				policy,
				{
					fetchOptions,
					onTrace: (trace) => {
						options.log(
							`[mcp-trace] server=${trace.serverId} tool=${trace.toolName} ok=${trace.ok} timedOut=${trace.timedOut} durationMs=${trace.durationMs}/${trace.timeoutMs}`,
						);
					},
				},
			);
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 4 && parts[3] === "resources") {
			requireMethod(method, ["GET"]);
			const body: McpListResourcesResponse = await listMcpServerResources(
				options.store,
				serverId,
				policy,
				{ fetchOptions },
			);
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 5 && parts[3] === "resources" && parts[4] === "read") {
			requireMethod(method, ["POST"]);
			const raw = await readJsonBody(req, options.maxJsonBodyBytes);
			if (!isJsonObject(raw) || typeof raw.uri !== "string") {
				throw new HttpError(400, "bad_request", "请求体缺少字符串字段 uri");
			}
			const body: McpReadResourceResponse = await readMcpServerResource(
				options.store,
				serverId,
				raw.uri,
				policy,
				{
					fetchOptions,
					...(typeof raw.timeoutMs === "number"
						? { timeoutMs: raw.timeoutMs }
						: {}),
				},
			);
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 4 && parts[3] === "prompts") {
			requireMethod(method, ["GET"]);
			const body: McpListPromptsResponse = await listMcpServerPrompts(
				options.store,
				serverId,
				policy,
				{ fetchOptions },
			);
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 5 && parts[3] === "prompts" && parts[4] === "get") {
			requireMethod(method, ["POST"]);
			const raw = await readJsonBody(req, options.maxJsonBodyBytes);
			if (!isJsonObject(raw) || typeof raw.name !== "string") {
				throw new HttpError(400, "bad_request", "请求体缺少字符串字段 name");
			}
			let promptArgs: Record<string, string> | undefined;
			if (raw.arguments !== undefined) {
				if (!isJsonObject(raw.arguments)) {
					throw new HttpError(
						400,
						"bad_request",
						"arguments 必须是字符串键值对象",
					);
				}
				promptArgs = {};
				for (const [k, v] of Object.entries(raw.arguments)) {
					if (typeof v !== "string") {
						throw new HttpError(
							400,
							"bad_request",
							`Prompt 参数 ${k} 必须是字符串`,
						);
					}
					promptArgs[k] = v;
				}
			}
			const promptReq: McpGetPromptRequest = {
				name: raw.name,
				...(promptArgs === undefined ? {} : { arguments: promptArgs }),
				...(typeof raw.timeoutMs === "number"
					? { timeoutMs: raw.timeoutMs }
					: {}),
			};
			const body: McpGetPromptResponse = await getMcpServerPrompt(
				options.store,
				serverId,
				promptReq,
				policy,
				{ fetchOptions },
			);
			sendJson(res, 200, body);
			return true;
		}

		if (parts.length === 4 && parts[3] === "sampling") {
			requireMethod(method, ["GET", "PUT"]);
			if (method === "GET") {
				const body: McpSamplingConfigResponse = {
					serverId,
					sampling: getMcpServerSamplingConfig(options.store, serverId),
				};
				sendJson(res, 200, body);
				return true;
			}
			const raw = await readJsonBody(req, options.maxJsonBodyBytes);
			if (!isJsonObject(raw)) {
				throw new HttpError(400, "bad_request", "请求体必须是 JSON 对象");
			}
			const patch: McpSamplingConfigPatchRequest = {
				...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
				...(typeof raw.maxTokensPerRequest === "number"
					? { maxTokensPerRequest: raw.maxTokensPerRequest }
					: {}),
				...(typeof raw.maxTotalTokens === "number"
					? { maxTotalTokens: raw.maxTotalTokens }
					: {}),
				...(typeof raw.maxRequests === "number"
					? { maxRequests: raw.maxRequests }
					: {}),
			};
			const body: McpSamplingConfigResponse = {
				serverId,
				sampling: configureMcpServerSampling(options.store, serverId, patch),
			};
			sendJson(res, 200, body);
			return true;
		}

		if (
			parts.length === 5 &&
			parts[3] === "sampling" &&
			parts[4] === "traces"
		) {
			requireMethod(method, ["GET"]);
			getMcpServerSamplingConfig(options.store, serverId);
			const body: McpSamplingTracesResponse = {
				serverId,
				traces: listMcpSamplingTraces(options.store, serverId),
			};
			sendJson(res, 200, body);
			return true;
		}

		return false;
	} catch (error) {
		mapMcpError(error);
	}
}
