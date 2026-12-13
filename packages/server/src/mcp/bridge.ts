import {
	type ExternalToolBridge,
	type ExternalToolDescriptor,
	type ExternalToolInvocationInput,
	type ExternalToolInvocationResult,
	type JsonObject,
	type StoryStore,
	isJsonObject,
	registerStoreExternalToolBridge,
} from "@dramaticer/core";
import type {
	McpServerRecordDto,
	McpToolCallTraceDto,
} from "@dramaticer/protocol";
import type { McpPolicy } from "../mcp-policy.js";
import { callMcpServerTool } from "./platform.js";
import { listRegisteredMcpServers } from "./registry.js";
import { type McpOperationOptions, McpToolTimeoutError } from "./types.js";

function sanitizeToolToken(value: string): string {
	return value.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "x";
}

export function formatExposedMcpToolName(
	serverId: string,
	toolName: string,
): string {
	return `mcp__${sanitizeToolToken(serverId)}__${sanitizeToolToken(toolName)}`;
}

/**
 * 构造对接 `@dramaticer/core` 领域中性 `ExternalToolBridge` 的 MCP 桥接器：
 * 仅暴露已启用服务器中经玩家逐项显式授权（`approvedTools`）的工具，
 * 调用时走官方 SDK + I17 超时熔断 + Trace 回报。
 */
export function createMcpExternalToolBridge(
	store: StoryStore,
	policy: McpPolicy,
	options: McpOperationOptions & {
		readonly onToolTrace?: (trace: McpToolCallTraceDto) => void;
	} = {},
): ExternalToolBridge {
	const resolveMapping = (): Map<
		string,
		{ readonly server: McpServerRecordDto; readonly toolName: string }
	> => {
		const map = new Map<
			string,
			{ readonly server: McpServerRecordDto; readonly toolName: string }
		>();
		for (const server of listRegisteredMcpServers(store)) {
			if (!server.enabled) continue;
			for (const toolName of server.approvedTools) {
				const exposed = formatExposedMcpToolName(server.id, toolName);
				if (!map.has(exposed)) {
					map.set(exposed, { server, toolName });
				}
			}
		}
		return map;
	};

	return {
		listTools(): readonly ExternalToolDescriptor[] {
			const mapping = resolveMapping();
			const descriptors: ExternalToolDescriptor[] = [];
			for (const [exposedName, { server, toolName }] of mapping) {
				const discovered = server.discoveredTools.find(
					(t) => t.name === toolName,
				);
				const schema =
					discovered !== undefined && isJsonObject(discovered.inputSchema)
						? (discovered.inputSchema as JsonObject)
						: undefined;
				descriptors.push({
					name: exposedName,
					description:
						discovered?.description || `外部工具 ${server.name}/${toolName}`,
					...(schema === undefined ? {} : { parameters: schema }),
					sourceId: server.id,
					sourceLabel: server.name,
					timeoutMs: server.timeoutMs,
					progressLabel: `调用 MCP 工具（${server.name}）……`,
				});
			}
			return descriptors;
		},

		async callTool(
			input: ExternalToolInvocationInput,
		): Promise<ExternalToolInvocationResult> {
			const target = resolveMapping().get(input.toolName);
			if (target === undefined) {
				return {
					content: "",
					isError: true,
					error: `未找到已授权的 MCP 工具：${input.toolName}`,
				};
			}
			try {
				const res = await callMcpServerTool(
					store,
					target.server.id,
					{
						toolName: target.toolName,
						arguments: input.args,
						timeoutMs: input.timeoutMs,
					},
					policy,
					{ ...options, onTrace: options.onToolTrace },
				);
				const textParts = res.content
					.map((item) =>
						item.text !== undefined
							? item.text
							: item.data !== undefined
								? `[${item.type}:${item.mimeType ?? "binary"}]`
								: "",
					)
					.filter((part) => part.length > 0);
				const content =
					textParts.length > 0
						? textParts.join("\n")
						: res.structuredContent !== undefined
							? JSON.stringify(res.structuredContent)
							: "";
				return {
					content,
					isError: res.isError,
					...(res.isError ? { error: content || "MCP 工具执行失败" } : {}),
					durationMs: res.trace.durationMs,
				};
			} catch (error) {
				if (error instanceof McpToolTimeoutError) {
					return {
						content: "",
						isError: true,
						timedOut: true,
						error: error.message,
						durationMs: error.trace.durationMs,
					};
				}
				return {
					content: "",
					isError: true,
					error: error instanceof Error ? error.message : String(error),
				};
			}
		},
	};
}

/** 将 MCP 外部工具桥绑定到指定 `StoryStore`，供深度/规划回合自动接通已授权工具。 */
export function bindMcpExternalToolBridge(
	store: StoryStore,
	policy: McpPolicy,
	options: McpOperationOptions & {
		readonly onToolTrace?: (trace: McpToolCallTraceDto) => void;
	} = {},
): ExternalToolBridge {
	const bridge = createMcpExternalToolBridge(store, policy, options);
	registerStoreExternalToolBridge(store, bridge);
	return bridge;
}
