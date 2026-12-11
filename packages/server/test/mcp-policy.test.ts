import { describe, expect, it } from "vitest";
import {
	McpPolicyError,
	assertMcpServerConfigAllowed,
	createSafeMcpHttpFetch,
	isLoopbackBindHost,
	resolveMcpPolicy,
} from "../src/mcp-policy.js";
import { OutboundFetchBlockedError } from "../src/safe-outbound-fetch.js";

describe("MCP 服务端安全策略（W1-S / D13）", () => {
	it("非回环部署硬禁用 stdio MCP（0.0.0.0 / :: / LAN IP / 域名）", async () => {
		for (const host of ["0.0.0.0", "::", "192.168.1.20", "example.com"]) {
			expect(isLoopbackBindHost(host)).toBe(false);
			const policy = resolveMcpPolicy({ serverHost: host, env: {} });
			expect(policy.allowStdio).toBe(false);
			await expect(
				assertMcpServerConfigAllowed(
					{ transport: "stdio", command: "node", args: ["server.js"] },
					policy,
				),
			).rejects.toBeInstanceOf(McpPolicyError);
		}
	});

	it("非回环部署 Streamable HTTP MCP 必须命中管理员白名单且通过 safeOutboundFetch", async () => {
		const noAllowlist = resolveMcpPolicy({ serverHost: "0.0.0.0", env: {} });
		await expect(
			assertMcpServerConfigAllowed(
				{ transport: "streamable-http", url: "https://example.com/mcp" },
				noAllowlist,
				{ dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }] },
			),
		).rejects.toBeInstanceOf(McpPolicyError);

		const allowlisted = resolveMcpPolicy({
			serverHost: "0.0.0.0",
			env: { DRAMATICER_MCP_HTTP_ALLOWLIST: "example.com, *.example.org" },
		});
		// 命中白名单且公网 IP：放行（通配符子域）
		const subOrgUrl = new URL("https://example.org/mcp");
		subOrgUrl.hostname = "sub.example.org";
		await expect(
			assertMcpServerConfigAllowed(
				{ transport: "streamable-http", url: subOrgUrl.toString() },
				allowlisted,
				{ dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }] },
			),
		).resolves.toBeUndefined();

		// 未命中白名单：拒绝
		await expect(
			assertMcpServerConfigAllowed(
				{ transport: "streamable-http", url: "https://example.invalid/mcp" },
				allowlisted,
				{ dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }] },
			),
		).rejects.toMatchObject({ code: "host_not_allowed" });

		// 命中白名单但 DNS 解析到内网或云元数据：拒绝
		const safeFetch = createSafeMcpHttpFetch(allowlisted, {
			dnsLookup: async () => [{ address: "169.254.169.254", family: 4 }],
			transport: async () => new Response("blocked"),
		});
		await expect(safeFetch("https://example.com/mcp")).rejects.toBeInstanceOf(
			OutboundFetchBlockedError,
		);
	});

	it("本机回环部署默认允许 stdio，支持环境变量显式禁用", async () => {
		expect(isLoopbackBindHost("127.0.0.1")).toBe(true);
		expect(isLoopbackBindHost("::1")).toBe(true);
		expect(isLoopbackBindHost("localhost")).toBe(true);

		const local = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });
		expect(local.allowStdio).toBe(true);
		await expect(
			assertMcpServerConfigAllowed(
				{ transport: "stdio", command: "node" },
				local,
			),
		).resolves.toBeUndefined();

		const forcedOff = resolveMcpPolicy({
			serverHost: "127.0.0.1",
			env: { DRAMATICER_DISABLE_STDIO_MCP: "true" },
		});
		expect(forcedOff.allowStdio).toBe(false);
		await expect(
			assertMcpServerConfigAllowed(
				{ transport: "stdio", command: "node" },
				forcedOff,
			),
		).rejects.toBeInstanceOf(McpPolicyError);
	});
});
