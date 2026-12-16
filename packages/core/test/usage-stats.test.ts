import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	WRITING_MODE_KEY,
	compactAssistantConversation,
	createBackgroundJobRegistry,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createLlmClient,
	createWorldsmithSession,
	drainBackgroundJobs,
	normalizeUsageTimestampMs,
	parseChannelsConfig,
	rewriteFloorSegment,
	runAssistantTurn,
	runChatTurn,
	runWorldsmithTurn,
	updateStoryPluginScope,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function createSseMockServer(
	handler: (
		body: Record<string, unknown>,
		callIndex: number,
	) => readonly string[],
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> {
	return new Promise((resolve, reject) => {
		let callIndex = 0;
		const server = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (chunk: Buffer) => chunks.push(chunk));
			req.on("end", () => {
				callIndex += 1;
				let parsed: Record<string, unknown> = {};
				try {
					const raw = Buffer.concat(chunks).toString("utf8");
					parsed =
						raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
				} catch {
					parsed = {};
				}
				const events = handler(parsed, callIndex);
				res.writeHead(200, {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
				});
				for (const line of events) {
					res.write(line);
				}
				res.end();
			});
		});
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address() as AddressInfo;
			const close = () =>
				new Promise<void>((done) => {
					server.close(() => done());
				});
			onTestFinished(() => close());
			resolve({
				baseUrl: `http://127.0.0.1:${address.port}/v1`,
				close,
			});
		});
	});
}

function makeRouterClient(baseUrl: string, modelId = "mock-writer-v1") {
	const config = parseChannelsConfig(
		[
			"channels:",
			"  local-mock:",
			"    api: openai-completions",
			`    baseUrl: ${baseUrl}`,
			"    apiKey: ${MOCK_API_KEY}",
			"    requestsPerMinute: 0",
			"    maxRetries: 0",
			"    retryBaseDelayMs: 0",
			"    timeoutMs: 15000",
			"models:",
			"  writer:",
			`    id: ${modelId}`,
			"    contextWindow: 32768",
			"    maxTokens: 1024",
			"    reasoning: false",
			"    channels: [local-mock]",
			"roles:",
			"  writer: writer",
		].join("\n"),
		{ MOCK_API_KEY: "test-key" },
	);
	return createLlmClient(config, { defaultModel: "writer" });
}

function scriptedClient(
	replies: readonly {
		readonly text: string;
		readonly model?: string;
		readonly channel?: string | null;
		readonly usage?: LlmResult["usage"];
		readonly toolCalls?: LlmResult["toolCalls"];
	}[],
): LlmStreamingClient {
	let idx = 0;
	const nextResult = (): LlmResult => {
		const item = replies[Math.min(idx, replies.length - 1)];
		idx += 1;
		return {
			text: item?.text ?? "默认回复正文。",
			reasoning: "",
			toolCalls: item?.toolCalls ?? [],
			finishReason: "stop",
			stopReason:
				item?.toolCalls && item.toolCalls.length > 0 ? "toolUse" : "stop",
			model: item?.model ?? "scripted-model",
			channel: item?.channel === undefined ? "scripted-ch" : item.channel,
			usage: item?.usage ?? {
				promptTokens: 120,
				completionTokens: 45,
				totalTokens: 165,
				reasoningTokens: null,
				cachedTokens: 60,
			},
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: null,
		};
	};
	return {
		async complete(_request: LlmRequest) {
			return nextResult();
		},
		stream(_request: LlmRequest) {
			const res = nextResult();
			return createEventStream(async (emit) => {
				if (res.text.length > 0) {
					emit({ type: "text_delta", delta: res.text });
				}
				return res;
			});
		},
	};
}

describe("全局用量统计写入与聚合回归（SSOT）", () => {
	it("经真实 PiLlmChannel + 本地 OpenAI SSE 服务执行回合：覆盖正常缓存上报、尾部全零 usage 不覆盖与渠道省略 usage 估算兜底", async () => {
		const mock = await createSseMockServer((_body, callIndex) => {
			if (callIndex === 1) {
				// 场景 1：正常流式分片 + 末尾带 cached_tokens 的 usage 分片
				return [
					`data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { role: "assistant", content: "雾气散开，" }, finish_reason: null }] })}\n\n`,
					`data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "石阶露了出来。" }, finish_reason: "stop" }] })}\n\n`,
					`data: ${JSON.stringify({ id: "c1", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 250, total_tokens: 1250, prompt_tokens_details: { cached_tokens: 700 } } })}\n\n`,
					"data: [DONE]\n\n",
				];
			}
			if (callIndex === 2) {
				// 场景 2：真实 usage 之后代理追加了一个全零 usage 分片，不得把实报清零
				return [
					`data: ${JSON.stringify({ id: "c2", choices: [{ index: 0, delta: { role: "assistant", content: "灯塔发出低鸣。" }, finish_reason: "stop" }], usage: { prompt_tokens: 800, completion_tokens: 160, total_tokens: 960, prompt_cache_hit_tokens: 400 } })}\n\n`,
					`data: ${JSON.stringify({ id: "c2", choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })}\n\n`,
					"data: [DONE]\n\n",
				];
			}
			// 场景 3：OpenAI 兼容代理完全省略 usage，落库必须按本地估算兜底非零
			return [
				`data: ${JSON.stringify({ id: "c3", choices: [{ index: 0, delta: { role: "assistant", content: "港口钟声回荡在夜色里，远处铁门缓缓合上。" }, finish_reason: "stop" }] })}\n\n`,
				"data: [DONE]\n\n",
			];
		});

		const { store } = openTempStore();
		const story = store.createStory({ id: "s-sse", title: "流式统计故事" });
		const client = makeRouterClient(mock.baseUrl, "mock-sse-writer");
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const providers = { history: createHistorySlotProvider(store) };

		for (const prompt of ["第一回合行动", "第二回合行动", "第三回合行动"]) {
			await runChatTurn({
				store,
				storyId: story.id,
				userText: prompt,
				template,
				providers,
				client,
				budgetTokens: 4096,
				structuredOutput: "text-tags",
			});
		}

		const stats = store.queryUsageStats({ days: 30 });
		expect(stats.totalCalls).toBe(3);
		expect(stats.totals.calls).toBe(3);
		// 前两轮实报 1000+800=1800 输入、250+160=410 输出，第三轮有估算正值，且不与 traces 重复计数
		expect(stats.totalInputTokens).toBeGreaterThan(1800);
		expect(stats.totalOutputTokens).toBeGreaterThan(410);
		expect(stats.totalTokens).toBe(
			stats.totalInputTokens + stats.totalOutputTokens,
		);
		expect(stats.totals.cachedTokens).toBe(1100);
		expect(stats.totals.cacheMeasuredPromptTokens).toBe(1800);
		expect(stats.totals.cacheHitRate).toBeCloseTo(1100 / 1800, 3);
		expect(stats.byModel).toHaveLength(1);
		expect(stats.byModel[0]?.model).toBe("mock-sse-writer");
		expect(stats.byModel[0]?.channel).toBe("local-mock");
		expect(stats.byModel[0]?.calls).toBe(3);
		expect(stats.byRole).toHaveLength(1);
		expect(stats.byRole[0]?.role).toBe("writer");
		expect(stats.byRole[0]?.calls).toBe(3);
		expect(stats.byMode).toHaveLength(1);
		expect(stats.byMode[0]?.mode).toBe("fast");
	});

	it("完整记录规划写法内联阶段、深度写法多轮工具、局部重写、后台任务(complete+stream)、应用内助手、压缩与创世工坊，且无重复统计", async () => {
		const { store } = openTempStore();
		const story = store.createStory({ id: "s-all", title: "全链路统计故事" });
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const providers = { history: createHistorySlotProvider(store) };

		// 1. 开启规划写法并执行 1 轮规划回合（内联定计划阶段 + 正文）
		updateStoryPluginScope(store, story.id, {
			switches: { "native.plan-mode": true },
		});
		store.setStoryValue(story.id, WRITING_MODE_KEY, "plan");
		const planClient = scriptedClient([
			{
				text: "1. 推开铁门。\n2. 发现旧信。",
				model: "planner-m",
				channel: "ch-plan",
				usage: {
					promptTokens: 200,
					completionTokens: 50,
					totalTokens: 250,
					reasoningTokens: null,
					cachedTokens: null,
				},
			},
			{
				text: "她推开铁门，在尘土中拾起一封泛黄的旧信。",
				model: "writer-m",
				channel: "ch-write",
				usage: {
					promptTokens: 500,
					completionTokens: 120,
					totalTokens: 620,
					reasoningTokens: null,
					cachedTokens: 300,
				},
			},
		]);
		const planTurn = await runChatTurn({
			store,
			storyId: story.id,
			userText: "推开铁门",
			template,
			providers,
			client: planClient,
			budgetTokens: 4096,
			structuredOutput: "text-tags",
		});

		// 2. 切回深度写法，执行一轮两回合工具调用（replace_draft + commit_draft）
		store.setStoryValue(story.id, WRITING_MODE_KEY, "fast");
		const deepClient = scriptedClient([
			{
				text: "",
				model: "deep-writer-m",
				channel: "ch-deep",
				toolCalls: [
					{
						id: "tc-1",
						name: "draft_write",
						arguments: { text: "她展开信纸，墨迹在煤油灯下泛着微光。" },
					},
				],
				usage: {
					promptTokens: 310,
					completionTokens: 45,
					totalTokens: 355,
					reasoningTokens: null,
					cachedTokens: 155,
				},
			},
			{
				text: "",
				model: "deep-writer-m",
				channel: "ch-deep",
				toolCalls: [
					{
						id: "tc-2",
						name: "commit_draft",
						arguments: {},
					},
				],
				usage: {
					promptTokens: 360,
					completionTokens: 25,
					totalTokens: 385,
					reasoningTokens: null,
					cachedTokens: 200,
				},
			},
		]);
		await runChatTurn({
			store,
			storyId: story.id,
			userText: "展开旧信细读",
			template,
			providers,
			client: deepClient,
			budgetTokens: 4096,
			structuredOutput: "text-tags",
			turnMode: "deep",
		});

		// 3. 局部重写该楼层片段
		await rewriteFloorSegment({
			store,
			client: scriptedClient([
				{
					text: "在潮湿的尘土中拾起一封泛黄的旧信",
					model: "writer-m",
					channel: "ch-write",
					usage: {
						promptTokens: 180,
						completionTokens: 40,
						totalTokens: 220,
						reasoningTokens: null,
						cachedTokens: null,
					},
				},
			]),
			storyId: story.id,
			nodeId: planTurn.node.id,
			quote: "在尘土中拾起一封泛黄的旧信",
			instruction: "加上潮湿质感",
		});

		// 3. 后台任务：一个用 complete（缺报 usage 走估算兜底）、一个用 stream（明确实报）
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "confirmed",
				handler: async ({ client }) => {
					await client.complete({
						messages: [{ role: "user", content: "整理这一楼的场记信息" }],
					});
				},
			},
			director_plan: {
				enqueue: "story",
				tier: "gap",
				needsRun: () => true,
				handler: async ({ client }) => {
					const streamable = client as LlmStreamingClient;
					const s = streamable.stream({
						messages: [{ role: "user", content: "规划下一场冲突走向" }],
					});
					for await (const _ of s) {
						// consume
					}
					await s.result();
				},
			},
		});
		const bgClient = scriptedClient([
			{
				text: "场记已生成。",
				model: "settler-m",
				channel: "ch-bg",
				usage: {
					promptTokens: null,
					completionTokens: null,
					totalTokens: null,
					reasoningTokens: null,
					cachedTokens: null,
				},
			},
			{
				text: "导演计划已生成。",
				model: "planner-m",
				channel: "ch-plan",
				usage: {
					promptTokens: 300,
					completionTokens: 80,
					totalTokens: 380,
					reasoningTokens: null,
					cachedTokens: 150,
				},
			},
		]);
		await drainBackgroundJobs({
			store,
			registry,
			client: bgClient,
			storyId: story.id,
			sessionEnded: true,
		});

		// 4. 应用内助手回合 + 上下文压缩
		const conv = store.createAssistantConversation({
			storyId: story.id,
			skill: "troubleshoot",
			title: "助手诊断",
		});
		await runAssistantTurn({
			store,
			client: scriptedClient([
				{
					text: "已检查当前楼层与设定，没有发现冲突。",
					model: "assistant-m",
					channel: "ch-assist",
					usage: {
						promptTokens: 400,
						completionTokens: 90,
						totalTokens: 490,
						reasoningTokens: null,
						cachedTokens: 200,
					},
				},
			]),
			conversationId: conv.id,
			userText: "帮我查一下设定",
			systemPrompt: "你是应用内助手。",
			toolNames: [],
		});
		await compactAssistantConversation({
			store,
			client: scriptedClient([
				{
					text: "此前确认无冲突。",
					model: "assistant-m",
					channel: "ch-assist",
					usage: {
						promptTokens: 150,
						completionTokens: 30,
						totalTokens: 180,
						reasoningTokens: null,
						cachedTokens: null,
					},
				},
			]),
			conversationId: conv.id,
			systemPrompt: "你是应用内助手。",
			keepRecent: 0,
		});

		// 5. 创世工坊对话回合
		const ws = createWorldsmithSession(store, { title: "雾港创世" });
		await runWorldsmithTurn({
			store,
			sessionId: ws.id,
			userText: "设定一座雾气弥漫的港口",
			client: scriptedClient([
				{
					text: "已为你构思雾港初始轮廓。",
					model: "assistant-m",
					channel: "ch-assist",
					usage: {
						promptTokens: 260,
						completionTokens: 60,
						totalTokens: 320,
						reasoningTokens: null,
						cachedTokens: null,
					},
				},
			]),
		});

		const stats = store.queryUsageStats({ days: 30 });
		// writer: 1 plan turn + 2 deep model rounds + 1 rewrite = 4;
		// planner: 1 inline plan_phase + 1 director_plan = 2;
		// settler: 1 scene_log = 1; assistant: 1 turn + 1 compact + 1 worldsmith = 3 => 总计 10 次
		expect(stats.totalCalls).toBe(10);
		expect(stats.totals.calls).toBe(4);
		expect(stats.totals.backgroundCalls).toBe(3);
		expect(stats.totals.assistantCalls).toBe(3);
		expect(stats.totals.allCalls).toBe(10);
		expect(stats.totalInputTokens).toBeGreaterThan(
			200 + 500 + 310 + 360 + 180 + 300 + 400 + 150 + 260,
		);
		expect(stats.totalOutputTokens).toBeGreaterThan(
			50 + 120 + 45 + 25 + 40 + 80 + 90 + 30 + 60,
		);
		expect(stats.totalTokens).toBe(
			stats.totalInputTokens + stats.totalOutputTokens,
		);

		const roleMap = new Map(stats.byRole.map((entry) => [entry.role, entry]));
		expect(roleMap.get("writer")?.calls).toBe(4);
		expect(roleMap.get("planner")?.calls).toBe(2);
		expect(roleMap.get("settler")?.calls).toBe(1);
		expect(roleMap.get("settler")?.totalTokens).toBeGreaterThan(0);
		expect(roleMap.get("assistant")?.calls).toBe(3);
		expect(roleMap.get("assistant")?.totalTokens).toBe(490 + 180 + 320);

		const modeMap = new Map(stats.byMode.map((entry) => [entry.mode, entry]));
		expect(modeMap.get("plan")?.calls).toBe(1);
		expect(modeMap.get("deep")?.calls).toBe(2);

		const modelNames = stats.byModel.map((m) => m.model);
		expect(modelNames).toContain("writer-m");
		expect(modelNames).toContain("deep-writer-m");
		expect(modelNames).toContain("planner-m");
		expect(modelNames).toContain("settler-m");
		expect(modelNames).toContain("assistant-m");
	});

	it("正确归一化多种时间戳格式（UTC ISO / SQLite 空格时间 / 带偏移 / 秒与毫秒）并按 7/30/90 天窗口精确过滤", () => {
		const fixedNow = Date.parse("2026-12-06T12:00:00.000Z");
		expect(normalizeUsageTimestampMs("2026-12-06 08:00:00")).toBe(
			Date.parse("2026-12-06T08:00:00.000Z"),
		);
		expect(normalizeUsageTimestampMs("2026-12-06T16:00:00+08:00")).toBe(
			Date.parse("2026-12-06T08:00:00.000Z"),
		);
		expect(
			normalizeUsageTimestampMs(
				Math.floor(Date.parse("2026-12-05T10:00:00.000Z") / 1000),
			),
		).toBe(Date.parse("2026-12-05T10:00:00.000Z"));

		const { store } = openTempStore();
		// 3 天前（落入 7/30/90）：SQLite 空格时间格式
		store.recordLlmUsage({
			createdAt: "2026-12-03 10:00:00",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m-recent",
			channel: "ch1",
			calls: 1,
			promptTokens: 300,
			completionTokens: 100,
			cachedTokens: 150,
		});
		// 20 天前（落入 30/90，不落入 7）：Unix 秒数字
		store.recordLlmUsage({
			createdAt: Math.floor(Date.parse("2026-11-16T10:00:00.000Z") / 1000),
			role: "settler",
			source: "scene_log",
			model: "m-bg",
			channel: "ch1",
			calls: 2,
			promptTokens: 600,
			completionTokens: 200,
		});
		// 60 天前（仅落入 90）
		store.recordLlmUsage({
			createdAt: "2026-10-07T10:00:00.000Z",
			role: "assistant",
			source: "assistant",
			model: "m-assist",
			channel: "ch2",
			calls: 1,
			promptTokens: 500,
			completionTokens: 100,
		});

		const w7 = store.queryUsageStats({ days: 7, nowMs: fixedNow });
		const w30 = store.queryUsageStats({ days: 30, nowMs: fixedNow });
		const w90 = store.queryUsageStats({ days: 90, nowMs: fixedNow });

		expect(w7.totalCalls).toBe(1);
		expect(w7.totalInputTokens).toBe(300);
		expect(w7.totalOutputTokens).toBe(100);

		expect(w30.totalCalls).toBe(3);
		expect(w30.totalInputTokens).toBe(900);
		expect(w30.totalOutputTokens).toBe(300);

		expect(w90.totalCalls).toBe(4);
		expect(w90.totalInputTokens).toBe(1400);
		expect(w90.totalOutputTokens).toBe(400);
	});

	it("区分全局 cacheHitRate 与稳态 steadyCacheHitRate：按 (storyId, role) 排除首次且 cachedTokens === 0 的冷启动调用", () => {
		const fixedNow = Date.parse("2026-12-06T12:00:00.000Z");
		const { store } = openTempStore();

		// 故事 s1 - writer：首轮冷启动 cached=0（排除），第 2/3 轮稳态命中
		store.recordLlmUsage({
			createdAt: "2026-12-06T09:00:00.000Z",
			storyId: "s1",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m-writer",
			promptTokens: 1000,
			completionTokens: 200,
			cachedTokens: 0,
		});
		store.recordLlmUsage({
			createdAt: "2026-12-06T09:01:00.000Z",
			storyId: "s1",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m-writer",
			promptTokens: 1200,
			completionTokens: 200,
			cachedTokens: 960,
		});
		store.recordLlmUsage({
			createdAt: "2026-12-06T09:02:00.000Z",
			storyId: "s1",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m-writer",
			promptTokens: 1400,
			completionTokens: 200,
			cachedTokens: 1260,
		});

		// 故事 s1 - settler：首轮冷启动 cached=0（排除），第 2 轮稳态 80%
		store.recordLlmUsage({
			createdAt: "2026-12-06T09:00:30.000Z",
			storyId: "s1",
			role: "settler",
			source: "scene_log",
			model: "m-settler",
			promptTokens: 2000,
			completionTokens: 150,
			cachedTokens: 0,
		});
		store.recordLlmUsage({
			createdAt: "2026-12-06T09:01:30.000Z",
			storyId: "s1",
			role: "settler",
			source: "scene_log",
			model: "m-settler",
			promptTokens: 2500,
			completionTokens: 150,
			cachedTokens: 2000,
		});

		// 故事 s2 - writer：独立故事首轮冷启动 cached=0（同样排除），第 2 轮稳态 90%
		store.recordLlmUsage({
			createdAt: "2026-12-06T10:00:00.000Z",
			storyId: "s2",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m-writer",
			promptTokens: 1000,
			completionTokens: 100,
			cachedTokens: 0,
		});
		store.recordLlmUsage({
			createdAt: "2026-12-06T10:01:00.000Z",
			storyId: "s2",
			role: "writer",
			source: "turn",
			mode: "fast",
			model: "m-writer",
			promptTokens: 1000,
			completionTokens: 100,
			cachedTokens: 900,
		});

		// 故事 s3 - planner：首轮即命中 800/1000（cachedTokens > 0），不视为冷启动排除
		store.recordLlmUsage({
			createdAt: "2026-12-06T10:30:00.000Z",
			storyId: "s3",
			role: "planner",
			source: "plan_prepare",
			model: "m-planner",
			promptTokens: 1000,
			completionTokens: 100,
			cachedTokens: 800,
		});

		// 故事 s4 - assistant：仅冷启动首轮（cached=0），稳态分母为 0 -> steadyCacheHitRate 为 null
		store.recordLlmUsage({
			createdAt: "2026-12-06T11:00:00.000Z",
			storyId: "s4",
			role: "assistant",
			source: "assistant",
			model: "m-assistant",
			promptTokens: 500,
			completionTokens: 80,
			cachedTokens: 0,
		});

		const stats = store.queryUsageStats({ days: 7, nowMs: fixedNow });
		const roleMap = new Map(stats.byRole.map((entry) => [entry.role, entry]));

		// 全局：总 cached = 960+1260+2000+900+800 = 5920
		// 总 prompt = 1000+1200+1400 + 2000+2500 + 1000+1000 + 1000 + 500 = 11600
		// 稳态 prompt（排除 1000 + 2000 + 1000 + 500 = 4500）= 7100
		expect(stats.totals.cacheHitRate).toBeCloseTo(5920 / 11600, 4);
		expect(stats.totals.steadyCacheHitRate).toBeCloseTo(5920 / 7100, 4);

		// writer：总 (960+1260+900)/(1000+1200+1400+1000+1000)=3120/5600；稳态 3120/3600
		expect(roleMap.get("writer")?.cacheHitRate).toBeCloseTo(3120 / 5600, 4);
		expect(roleMap.get("writer")?.steadyCacheHitRate).toBeCloseTo(
			3120 / 3600,
			4,
		);

		// settler：总 2000/4500；稳态 2000/2500 = 0.8
		expect(roleMap.get("settler")?.cacheHitRate).toBeCloseTo(2000 / 4500, 4);
		expect(roleMap.get("settler")?.steadyCacheHitRate).toBe(0.8);

		// planner：首轮已命中，全局与稳态同为 0.8
		expect(roleMap.get("planner")?.cacheHitRate).toBe(0.8);
		expect(roleMap.get("planner")?.steadyCacheHitRate).toBe(0.8);

		// assistant：仅冷启动 1 轮，cacheHitRate 为 0，steadyCacheHitRate 为 null
		expect(roleMap.get("assistant")?.cacheHitRate).toBe(0);
		expect(roleMap.get("assistant")?.steadyCacheHitRate).toBeNull();
	});

	it("storyId 只统计能归属到该故事的调用，归属不到的样本不计入", () => {
		const fixedNow = Date.parse("2026-12-06T12:00:00.000Z");
		const { store } = openTempStore();
		store.recordLlmUsage({
			createdAt: "2026-12-06T10:00:00.000Z",
			role: "writer",
			source: "turn",
			model: "m-demo",
			storyId: "s-demo",
			calls: 1,
			promptTokens: 100,
			completionTokens: 20,
			totalTokens: 120,
		});
		store.recordLlmUsage({
			createdAt: "2026-12-06T10:01:00.000Z",
			role: "planner",
			source: "scene_log",
			model: "m-other",
			storyId: "s-other",
			calls: 2,
			promptTokens: 300,
			completionTokens: 60,
			totalTokens: 360,
		});
		store.recordLlmUsage({
			createdAt: "2026-12-06T10:02:00.000Z",
			role: "assistant",
			source: "assistant",
			model: "m-unattributed",
			calls: 1,
			promptTokens: 50,
			completionTokens: 10,
			totalTokens: 60,
		});

		const global = store.queryUsageStats({ days: 30, nowMs: fixedNow });
		expect(global.totalCalls).toBe(4);
		expect(global.totalTokens).toBe(540);

		const demo = store.queryUsageStats({
			days: 30,
			nowMs: fixedNow,
			storyId: "s-demo",
		});
		expect(demo.totalCalls).toBe(1);
		expect(demo.totalTokens).toBe(120);
		expect(demo.byModel.map((entry) => entry.model)).toEqual(["m-demo"]);

		const other = store.queryUsageStats({
			days: 30,
			nowMs: fixedNow,
			storyId: "s-other",
		});
		expect(other.totalCalls).toBe(2);
		expect(other.totalTokens).toBe(360);

		const missing = store.queryUsageStats({
			days: 30,
			nowMs: fixedNow,
			storyId: "s-missing",
		});
		expect(missing.totalCalls).toBe(0);
		expect(missing.totalTokens).toBe(0);
	});
});
