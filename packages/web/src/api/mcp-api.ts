import type {
	McpApproveToolsRequest,
	McpApproveToolsResponse,
	McpCallToolRequest,
	McpCallToolResponse,
	McpDeleteServerResponse,
	McpDiscoverToolsResponse,
	McpRegisterServerRequest,
	McpServerResponse,
	McpServersListResponse,
} from "@dramaticer/protocol";
import { type ApiClientOptions, HttpTransport } from "./http";

const enc = (value: string) => encodeURIComponent(value);

/** MCP 工具服务注册、健康探测与授权 API（复用 @dramaticer/protocol 权威 DTO，严守 G9）。 */
export function createMcpApi(http: HttpTransport) {
	return {
		async listServers(): Promise<McpServersListResponse> {
			return http.json<McpServersListResponse>("GET", "/api/mcp/servers");
		},

		async registerServer(
			request: McpRegisterServerRequest,
		): Promise<McpServerResponse> {
			return http.json<McpServerResponse>("POST", "/api/mcp/servers", request);
		},

		async deleteServer(serverId: string): Promise<McpDeleteServerResponse> {
			return http.json<McpDeleteServerResponse>(
				"DELETE",
				`/api/mcp/servers/${enc(serverId)}`,
			);
		},

		async discoverTools(serverId: string): Promise<McpDiscoverToolsResponse> {
			return http.json<McpDiscoverToolsResponse>(
				"POST",
				`/api/mcp/servers/${enc(serverId)}/discover`,
			);
		},

		async approveTools(
			serverId: string,
			request: McpApproveToolsRequest,
		): Promise<McpApproveToolsResponse> {
			return http.json<McpApproveToolsResponse>(
				"POST",
				`/api/mcp/servers/${enc(serverId)}/approve`,
				request,
			);
		},

		async callTool(
			serverId: string,
			request: McpCallToolRequest,
		): Promise<McpCallToolResponse> {
			return http.json<McpCallToolResponse>(
				"POST",
				`/api/mcp/servers/${enc(serverId)}/call`,
				request,
			);
		},
	};
}

export type McpApi = ReturnType<typeof createMcpApi>;

export function createMcpClient(options: ApiClientOptions = {}): McpApi {
	return createMcpApi(new HttpTransport(options));
}

export const mcpApi: McpApi = createMcpClient();
