import { randomUUID } from "node:crypto";
import {
	type JsonValue,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type {
	McpApproveToolsResponse,
	McpRegisterServerRequest,
	McpServerRecordDto,
	McpServerTransportDto,
	McpToolDefinitionDto,
} from "@dramaticer/protocol";
import {
	type McpPolicy,
	McpPolicyError,
	type McpServerTransportConfig,
	assertMcpServerConfigAllowed,
} from "../mcp-policy.js";
import { OutboundFetchBlockedError } from "../safe-outbound-fetch.js";
import { recordMcpInvocationTrace } from "./trace.js";
import {
	DEFAULT_MCP_TOOL_TIMEOUT_MS,
	DEFAULT_SAMPLING_MAX_REQUESTS,
	DEFAULT_SAMPLING_MAX_TOKENS_PER_REQUEST,
	DEFAULT_SAMPLING_MAX_TOTAL_TOKENS,
	HARD_CAP_SAMPLING_TOKENS_PER_REQUEST,
	MAX_STORED_SAMPLING_TRACES,
	MCP_SAMPLING_CONFIG_KV_KEY,
	MCP_SAMPLING_TRACES_KV_KEY,
	MCP_SERVERS_KV_KEY,
	McpClientError,
	type McpHttpFetchExtraOptions,
	type McpSamplingConfigPatch,
	type McpSamplingPolicyConfig,
	type McpSamplingTraceEntry,
} from "./types.js";

export function clampMcpTimeout(raw: number | undefined): number {
	if (raw === undefined) return DEFAULT_MCP_TOOL_TIMEOUT_MS;
	if (!Number.isFinite(raw) || raw < 50) {
		throw new McpClientError("MCP 超时预算须在 50..60000ms", 400);
	}
	return Math.min(60_000, Math.floor(raw));
}

export function parseMcpTools(raw: unknown): McpToolDefinitionDto[] {
	if (!Array.isArray(raw)) return [];
	const out: McpToolDefinitionDto[] = [];
	for (const it of raw) {
		if (!isJsonObject(it) || typeof it.name !== "string") continue;
		out.push({
			name: it.name,
			description: typeof it.description === "string" ? it.description : "",
			inputSchema: isJsonObject(it.inputSchema) ? it.inputSchema : {},
		});
	}
	return out;
}

function parseTransport(raw: unknown): McpServerTransportDto | null {
	if (!isJsonObject(raw)) return null;
	if (raw.transport === "stdio" && typeof raw.command === "string") {
		const command = raw.command.trim();
		if (!command) return null;
		const args = Array.isArray(raw.args)
			? raw.args.filter((x): x is string => typeof x === "string")
			: undefined;
		return args
			? { transport: "stdio", command, args }
			: { transport: "stdio", command };
	}
	if (raw.transport === "streamable-http" && typeof raw.url === "string") {
		const url = raw.url.trim();
		if (!url) return null;
		const headers: Record<string, string> = {};
		if (isJsonObject(raw.headers)) {
			for (const [k, v] of Object.entries(raw.headers)) {
				if (typeof v === "string") headers[k] = v;
			}
		}
		return Object.keys(headers).length > 0
			? { transport: "streamable-http", url, headers }
			: { transport: "streamable-http", url };
	}
	return null;
}

export function toMcpPolicyConfig(
	t: McpServerTransportDto,
): McpServerTransportConfig {
	if (t.transport === "streamable-http") {
		return { transport: "streamable-http", url: t.url };
	}
	return t.args
		? { transport: "stdio", command: t.command, args: t.args }
		: { transport: "stdio", command: t.command };
}

function parseServer(v: unknown): McpServerRecordDto | null {
	if (
		!isJsonObject(v) ||
		typeof v.id !== "string" ||
		typeof v.name !== "string"
	) {
		return null;
	}
	const transport = parseTransport(v.transport);
	if (!transport) return null;
	const now = new Date().toISOString();
	return {
		id: v.id,
		name: v.name,
		transport,
		enabled: v.enabled !== false,
		timeoutMs:
			typeof v.timeoutMs === "number" && Number.isFinite(v.timeoutMs)
				? v.timeoutMs
				: DEFAULT_MCP_TOOL_TIMEOUT_MS,
		approvedTools: Array.isArray(v.approvedTools)
			? v.approvedTools.filter((t): t is string => typeof t === "string")
			: [],
		discoveredTools: parseMcpTools(v.discoveredTools),
		lastDiscoveredAt:
			typeof v.lastDiscoveredAt === "string" ? v.lastDiscoveredAt : null,
		createdAt: typeof v.createdAt === "string" ? v.createdAt : now,
		updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : now,
	};
}

export function listRegisteredMcpServers(
	store: StoryStore,
): McpServerRecordDto[] {
	const raw = store.getAppValue(MCP_SERVERS_KV_KEY);
	return Array.isArray(raw)
		? raw.map(parseServer).filter((s): s is McpServerRecordDto => s !== null)
		: [];
}

export function saveRegisteredMcpServers(
	store: StoryStore,
	servers: readonly McpServerRecordDto[],
): void {
	store.setAppValue(
		MCP_SERVERS_KV_KEY,
		JSON.parse(JSON.stringify(servers)) as JsonValue,
	);
}

export function getRegisteredMcpServer(
	store: StoryStore,
	id: string,
): McpServerRecordDto | null {
	return listRegisteredMcpServers(store).find((s) => s.id === id) ?? null;
}

export function requireRegisteredMcpServer(
	store: StoryStore,
	id: string,
): {
	readonly servers: McpServerRecordDto[];
	readonly idx: number;
	readonly server: McpServerRecordDto;
} {
	const servers = listRegisteredMcpServers(store);
	const idx = servers.findIndex((s) => s.id === id);
	const server = idx >= 0 ? servers[idx] : undefined;
	if (!server) throw new McpClientError(`MCP 服务器不存在：${id}`, 404);
	return { servers, idx, server };
}

export function deleteRegisteredMcpServer(
	store: StoryStore,
	id: string,
): boolean {
	const servers = listRegisteredMcpServers(store);
	const next = servers.filter((s) => s.id !== id);
	if (next.length === servers.length) return false;
	saveRegisteredMcpServers(store, next);
	const configs = readSamplingConfigMap(store);
	if (Object.hasOwn(configs, id)) {
		const copy = { ...configs };
		delete copy[id];
		saveSamplingConfigMap(store, copy);
	}
	return true;
}

export async function registerMcpServer(
	store: StoryStore,
	input: McpRegisterServerRequest,
	policy: McpPolicy,
	fetchOptions: McpHttpFetchExtraOptions = {},
): Promise<McpServerRecordDto> {
	const name = input.name.trim();
	if (!name) throw new McpClientError("MCP 服务器名称不能为空", 400);
	const transport = parseTransport(input.transport);
	if (!transport) throw new McpClientError("MCP transport 配置不合法", 400);
	const timeoutMs = clampMcpTimeout(input.timeoutMs);
	const startedAt = Date.now();
	const traceServerId = input.id?.trim() || "unregistered";
	try {
		await assertMcpServerConfigAllowed(
			toMcpPolicyConfig(transport),
			policy,
			fetchOptions,
		);
	} catch (error) {
		recordMcpInvocationTrace(store, {
			serverId: traceServerId,
			primitive: "connection",
			operation: "register",
			status:
				error instanceof McpPolicyError ||
				error instanceof OutboundFetchBlockedError
					? "denied"
					: "error",
			durationMs: Math.max(0, Date.now() - startedAt),
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	}
	const now = new Date().toISOString();
	const servers = listRegisteredMcpServers(store);
	const id = input.id?.trim() || `mcp_${randomUUID()}`;
	const idx = servers.findIndex((s) => s.id === id);
	const prev = idx >= 0 ? servers[idx] : undefined;
	const keep =
		prev !== undefined &&
		JSON.stringify(prev.transport) === JSON.stringify(transport);
	const rec: McpServerRecordDto = {
		id,
		name,
		transport,
		enabled: input.enabled ?? prev?.enabled ?? true,
		timeoutMs,
		approvedTools: keep ? prev.approvedTools : [],
		discoveredTools: keep ? prev.discoveredTools : [],
		lastDiscoveredAt: keep ? prev.lastDiscoveredAt : null,
		createdAt: prev?.createdAt ?? now,
		updatedAt: now,
	};
	saveRegisteredMcpServers(
		store,
		idx >= 0 ? servers.map((s, i) => (i === idx ? rec : s)) : [...servers, rec],
	);
	recordMcpInvocationTrace(store, {
		serverId: id,
		primitive: "connection",
		operation: "register",
		status: "ok",
		durationMs: Math.max(0, Date.now() - startedAt),
	});
	return rec;
}

export function approveMcpServerTools(
	store: StoryStore,
	id: string,
	tools: readonly string[],
	mode: "merge" | "replace" = "merge",
): McpApproveToolsResponse {
	const { servers, idx, server: prev } = requireRegisteredMcpServer(store, id);
	const clean = tools.map((t) => t.trim()).filter(Boolean);
	const approvedTools = [
		...new Set(mode === "replace" ? clean : [...prev.approvedTools, ...clean]),
	].sort();
	const updated: McpServerRecordDto = {
		...prev,
		approvedTools,
		updatedAt: new Date().toISOString(),
	};
	recordMcpInvocationTrace(store, {
		serverId: id,
		primitive: "tools",
		operation: "approve",
		status: "ok",
		durationMs: 0,
	});
	saveRegisteredMcpServers(
		store,
		servers.map((s, i) => (i === idx ? updated : s)),
	);
	return { server: updated, approvedTools };
}

export function defaultMcpSamplingConfig(): McpSamplingPolicyConfig {
	return {
		enabled: false,
		maxTokensPerRequest: DEFAULT_SAMPLING_MAX_TOKENS_PER_REQUEST,
		maxTotalTokens: DEFAULT_SAMPLING_MAX_TOTAL_TOKENS,
		maxRequests: DEFAULT_SAMPLING_MAX_REQUESTS,
		updatedAt: "",
	};
}

function parseSamplingConfig(raw: unknown): McpSamplingPolicyConfig {
	const fallback = defaultMcpSamplingConfig();
	if (!isJsonObject(raw)) return fallback;
	const maxTokensPerRequest =
		typeof raw.maxTokensPerRequest === "number" &&
		Number.isInteger(raw.maxTokensPerRequest) &&
		raw.maxTokensPerRequest >= 1
			? Math.min(HARD_CAP_SAMPLING_TOKENS_PER_REQUEST, raw.maxTokensPerRequest)
			: fallback.maxTokensPerRequest;
	const maxTotalTokens =
		typeof raw.maxTotalTokens === "number" &&
		Number.isInteger(raw.maxTotalTokens) &&
		raw.maxTotalTokens >= 1
			? raw.maxTotalTokens
			: fallback.maxTotalTokens;
	const maxRequests =
		typeof raw.maxRequests === "number" &&
		Number.isInteger(raw.maxRequests) &&
		raw.maxRequests >= 1
			? raw.maxRequests
			: fallback.maxRequests;
	return {
		enabled: raw.enabled === true,
		maxTokensPerRequest,
		maxTotalTokens,
		maxRequests,
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
	};
}

function readSamplingConfigMap(
	store: StoryStore,
): Record<string, McpSamplingPolicyConfig> {
	const raw = store.getAppValue(MCP_SAMPLING_CONFIG_KV_KEY);
	if (!isJsonObject(raw)) return {};
	const out: Record<string, McpSamplingPolicyConfig> = {};
	for (const [k, v] of Object.entries(raw)) {
		out[k] = parseSamplingConfig(v);
	}
	return out;
}

function saveSamplingConfigMap(
	store: StoryStore,
	map: Readonly<Record<string, McpSamplingPolicyConfig>>,
): void {
	store.setAppValue(
		MCP_SAMPLING_CONFIG_KV_KEY,
		JSON.parse(JSON.stringify(map)) as JsonValue,
	);
}

/** 读取指定 MCP 服务器的 Sampling 配置（默认关闭，必带 Token 预算墙）。 */
export function getMcpServerSamplingConfig(
	store: StoryStore,
	id: string,
): McpSamplingPolicyConfig {
	requireRegisteredMcpServer(store, id);
	const map = readSamplingConfigMap(store);
	return map[id] ?? defaultMcpSamplingConfig();
}

function assertBudgetInt(
	value: number | undefined,
	label: string,
	min: number,
	max: number,
	fallback: number,
): number {
	if (value === undefined) return fallback;
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new McpClientError(`${label} 必须是 ${min}..${max} 之间的整数`, 400);
	}
	return value;
}

/** 更新指定 MCP 服务器的 Sampling 开关与 Token 预算墙。 */
export function configureMcpServerSampling(
	store: StoryStore,
	id: string,
	patch: McpSamplingConfigPatch,
): McpSamplingPolicyConfig {
	requireRegisteredMcpServer(store, id);
	const map = readSamplingConfigMap(store);
	const prev = map[id] ?? defaultMcpSamplingConfig();
	const maxTokensPerRequest = assertBudgetInt(
		patch.maxTokensPerRequest,
		"maxTokensPerRequest",
		16,
		HARD_CAP_SAMPLING_TOKENS_PER_REQUEST,
		prev.maxTokensPerRequest,
	);
	const maxTotalTokens = assertBudgetInt(
		patch.maxTotalTokens,
		"maxTotalTokens",
		16,
		200_000,
		prev.maxTotalTokens,
	);
	const maxRequests = assertBudgetInt(
		patch.maxRequests,
		"maxRequests",
		1,
		100,
		prev.maxRequests,
	);
	const next: McpSamplingPolicyConfig = {
		enabled: patch.enabled ?? prev.enabled,
		maxTokensPerRequest,
		maxTotalTokens,
		maxRequests,
		updatedAt: new Date().toISOString(),
	};
	saveSamplingConfigMap(store, { ...map, [id]: next });
	recordMcpInvocationTrace(store, {
		serverId: id,
		primitive: "sampling",
		operation: "configure",
		status: "ok",
		durationMs: 0,
	});
	return next;
}

function parseSamplingTraceEntry(raw: unknown): McpSamplingTraceEntry | null {
	if (
		!isJsonObject(raw) ||
		typeof raw.id !== "string" ||
		typeof raw.serverId !== "string" ||
		typeof raw.timestamp !== "string" ||
		typeof raw.status !== "string"
	) {
		return null;
	}
	const status =
		raw.status === "ok" ||
		raw.status === "denied" ||
		raw.status === "budget_exceeded" ||
		raw.status === "error"
			? raw.status
			: "error";
	return {
		id: raw.id,
		serverId: raw.serverId,
		timestamp: raw.timestamp,
		status,
		requestedMaxTokens:
			typeof raw.requestedMaxTokens === "number" ? raw.requestedMaxTokens : 0,
		estimatedPromptTokens:
			typeof raw.estimatedPromptTokens === "number"
				? raw.estimatedPromptTokens
				: 0,
		completionTokens:
			typeof raw.completionTokens === "number" ? raw.completionTokens : 0,
		totalTokens: typeof raw.totalTokens === "number" ? raw.totalTokens : 0,
		cumulativeTokens:
			typeof raw.cumulativeTokens === "number" ? raw.cumulativeTokens : 0,
		budgetLimitTokens:
			typeof raw.budgetLimitTokens === "number" ? raw.budgetLimitTokens : 0,
		requestCount: typeof raw.requestCount === "number" ? raw.requestCount : 0,
		maxRequests: typeof raw.maxRequests === "number" ? raw.maxRequests : 0,
		durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
		...(typeof raw.model === "string" ? { model: raw.model } : {}),
		...(typeof raw.reason === "string" ? { reason: raw.reason } : {}),
	};
}

function readSamplingTraceMap(
	store: StoryStore,
): Record<string, McpSamplingTraceEntry[]> {
	const raw = store.getAppValue(MCP_SAMPLING_TRACES_KV_KEY);
	if (!isJsonObject(raw)) return {};
	const out: Record<string, McpSamplingTraceEntry[]> = {};
	for (const [k, v] of Object.entries(raw)) {
		if (!Array.isArray(v)) continue;
		out[k] = v
			.map(parseSamplingTraceEntry)
			.filter((item): item is McpSamplingTraceEntry => item !== null);
	}
	return out;
}

export function listMcpSamplingTraces(
	store: StoryStore,
	serverId: string,
	limit = 50,
): readonly McpSamplingTraceEntry[] {
	const map = readSamplingTraceMap(store);
	const list = map[serverId] ?? [];
	const bounded = Math.max(1, Math.min(MAX_STORED_SAMPLING_TRACES, limit));
	return list.slice(-bounded);
}

export function recordMcpSamplingTrace(
	store: StoryStore,
	entry: McpSamplingTraceEntry,
): void {
	const map = readSamplingTraceMap(store);
	const prev = map[entry.serverId] ?? [];
	const next = [...prev, entry].slice(-MAX_STORED_SAMPLING_TRACES);
	store.setAppValue(
		MCP_SAMPLING_TRACES_KV_KEY,
		JSON.parse(JSON.stringify({ ...map, [entry.serverId]: next })) as JsonValue,
	);
}
