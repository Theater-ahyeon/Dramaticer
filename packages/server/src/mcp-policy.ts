import { isIP } from "node:net";
import {
	type SafeOutboundFetchOptions,
	safeOutboundFetch,
	validateOutboundUrl,
} from "./safe-outbound-fetch.js";

/**
 * 服务端 MCP 传输与公网安全策略（W1-S / D13 / I18）：
 * - 非回环自托管部署默认硬禁 `stdio` 本地子进程 MCP（防命令执行 RCE）；
 * - 非回环部署仅允许命中管理员白名单且通过 `safeOutboundFetch` 的 Streamable HTTP MCP。
 */

export const MCP_HTTP_ALLOWLIST_ENV = "DRAMATICER_MCP_HTTP_ALLOWLIST";
export const MCP_DISABLE_STDIO_ENV = "DRAMATICER_DISABLE_STDIO_MCP";

export type McpServerTransportConfig =
	| {
			readonly transport: "stdio";
			readonly command: string;
			readonly args?: readonly string[];
	  }
	| {
			readonly transport: "streamable-http";
			readonly url: string;
	  };

export interface McpPolicy {
	readonly serverHost: string;
	readonly isLoopbackDeployment: boolean;
	readonly allowStdio: boolean;
	readonly requireHttpAllowlist: boolean;
	readonly httpAllowlist: readonly string[];
}

export class McpPolicyError extends Error {
	readonly code = "mcp_policy_denied";
	readonly statusCode = 403;

	constructor(message: string) {
		super(message);
		this.name = "McpPolicyError";
	}
}

/** 严格判定监听地址是否属于本机回环；0.0.0.0 / :: / 局域网与公网地址均返回 false。 */
export function isLoopbackBindHost(host: string): boolean {
	const raw = host.trim().toLowerCase();
	const clean =
		raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
	if (clean === "localhost") return true;
	const version = isIP(clean);
	if (version === 4) return clean.startsWith("127.");
	return version === 6 && clean === "::1";
}

function parseAllowlist(raw: string | undefined): readonly string[] {
	if (raw === undefined || raw.trim().length === 0) return [];
	return raw
		.split(",")
		.map((entry) => entry.trim().toLowerCase())
		.filter((entry) => entry.length > 0);
}

export function resolveMcpPolicy(
	options: {
		readonly serverHost?: string;
		readonly env?: NodeJS.ProcessEnv;
		readonly httpAllowlist?: readonly string[];
	} = {},
): McpPolicy {
	const env = options.env ?? process.env;
	const serverHost =
		options.serverHost ?? env.DRAMATICER_SERVER_HOST ?? "127.0.0.1";
	const isLoopbackDeployment = isLoopbackBindHost(serverHost);
	const disableStdioRaw = env[MCP_DISABLE_STDIO_ENV]?.trim().toLowerCase();
	const explicitlyDisabledStdio =
		disableStdioRaw === "1" || disableStdioRaw === "true";
	const httpAllowlist =
		options.httpAllowlist ?? parseAllowlist(env[MCP_HTTP_ALLOWLIST_ENV]);
	return {
		serverHost,
		isLoopbackDeployment,
		allowStdio: isLoopbackDeployment && !explicitlyDisabledStdio,
		requireHttpAllowlist: !isLoopbackDeployment || httpAllowlist.length > 0,
		httpAllowlist,
	};
}

/** 校验一个 MCP 服务器配置在当前部署策略下是否允许注册/启动。 */
export async function assertMcpServerConfigAllowed(
	config: McpServerTransportConfig,
	policy: McpPolicy,
	fetchOptions: Pick<SafeOutboundFetchOptions, "dnsLookup"> = {},
): Promise<void> {
	if (config.transport === "stdio") {
		if (!policy.allowStdio) {
			throw new McpPolicyError(
				`非回环部署（监听地址 ${policy.serverHost}）禁止注册或启动 stdio 本地子进程 MCP`,
			);
		}
		return;
	}
	if (policy.requireHttpAllowlist && policy.httpAllowlist.length === 0) {
		throw new McpPolicyError(
			`非回环部署（监听地址 ${policy.serverHost}）未配置 ${MCP_HTTP_ALLOWLIST_ENV} 白名单，拒绝外连 Streamable HTTP MCP`,
		);
	}
	await validateOutboundUrl(config.url, {
		allowPrivateNetworks: false,
		...(policy.requireHttpAllowlist
			? { allowedHosts: policy.httpAllowlist }
			: {}),
		...fetchOptions,
	});
}

/** 为 Streamable HTTP MCP 客户端构造受白名单与 `safeOutboundFetch` 保护的 fetch。 */
export function createSafeMcpHttpFetch(
	policy: McpPolicy,
	options: Omit<
		SafeOutboundFetchOptions,
		"allowPrivateNetworks" | "allowedHosts"
	> = {},
): (input: string | URL, init?: RequestInit) => Promise<Response> {
	return async (input: string | URL, init?: RequestInit): Promise<Response> => {
		if (policy.requireHttpAllowlist && policy.httpAllowlist.length === 0) {
			throw new McpPolicyError(
				`非回环部署（监听地址 ${policy.serverHost}）未配置 ${MCP_HTTP_ALLOWLIST_ENV} 白名单，拒绝外连 Streamable HTTP MCP`,
			);
		}
		return await safeOutboundFetch(input, init, {
			...options,
			allowPrivateNetworks: false,
			...(policy.requireHttpAllowlist
				? { allowedHosts: policy.httpAllowlist }
				: {}),
		});
	};
}
