import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	PiLlmChannel,
	WRITING_CONTRACT,
	applyCacheBreakpointsToPayload,
	cacheTraceFromUsage,
	computeAncestorPathHash,
	createCompiledTurnIR,
	hashDeterministicHex,
	parseChannelsConfig,
	prepareBreakpointMessages,
	providerResultFromMessage,
	resolveProviderApiKey,
	serializeCompiledTurnIR,
} from "../src/index.js";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
	while (servers.length > 0) {
		const srv = servers.pop();
		if (srv) {
			await new Promise<void>((resolve) => srv.close(() => resolve()));
		}
	}
});

async function startMockHttp(
	handler: (
		url: string,
		body: Record<string, unknown>,
		headers: Record<string, string | string[] | undefined>,
	) => { status: number; contentType: string; body: string },
): Promise<string> {
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			const parsed =
				raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
			const reply = handler(req.url ?? "/", parsed, req.headers);
			res.writeHead(reply.status, { "content-type": reply.contentType });
			res.end(reply.body);
		});
	});
	servers.push(server);
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const addr = server.address();
	if (addr === null || typeof addr === "string") {
		throw new Error("unexpected server address");
	}
	return `http://127.0.0.1:${addr.port}`;
}

function anthropicSseResponse(): string {
	return [
		`event: message_start\ndata: ${JSON.stringify({
			type: "message_start",
			message: {
				id: "msg_01",
				type: "message",
				role: "assistant",
				model: "claude-sonnet-4-5",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: {
					input_tokens: 100,
					cache_creation_input_tokens: 100,
					cache_read_input_tokens: 800,
					output_tokens: 1,
				},
			},
		})}\n\n`,
		`event: content_block_start\ndata: ${JSON.stringify({
			type: "content_block_start",
			index: 0,
			content_block: { type: "text", text: "" },
		})}\n\n`,
		`event: content_block_delta\ndata: ${JSON.stringify({
			type: "content_block_delta",
			index: 0,
			delta: { type: "text_delta", text: "夜雨微凉。" },
		})}\n\n`,
		`event: content_block_stop\ndata: ${JSON.stringify({
			type: "content_block_stop",
			index: 0,
		})}\n\n`,
		`event: message_delta\ndata: ${JSON.stringify({
			type: "message_delta",
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 50 },
		})}\n\n`,
		`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
	].join("");
}

function openAiSseResponse(): string {
	return [
		`data: ${JSON.stringify({
			id: "chatcmpl_1",
			object: "chat.completion.chunk",
			created: 1,
			model: "deepseek-chat",
			choices: [
				{ index: 0, delta: { content: "风起。" }, finish_reason: null },
			],
		})}\n\n`,
		`data: ${JSON.stringify({
			id: "chatcmpl_1",
			object: "chat.completion.chunk",
			created: 1,
			model: "deepseek-chat",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: {
				prompt_tokens: 1000,
				completion_tokens: 20,
				total_tokens: 1020,
				prompt_tokens_details: { cached_tokens: 750 },
			},
		})}\n\n`,
		"data: [DONE]\n\n",
	].join("");
}

describe("p0a-kernel/07：三级缓存断点（BP1/BP2/BP3）、promptTokens 修复与纯 JS 哈希", () => {
	it("CompiledTurnIR 计算 BP1/BP2/BP3 断点并在降级时安全回撤", () => {
		const normal = createCompiledTurnIR({
			coldPrefix: [
				{ role: "system", content: "角色卡" },
				{ role: "system", content: "常驻世界书" },
			],
			chapterArchives: [
				{ id: "a1", startNodeId: "n1", endNodeId: "n4", content: "第一章摘要" },
			],
			historyBlocks: [
				{ nodeId: "n5", role: "user", content: "玩家1" },
				{ nodeId: "n6", role: "assistant", content: "回复1" },
			],
			hotSuffix: [
				{ role: "system", content: "动态世界书与局面" },
				{ role: "user", content: "本轮输入" },
			],
			contract: { role: "system", content: WRITING_CONTRACT },
		});
		expect(normal.cache.breakpoints).toEqual({
			bp1MessageIndex: 1,
			bp2MessageIndex: 2,
			bp3MessageIndex: 4,
		});

		const degradedInHistory = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色卡" }],
			chapterArchives: [
				{ id: "a1", startNodeId: "n1", endNodeId: "n4", content: "第一章摘要" },
			],
			historyBlocks: [
				{ nodeId: "n5", role: "user", content: "玩家1" },
				{ nodeId: "n6", role: "assistant", content: "回复1" },
			],
			hotSuffix: [{ role: "user", content: "本轮输入" }],
			cache: { degraded: true, degradationReason: "历史中插", breakFloor: 2 },
		});
		// breakFloor = 2 时，安全历史区含前 1 楼（index 2），保留 BP1/BP2/BP3 直到击穿楼层之前
		expect(degradedInHistory.cache.breakpoints).toEqual({
			bp1MessageIndex: 0,
			bp2MessageIndex: 1,
			bp3MessageIndex: 2,
		});

		const degradedNoHistory = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色卡" }],
			chapterArchives: [
				{ id: "a1", startNodeId: "n1", endNodeId: "n4", content: "第一章摘要" },
			],
			historyBlocks: [],
			hotSuffix: [{ role: "user", content: "本轮输入" }],
			cache: { degraded: true, degradationReason: "历史中插", breakFloor: 3 },
		});
		expect(degradedNoHistory.cache.breakpoints).toEqual({
			bp1MessageIndex: 0,
			bp2MessageIndex: 1,
			bp3MessageIndex: null,
		});

		const degradedCold = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色卡" }],
			historyBlocks: [{ nodeId: "n5", role: "user", content: "玩家1" }],
			hotSuffix: [{ role: "user", content: "本轮输入" }],
			cache: {
				degraded: true,
				degradationReason: "易变槽位前置",
				breakFloor: 1,
			},
		});
		expect(degradedCold.cache.breakpoints).toEqual({
			bp1MessageIndex: null,
			bp2MessageIndex: null,
			bp3MessageIndex: null,
		});

		const degradedUnknownBreak = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色卡" }],
			historyBlocks: [{ nodeId: "n5", role: "user", content: "玩家1" }],
			hotSuffix: [{ role: "user", content: "本轮输入" }],
			cache: {
				degraded: true,
				degradationReason: "未知击穿",
				breakFloor: null,
			},
		});
		expect(degradedUnknownBreak.cache.breakpoints).toEqual({
			bp1MessageIndex: null,
			bp2MessageIndex: null,
			bp3MessageIndex: null,
		});
	});

	it("anthropic-messages 精准挂载 BP1/BP2/BP3、隔离 hotSuffix 且不超 4 断点，同时修复 promptTokens", async () => {
		const captured: { url: string; body: Record<string, unknown> }[] = [];
		const baseUrl = await startMockHttp((url, body) => {
			captured.push({ url, body });
			return {
				status: 200,
				contentType: "text/event-stream",
				body: anthropicSseResponse(),
			};
		});

		const ir = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "COLD_CARD_AND_LORE" }],
			chapterArchives: [
				{
					id: "arc-1",
					startNodeId: "n1",
					endNodeId: "n4",
					content: "ARCHIVE_CHAPTER_ONE",
				},
			],
			historyBlocks: [
				{ nodeId: "n5", role: "user", content: "HISTORY_USER_5" },
				{ nodeId: "n6", role: "assistant", content: "HISTORY_ASSISTANT_6" },
			],
			hotSuffix: [
				{ role: "system", content: "HOT_SITUATION_VOLATILE" },
				{ role: "system", content: "HOT_LORE_DYNAMIC" },
				{ role: "user", content: "CURRENT_USER_INPUT" },
			],
			contract: { role: "system", content: WRITING_CONTRACT },
		});
		const messages = serializeCompiledTurnIR(ir, { supportsPrefill: false });

		const observedPayloads: unknown[] = [];
		const channel = new PiLlmChannel({
			id: "claude",
			api: "anthropic-messages",
			baseUrl: `${baseUrl}/v1`,
			apiKey: "sk-ant-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 100,
			timeoutMs: 10_000,
			onPayload: (p) => observedPayloads.push(p),
		});

		const stream = channel.stream({
			model: {
				id: "claude-sonnet-4-5",
				contextWindow: 200_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages,
			tools: [
				{
					name: "read_notes",
					description: "读取笔记",
					parameters: { type: "object", properties: {} },
				},
			],
			cacheBreakpoints: ir.cache.breakpoints,
		});
		for await (const _ of stream) {
			// drain stream
		}
		const result = await stream.result();

		expect(result.text).toBe("夜雨微凉。");
		// promptTokens 必须 = input(100) + cacheRead(800) + cacheWrite(100) = 1000
		expect(result.usage.promptTokens).toBe(1000);
		expect(result.usage.cachedTokens).toBe(800);
		const traceCache = cacheTraceFromUsage(result.usage, ir.cache);
		expect(traceCache.cachedTokensRate).toBeCloseTo(0.8, 5);

		expect(captured).toHaveLength(1);
		expect(captured[0]?.url).toMatch(/^\/v1\/messages(?:\?|$)/);
		const wire = captured[0]?.body ?? {};
		const wireSystem = wire.system as Array<{
			type: string;
			text: string;
			cache_control?: { type: string };
		}>;
		expect(wireSystem).toHaveLength(2);
		expect(wireSystem[0]?.text).toBe("COLD_CARD_AND_LORE");
		expect(wireSystem[0]?.cache_control).toEqual({ type: "ephemeral" }); // BP1
		expect(wireSystem[1]?.text).toBe("ARCHIVE_CHAPTER_ONE");
		expect(wireSystem[1]?.cache_control).toEqual({ type: "ephemeral" }); // BP2
		// 易变 hotSuffix 绝不被 collapseSystemMessages 提进 system
		for (const sysBlock of wireSystem) {
			expect(sysBlock.text).not.toContain("HOT_SITUATION_VOLATILE");
			expect(sysBlock.text).not.toContain("HOT_LORE_DYNAMIC");
			expect(sysBlock.text).not.toContain(WRITING_CONTRACT);
		}

		const wireMsgs = wire.messages as Array<{
			role: string;
			content:
				| string
				| Array<{ type: string; text?: string; cache_control?: unknown }>;
		}>;
		// historyBlocks 末条（index 1: HISTORY_ASSISTANT_6）挂 BP3
		expect(wireMsgs[1]?.role).toBe("assistant");
		const bp3Blocks = wireMsgs[1]?.content as Array<{
			text?: string;
			cache_control?: unknown;
		}>;
		expect(bp3Blocks[0]?.text).toBe("HISTORY_ASSISTANT_6");
		expect(bp3Blocks[0]?.cache_control).toEqual({ type: "ephemeral" });

		// pi-ai 默认加在 messages[last] 上的 cache_control 已被清除
		const lastMsg = wireMsgs.at(-1);
		if (Array.isArray(lastMsg?.content)) {
			for (const b of lastMsg.content) {
				expect(b.cache_control).toBeUndefined();
			}
		}

		// 统计全请求 cache_control 数量 <= 4（tools 1 + BP1 + BP2 + BP3 = 4）
		let ccCount = 0;
		for (const s of wireSystem) if (s.cache_control) ccCount += 1;
		for (const t of (wire.tools as Array<{ cache_control?: unknown }>) ?? []) {
			if (t.cache_control) ccCount += 1;
		}
		for (const m of wireMsgs) {
			if (Array.isArray(m.content)) {
				for (const b of m.content) if (b.cache_control) ccCount += 1;
			}
		}
		expect(ccCount).toBeLessThanOrEqual(4);
		expect(observedPayloads).toHaveLength(1);
	});

	it("Gemini 隔离 hotSuffix 避免污染 systemInstruction、绝不输出 cache_control，且支持显式 cachedContent", () => {
		const ir = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "COLD_SYSTEM" }],
			chapterArchives: [
				{ id: "a1", startNodeId: "n1", endNodeId: "n2", content: "ARCHIVE_1" },
			],
			historyBlocks: [
				{ nodeId: "n3", role: "user", content: "HIST_U" },
				{ nodeId: "n4", role: "assistant", content: "HIST_A" },
			],
			hotSuffix: [
				{ role: "system", content: "HOT_DYNAMIC_SITUATION" },
				{ role: "user", content: "NOW_INPUT" },
			],
		});
		const rawMessages = serializeCompiledTurnIR(ir);
		const prepared = prepareBreakpointMessages(
			rawMessages,
			ir.cache.breakpoints,
			"google-generative-ai",
		);
		expect(prepared.plan).not.toBeNull();
		// hotSuffix 的 system 已转为 user，确保 collapseSystemMessages 不会污染 systemInstruction
		const systemContents = prepared.messages
			.filter((m) => m.role === "system")
			.map((m) => m.content);
		expect(systemContents).toEqual(["COLD_SYSTEM", "ARCHIVE_1"]);
		expect(systemContents.join("\n")).not.toContain("HOT_DYNAMIC_SITUATION");

		const mockGeminiPayload = {
			config: {
				systemInstruction: "COLD_SYSTEM\n\nARCHIVE_1",
				tools: [{ functionDeclarations: [] }],
				cache_control: { type: "ephemeral" },
			},
			contents: [
				{ role: "user", parts: [{ text: "HIST_U" }] },
				{ role: "model", parts: [{ text: "HIST_A" }] },
				{ role: "user", parts: [{ text: "HOT_DYNAMIC_SITUATION" }] },
				{ role: "user", parts: [{ text: "NOW_INPUT" }] },
			],
		};
		const implicit = applyCacheBreakpointsToPayload(
			structuredClone(mockGeminiPayload),
			"google-generative-ai",
			prepared.plan,
		) as { config: Record<string, unknown>; contents: unknown[] };
		expect(implicit.config.cache_control).toBeUndefined();
		expect(implicit.config.systemInstruction).toBe("COLD_SYSTEM\n\nARCHIVE_1");
		expect(implicit.contents).toHaveLength(4);

		const explicit = applyCacheBreakpointsToPayload(
			structuredClone(mockGeminiPayload),
			"google-vertex",
			prepared.plan,
			{
				geminiCachedContent: {
					name: "cachedContents/abc",
					cachedContentsCount: 2,
				},
			},
		) as { config: Record<string, unknown>; contents: unknown[] };
		expect(explicit.config.cachedContent).toBe("cachedContents/abc");
		expect(explicit.config.systemInstruction).toBeUndefined();
		expect(explicit.config.tools).toBeUndefined();
		expect(explicit.contents).toHaveLength(2);
	});

	it("OpenAI 兼容渠道保持零侵入（消息与载荷完全不注入 cache_control）", async () => {
		const captured: Record<string, unknown>[] = [];
		const baseUrl = await startMockHttp((_url, body) => {
			captured.push(body);
			return {
				status: 200,
				contentType: "text/event-stream",
				body: openAiSseResponse(),
			};
		});

		const ir = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "COLD_PROMPT" }],
			chapterArchives: [
				{ id: "a1", startNodeId: "n1", endNodeId: "n2", content: "ARC_1" },
			],
			historyBlocks: [{ nodeId: "n3", role: "user", content: "HIST_1" }],
			hotSuffix: [
				{ role: "system", content: "HOT_SYS" },
				{ role: "user", content: "INPUT" },
			],
		});
		const channel = new PiLlmChannel({
			id: "openai",
			api: "openai-completions",
			baseUrl: `${baseUrl}/v1`,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 100,
			timeoutMs: 10_000,
		});
		const stream = channel.stream({
			model: {
				id: "deepseek-chat",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: serializeCompiledTurnIR(ir),
			cacheBreakpoints: ir.cache.breakpoints,
		});
		for await (const _ of stream) {
			// drain
		}
		const result = await stream.result();
		expect(result.text).toBe("风起。");
		expect(result.usage.promptTokens).toBe(1000);
		expect(result.usage.cachedTokens).toBe(750);
		const rawJson = JSON.stringify(captured[0]);
		expect(rawJson).not.toContain("cache_control");
	});

	it("channels.ts 支持 anthropic-messages 且 providerResultFromMessage 正确累加缓存 token", () => {
		const yaml = `
channels:
  claude:
    api: anthropic-messages
    baseUrl: https://example.com
    apiKey: \${ANTHROPIC_KEY}
models:
  main:
    id: claude-sonnet-4-5
    contextWindow: 200000
    maxTokens: 8192
    channels: [claude]
`;
		const parsed = parseChannelsConfig(yaml, { ANTHROPIC_KEY: "sk-ant" });
		expect(parsed.channels.get("claude")?.api).toBe("anthropic-messages");
		expect(resolveProviderApiKey("anthropic-messages", "")).toBe("unused");

		const result = providerResultFromMessage(
			{
				role: "assistant",
				content: [{ type: "text", text: "ok" }],
				api: "anthropic-messages",
				provider: "claude",
				model: "claude-sonnet-4-5",
				usage: {
					input: 120,
					output: 30,
					cacheRead: 800,
					cacheWrite: 80,
					totalTokens: 1030,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: Date.now(),
			},
			200,
			undefined,
		);
		expect(result.usage.promptTokens).toBe(1000);
		expect(result.usage.cachedTokens).toBe(800);
	});

	it("prompt-view-cache.ts 零 node:crypto 依赖，纯 JS 哈希与 ancestorPathHash 稳定且对变更敏感", () => {
		const src = readFileSync(
			join(import.meta.dirname, "../src/blocks/prompt-view-cache.ts"),
			"utf8",
		);
		expect(src).not.toContain("node:crypto");

		expect(hashDeterministicHex("abc", 16)).toBe(
			hashDeterministicHex("abc", 16),
		);
		expect(hashDeterministicHex("abc", 24)).toHaveLength(24);
		expect(hashDeterministicHex("abc", 16)).not.toBe(
			hashDeterministicHex("abd", 16),
		);

		const basePath = [
			{ id: "n1", role: "assistant", raw: "第一楼" },
			{ id: "n2", role: "user", raw: "第二楼" },
		];
		const editedPath = [
			{ id: "n1", role: "assistant", raw: "第一楼已改" },
			{ id: "n2", role: "user", raw: "第二楼" },
		];
		const swipedPath = [
			{ id: "n1b", role: "assistant", raw: "第一楼" },
			{ id: "n2", role: "user", raw: "第二楼" },
		];
		expect(computeAncestorPathHash(basePath)).toBe(
			computeAncestorPathHash(basePath),
		);
		expect(computeAncestorPathHash(basePath)).not.toBe(
			computeAncestorPathHash(editedPath),
		);
		expect(computeAncestorPathHash(basePath)).not.toBe(
			computeAncestorPathHash(swipedPath),
		);
	});

	it("mode === 'none' 时仍改写 archiveEnd 之后的 system -> user，且同步 tools.cache_control TTL 与 cacheRetention='none' 跳过 Gemini 缓存", () => {
		const ir = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "COLD_SYS" }],
			chapterArchives: [
				{
					id: "ch-1",
					startNodeId: "n1",
					endNodeId: "n2",
					content: "ARCHIVE_1",
				},
			],
			historyBlocks: [
				{
					kind: "scene-anchor",
					nodeId: "scene-anchor:u3",
					sceneStartNodeId: "u3",
					anchorHash: "h1",
					role: "system",
					content: "SCENE_ANCHOR_2",
				},
				{ nodeId: "u3", role: "user", content: "继续走" },
			],
			hotSuffix: [{ role: "system", content: "HOT_SUFFIX_SYS" }],
			contract: { role: "system", content: WRITING_CONTRACT },
		});
		const messages = serializeCompiledTurnIR(ir);
		const prepNone = prepareBreakpointMessages(
			messages,
			ir.cache.breakpoints,
			"openai-completions",
		);
		expect(prepNone.plan).toBeNull();
		// archiveEnd 之后的 system 消息降级为 user 并与后续相邻 user 合并，避免 collapseSystemMessages 合并到 messages[0] 且消除连续 user
		expect(prepNone.messages[0]?.role).toBe("system");
		expect(prepNone.messages[1]?.role).toBe("system");
		expect(prepNone.messages[2]?.role).toBe("user");
		expect(prepNone.messages[2]?.content).toBe("SCENE_ANCHOR_2\n\n继续走");
		expect(prepNone.messages[3]?.role).toBe("user");
		expect(prepNone.messages[3]?.content).toContain("HOT_SUFFIX_SYS");
		expect(prepNone.messages[3]?.content).toContain(WRITING_CONTRACT);
		expect(prepNone.messages).toHaveLength(4);

		// Anthropic 1h cacheRetention 同步 tools[*].cache_control TTL
		const anthropicMessages = [
			{ role: "system" as const, content: "COLD" },
			{ role: "user" as const, content: "HI" },
		];
		const anthropicPayload: Record<string, unknown> = {
			system: "COLD",
			messages: [{ role: "user", content: [{ type: "text", text: "HI" }] }],
			tools: [
				{
					name: "read_notes",
					cache_control: { type: "ephemeral" },
				},
			],
		};
		const prepLong = prepareBreakpointMessages(
			anthropicMessages,
			{ bp1MessageIndex: 0, bp2MessageIndex: null, bp3MessageIndex: 1 },
			"anthropic-messages",
		);
		applyCacheBreakpointsToPayload(
			anthropicPayload,
			"anthropic-messages",
			prepLong.plan,
			{ cacheRetention: "long" },
		);
		const tools = anthropicPayload.tools as Array<{
			cache_control?: { type: string; ttl?: string };
		}>;
		expect(tools[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });

		// Gemini cacheRetention='none' 跳过 cachedContent
		const prepGemini = prepareBreakpointMessages(
			anthropicMessages,
			{ bp1MessageIndex: 0, bp2MessageIndex: null, bp3MessageIndex: 1 },
			"google-generative-ai",
		);
		const geminiPayload: {
			config: Record<string, unknown>;
			contents: unknown[];
		} = {
			config: { systemInstruction: "COLD" },
			contents: [{ role: "user", parts: [{ text: "HI" }] }],
		};
		applyCacheBreakpointsToPayload(
			geminiPayload,
			"google-generative-ai",
			prepGemini.plan,
			{
				cacheRetention: "none",
				geminiCachedContent: { name: "cachedContents/test-123" },
			},
		);
		expect(geminiPayload.config.cachedContent).toBeUndefined();
	});

	it("degraded + breakFloor > 1 时 BP3 精准落在 breakFloor - 1 且后续 atDepth system 消息转为 user 不上提", async () => {
		const captured: Record<string, unknown>[] = [];
		const baseUrl = await startMockHttp((_url, body) => {
			captured.push(body);
			return {
				status: 200,
				contentType: "text/event-stream",
				body: anthropicSseResponse(),
			};
		});

		const ir = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "COLD_CARD" }],
			chapterArchives: [
				{ id: "a1", startNodeId: "n1", endNodeId: "n2", content: "ARC_1" },
			],
			historyBlocks: [
				{ nodeId: "f1", role: "user", content: "HIST_F1" },
				{ nodeId: "f2", role: "assistant", content: "HIST_F2" },
				{ nodeId: "f3", role: "user", content: "HIST_F3" },
				{ nodeId: "f4", role: "assistant", content: "HIST_F4" },
			],
			hotSuffix: [{ role: "user", content: "CURRENT_TURN_INPUT" }],
			cache: {
				degraded: true,
				degradationReason: "历史中插位于第 3 楼之前",
				breakFloor: 3,
			},
		});
		// coldPrefix(1) + archive(1) + safeHistory(breakFloor - 1 = 2) -> bp3 = 1 + 1 + 2 - 1 = 3
		expect(ir.cache.breakpoints).toEqual({
			bp1MessageIndex: 0,
			bp2MessageIndex: 1,
			bp3MessageIndex: 3,
		});

		// 模拟 TransportRewriter 在第 3 楼之前（index 4）中插了一条 atDepth system 消息
		const rewrittenMessages = [
			{ role: "system" as const, content: "COLD_CARD" },
			{ role: "system" as const, content: "ARC_1" },
			{ role: "user" as const, content: "HIST_F1" },
			{ role: "assistant" as const, content: "HIST_F2" },
			{ role: "system" as const, content: "AT_DEPTH_INJECTED_SYS" },
			{ role: "user" as const, content: "HIST_F3" },
			{ role: "assistant" as const, content: "HIST_F4" },
			{ role: "user" as const, content: "CURRENT_TURN_INPUT" },
		];

		// 1. OpenAI 兼容渠道：index 4 的 atDepth system 必须转为 user，绝不留在 system
		const prepOpenAi = prepareBreakpointMessages(
			rewrittenMessages,
			ir.cache.breakpoints,
			"openai-completions",
		);
		expect(prepOpenAi.messages[0]?.role).toBe("system");
		expect(prepOpenAi.messages[1]?.role).toBe("system");
		expect(prepOpenAi.messages[4]).toEqual({
			role: "user",
			content: "<context>\nAT_DEPTH_INJECTED_SYS\n</context>\n\nHIST_F3",
		});

		// 2. Gemini：atDepth system 转为 user 并与后续 user 合并（0 连续 user），不污染 coldSystemTexts / archiveSystemTexts
		const prepGemini = prepareBreakpointMessages(
			rewrittenMessages,
			ir.cache.breakpoints,
			"google-generative-ai",
		);
		expect(prepGemini.plan?.coldSystemTexts).toEqual(["COLD_CARD"]);
		expect(prepGemini.plan?.archiveSystemTexts).toEqual(["ARC_1"]);
		expect(prepGemini.plan?.historyNonSysCount).toBe(2);
		expect(prepGemini.messages[4]).toEqual({
			role: "user",
			content: "<context>\nAT_DEPTH_INJECTED_SYS\n</context>\n\nHIST_F3",
		});

		// 3. Anthropic 真实发包验证：wire.system 不含 AT_DEPTH_INJECTED_SYS，BP3 精准落在 HIST_F2
		const channel = new PiLlmChannel({
			id: "claude-degraded",
			api: "anthropic-messages",
			baseUrl: `${baseUrl}/v1`,
			apiKey: "sk-ant-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 100,
			timeoutMs: 10_000,
		});
		const stream = channel.stream({
			model: {
				id: "claude-sonnet-4-5",
				contextWindow: 200_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: rewrittenMessages,
			cacheBreakpoints: ir.cache.breakpoints,
		});
		for await (const _ of stream) {
			// drain
		}
		await stream.result();

		const wire = captured[0] ?? {};
		const wireSystem = wire.system as Array<{
			text: string;
			cache_control?: unknown;
		}>;
		expect(wireSystem.map((b) => b.text)).toEqual(["COLD_CARD", "ARC_1"]);
		expect(
			wireSystem.every((b) => !b.text.includes("AT_DEPTH_INJECTED_SYS")),
		).toBe(true);
		const wireMsgs = wire.messages as Array<{
			role: string;
			content:
				| string
				| Array<{ type: string; text?: string; cache_control?: unknown }>;
		}>;
		// wireMsgs[1] 是 HIST_F2（第 2 楼 = breakFloor - 1），挂 BP3
		const bp3Blocks = wireMsgs[1]?.content as Array<{
			text?: string;
			cache_control?: unknown;
		}>;
		expect(bp3Blocks[0]?.text).toBe("HIST_F2");
		expect(bp3Blocks[0]?.cache_control).toEqual({ type: "ephemeral" });
		// wireMsgs[2] 是被转为 user 的 atDepth 中插消息，无 cache_control
		expect(wireMsgs[2]?.role).toBe("user");
		expect(JSON.stringify(wireMsgs[2]?.content)).toContain(
			"AT_DEPTH_INJECTED_SYS",
		);
	});
});
