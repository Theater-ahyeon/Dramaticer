import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StoryStore } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	approveMcpServerTools,
	callMcpServerTool,
	configureMcpServerSampling,
	createSdkTransport,
	discoverMcpServerTools,
	getMcpServerPrompt,
	listMcpInvocationTraces,
	listMcpSamplingTraces,
	listMcpServerPrompts,
	listMcpServerResources,
	openMcpSession,
	readMcpServerResource,
	registerMcpServer,
} from "../src/mcp-client.js";
import { McpPolicyError, resolveMcpPolicy } from "../src/mcp-policy.js";
import { OutboundFetchBlockedError } from "../src/safe-outbound-fetch.js";
import { createSyntheticMcpFixture } from "./fixtures/synthetic-mcp-server.js";

function createStore(): StoryStore {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-mcp-primitives-"));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

const fixtureFetchOptions = {
	dnsLookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
};

describe("WS-C3 MCP 平台四原语真实会话", () => {
	it("同一官方 SDK 会话完成 Tools、Resources、Prompts、Sampling 并记录 Trace", async () => {
		const store = createStore();
		const fixture = await createSyntheticMcpFixture();
		onTestFinished(() => fixture.close());
		const policy = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });
		const server = await registerMcpServer(
			store,
			{
				id: "synthetic",
				name: "本地合成服务",
				transport: {
					transport: "streamable-http",
					url: "http://example.invalid/mcp",
				},
				timeoutMs: 3000,
			},
			policy,
			fixtureFetchOptions,
		);
		const options = {
			fetchOptions: fixtureFetchOptions,
			transportFactory: async () => fixture.clientTransport(),
			samplingResponder: async () => ({
				text: "sampled:灯塔",
				model: "synthetic-offline",
			}),
		};

		const discovered = await discoverMcpServerTools(
			store,
			server.id,
			policy,
			options,
		);
		expect(discovered.tools.map((tool) => tool.name)).toEqual([
			"echo_lore",
			"request_sampling",
		]);
		approveMcpServerTools(store, server.id, ["echo_lore", "request_sampling"]);
		configureMcpServerSampling(store, server.id, {
			enabled: true,
			maxTokensPerRequest: 64,
			maxTotalTokens: 1024,
			maxRequests: 2,
		});

		const session = await openMcpSession(store, server, policy, 3000, options);
		try {
			const tool = await callMcpServerTool(
				store,
				server.id,
				{ toolName: "echo_lore", arguments: { query: "灯塔" } },
				policy,
				options,
			);
			expect(tool.content[0]?.text).toBe("echo:灯塔");
			expect(tool.trace.ok).toBe(true);

			const resources = await listMcpServerResources(
				store,
				server.id,
				policy,
				options,
			);
			expect(resources.resources.map((item) => item.uri)).toEqual([
				"synthetic://lore/beacon",
			]);
			const resource = await readMcpServerResource(
				store,
				server.id,
				"synthetic://lore/beacon",
				policy,
				options,
			);
			expect(resource.contents[0]?.text).toBe("雾港的灯塔由守塔人维护");

			const prompts = await listMcpServerPrompts(
				store,
				server.id,
				policy,
				options,
			);
			expect(prompts.prompts.map((item) => item.name)).toEqual([
				"rewrite_lore",
			]);
			const prompt = await getMcpServerPrompt(
				store,
				server.id,
				{ name: "rewrite_lore", arguments: { topic: "灯塔" } },
				policy,
				options,
			);
			expect(prompt.messages[0]).toMatchObject({
				role: "user",
				text: "请改写灯塔的设定。",
			});

			const sampled = await session.client.callTool(
				{ name: "request_sampling", arguments: { prompt: "描写灯塔" } },
				undefined,
				{ timeout: 3000 },
			);
			expect(sampled.isError).not.toBe(true);
			expect(sampled.content).toEqual([{ type: "text", text: "sampled:灯塔" }]);
			expect(session.samplingWall.requestCount).toBe(1);
			expect(listMcpSamplingTraces(store, server.id)).toMatchObject([
				{ status: "ok", requestCount: 1, model: "synthetic-offline" },
			]);
		} finally {
			await session.close();
		}
		expect(fixture.isConnected()).toBe(false);
		expect(
			listMcpInvocationTraces(store, server.id).map((trace) => trace.operation),
		).toEqual([
			"register",
			"discover",
			"approve",
			"configure",
			"call",
			"list",
			"read",
			"list",
			"get",
			"createMessage",
		]);
		expect(
			listMcpInvocationTraces(store, server.id).every(
				(trace) => trace.status === "ok",
			),
		).toBe(true);
	});

	it("拒绝回环与内网 SSRF 目标", async () => {
		const store = createStore();
		const policy = resolveMcpPolicy({
			serverHost: "0.0.0.0",
			env: {},
			httpAllowlist: ["example.invalid"],
		});
		for (const [url, address] of [
			["http://127.0.0.1:8080/mcp", "127.0.0.1"],
			["http://example.invalid/mcp", "10.1.2.3"],
		] as const) {
			await expect(
				registerMcpServer(
					store,
					{ name: url, transport: { transport: "streamable-http", url } },
					policy,
					{ dnsLookup: async () => [{ address, family: 4 }] },
				),
			).rejects.toBeInstanceOf(OutboundFetchBlockedError);
		}
		expect(listMcpInvocationTraces(store, "unregistered")).toMatchObject([
			{ status: "denied" },
			{ status: "denied" },
		]);
	});

	it("拒绝非回环部署的 stdio 与未声明工具权限", async () => {
		const store = createStore();
		await expect(
			registerMcpServer(
				store,
				{
					name: "stdio",
					transport: { transport: "stdio", command: process.execPath },
				},
				resolveMcpPolicy({ serverHost: "0.0.0.0", env: {} }),
			),
		).rejects.toBeInstanceOf(McpPolicyError);

		let transportFactoryCalls = 0;
		await expect(
			createSdkTransport(
				{
					id: "stdio",
					name: "stdio",
					transport: { transport: "stdio", command: process.execPath },
					enabled: true,
					timeoutMs: 1000,
					approvedTools: [],
					discoveredTools: [],
					lastDiscoveredAt: null,
					createdAt: "",
					updatedAt: "",
				},
				resolveMcpPolicy({ serverHost: "0.0.0.0", env: {} }),
				1000,
				{
					transportFactory: async () => {
						transportFactoryCalls += 1;
						throw new Error("策略拒绝后不应创建传输");
					},
				},
			),
		).rejects.toBeInstanceOf(McpPolicyError);
		expect(transportFactoryCalls).toBe(0);

		const fixture = await createSyntheticMcpFixture();
		onTestFinished(() => fixture.close());
		const policy = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });
		const server = await registerMcpServer(
			store,
			{
				id: "permission",
				name: "权限服务",
				transport: {
					transport: "streamable-http",
					url: "http://example.invalid/mcp",
				},
			},
			policy,
			fixtureFetchOptions,
		);
		await expect(
			callMcpServerTool(store, server.id, { toolName: "echo_lore" }, policy, {
				transportFactory: async () => fixture.clientTransport(),
			}),
		).rejects.toMatchObject({
			code: "mcp_tool_not_approved",
			manifest: { requiredPermission: "mcp.tool.call:permission:echo_lore" },
		});
		expect(listMcpInvocationTraces(store, server.id).at(-1)).toMatchObject({
			primitive: "tools",
			operation: "call",
			status: "denied",
		});
	});

	it("拒绝超出 Sampling 配额并持久化预算 Trace", async () => {
		const store = createStore();
		const fixture = await createSyntheticMcpFixture();
		onTestFinished(() => fixture.close());
		const policy = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });
		const server = await registerMcpServer(
			store,
			{
				id: "quota",
				name: "配额服务",
				transport: {
					transport: "streamable-http",
					url: "http://example.invalid/mcp",
				},
			},
			policy,
			fixtureFetchOptions,
		);
		approveMcpServerTools(store, server.id, ["request_sampling"]);
		configureMcpServerSampling(store, server.id, {
			enabled: true,
			maxTokensPerRequest: 16,
			maxTotalTokens: 256,
			maxRequests: 1,
		});
		const result = await callMcpServerTool(
			store,
			server.id,
			{
				toolName: "request_sampling",
				arguments: { prompt: "描写灯塔", maxTokens: 32 },
			},
			policy,
			{
				fetchOptions: fixtureFetchOptions,
				transportFactory: async () => fixture.clientTransport(),
				samplingResponder: async () => ({ text: "unused", model: "unused" }),
			},
		);
		expect(result.isError).toBe(true);
		expect(result.trace.ok).toBe(false);
		const allowed = await callMcpServerTool(
			store,
			server.id,
			{
				toolName: "request_sampling",
				arguments: { prompt: "描写灯塔", maxTokens: 16 },
			},
			policy,
			{
				fetchOptions: fixtureFetchOptions,
				transportFactory: async () => fixture.clientTransport(),
				samplingResponder: async () => ({
					text: "灯塔",
					model: "synthetic-offline",
				}),
			},
		);
		expect(allowed.isError).toBe(false);
		const exhausted = await callMcpServerTool(
			store,
			server.id,
			{
				toolName: "request_sampling",
				arguments: { prompt: "描写灯塔", maxTokens: 16 },
			},
			policy,
			{
				fetchOptions: fixtureFetchOptions,
				transportFactory: async () => fixture.clientTransport(),
				samplingResponder: async () => ({ text: "unused", model: "unused" }),
			},
		);
		expect(exhausted.isError).toBe(true);
		expect(listMcpSamplingTraces(store, server.id)).toMatchObject([
			{ status: "budget_exceeded", requestedMaxTokens: 32 },
			{ status: "ok", requestCount: 1 },
			{ status: "budget_exceeded", requestCount: 1 },
		]);
	});
});
