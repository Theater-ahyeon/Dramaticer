/**
 * 标准 MCP 客户端与权限管理跨端协议（W4-A / I17 / I18 / G9）。
 */

export type McpTransportKind = "streamable-http" | "stdio";

export interface McpStdioTransportDto {
	readonly transport: "stdio";
	readonly command: string;
	readonly args?: readonly string[];
}

export interface McpHttpTransportDto {
	readonly transport: "streamable-http";
	readonly url: string;
	readonly headers?: Readonly<Record<string, string>>;
}

export type McpServerTransportDto = McpStdioTransportDto | McpHttpTransportDto;

export interface McpToolDefinitionDto {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface McpServerRecordDto {
	readonly id: string;
	readonly name: string;
	readonly transport: McpServerTransportDto;
	readonly enabled: boolean;
	readonly timeoutMs: number;
	readonly approvedTools: readonly string[];
	readonly discoveredTools: readonly McpToolDefinitionDto[];
	readonly lastDiscoveredAt: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface McpPolicySummaryDto {
	readonly isLoopbackDeployment: boolean;
	readonly allowStdio: boolean;
	readonly requireHttpAllowlist: boolean;
	readonly httpAllowlist: readonly string[];
}

export interface McpRegisterServerRequest {
	readonly id?: string;
	readonly name: string;
	readonly transport: McpServerTransportDto;
	readonly enabled?: boolean;
	readonly timeoutMs?: number;
}

export interface McpServersListResponse {
	readonly servers: readonly McpServerRecordDto[];
	readonly policy: McpPolicySummaryDto;
}

export interface McpServerResponse {
	readonly server: McpServerRecordDto;
}

export interface McpDeleteServerResponse {
	readonly deleted: boolean;
	readonly id: string;
}

export interface McpDiscoverToolsResponse {
	readonly server: McpServerRecordDto;
	readonly tools: readonly McpToolDefinitionDto[];
	readonly serverInfo?: {
		readonly name?: string;
		readonly version?: string;
	};
}

export interface McpApproveToolsRequest {
	readonly tools: readonly string[];
	readonly mode?: "merge" | "replace";
}

export interface McpApproveToolsResponse {
	readonly server: McpServerRecordDto;
	readonly approvedTools: readonly string[];
}

export interface McpCallToolRequest {
	readonly toolName: string;
	readonly arguments?: Readonly<Record<string, unknown>>;
	readonly timeoutMs?: number;
}

export interface McpToolContentItemDto {
	readonly type: string;
	readonly text?: string;
	readonly data?: string;
	readonly mimeType?: string;
}

export interface McpToolCallTraceDto {
	readonly serverId: string;
	readonly toolName: string;
	readonly transport: McpTransportKind;
	readonly durationMs: number;
	readonly timeoutMs: number;
	readonly timedOut: boolean;
	readonly ok: boolean;
	readonly error?: string;
}

export interface McpCallToolResponse {
	readonly serverId: string;
	readonly toolName: string;
	readonly isError: boolean;
	readonly content: readonly McpToolContentItemDto[];
	readonly structuredContent?: unknown;
	readonly trace: McpToolCallTraceDto;
}

export interface McpPermissionManifestDto {
	readonly serverId: string;
	readonly serverName: string;
	readonly toolName: string;
	readonly description: string;
	readonly approvedTools: readonly string[];
	readonly requiredPermission: string;
}
