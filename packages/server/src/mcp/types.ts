import type {
	McpGetPromptRequest,
	McpGetPromptResponse,
	McpInvocationPrimitiveDto,
	McpInvocationTraceDto,
	McpListPromptsResponse,
	McpListResourcesResponse,
	McpPermissionManifestDto,
	McpPromptArgumentDefinitionDto,
	McpPromptDefinitionDto,
	McpPromptMessageItemDto,
	McpReadResourceResponse,
	McpResourceContentItemDto,
	McpResourceDefinitionDto,
	McpResourceTemplateDefinitionDto,
	McpSamplingConfigPatchRequest,
	McpSamplingConfigResponse,
	McpSamplingPolicyConfigDto,
	McpSamplingTraceEntryDto,
	McpSamplingTraceStatusDto,
	McpSamplingTracesResponse,
	McpServerRecordDto,
	McpToolCallTraceDto,
} from "@dramaticer/protocol";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { SafeOutboundFetchOptions } from "../safe-outbound-fetch.js";

export type {
	McpGetPromptRequest,
	McpInvocationPrimitiveDto,
	McpInvocationTraceDto,
	McpGetPromptResponse,
	McpListPromptsResponse,
	McpListResourcesResponse,
	McpReadResourceResponse,
	McpSamplingConfigResponse,
	McpSamplingTracesResponse,
};

export type McpResourceDefinition = McpResourceDefinitionDto;
export type McpResourceTemplateDefinition = McpResourceTemplateDefinitionDto;
export type McpResourceContentItem = McpResourceContentItemDto;
export type McpPromptArgumentDefinition = McpPromptArgumentDefinitionDto;
export type McpPromptDefinition = McpPromptDefinitionDto;
export type McpPromptMessageItem = McpPromptMessageItemDto;
export type McpSamplingPolicyConfig = McpSamplingPolicyConfigDto;
export type McpSamplingConfigPatch = McpSamplingConfigPatchRequest;
export type McpInvocationPrimitive = McpInvocationPrimitiveDto;
export type McpInvocationTrace = McpInvocationTraceDto;
export type McpSamplingTraceStatus = McpSamplingTraceStatusDto;
export type McpSamplingTraceEntry = McpSamplingTraceEntryDto;

export const MCP_SERVERS_KV_KEY = "mcp_servers";
export const MCP_SAMPLING_CONFIG_KV_KEY = "mcp_sampling_configs";
export const MCP_SAMPLING_TRACES_KV_KEY = "mcp_sampling_traces";

export const DEFAULT_MCP_TOOL_TIMEOUT_MS = 5_000;
export const DEFAULT_SAMPLING_MAX_TOKENS_PER_REQUEST = 512;
export const DEFAULT_SAMPLING_MAX_TOTAL_TOKENS = 2_048;
export const DEFAULT_SAMPLING_MAX_REQUESTS = 10;
export const HARD_CAP_SAMPLING_TOKENS_PER_REQUEST = 4_096;
export const MAX_STORED_SAMPLING_TRACES = 100;

export type McpHttpFetchExtraOptions = Omit<
	SafeOutboundFetchOptions,
	"allowPrivateNetworks" | "allowedHosts"
>;

export class McpToolApprovalError extends Error {
	readonly code = "mcp_tool_not_approved";
	readonly statusCode = 403;
	constructor(readonly manifest: McpPermissionManifestDto) {
		super(`MCP 工具「${manifest.toolName}」未获显式授权，拒绝调用`);
		this.name = "McpToolApprovalError";
	}
}

export class McpToolTimeoutError extends Error {
	readonly code = "mcp_tool_timeout";
	readonly statusCode = 504;
	constructor(readonly trace: McpToolCallTraceDto) {
		super(`MCP 工具「${trace.toolName}」超时（${trace.timeoutMs}ms）`);
		this.name = "McpToolTimeoutError";
	}
}

export class McpClientError extends Error {
	readonly code = "mcp_client_error";
	constructor(
		message: string,
		readonly statusCode = 502,
	) {
		super(message);
		this.name = "McpClientError";
	}
}

export class McpSamplingDeniedError extends Error {
	readonly code = "mcp_sampling_disabled";
	readonly statusCode = 403;
	constructor(readonly trace: McpSamplingTraceEntry) {
		super(
			trace.reason ??
				`MCP 服务器「${trace.serverId}」未启用 Sampling（默认关闭），已拒绝采样请求`,
		);
		this.name = "McpSamplingDeniedError";
	}
}

export class McpSamplingBudgetExceededError extends Error {
	readonly code = "mcp_sampling_budget_exceeded";
	readonly statusCode = 429;
	constructor(readonly trace: McpSamplingTraceEntry) {
		super(
			trace.reason ??
				`MCP Sampling 超过 Token 预算墙（${trace.cumulativeTokens}/${trace.budgetLimitTokens}）`,
		);
		this.name = "McpSamplingBudgetExceededError";
	}
}

export interface McpSamplingMessageInput {
	readonly role: "user" | "assistant";
	readonly text: string;
}

export interface McpSamplingRequestPayload {
	readonly serverId: string;
	readonly messages: readonly McpSamplingMessageInput[];
	readonly systemPrompt?: string;
	readonly maxTokens: number;
	readonly temperature?: number;
	readonly stopSequences?: readonly string[];
}

export interface McpSamplingResponderResult {
	readonly text: string;
	readonly model: string;
	readonly stopReason?: string;
	readonly promptTokens?: number;
	readonly completionTokens?: number;
}

export type McpSamplingResponder = (
	request: McpSamplingRequestPayload,
) => Promise<McpSamplingResponderResult>;

export type McpTransportFactory = (
	server: McpServerRecordDto,
	timeoutMs: number,
) => Transport | Promise<Transport>;

export interface McpOperationOptions {
	readonly invocation?: {
		readonly primitive: McpInvocationPrimitive;
		readonly operation: string;
	};
	readonly fetchOptions?: McpHttpFetchExtraOptions;
	readonly timeoutMs?: number;
	readonly samplingResponder?: McpSamplingResponder;
	readonly onSamplingTrace?: (trace: McpSamplingTraceEntry) => void;
	readonly transportFactory?: McpTransportFactory;
	readonly preferSse?: boolean;
}
