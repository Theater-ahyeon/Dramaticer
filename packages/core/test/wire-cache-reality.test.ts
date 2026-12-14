import { afterEach, describe, expect, it } from "vitest";
import {
	type AssembledContext,
	type LlmChannel,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	PiLlmChannel,
	SCENE_ARCHIVE_JOB_KIND,
	SCENE_LOG_JOB_KIND,
	StoryPluginAssembler,
	applyCacheBreakpointsToPayload,
	assembleContext,
	clearEndpointParamCaps,
	compileTurnContext,
	configureEndpointCapsPersistence,
	createDefaultContextTemplate,
	createEventStream,
	createMemorySlotProvider,
	createPersonaSlotProvider,
	createSceneArchiveHandler,
	createSceneLogHandler,
	emptyHostExtensions,
	evaluateGeminiContextCacheEligibility,
	filterFastTurnToolsForAvailableData,
	getEndpointParamCaps,
	migrateLoreEntriesToNative,
	prepareBreakpointMessages,
	probeChannel,
	readNotebookPages,
	renderSituationCard,
	resolveModelFamilyTokenOptions,
	runScenePrefilter,
	serializeCompiledTurnIR,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeOkResult(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: {
			promptTokens: 50,
			completionTokens: 20,
			totalTokens: 70,
			reasoningTokens: 0,
			cachedTokens: 0,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
}

function makeFakeStreamingClient(reply = "她轻轻颔首。"): {
	client: LlmStreamingClient;
	requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const result = makeOkResult(reply);
	return {
		requests,
		client: {
			async complete(request) {
				requests.push(request);
				return result;
			},
			stream(request) {
				requests.push(request);
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: reply });
					return result;
				});
			},
		},
	};
}

afterEach(() => {
	configureEndpointCapsPersistence(null);
	clearEndpointParamCaps();
});

describe("Wave A1：真实缓存断点、端能力持久化、尾部聚焦与零浪费组装", () => {
	it("OpenRouter Anthropic 在 post-collapse messages 上精准标 BP1/BP3 并剥离尾消息 cache_control，且支持 endpoint-caps 持久化", async () => {
		const savedSnapshots: Record<string, unknown>[] = [];
		configureEndpointCapsPersistence({
			load: () => ({
				"openai-completions\u0000https://example.invalid/strict/v1": {
					rejectsEnableThinking: true,
					supportsJsonObject: false,
					updatedAt: 1000,
				},
			}),
			save: (caps) => {
				savedSnapshots.push(caps);
			},
		});
		expect(
			getEndpointParamCaps(
				"openai-completions",
				"https://example.invalid/strict/v1",
			),
		).toMatchObject({
			rejectsEnableThinking: true,
			supportsJsonObject: false,
		});

		const openRouterBodies: Record<string, unknown>[] = [];
		const openRouterHeaders: Record<string, string>[] = [];
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("openrouter.ai")) {
				const rawHeaders = new Headers(init?.headers);
				const hdrs: Record<string, string> = {};
				rawHeaders.forEach((v, k) => {
					hdrs[k.toLowerCase()] = v;
				});
				openRouterHeaders.push(hdrs);
				openRouterBodies.push(
					JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
				);
				const sse = [
					`data: ${JSON.stringify({
						id: "or-1",
						choices: [
							{ index: 0, delta: { content: "OK" }, finish_reason: null },
						],
					})}\n\n`,
					`data: ${JSON.stringify({
						id: "or-1",
						choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
						usage: {
							prompt_tokens: 20,
							completion_tokens: 2,
							total_tokens: 22,
						},
					})}\n\n`,
					"data: [DONE]\n\n",
				].join("");
				return new Response(sse, {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			return new Response(
				JSON.stringify({
					error: { message: "Unknown parameter: response_format" },
				}),
				{ status: 400, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		try {
			const orChannel = new PiLlmChannel({
				id: "or-main",
				api: "openai-completions",
				baseUrl: ["https:", "//", "openrouter.ai/api/v1"].join(""),
				apiKey: "or-key",
				requestsPerMinute: 60,
				maxRetries: 0,
				retryBaseDelayMs: 10,
				timeoutMs: 5_000,
				cacheRetention: "short",
			});
			const stream = orChannel.stream({
				model: {
					id: "anthropic/claude-sonnet-4",
					contextWindow: 200_000,
					maxTokens: 4_096,
					reasoning: false,
				},
				messages: [
					{ role: "system", content: "COLD_PERSONA" },
					{ role: "system", content: "COLD_RULES" },
					{ role: "user", content: "TURN1_USER" },
					{ role: "assistant", content: "TURN1_ASSISTANT" },
					{ role: "system", content: "HOT_SITUATION" },
					{ role: "user", content: "TURN2_PLAYER" },
				],
				cacheBreakpoints: {
					bp1MessageIndex: 1,
					bp2MessageIndex: null,
					bp3MessageIndex: 3,
				},
				promptCacheKey: "dramaticer:writer:story-or",
			});
			for await (const _ev of stream) {
				// consume stream
			}
			await stream.result();

			expect(openRouterBodies).toHaveLength(1);
			const msgs = openRouterBodies[0]?.messages as Array<{
				role: string;
				content: unknown;
			}>;
			// pi-ai 将两条 system 折叠进 messages[0]，hotSuffix 合并进末尾 user
			expect(msgs.map((m) => m.role)).toEqual([
				"system",
				"user",
				"assistant",
				"user",
			]);
			// BP1 落在 messages[0]
			expect(msgs[0]?.content).toEqual([
				{
					type: "text",
					text: "COLD_PERSONA\n\nCOLD_RULES",
					cache_control: { type: "ephemeral" },
				},
			]);
			// BP3 落在最后已完成的 assistant（index 2）
			expect(msgs[2]?.content).toEqual([
				{
					type: "text",
					text: "TURN1_ASSISTANT",
					cache_control: { type: "ephemeral" },
				},
			]);
			// 易变尾消息绝不带 cache_control 且包含 <context> + 玩家输入
			const tailContent = msgs[3]?.content;
			const tailText =
				typeof tailContent === "string"
					? tailContent
					: Array.isArray(tailContent)
						? tailContent
								.map((part: { text?: string; cache_control?: unknown }) => {
									expect(part.cache_control).toBeUndefined();
									return part.text ?? "";
								})
								.join("")
						: "";
			expect(tailText).toContain("<context>\nHOT_SITUATION\n</context>");
			expect(tailText.endsWith("TURN2_PLAYER")).toBe(true);
			// OpenRouter session affinity header
			expect(openRouterHeaders[0]?.["x-session-id"]).toBe(
				"dramaticer:writer:story-or",
			);

			// 模拟 json_object 被 400 拒绝 -> 触发 fallback 并持久化 supportsJsonObject: false
			let attempt = 0;
			globalThis.fetch = (async () => {
				attempt += 1;
				if (attempt === 1) {
					return new Response(
						JSON.stringify({
							error: { message: "Unknown parameter: response_format" },
						}),
						{ status: 400, headers: { "content-type": "application/json" } },
					);
				}
				const sse = [
					`data: ${JSON.stringify({
						id: "ok-2",
						choices: [
							{ index: 0, delta: { content: "{}" }, finish_reason: "stop" },
						],
					})}\n\n`,
					"data: [DONE]\n\n",
				].join("");
				return new Response(sse, {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}) as typeof fetch;

			const jsonChannel = new PiLlmChannel({
				id: "compat-no-json",
				api: "openai-completions",
				baseUrl: "https://example.invalid/no-json/v1",
				apiKey: "k",
				requestsPerMinute: 60,
				maxRetries: 0,
				retryBaseDelayMs: 10,
				timeoutMs: 5_000,
			});
			const jStream = jsonChannel.stream({
				model: {
					id: "test-model",
					contextWindow: 32_000,
					maxTokens: 1_024,
					reasoning: false,
				},
				messages: [{ role: "user", content: "extract" }],
				responseFormat: "json_object",
			});
			for await (const _e of jStream) {
				// consume
			}
			const jRes = await jStream.result();
			expect(jRes.text).toBe("{}");
			await Promise.resolve();
			expect(
				getEndpointParamCaps(
					"openai-completions",
					"https://example.invalid/no-json/v1",
				)?.supportsJsonObject,
			).toBe(false);
			expect(savedSnapshots.length).toBeGreaterThan(0);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("applyCacheBreakpointsToPayload 在 openrouter-anthropic 下对手动构造的 post-collapse 载荷也精准定位", () => {
		const prepared = prepareBreakpointMessages(
			[
				{ role: "system", content: "SYS_1" },
				{ role: "system", content: "SYS_2" },
				{ role: "user", content: "U1" },
				{ role: "assistant", content: "A1" },
				{ role: "system", content: "HOT" },
				{ role: "user", content: "U2" },
			],
			{ bp1MessageIndex: 1, bp2MessageIndex: null, bp3MessageIndex: 3 },
			"openai-completions",
			{ openRouterAnthropic: true },
		);
		const payload = {
			messages: [
				{ role: "system", content: "SYS_1\n\nSYS_2" },
				{ role: "user", content: "U1" },
				{ role: "assistant", content: "A1" },
				{
					role: "user",
					content: [
						{
							type: "text",
							text: "<context>\nHOT\n</context>\n\nU2",
							cache_control: { type: "ephemeral" },
						},
					],
				},
			],
		};
		const mapped = applyCacheBreakpointsToPayload(
			payload,
			"openai-completions",
			prepared.plan,
			{ openRouterAnthropic: true },
		) as { messages: Array<{ content: unknown }> };
		expect(mapped.messages[0]?.content).toEqual([
			{
				type: "text",
				text: "SYS_1\n\nSYS_2",
				cache_control: { type: "ephemeral" },
			},
		]);
		expect(mapped.messages[2]?.content).toEqual([
			{ type: "text", text: "A1", cache_control: { type: "ephemeral" } },
		]);
		// 易变尾消息上的 cache_control 必须被清除
		expect(mapped.messages[3]?.content).toEqual([
			{ type: "text", text: "<context>\nHOT\n</context>\n\nU2" },
		]);
	});

	it("probeCacheStats 附带 bp1MessageIndex: 0 与 promptCacheKey，且 Gemini >32k 触发显式缓存资格判定", async () => {
		const seen: LlmProviderRequestSnapshot[] = [];
		interface LlmProviderRequestSnapshot {
			cacheBreakpoints: unknown;
			promptCacheKey: string | null | undefined;
		}
		let cacheProbeCount = 0;
		const fakeChannel: LlmChannel = {
			id: "ch-probe",
			baseUrl: "http://localhost",
			apiKey: "",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 10,
			stream(req: {
				cacheBreakpoints?: unknown;
				promptCacheKey?: string | null;
			}) {
				seen.push({
					cacheBreakpoints: req.cacheBreakpoints,
					promptCacheKey: req.promptCacheKey,
				});
				if (req.cacheBreakpoints !== undefined) {
					cacheProbeCount += 1;
				}
				const cachedTokens =
					req.cacheBreakpoints !== undefined && cacheProbeCount === 2 ? 80 : 0;
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: "OK" });
					return {
						text: "OK",
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "m",
						usage: {
							promptTokens: 100,
							completionTokens: 2,
							totalTokens: 102,
							reasoningTokens: 0,
							cachedTokens,
						},
						raw: null,
						retryable: false,
						status: 200,
						errorMessage: null,
						continuation: null,
					};
				});
			},
		};
		const probe = await probeChannel({
			channel: fakeChannel,
			model: {
				id: "m",
				contextWindow: 128_000,
				maxTokens: 2_048,
				reasoning: false,
			},
		});
		expect(probe.cacheStats).toBe("supported");
		const cacheProbes = seen.filter((s) => s.cacheBreakpoints !== undefined);
		expect(cacheProbes.length).toBeGreaterThanOrEqual(2);
		expect(cacheProbes[0]?.cacheBreakpoints).toEqual({
			bp1MessageIndex: 0,
			bp2MessageIndex: null,
			bp3MessageIndex: null,
		});
		expect(typeof cacheProbes[0]?.promptCacheKey).toBe("string");

		const smallGem = evaluateGeminiContextCacheEligibility({
			api: "google-generative-ai",
			messages: [
				{ role: "system", content: "短设定" },
				{ role: "user", content: "你好" },
			],
			breakpoints: {
				bp1MessageIndex: 0,
				bp2MessageIndex: null,
				bp3MessageIndex: null,
			},
		});
		expect(smallGem.eligible).toBe(false);
		expect(smallGem.reason).toBe("below_threshold");

		const bigGem = evaluateGeminiContextCacheEligibility({
			api: "google-generative-ai",
			messages: [
				{ role: "system", content: "世".repeat(33_000) },
				{ role: "user", content: "你好" },
			],
			breakpoints: {
				bp1MessageIndex: 0,
				bp2MessageIndex: null,
				bp3MessageIndex: null,
			},
		});
		expect(bigGem.eligible).toBe(true);
		expect(bigGem.reason).toBe("eligible");
		expect(bigGem.prefixHash).not.toBeNull();
	});

	it("Turn 1 historyBlocks=[] 且 bp3=null；Turn 2+ bp3 在最后助手楼层；supportsMidConvoSystemMessages 与 <context> 包裹符合契约", () => {
		const turn1Assembled: AssembledContext = {
			messages: [
				{ role: "system", content: "CARD" },
				{ role: "user", content: "推开铁门" },
				{ role: "system", content: "【写作契约】" },
			],
			segments: [
				{
					segmentId: "character",
					kind: "slot",
					slot: "character",
					source: "character",
					tokens: 10,
					messages: [{ role: "system", content: "CARD" }],
				},
				{
					segmentId: "history",
					kind: "slot",
					slot: "history",
					source: "history",
					tokens: 5,
					messages: [{ role: "user", content: "推开铁门" }],
					historyBlocks: [{ nodeId: "u1", role: "user", content: "推开铁门" }],
				},
				{
					segmentId: "protocol",
					kind: "static",
					slot: null,
					source: "protocol",
					tokens: 5,
					messages: [{ role: "system", content: "【写作契约】" }],
				},
			],
			trace: { totalTokens: 20, budgetTokens: 8_000, entries: [] },
			references: {
				loreEntryIds: [],
				sceneAnalysisNodeId: null,
				retrievalNodeIds: [],
			},
		};
		const compiled1 = compileTurnContext({
			assembled: turn1Assembled,
			budgetTokens: 8_000,
			hotSuffixBudgetTokens: 800,
			supplements: [
				{
					id: "situation",
					source: "situation",
					zone: "hotSuffix",
					priority: 80,
					messages: [{ role: "system", content: "此刻雨夜" }],
				},
			],
		});
		expect(compiled1.ir.historyBlocks).toHaveLength(0);
		expect(compiled1.cache.breakpoints?.bp3MessageIndex).toBeNull();
		const serialized1 = serializeCompiledTurnIR(compiled1.ir);
		expect(serialized1.at(-1)).toEqual({ role: "user", content: "推开铁门" });
		expect(serialized1.at(-2)).toEqual({
			role: "system",
			content: "【写作契约】",
		});

		const prepStrict = prepareBreakpointMessages(
			serialized1,
			compiled1.cache.breakpoints,
			"anthropic-messages",
		);
		expect(prepStrict.messages.map((m) => m.role)).toEqual(["system", "user"]);
		expect(prepStrict.messages[1]?.content).toContain("<context>");
		expect(prepStrict.messages[1]?.content).toContain("此刻雨夜");
		expect(prepStrict.messages[1]?.content).toContain("【写作契约】");
		expect(prepStrict.messages[1]?.content.endsWith("推开铁门")).toBe(true);

		const prepMidSys = prepareBreakpointMessages(
			serialized1,
			compiled1.cache.breakpoints,
			"openai-completions",
			{ supportsMidConvoSystemMessages: true },
		);
		expect(prepMidSys.messages.map((m) => m.role)).toEqual([
			"system",
			"system",
			"user",
		]);
		expect(prepMidSys.messages[2]).toEqual({
			role: "user",
			content: "推开铁门",
		});
	});

	it("hotSuffix 按槽位软上限比例截断（4 槽共存在 800t 内），plan 扩展至 1600t 且 plan:本轮准备 <= 450t", () => {
		const makeSeg = (
			id: string,
			slot: "lore_dynamic" | "situation" | "memory" | "director",
			priority: number,
			linesCount: number,
		) => ({
			segmentId: id,
			kind: "slot" as const,
			slot,
			source: id,
			tokens: priority,
			messages: [
				{
					role: "system" as const,
					content: Array.from(
						{ length: linesCount },
						(_, idx) => `${id}第${idx + 1}条信息：风雪夜归人，旧账未清。`,
					).join("\n"),
				},
			],
		});
		const segments = [
			{
				segmentId: "character",
				kind: "slot" as const,
				slot: "character" as const,
				source: "character",
				tokens: 100,
				messages: [{ role: "system" as const, content: "COLD" }],
			},
			makeSeg("lore_dynamic", "lore_dynamic", 90, 35),
			makeSeg("situation", "situation", 85, 25),
			makeSeg("memory", "memory", 75, 25),
			makeSeg("director", "director", 70, 25),
		];
		const assembled: AssembledContext = {
			messages: segments.flatMap((s) => s.messages),
			segments,
			trace: {
				totalTokens: 1500,
				budgetTokens: 16_000,
				entries: segments.map((s, idx) => ({
					segmentId: s.segmentId,
					kind: s.kind,
					slot: s.slot,
					source: s.segmentId,
					priority: 90 - idx * 5,
					tokens: 350,
					status: "included" as const,
				})),
			},
			references: {
				loreEntryIds: [],
				sceneAnalysisNodeId: null,
				retrievalNodeIds: [],
			},
		};
		const compiled = compileTurnContext({
			assembled,
			budgetTokens: 16_000,
			hotSuffixBudgetTokens: 800,
		});
		expect(compiled.ir.cache.zoneTokens?.hotSuffix ?? 9999).toBeLessThanOrEqual(
			800,
		);
		for (const id of ["lore_dynamic", "situation", "memory", "director"]) {
			expect(
				compiled.trace.entries.find((e) => e.segmentId === id)?.status,
			).toBe("included");
		}

		// plan:本轮准备 在 1600t 预算下仍受 <= 450t 硬软上限约束
		const planCompiled = compileTurnContext({
			assembled: {
				messages: [{ role: "system", content: "COLD" }],
				segments: [
					{
						segmentId: "character",
						kind: "slot",
						slot: "character",
						source: "character",
						tokens: 10,
						messages: [{ role: "system", content: "COLD" }],
					},
				],
				trace: { totalTokens: 10, budgetTokens: 16_000, entries: [] },
				references: {
					loreEntryIds: [],
					sceneAnalysisNodeId: null,
					retrievalNodeIds: [],
				},
			},
			budgetTokens: 16_000,
			hotSuffixBudgetTokens: 1_600,
			supplements: [
				{
					id: "plan:本轮准备",
					source: "plan:本轮准备",
					zone: "hotSuffix",
					priority: 92,
					messages: [
						{
							role: "system",
							content: Array.from(
								{ length: 60 },
								(_, idx) => `规划要点${idx + 1}：林雪在门口停步试探来意。`,
							).join("\n"),
						},
					],
				},
			],
		});
		const planEntry = planCompiled.trace.entries.find(
			(e) => e.segmentId === "plan:本轮准备",
		);
		expect(planEntry?.status).toBe("included");
		expect(planEntry?.tokens ?? 9999).toBeLessThanOrEqual(450);
	});

	it("resolveModelFamilyTokenOptions、createPersonaSlotProvider 前缀与 renderSituationCard 空持有者修复", async () => {
		expect(
			resolveModelFamilyTokenOptions("anthropic/claude-sonnet-4")
				.cjkCharsPerToken,
		).toBe(0.7);
		expect(resolveModelFamilyTokenOptions("gpt-4o").cjkCharsPerToken).toBe(1.0);
		expect(
			resolveModelFamilyTokenOptions("google/gemini-2.5-pro").cjkCharsPerToken,
		).toBe(1.0);
		expect(
			resolveModelFamilyTokenOptions("deepseek-chat").cjkCharsPerToken,
		).toBe(1.5);

		const persona = await createPersonaSlotProvider(
			"你是一名落魄剑客。",
		).provide({
			slot: "persona",
			storyId: "s",
			nodeId: null,
			switches: {},
			state: {},
		});
		expect(persona?.messages[0]?.content.startsWith("【玩家扮演角色】")).toBe(
			true,
		);

		const { store } = openTempStore();
		store.createStory({ id: "s-sit", title: "局面卡" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s-sit",
			parentId: null,
			role: "assistant",
			raw: "夜色沉沉。",
		});
		store.appendStateDiff({
			storyId: "s-sit",
			nodeId: n1.id,
			path: ["item", "银钥匙", "holder"],
			op: "set",
			value: "下落不明",
			source: "settler",
		});
		const card = renderSituationCard(store, "s-sit", n1.id);
		expect(card?.text).toContain("目前下落不明");
		expect(card?.text).not.toContain("在下落不明手里");
	});

	it("StoryPluginAssembler 按 activePluginIds 判重、fast 工具按需挂载、memory 100% 祖先短路", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-asm", title: "装配测试" });
		store.insertLoreEntries([
			{
				id: "l1",
				storyId: "s-asm",
				name: "山海约",
				keywords: ["山海"],
				content: "常驻背景设定。",
				constant: true,
				source: "manual",
			},
		]);
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-asm",
			parentId: null,
			role: "user",
			raw: "推门。",
		});
		// fast 工具按需挂载：无 codex/ledger/memory 时省略对应工具，写入后立即出现
		const baseTools = [
			{
				name: "memory_search",
				description: "m",
				parameters: {},
				permission: "read" as const,
				progressLabel: "读取中",
			},
			{
				name: "codex_lookup",
				description: "c",
				parameters: {},
				permission: "read" as const,
				progressLabel: "读取中",
			},
			{
				name: "ledger_read",
				description: "l",
				parameters: {},
				permission: "read" as const,
				progressLabel: "读取中",
			},
			{
				name: "state_get",
				description: "s",
				parameters: {},
				permission: "read" as const,
				progressLabel: "读取中",
			},
		];
		const emptyFiltered = filterFastTurnToolsForAvailableData(
			store,
			"s-asm",
			u1.id,
			baseTools,
		);
		expect(emptyFiltered?.map((t) => t.name)).toEqual(["state_get"]);

		// 即使 extensions 注册了 compat.st-worldbook，只要开关未启用，native.world-codex 正常挂载且 compat.st-worldbook 不被激活
		let stWbApplied = false;
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s-asm",
			characterPrompt: "角色",
			extensions: {
				...emptyHostExtensions(),
				storyPlugins: [
					{
						pluginId: "compat.st-worldbook",
						apply() {
							stWbApplied = true;
						},
					},
				],
			},
			globalDefaults: {
				"compat.st-worldbook": false,
			},
		});
		expect(stWbApplied).toBe(false);
		expect(scope.activePluginIds.has("compat.st-worldbook")).toBe(false);
		store.upsertWorldAxiom({
			id: "ax-asm",
			storyId: "s-asm",
			title: "法则",
			content: "山门禁喧哗。",
			sortOrder: 0,
			enabled: true,
			updatedAt: new Date().toISOString(),
		});
		const assembled = await assembleContext({
			storyId: "s-asm",
			nodeId: u1.id,
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: scope.providers,
			budgetTokens: 8_000,
			switches: {},
			state: {},
		});
		expect(
			assembled.segments.some(
				(s) => s.slot === "lore_constant" || s.slot === "lore",
			),
		).toBe(true);
		await scope.dispose();

		store.upsertEntity({
			storyId: "s-asm",
			kind: "character",
			name: "白墨",
			description: "守门人",
			source: "manual",
		});
		store.appendStateDiff({
			storyId: "s-asm",
			nodeId: u1.id,
			path: ["character", "白墨", "location"],
			op: "set",
			value: "山门",
			source: "settler",
		});
		const populatedFiltered = filterFastTurnToolsForAvailableData(
			store,
			"s-asm",
			u1.id,
			baseTools,
		);
		expect(populatedFiltered?.map((t) => t.name)).toEqual([
			"codex_lookup",
			"ledger_read",
			"state_get",
		]);

		// memory 100% 祖先在 historyBlocks 时短路返回 null
		const memProvider = createMemorySlotProvider(store, {
			turnCache: {
				reconciledByKey: new Map(),
				historyWindowNodeIdsByNodeId: new Map([[u1.id, new Set([u1.id])]]),
				renderedHistoryNodeIdsByNodeId: new Map([[u1.id, new Set()]]),
				codexSceneL1ByNodeId: new Map(),
			},
		});
		const memOut = await memProvider.provide({
			slot: "memory",
			storyId: "s-asm",
			nodeId: u1.id,
			switches: {},
			state: {},
			budgetTokens: 8_000,
		});
		expect(memOut).toBeNull();
	});

	it("scene-log-job 传 maxTokens=2048 与 responseFormat='json_object' 且移除 bits/conditions 死指令；prefilter 不再因换行误杀；lore-migrate 仅升级 constant", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-sl", title: "场记与迁移" });
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-sl",
			parentId: null,
			role: "assistant",
			raw: "灯火微明。",
		});
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-sl",
			parentId: a1.id,
			role: "user",
			raw: "我坐下。",
		});
		const a2 = store.appendNode({
			id: "a2",
			storyId: "s-sl",
			parentId: u1.id,
			role: "assistant",
			raw: "她笑了笑。\n「好。」",
		});
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-sl",
			beat: "开场",
			present: ["她"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});

		// 含换行但无实体/状态变化信号 -> 应 0-LLM 短路
		const pre = runScenePrefilter({
			store,
			storyId: "s-sl",
			nodeId: a2.id,
			raw: a2.raw,
			sceneStarts: false,
			lastPlayerRaw: u1.raw,
			parts: {
				options: false,
				events: false,
				will: false,
			},
		});
		expect(pre.shouldSkipLlm).toBe(true);

		const u2 = store.appendNode({
			id: "u2",
			storyId: "s-sl",
			parentId: a2.id,
			role: "user",
			raw: "我走向前去查看钥匙。",
		});
		const a3 = store.appendNode({
			id: "a3",
			storyId: "s-sl",
			parentId: u2.id,
			role: "assistant",
			raw: "她推开教室木门，从桌上拿起铜钥匙递了过来。",
		});

		const { client, requests } = makeFakeStreamingClient(
			JSON.stringify({
				beat: "递交",
				states: [],
				present: ["她"],
				sceneEnds: false,
			}),
		);
		await createSceneLogHandler({
			parts: () => ({
				sceneCard: false,
				options: false,
				events: false,
				will: false,
			}),
		})({
			store,
			client,
			job: {
				id: 1,
				storyId: "s-sl",
				nodeId: a3.id,
				kind: SCENE_LOG_JOB_KIND,
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-01T00:00:00.000Z",
				startedAt: "2026-12-01T00:00:00.000Z",
				finishedAt: null,
			},
		});
		expect(requests).toHaveLength(1);
		expect(requests[0]?.maxTokens).toBe(2048);
		expect(requests[0]?.responseFormat).toMatchObject({
			type: "json_schema",
			name: "scene_log",
			strict: true,
		});
		expect(requests[0]?.messages[0]?.content).not.toContain("- bits（");
		expect(requests[0]?.messages[0]?.content).not.toContain("- conditions（");
		expect(requests[0]?.messages.map((m) => m.role)).toEqual([
			"system",
			"user",
			"user",
		]);

		// lore-migrate 仅将 constant=true 条目升级为 world_axioms
		store.insertLoreEntries([
			{
				id: "const-law",
				storyId: "s-sl",
				name: "世界法则",
				keywords: [],
				content: "灵气在子夜潮汐时最强。",
				constant: true,
				source: "manual",
			},
			{
				id: "kw-rule",
				storyId: "s-sl",
				name: "剑宗禁忌",
				keywords: ["剑宗"],
				content: "不得在山门内拔剑。",
				constant: false,
				source: "manual",
			},
		]);
		migrateLoreEntriesToNative(store, "s-sl");
		const axioms = store.listWorldAxioms("s-sl");
		expect(axioms.map((a) => a.title)).toEqual(["世界法则"]);
	});

	it("scene-archive-job 不覆写 entity_profiles，仅写分支锚定 notebook_versions 且保持 BP1 字节稳定", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-bp1", title: "BP1 稳定" });
		const npc = store.upsertEntity({
			storyId: "s-bp1",
			kind: "character",
			name: "顾沉",
			description: "冷峻的镇守使",
			source: "character-card",
		});
		store.upsertEntityProfile({
			entityId: npc.id,
			storyId: "s-bp1",
			roleInStory: "supporting",
			summary: "镇守使",
			publicProfile: "原卡公开设定：铁面无私。",
			deepProfile: "原卡深层设定：暗中追查旧案。",
			secrets: [],
			habits: [],
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-bp1",
			parentId: null,
			role: "assistant",
			raw: "顾沉站在檐下。",
		});
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-bp1",
			beat: "试探",
			present: ["顾沉"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendNode({
			id: "u2",
			storyId: "s-bp1",
			parentId: a1.id,
			role: "user",
			raw: "我看向顾沉。",
		});

		const client: LlmClient = {
			async complete() {
				return makeOkResult(
					JSON.stringify({
						summary: "第一场结束。",
						present: ["顾沉"],
						profiles: [],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
						notebook: [],
						entityStates: [
							{
								who: "顾沉",
								publicReputation: "表面冷漠实则暗中放行",
								selfReality: "正被上司监视",
							},
						],
					}),
				);
			},
		};
		await createSceneArchiveHandler()({
			store,
			client,
			job: {
				id: 2,
				storyId: "s-bp1",
				nodeId: null,
				kind: SCENE_ARCHIVE_JOB_KIND,
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-01T00:00:00.000Z",
				startedAt: "2026-12-01T00:00:00.000Z",
				finishedAt: null,
			},
		});
		const profileAfter = store.getEntityProfile(npc.id);
		expect(profileAfter?.publicProfile).toBe("原卡公开设定：铁面无私。");
		expect(profileAfter?.deepProfile).toBe("原卡深层设定：暗中追查旧案。");
		const nb = readNotebookPages(store, "s-bp1", "a1").find(
			(p) => p.entityId === npc.id,
		);
		expect(nb?.now).toContain("表面冷漠实则暗中放行");
		expect(nb?.now).toContain("正被上司监视");
	});

	it("多场切换 Turn 3：historyBlocks 内的 SceneAnchorBlock 与后续 user 合并，0 连续 user 且 BP3 严格锁定最后助手楼层", () => {
		const baseMessages = [
			{ role: "system" as const, content: "固定角色设定" },
			{ role: "user" as const, content: "第一轮输入" },
			{ role: "assistant" as const, content: "第一轮回复" },
			{
				role: "system" as const,
				content: "【第 2 场开始 · 上场已收束】",
			},
			{ role: "user" as const, content: "第二轮输入" },
			{ role: "assistant" as const, content: "第二轮回复" },
			{ role: "system" as const, content: "写作契约：保持克制。" },
			{ role: "user" as const, content: "第三轮当前输入" },
		];
		const breakpoints = {
			bp1MessageIndex: 0,
			bp2MessageIndex: null,
			bp3MessageIndex: 5,
		};
		const assertNoConsecutiveUsers = (
			msgs: readonly { readonly role: string }[],
		) => {
			for (let i = 1; i < msgs.length; i += 1) {
				if (msgs[i]?.role === "user") {
					expect(msgs[i - 1]?.role).not.toBe("user");
				}
			}
		};

		// 1. openai-completions (mode === "none")
		const nonePrep = prepareBreakpointMessages(
			baseMessages,
			breakpoints,
			"openai-completions",
		);
		assertNoConsecutiveUsers(nonePrep.messages);
		expect(
			nonePrep.messages.some(
				(m) =>
					m.content.includes("第 2 场开始") && m.content.includes("第二轮输入"),
			),
		).toBe(true);

		// 2. google-generative-ai
		const geminiPrep = prepareBreakpointMessages(
			baseMessages,
			breakpoints,
			"google-generative-ai",
		);
		assertNoConsecutiveUsers(geminiPrep.messages);
		expect(geminiPrep.messages.at(-1)?.content).toContain("第三轮当前输入");

		// 3. anthropic-messages：BP3 必须落到第二轮回复（a2），绝不偏移到第三轮当前输入（u3）
		const anthropicPrep = prepareBreakpointMessages(
			baseMessages,
			breakpoints,
			"anthropic-messages",
		);
		assertNoConsecutiveUsers(anthropicPrep.messages);
		expect(anthropicPrep.plan?.historyNonSysCount).toBe(4);
		const anthropicPayload = {
			system: [{ type: "text", text: "固定角色设定" }],
			messages: anthropicPrep.messages
				.filter((m) => m.role !== "system")
				.map((m) => ({
					role: m.role,
					content: [{ type: "text", text: m.content }],
				})),
		};
		applyCacheBreakpointsToPayload(
			anthropicPayload,
			"anthropic-messages",
			anthropicPrep.plan,
		);
		expect(anthropicPayload.messages).toHaveLength(5);
		expect(anthropicPayload.messages[3]?.content[0]).toMatchObject({
			text: "第二轮回复",
			cache_control: { type: "ephemeral" },
		});
		expect(
			(anthropicPayload.messages[4]?.content[0] as Record<string, unknown>)
				?.cache_control,
		).toBeUndefined();

		// 4. openrouter-anthropic：post-collapse messages 上 BP1 标首条 system，BP3 标第二轮回复（a2）
		const orPrep = prepareBreakpointMessages(
			baseMessages,
			breakpoints,
			"openai-completions",
			{ openRouterAnthropic: true },
		);
		assertNoConsecutiveUsers(orPrep.messages);
		const orPayload = {
			messages: orPrep.messages.map((m) => ({
				role: m.role,
				content: m.content,
			})),
		};
		applyCacheBreakpointsToPayload(
			orPayload,
			"openai-completions",
			orPrep.plan,
			{
				openRouterAnthropic: true,
			},
		);
		expect(orPayload.messages[0]?.content).toEqual([
			{
				type: "text",
				text: "固定角色设定",
				cache_control: { type: "ephemeral" },
			},
		]);
		expect(orPayload.messages[4]?.content).toEqual([
			{
				type: "text",
				text: "第二轮回复",
				cache_control: { type: "ephemeral" },
			},
		]);
		expect(typeof orPayload.messages[5]?.content).toBe("string");
	});
});
