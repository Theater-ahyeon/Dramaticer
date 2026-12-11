import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { StoryStore } from "@dramaticer/core";
import type {
	McpApproveToolsResponse,
	McpCallToolResponse,
	McpDeleteServerResponse,
	McpDiscoverToolsResponse,
	McpServerResponse,
	McpServersListResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	MCP_SERVERS_KV_KEY,
	type McpHttpFetchExtraOptions,
	McpToolApprovalError,
	McpToolTimeoutError,
	approveMcpServerTools,
	callMcpServerTool,
	discoverMcpServerTools,
	registerMcpServer,
} from "../src/mcp-client.js";
import { McpPolicyError, resolveMcpPolicy } from "../src/mcp-policy.js";
import { handleMcpRoute } from "../src/routes-mcp.js";
import type { ApiRouteOptions } from "../src/routes.js";
import type { PinnedOutboundRequest } from "../src/safe-outbound-fetch.js";

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startMockHttpMcpServer(): Promise<{
	readonly port: number;
	readonly close: () => Promise<void>;
}> {
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
				readonly id: number;
				readonly method: string;
				readonly params?: Record<string, unknown>;
			};
			if (body.method === "initialize") {
				res.writeHead(200, {
					"content-type": "application/json",
					"mcp-session-id": "sess-mock-1",
				});
				res.end(
					JSON.stringify({
						jsonrpc: "2.0",
						id: body.id,
						result: {
							protocolVersion: "2025-03-26",
							capabilities: { tools: {} },
							serverInfo: { name: "mock-http-mcp", version: "1.0.0" },
						},
					}),
				);
				return;
			}
			if (body.method === "tools/list") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						jsonrpc: "2.0",
						id: body.id,
						result: {
							tools: [
								{
									name: "echo_lore",
									description: "回显设定查询结果",
									inputSchema: {
										type: "object",
										properties: { query: { type: "string" } },
									},
								},
								{
									name: "slow_tool",
									description: "模拟超时的慢工具",
									inputSchema: { type: "object" },
								},
							],
						},
					}),
				);
				return;
			}
			if (body.method === "tools/call") {
				const name = body.params?.name;
				const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
				if (name === "slow_tool") {
					const timer = setTimeout(() => {
						if (!res.writableEnded) {
							res.writeHead(200, { "content-type": "application/json" });
							res.end(
								JSON.stringify({
									jsonrpc: "2.0",
									id: body.id,
									result: { content: [{ type: "text", text: "too-late" }] },
								}),
							);
						}
					}, 1200);
					timer.unref?.();
					req.on("close", () => clearTimeout(timer));
					return;
				}
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						jsonrpc: "2.0",
						id: body.id,
						result: {
							isError: false,
							content: [
								{ type: "text", text: `echo:${String(args.query ?? "")}` },
							],
						},
					}),
				);
				return;
			}
			res.writeHead(404);
			res.end("not found");
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address() as AddressInfo;
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	);
	return {
		port: address.port,
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	};
}

/**
 * 离线确定性测试桥：保持 `createSafeMcpHttpFetch` 的白名单与 SSRF 检查完整生效，
 * 仅在底层 pinned transport 阶段将已通过校验的请求转发至本机 `127.0.0.1:<port>` mock MCP 服务。
 */
function createLoopbackMockFetchOptions(
	port: number,
): McpHttpFetchExtraOptions {
	return {
		dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
		transport: async (req: PinnedOutboundRequest): Promise<Response> => {
			return await new Promise<Response>((resolve, reject) => {
				const httpReq = http.request(
					{
						host: "127.0.0.1",
						port,
						path: `${req.url.pathname}${req.url.search}`,
						method: req.method,
						headers: req.headers,
					},
					(res) => {
						const chunks: Buffer[] = [];
						res.on("data", (c: Buffer) => chunks.push(c));
						res.on("end", () => {
							const headers = new Headers();
							for (const [k, v] of Object.entries(res.headers)) {
								if (typeof v === "string") headers.set(k, v);
							}
							resolve(
								new Response(Buffer.concat(chunks), {
									status: res.statusCode ?? 502,
									headers,
								}),
							);
						});
					},
				);
				const onAbort = (): void => {
					httpReq.destroy(new Error("aborted"));
				};
				req.signal?.addEventListener("abort", onAbort, { once: true });
				httpReq.on("error", reject);
				if (req.body !== null) httpReq.write(req.body);
				httpReq.end();
			});
		},
	};
}

async function startMcpRouteHarness(input: {
	readonly store: StoryStore;
	readonly serverHost: string;
	readonly httpAllowlist?: readonly string[];
	readonly fetchOptions?: McpHttpFetchExtraOptions;
}): Promise<{ readonly origin: string }> {
	const policy = resolveMcpPolicy({
		serverHost: input.serverHost,
		env: {},
		...(input.httpAllowlist === undefined
			? {}
			: { httpAllowlist: input.httpAllowlist }),
	});
	const logs: string[] = [];
	const routeOpts = {
		store: input.store,
		maxJsonBodyBytes: 1024 * 1024,
		log: (line: string) => logs.push(line),
		mcpPolicy: policy,
		...(input.fetchOptions === undefined
			? {}
			: { mcpHttpFetchOptions: input.fetchOptions }),
	} as unknown as ApiRouteOptions;
	const srv = http.createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const parts = url.pathname
			.replace(/^\/api\/?/, "")
			.split("/")
			.filter(Boolean);
		handleMcpRoute(req, res, req.method ?? "GET", routeOpts, parts)
			.then((handled) => {
				if (!handled && !res.writableEnded) {
					res.writeHead(404, { "content-type": "application/json" });
					res.end(
						JSON.stringify({ error: { code: "not_found", message: "404" } }),
					);
				}
			})
			.catch(
				(err: {
					status?: number;
					code?: string;
					message?: string;
					details?: unknown;
				}) => {
					if (!res.writableEnded) {
						res.writeHead(err.status ?? 500, {
							"content-type": "application/json",
						});
						res.end(
							JSON.stringify({
								error: {
									code: err.code ?? "internal",
									message: err.message ?? String(err),
									...(err.details === undefined
										? {}
										: { details: err.details }),
								},
							}),
						);
					}
				},
			);
	});
	await new Promise<void>((resolve) =>
		srv.listen(0, "127.0.0.1", () => resolve()),
	);
	const addr = srv.address() as AddressInfo;
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				srv.close(() => resolve());
			}),
	);
	return { origin: `http://127.0.0.1:${addr.port}` };
}

describe("W4-A 标准 MCP 客户端与路由（I17 / I18 / D13）", () => {
	it("Streamable HTTP MCP 全链路：注册 → 发现 → 未授权拒绝(I18) → 授权 → 调用成功 → 超时中止(I17) → 删除", async () => {
		const dir = tempDir(".tmp-w4-mcp-http-");
		const store = StoryStore.open(join(dir, "story.db"));
		onTestFinished(() => store.close());

		const mockMcp = await startMockHttpMcpServer();
		const harness = await startMcpRouteHarness({
			store,
			serverHost: "127.0.0.1",
			httpAllowlist: ["example.invalid"],
			fetchOptions: createLoopbackMockFetchOptions(mockMcp.port),
		});

		// 1. 注册 Streamable HTTP MCP 服务器（持久化在 app_kv["mcp_servers"]）
		const createRes = await fetch(`${harness.origin}/api/mcp/servers`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				id: "local-lore",
				name: "本地设定服务",
				transport: {
					transport: "streamable-http",
					url: `http://example.invalid:${mockMcp.port}/mcp`,
				},
				timeoutMs: 3000,
			}),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as McpServerResponse;
		expect(created.server.id).toBe("local-lore");
		expect(created.server.approvedTools).toEqual([]);
		expect(store.getAppValue(MCP_SERVERS_KV_KEY)).toBeTruthy();

		// 2. 列表接口返回策略与服务器
		const listRes = await fetch(`${harness.origin}/api/mcp/servers`);
		expect(listRes.status).toBe(200);
		const listed = (await listRes.json()) as McpServersListResponse;
		expect(listed.servers).toHaveLength(1);
		expect(listed.policy.httpAllowlist).toEqual(["example.invalid"]);

		// 3. 发现工具（initialize + tools/list）
		const discoverRes = await fetch(
			`${harness.origin}/api/mcp/servers/local-lore/discover`,
			{ method: "POST" },
		);
		expect(discoverRes.status).toBe(200);
		const discovered = (await discoverRes.json()) as McpDiscoverToolsResponse;
		expect(discovered.tools.map((t) => t.name)).toEqual([
			"echo_lore",
			"slow_tool",
		]);
		expect(discovered.serverInfo?.name).toBe("mock-http-mcp");

		// 4. I18：未授权调用必须拒绝并返回权限清单
		const deniedRes = await fetch(
			`${harness.origin}/api/mcp/servers/local-lore/call`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					toolName: "echo_lore",
					arguments: { query: "雾港" },
				}),
			},
		);
		expect(deniedRes.status).toBe(403);
		const deniedBody = (await deniedRes.json()) as {
			readonly error: {
				readonly details?: {
					readonly code?: string;
					readonly manifest?: {
						readonly toolName: string;
						readonly requiredPermission: string;
					};
				};
			};
		};
		expect(deniedBody.error.details?.code).toBe("mcp_tool_not_approved");
		expect(deniedBody.error.details?.manifest?.toolName).toBe("echo_lore");
		expect(deniedBody.error.details?.manifest?.requiredPermission).toBe(
			"mcp.tool.call:local-lore:echo_lore",
		);

		// 5. 显式授权工具并持久化到 app_kv["mcp_servers"]
		const approveRes = await fetch(
			`${harness.origin}/api/mcp/servers/local-lore/approve`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ tools: ["echo_lore", "slow_tool"] }),
			},
		);
		expect(approveRes.status).toBe(200);
		const approved = (await approveRes.json()) as McpApproveToolsResponse;
		expect(approved.approvedTools).toEqual(["echo_lore", "slow_tool"]);

		// 6. 授权后调用成功，并返回 Trace 元信息
		const callRes = await fetch(
			`${harness.origin}/api/mcp/servers/local-lore/call`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					toolName: "echo_lore",
					arguments: { query: "灯塔钥匙" },
				}),
			},
		);
		expect(callRes.status).toBe(200);
		const called = (await callRes.json()) as McpCallToolResponse;
		expect(called.isError).toBe(false);
		expect(called.content[0]?.text).toBe("echo:灯塔钥匙");
		expect(called.trace.ok).toBe(true);
		expect(called.trace.timedOut).toBe(false);

		// 7. I17：超出超时预算必须中止并返回 504 + 超时 Trace
		const timeoutRes = await fetch(
			`${harness.origin}/api/mcp/servers/local-lore/call`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					toolName: "slow_tool",
					timeoutMs: 100,
				}),
			},
		);
		expect(timeoutRes.status).toBe(504);
		const timeoutBody = (await timeoutRes.json()) as {
			readonly error: {
				readonly details?: {
					readonly code?: string;
					readonly trace?: { readonly timedOut: boolean; readonly ok: boolean };
				};
			};
		};
		expect(timeoutBody.error.details?.code).toBe("mcp_tool_timeout");
		expect(timeoutBody.error.details?.trace?.timedOut).toBe(true);
		expect(timeoutBody.error.details?.trace?.ok).toBe(false);

		// 8. 删除服务器
		const delRes = await fetch(`${harness.origin}/api/mcp/servers/local-lore`, {
			method: "DELETE",
		});
		expect(delRes.status).toBe(200);
		const deleted = (await delRes.json()) as McpDeleteServerResponse;
		expect(deleted).toEqual({ deleted: true, id: "local-lore" });
	});

	it("非回环部署严格拒绝 stdio MCP；回环部署支持 stdio MCP 且隔离敏感环境变量与强制超时", async () => {
		const dir = tempDir(".tmp-w4-mcp-stdio-");
		mkdirSync(dir, { recursive: true });
		const store = StoryStore.open(join(dir, "story.db"));
		onTestFinished(() => store.close());

		// 非回环部署必须拒绝 stdio
		const nonLoopbackHarness = await startMcpRouteHarness({
			store,
			serverHost: "0.0.0.0",
			httpAllowlist: ["example.invalid"],
		});
		const rejectedStdio = await fetch(
			`${nonLoopbackHarness.origin}/api/mcp/servers`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					name: "危险本地子进程",
					transport: {
						transport: "stdio",
						command: process.execPath,
						args: [],
					},
				}),
			},
		);
		expect(rejectedStdio.status).toBe(403);
		await expect(
			registerMcpServer(
				store,
				{
					name: "direct-non-loopback",
					transport: { transport: "stdio", command: process.execPath },
				},
				resolveMcpPolicy({ serverHost: "0.0.0.0", env: {} }),
			),
		).rejects.toBeInstanceOf(McpPolicyError);

		// 回环部署测试真实 stdio JSON-RPC 子进程
		const mockStdioScript = join(dir, "mock-stdio-mcp.mjs");
		writeFileSync(
			mockStdioScript,
			`
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
	const msg = JSON.parse(line);
	if (msg.method === "initialize") {
		console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "stdio-mock" } } }));
	} else if (msg.method === "tools/list") {
		console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [
			{ name: "env_check", description: "检查环境变量隔离", inputSchema: { type: "object" } },
			{ name: "hang", description: "挂起", inputSchema: { type: "object" } }
		] } }));
	} else if (msg.method === "tools/call") {
		if (msg.params?.name === "hang") {
			setTimeout(() => {}, 10_000);
			return;
		}
		const leaked = Boolean(process.env.OPENAI_API_KEY);
		console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "leaked=" + leaked }] } }));
	}
});
`,
			"utf8",
		);
		const prevKey = process.env.OPENAI_API_KEY;
		process.env.OPENAI_API_KEY = "sk-host-secret-must-not-leak-1234567890";
		onTestFinished(() => {
			if (prevKey === undefined)
				Reflect.deleteProperty(process.env, "OPENAI_API_KEY");
			else process.env.OPENAI_API_KEY = prevKey;
		});

		const localPolicy = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });
		const srv = await registerMcpServer(
			store,
			{
				id: "local-stdio",
				name: "本地 Stdio MCP",
				transport: {
					transport: "stdio",
					command: process.execPath,
					args: [mockStdioScript],
				},
			},
			localPolicy,
		);
		const disc = await discoverMcpServerTools(store, srv.id, localPolicy);
		expect(disc.tools.map((t) => t.name)).toEqual(["env_check", "hang"]);

		await expect(
			callMcpServerTool(store, srv.id, { toolName: "env_check" }, localPolicy),
		).rejects.toBeInstanceOf(McpToolApprovalError);

		approveMcpServerTools(store, srv.id, ["env_check", "hang"]);
		const res = await callMcpServerTool(
			store,
			srv.id,
			{ toolName: "env_check" },
			localPolicy,
		);
		expect(res.content[0]?.text).toBe("leaked=false");

		await expect(
			callMcpServerTool(
				store,
				srv.id,
				{ toolName: "hang", timeoutMs: 120 },
				localPolicy,
			),
		).rejects.toBeInstanceOf(McpToolTimeoutError);
	});
});
