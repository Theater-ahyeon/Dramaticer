import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	StoryStore,
	WRITING_MODE_KEY,
	createDefaultContextTemplate,
	createHistorySlotProvider,
	emptyHostExtensions,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import type {
	McpGetPromptResponse,
	McpListPromptsResponse,
	McpListResourcesResponse,
	McpReadResourceResponse,
	McpSamplingConfigResponse,
	McpSamplingTracesResponse,
} from "@dramaticer/protocol";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import {
	AssistantCompactionCoordinator,
	AssistantRunCoordinator,
} from "../src/assistant.js";
import {
	McpSamplingBudgetWall,
	McpSamplingDeniedError,
	approveMcpServerTools,
	bindMcpExternalToolBridge,
	configureMcpServerSampling,
	discoverMcpServerTools,
	formatExposedMcpToolName,
	getMcpServerSamplingConfig,
	listMcpSamplingTraces,
	openMcpSession,
	registerMcpServer,
} from "../src/mcp-client.js";
import { McpPolicyError, resolveMcpPolicy } from "../src/mcp-policy.js";
import { handleMcpRoute } from "../src/routes-mcp.js";
import type { ApiRouteOptions } from "../src/routes.js";
import {
	OutboundFetchBlockedError,
	type PinnedOutboundRequest,
} from "../src/safe-outbound-fetch.js";
import { TurnCoordinator, TurnRunRegistry } from "../src/turns.js";

function openTempStore(prefix: string): StoryStore {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

/** 构造官方 `@modelcontextprotocol/sdk` 四原语合成 MCP Server（Tools + Resources + Prompts + Sampling）。 */
function createSyntheticFourPrimitiveMcpServer(): McpServer {
	const mcpServer = new McpServer(
		{ name: "dramaticer-synthetic-mcp", version: "1.0.0" },
		{
			capabilities: {
				tools: {},
				resources: {},
				prompts: {},
			},
		},
	);

	mcpServer.registerTool(
		"lookup_archive",
		{
			description: "查询雾港档案库词条",
			inputSchema: { query: z.string() },
		},
		async ({ query }) => ({
			content: [
				{ type: "text", text: `档案命中：${query}=旧灯塔沉没于1894年` },
			],
		}),
	);

	mcpServer.registerTool(
		"secret_admin_tool",
		{
			description: "未授权敏感工具",
			inputSchema: { target: z.string().optional() },
		},
		async () => ({
			content: [{ type: "text", text: "should-never-run-unapproved" }],
		}),
	);

	mcpServer.registerTool(
		"slow_archive_tool",
		{
			description: "超时熔断测试工具",
			inputSchema: { delayMs: z.number().optional() },
		},
		async ({ delayMs }) => {
			await new Promise((resolve) => {
				const timer = setTimeout(resolve, delayMs ?? 800);
				timer.unref?.();
			});
			return { content: [{ type: "text", text: "too-late" }] };
		},
	);

	mcpServer.registerResource(
		"harbor-codex",
		"dramaticer://codex/fog-harbor",
		{
			title: "雾港法典",
			description: "雾港官方港口章程",
			mimeType: "text/plain",
		},
		async (uri) => ({
			contents: [
				{
					uri: uri.href,
					mimeType: "text/plain",
					text: "雾港章程第一条：入夜后灯塔禁火。",
				},
			],
		}),
	);

	mcpServer.registerPrompt(
		"scene_brief",
		{
			title: "场景简报模板",
			description: "按地点与氛围生成场景简报提示",
			argsSchema: {
				location: z.string(),
				mood: z.string(),
			},
		},
		({ location, mood }) => ({
			description: "雾港场景简报",
			messages: [
				{
					role: "user",
					content: {
						type: "text",
						text: `地点：${location}；氛围：${mood}`,
					},
				},
			],
		}),
	);

	return mcpServer;
}

async function startOfficialStreamableHttpMcpServer(): Promise<{
	readonly port: number;
}> {
	const srv = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			const parsedBody =
				raw.length > 0 ? (JSON.parse(raw) as unknown) : undefined;
			const mcpServer = createSyntheticFourPrimitiveMcpServer();
			const transport = new StreamableHTTPServerTransport({
				sessionIdGenerator: undefined,
				enableJsonResponse: true,
			});
			void (async () => {
				await mcpServer.connect(transport);
				await transport.handleRequest(req, res, parsedBody);
				res.on("close", () => {
					void transport.close();
					void mcpServer.close();
				});
			})();
		});
	});
	await new Promise<void>((resolve) =>
		srv.listen(0, "127.0.0.1", () => resolve()),
	);
	const addr = srv.address() as AddressInfo;
	onTestFinished(
		() => new Promise<void>((resolve) => srv.close(() => resolve())),
	);
	return { port: addr.port };
}

function createPinnedLoopbackFetchOptions(port: number) {
	return {
		dnsLookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
		transport: async (req: PinnedOutboundRequest): Promise<Response> =>
			await new Promise<Response>((resolve, reject) => {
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
				req.signal?.addEventListener(
					"abort",
					() => httpReq.destroy(new Error("aborted")),
					{ once: true },
				);
				httpReq.on("error", reject);
				if (req.body !== null) httpReq.write(req.body);
				httpReq.end();
			}),
	};
}

async function startRouteServer(input: {
	readonly store: StoryStore;
	readonly serverHost: string;
	readonly httpAllowlist?: readonly string[];
	readonly mcpPort?: number;
}): Promise<{ readonly origin: string }> {
	const policy = resolveMcpPolicy({
		serverHost: input.serverHost,
		env: {},
		...(input.httpAllowlist === undefined
			? {}
			: { httpAllowlist: input.httpAllowlist }),
	});
	const opts: ApiRouteOptions = {
		store: input.store,
		maxJsonBodyBytes: 1024 * 1024,
		runtime: null,
		assistantRuntime: null,
		assistantRuns: new AssistantRunCoordinator(),
		assistantCompactions: new AssistantCompactionCoordinator(),
		loadDocsIndex: async () => {
			throw new Error("unused in test");
		},
		assistantSearch: null,
		turns: new TurnCoordinator(),
		runs: new TurnRunRegistry(),
		log: () => {},
		heartbeatMs: 5_000,
		channelsPath: null,
		channelsEnv: {},
		envFile: null,
		imagesMediaDir: "",
		createChannel: () => {
			throw new Error("unused in test");
		},
		extensions: emptyHostExtensions<StoryStore>(),
		mcpPolicy: policy,
		...(input.mcpPort === undefined
			? {}
			: {
					mcpHttpFetchOptions: createPinnedLoopbackFetchOptions(input.mcpPort),
				}),
	};
	const srv = http.createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const parts = url.pathname
			.replace(/^\/api\/?/, "")
			.split("/")
			.filter(Boolean);
		handleMcpRoute(req, res, req.method ?? "GET", opts, parts)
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
		() => new Promise<void>((resolve) => srv.close(() => resolve())),
	);
	return { origin: `http://127.0.0.1:${addr.port}` };
}

function createScriptedStreamingClient(
	steps: readonly ((req: LlmRequest) => LlmResult)[],
): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	let stepIdx = 0;
	const runStep = (req: LlmRequest): LlmResult => {
		requests.push(req);
		const fn = steps[Math.min(stepIdx, steps.length - 1)];
		stepIdx += 1;
		if (!fn) throw new Error("脚本步骤耗尽");
		return fn(req);
	};
	const client: LlmStreamingClient = {
		async complete(req: LlmRequest): Promise<LlmResult> {
			return runStep(req);
		},
		stream(req: LlmRequest): LlmStream {
			const resp = runStep(req);
			return {
				async *[Symbol.asyncIterator](): AsyncIterator<LlmStreamEvent> {
					if (resp.text.length > 0) {
						yield { type: "text_delta", delta: resp.text };
					}
				},
				async result(): Promise<LlmResult> {
					return resp;
				},
			};
		},
	};
	return { client, requests };
}

function makeResponse(partial: Partial<LlmResult>): LlmResult {
	return {
		text: partial.text ?? "",
		reasoning: partial.reasoning ?? "",
		model: partial.model ?? "stub-writer",
		channel: partial.channel ?? "stub",
		stopReason: partial.stopReason ?? "stop",
		finishReason: partial.finishReason ?? "stop",
		toolCalls: partial.toolCalls ?? [],
		usage: {
			promptTokens: 100,
			completionTokens: 40,
			totalTokens: 140,
			reasoningTokens: null,
			cachedTokens: null,
		},
		raw: partial.raw ?? null,
		cached: partial.cached ?? false,
		attempts: partial.attempts ?? 1,
		rounds: partial.rounds ?? 1,
		truncation: partial.truncation ?? null,
		continuation: partial.continuation ?? null,
		...(partial.native === undefined ? {} : { native: partial.native }),
	};
}

describe("官方 @modelcontextprotocol/sdk 四原语 MCP 平台 + 回合循环实测（I1/I15/I17/I18）", () => {
	it("Streamable HTTP 端到端覆盖 Tools + Resources + Prompts + Sampling 配置与安全策略（非回环禁 stdio + SSRF 拦截）", async () => {
		const store = openTempStore(".tmp-mcp-four-primitives-");
		const mockHttp = await startOfficialStreamableHttpMcpServer();
		const harness = await startRouteServer({
			store,
			serverHost: "127.0.0.1",
			httpAllowlist: ["example.invalid"],
			mcpPort: mockHttp.port,
		});

		// 注册 Streamable HTTP MCP 服务
		const reg = await fetch(`${harness.origin}/api/mcp/servers`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				id: "fog-mcp",
				name: "雾港档案 MCP",
				transport: {
					transport: "streamable-http",
					url: `http://example.invalid:${mockHttp.port}/mcp`,
				},
				timeoutMs: 3000,
			}),
		});
		expect(reg.status).toBe(201);

		// 1) Tools: discover -> approve -> call -> timeout
		const discRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/discover`,
			{ method: "POST" },
		);
		expect(discRes.status).toBe(200);
		const disc = (await discRes.json()) as {
			readonly tools: readonly { readonly name: string }[];
		};
		expect(disc.tools.map((t) => t.name).sort()).toEqual([
			"lookup_archive",
			"secret_admin_tool",
			"slow_archive_tool",
		]);

		const approveRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/approve`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					tools: ["lookup_archive", "slow_archive_tool"],
				}),
			},
		);
		expect(approveRes.status).toBe(200);

		const callRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/call`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					toolName: "lookup_archive",
					arguments: { query: "旧灯塔" },
				}),
			},
		);
		expect(callRes.status).toBe(200);
		const called = (await callRes.json()) as {
			readonly content: readonly { readonly text?: string }[];
			readonly trace: { readonly ok: boolean };
		};
		expect(called.content[0]?.text).toContain("旧灯塔沉没于1894年");
		expect(called.trace.ok).toBe(true);

		// 2) Resources: list + read
		const listResourcesRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/resources`,
		);
		expect(listResourcesRes.status).toBe(200);
		const listedResources =
			(await listResourcesRes.json()) as McpListResourcesResponse;
		expect(listedResources.resources.map((r) => r.uri)).toContain(
			"dramaticer://codex/fog-harbor",
		);

		const readResourceRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/resources/read`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ uri: "dramaticer://codex/fog-harbor" }),
			},
		);
		expect(readResourceRes.status).toBe(200);
		const readResource =
			(await readResourceRes.json()) as McpReadResourceResponse;
		expect(readResource.contents[0]?.text).toContain("入夜后灯塔禁火");

		// 3) Prompts: list + get
		const listPromptsRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/prompts`,
		);
		expect(listPromptsRes.status).toBe(200);
		const listedPrompts =
			(await listPromptsRes.json()) as McpListPromptsResponse;
		expect(listedPrompts.prompts.map((p) => p.name)).toContain("scene_brief");

		const getPromptRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/prompts/get`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					name: "scene_brief",
					arguments: { location: "灯塔码头", mood: "潮湿压抑" },
				}),
			},
		);
		expect(getPromptRes.status).toBe(200);
		const prompt = (await getPromptRes.json()) as McpGetPromptResponse;
		expect(prompt.messages[0]?.text).toContain("灯塔码头");
		expect(prompt.messages[0]?.text).toContain("潮湿压抑");

		// 4) Sampling 路由默认关闭 + 显式开启与预算墙配置
		const defaultSamplingRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/sampling`,
		);
		expect(defaultSamplingRes.status).toBe(200);
		const defaultSampling =
			(await defaultSamplingRes.json()) as McpSamplingConfigResponse;
		expect(defaultSampling.sampling.enabled).toBe(false);

		const updateSamplingRes = await fetch(
			`${harness.origin}/api/mcp/servers/fog-mcp/sampling`,
			{
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					enabled: true,
					maxTokensPerRequest: 64,
					maxTotalTokens: 150,
					maxRequests: 2,
				}),
			},
		);
		expect(updateSamplingRes.status).toBe(200);
		const updatedSampling =
			(await updateSamplingRes.json()) as McpSamplingConfigResponse;
		expect(updatedSampling.sampling.enabled).toBe(true);
		expect(updatedSampling.sampling.maxTotalTokens).toBe(150);

		// 安全边界：非回环部署硬禁 stdio + SSRF 私网地址拦截
		const nonLoopbackPolicy = resolveMcpPolicy({
			serverHost: "0.0.0.0",
			env: {},
			httpAllowlist: ["example.invalid"],
		});
		await expect(
			registerMcpServer(
				store,
				{
					name: "forbidden-stdio",
					transport: { transport: "stdio", command: process.execPath },
				},
				nonLoopbackPolicy,
			),
		).rejects.toBeInstanceOf(McpPolicyError);

		const metadataSsrfUrl = [
			"http:",
			"",
			"169.254.169.254",
			"latest",
			"meta-data",
		].join("/");
		await expect(
			registerMcpServer(
				store,
				{
					name: "ssrf-metadata",
					transport: {
						transport: "streamable-http",
						url: metadataSsrfUrl,
					},
				},
				resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} }),
			),
		).rejects.toBeInstanceOf(OutboundFetchBlockedError);
	});

	it("Sampling 双向原语：默认关闭拦截 + 开启后 Token 预算墙硬拦截并完整写入 Sampling Trace", async () => {
		const store = openTempStore(".tmp-mcp-sampling-");
		const policy = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });
		await registerMcpServer(
			store,
			{
				id: "sampling-srv",
				name: "双向采样服务",
				transport: { transport: "stdio", command: process.execPath },
			},
			policy,
		);

		// 默认关闭时，预算墙直接拒绝并写入 denied trace
		const defaultCfg = getMcpServerSamplingConfig(store, "sampling-srv");
		expect(defaultCfg.enabled).toBe(false);
		const deniedWall = new McpSamplingBudgetWall({
			store,
			serverId: "sampling-srv",
			config: defaultCfg,
		});
		await expect(
			deniedWall.handleRequest({
				messages: [{ role: "user", content: { type: "text", text: "你好" } }],
				maxTokens: 32,
			}),
		).rejects.toBeInstanceOf(McpSamplingDeniedError);

		// 显式开启并配置严格 Token 预算墙
		configureMcpServerSampling(store, "sampling-srv", {
			enabled: true,
			maxTokensPerRequest: 64,
			maxTotalTokens: 100,
			maxRequests: 2,
		});

		const mcpServer = createSyntheticFourPrimitiveMcpServer();
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await mcpServer.connect(serverTransport);

		const session = await openMcpSession(
			store,
			store.getAppValue("mcp_servers")
				? (await import("../src/mcp-client.js")).requireRegisteredMcpServer(
						store,
						"sampling-srv",
					).server
				: (() => {
						throw new Error("missing server");
					})(),
			policy,
			3_000,
			{
				transportFactory: () => clientTransport,
				samplingResponder: async (req) => ({
					text: `采样回应:${req.messages[0]?.text ?? ""}`,
					model: "stub-sampler",
					promptTokens: 20,
					completionTokens: 40,
				}),
			},
		);
		onTestFinished(async () => {
			await session.close();
			await mcpServer.close();
		});

		// 1) 预算内采样成功（消耗 60 tokens，剩余 40）
		const okRes = await mcpServer.server.createMessage({
			messages: [{ role: "user", content: { type: "text", text: "雾港天气" } }],
			maxTokens: 50,
		});
		expect(okRes.model).toBe("stub-sampler");
		expect(okRes.content.type === "text" ? okRes.content.text : "").toContain(
			"采样回应:雾港天气",
		);

		// 2) 超出剩余 Token 预算墙（已用 60 + 预估 > 100）必须拦截
		await expect(
			mcpServer.server.createMessage({
				messages: [
					{ role: "user", content: { type: "text", text: "再写一段长文" } },
				],
				maxTokens: 50,
			}),
		).rejects.toThrow(/预算墙/);

		// 3) 检查持久化 Sampling Trace 记录完整覆盖 denied / ok / budget_exceeded
		const traces = listMcpSamplingTraces(store, "sampling-srv");
		const statuses = traces.map((t) => t.status);
		expect(statuses).toContain("denied");
		expect(statuses).toContain("ok");
		expect(statuses).toContain("budget_exceeded");
		const budgetBlock = traces.find((t) => t.status === "budget_exceeded");
		expect(budgetBlock?.budgetLimitTokens).toBe(100);
		expect(budgetBlock?.cumulativeTokens).toBe(60);

		// 路由接口可读取 Trace
		const harness = await startRouteServer({ store, serverHost: "127.0.0.1" });
		const traceRes = await fetch(
			`${harness.origin}/api/mcp/servers/sampling-srv/sampling/traces`,
		);
		expect(traceRes.status).toBe(200);
		const traceBody = (await traceRes.json()) as McpSamplingTracesResponse;
		expect(traceBody.traces.length).toBeGreaterThanOrEqual(3);
	});

	it("回合循环真接线：深度回合与规划回合通过领域中性 ExternalToolBridge 调用已授权 MCP 工具并落 TurnTrace", async () => {
		const store = openTempStore(".tmp-mcp-turn-loop-");
		const story = store.createStory({ title: "MCP 深度与规划回合" });
		const policy = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });

		// 注册并发现内存官方 MCP Server（仅授权 lookup_archive 与 slow_archive_tool，不授权 secret_admin_tool）
		await registerMcpServer(
			store,
			{
				id: "archive",
				name: "档案服务",
				transport: { transport: "stdio", command: process.execPath },
				timeoutMs: 200,
			},
			policy,
		);
		const makeMemoryTransportFactory = () => async () => {
			const mcpServer = createSyntheticFourPrimitiveMcpServer();
			const [clientTx, serverTx] = InMemoryTransport.createLinkedPair();
			await mcpServer.connect(serverTx);
			return clientTx;
		};
		await discoverMcpServerTools(store, "archive", policy, {
			transportFactory: makeMemoryTransportFactory(),
		});
		approveMcpServerTools(store, "archive", [
			"lookup_archive",
			"slow_archive_tool",
		]);

		const traceLog: string[] = [];
		bindMcpExternalToolBridge(store, policy, {
			transportFactory: makeMemoryTransportFactory(),
			onToolTrace: (t) => traceLog.push(`${t.toolName}:${t.ok}:${t.timedOut}`),
		});

		const exposedLookup = formatExposedMcpToolName("archive", "lookup_archive");
		const exposedSlow = formatExposedMcpToolName(
			"archive",
			"slow_archive_tool",
		);
		const exposedSecret = formatExposedMcpToolName(
			"archive",
			"secret_admin_tool",
		);
		const template = createDefaultContextTemplate({
			structuredOutput: "function-call",
		});

		// === A) 深度回合（含正常工具调用 + I17 超时熔断后回合继续落盘） ===
		const deepScript = createScriptedStreamingClient([
			// Round 1: 模型发起 MCP 工具调用
			() =>
				makeResponse({
					stopReason: "toolUse",
					toolCalls: [
						{
							id: "tc-mcp-1",
							name: exposedLookup,
							arguments: { query: "旧灯塔" },
						},
						{
							id: "tc-mcp-slow",
							name: exposedSlow,
							arguments: { delayMs: 900 },
						},
					],
				}),
			// Round 2: 模型拿到 MCP 返回结果（含超时错误提示）后写入草稿并提交
			(req) => {
				const toolMsgs = req.messages.filter((m) => m.role === "tool");
				const fact = toolMsgs[0]?.content ?? "";
				return makeResponse({
					stopReason: "toolUse",
					toolCalls: [
						{
							id: "tc-draft-1",
							name: "draft_write",
							arguments: { text: `她翻开记录：${fact}` },
						},
						{ id: "tc-commit-1", name: "commit_draft", arguments: {} },
					],
				});
			},
			// Round 3: 完成
			() => makeResponse({ text: "已完成提交。" }),
		]);

		const deepRes = await runChatTurn({
			store,
			client: deepScript.client,
			storyId: story.id,
			userText: "查一下旧灯塔的沉没年份。",
			template,
			providers: {
				history: createHistorySlotProvider(store, { storyId: story.id }),
			},
			budgetTokens: 8_000,
			structuredOutput: "function-call",
			turnMode: "deep",
			hookBudgetMs: 120,
		});

		// 验证模型看到的工具清单包含已授权 MCP 工具，且不包含未授权工具（I18）
		const firstDeepTools = (deepScript.requests[0]?.tools ?? []).map(
			(t) => t.name,
		);
		expect(firstDeepTools).toContain(exposedLookup);
		expect(firstDeepTools).not.toContain(exposedSecret);
		// 验证真实 MCP 工具返回进入最终楼层正文与 TurnTrace，且超时工具按 I17 熔断记入 Trace 不炸回合
		expect(deepRes.node.raw).toContain("旧灯塔沉没于1894年");
		expect(deepRes.trace.tools.calls).toContainEqual(
			expect.objectContaining({
				name: exposedLookup,
				ok: true,
				error: null,
				permission: "read",
			}),
		);
		expect(deepRes.trace.tools.calls).toContainEqual(
			expect.objectContaining({
				name: exposedSlow,
				ok: false,
				permission: "read",
			}),
		);
		expect(traceLog).toContain("lookup_archive:true:false");

		// === B) 规划回合（启用 native.plan-mode + writingMode="plan"）===
		updateStoryPluginScope(store, story.id, {
			switches: { "native.plan-mode": true },
		});
		store.setStoryValue(story.id, WRITING_MODE_KEY, "plan");

		let planWriterRound = 0;
		const planScript = createScriptedStreamingClient([
			(req) => {
				// 内部规划准备阶段不带工具列表
				if ((req.tools?.length ?? 0) === 0) {
					return makeResponse({ text: "规划材料：核对雾港沉船档案。" });
				}
				planWriterRound += 1;
				if (planWriterRound === 1) {
					return makeResponse({
						stopReason: "toolUse",
						toolCalls: [
							{
								id: "tc-plan-mcp",
								name: exposedLookup,
								arguments: { query: "沉船档案" },
							},
						],
					});
				}
				const toolMsg = req.messages.find((m) => m.role === "tool");
				return makeResponse({
					text: `按规划推进：${toolMsg?.content ?? ""}`,
				});
			},
		]);

		const planRes = await runChatTurn({
			store,
			client: planScript.client,
			storyId: story.id,
			userText: "继续核查沉船档案。",
			template,
			providers: {
				history: createHistorySlotProvider(store, { storyId: story.id }),
			},
			budgetTokens: 8_000,
			structuredOutput: "function-call",
			turnMode: "fast",
		});

		expect(planRes.trace.plan).toBeDefined();
		expect(planRes.node.raw).toContain("沉船档案=旧灯塔沉没于1894年");
		expect(planRes.trace.tools.calls).toContainEqual(
			expect.objectContaining({
				name: exposedLookup,
				ok: true,
				error: null,
			}),
		);
	});
});
