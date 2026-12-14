import { randomUUID } from "node:crypto";
import {
	type JsonValue,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type { McpInvocationTraceDto } from "@dramaticer/protocol";
import type { McpInvocationTrace } from "./types.js";

export const MCP_INVOCATION_TRACES_KV_KEY = "mcp_invocation_traces";
const MAX_TRACES = 200;

function parseTrace(raw: unknown): McpInvocationTrace | null {
	if (
		!isJsonObject(raw) ||
		typeof raw.id !== "string" ||
		typeof raw.serverId !== "string" ||
		typeof raw.timestamp !== "string" ||
		typeof raw.operation !== "string" ||
		typeof raw.durationMs !== "number" ||
		(raw.primitive !== "tools" &&
			raw.primitive !== "resources" &&
			raw.primitive !== "prompts" &&
			raw.primitive !== "sampling" &&
			raw.primitive !== "connection") ||
		(raw.status !== "ok" && raw.status !== "denied" && raw.status !== "error")
	) {
		return null;
	}
	return {
		id: raw.id,
		serverId: raw.serverId,
		timestamp: raw.timestamp,
		primitive: raw.primitive,
		operation: raw.operation,
		status: raw.status,
		durationMs: raw.durationMs,
		...(typeof raw.error === "string" ? { error: raw.error } : {}),
	};
}

function readTraceMap(store: StoryStore): Record<string, McpInvocationTrace[]> {
	const raw = store.getAppValue(MCP_INVOCATION_TRACES_KV_KEY);
	if (!isJsonObject(raw)) return {};
	const map: Record<string, McpInvocationTrace[]> = {};
	for (const [serverId, entries] of Object.entries(raw)) {
		if (!Array.isArray(entries)) continue;
		map[serverId] = entries
			.map(parseTrace)
			.filter((entry): entry is McpInvocationTrace => entry !== null);
	}
	return map;
}

/** 所有平台调用统一记账；拒绝与失败同样保留，供诊断与安全审计查询。 */
export function recordMcpInvocationTrace(
	store: StoryStore,
	input: Omit<McpInvocationTraceDto, "id" | "timestamp">,
): McpInvocationTrace {
	const entry: McpInvocationTrace = {
		...input,
		id: `mcp_${randomUUID()}`,
		timestamp: new Date().toISOString(),
	};
	const map = readTraceMap(store);
	const previous = map[entry.serverId] ?? [];
	const next = {
		...map,
		[entry.serverId]: [...previous, entry].slice(-MAX_TRACES),
	};
	store.setAppValue(
		MCP_INVOCATION_TRACES_KV_KEY,
		JSON.parse(JSON.stringify(next)) as JsonValue,
	);
	return entry;
}

export function recordMcpDeniedInvocation(
	store: StoryStore,
	serverId: string,
	primitive: McpInvocationTrace["primitive"],
	operation: string,
	error: string,
): void {
	recordMcpInvocationTrace(store, {
		serverId,
		primitive,
		operation,
		status: "denied",
		durationMs: 0,
		error,
	});
}

export function listMcpInvocationTraces(
	store: StoryStore,
	serverId: string,
	limit = 50,
): readonly McpInvocationTrace[] {
	const entries = readTraceMap(store)[serverId] ?? [];
	return entries.slice(-Math.max(1, Math.min(MAX_TRACES, limit)));
}
