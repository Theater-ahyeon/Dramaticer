import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import { TextToolStreamFilter } from "../src/chat/tool-protocol.js";
import {
	LATEST_SCHEMA_VERSION,
	type LlmChannel,
	type LlmMessage,
	type LlmRequest,
	type LlmResult,
	LlmRouter,
	type LlmStreamingClient,
	StoryStore,
	applyCacheBreakpointsToPayload,
	createCodexConstantSlotProvider,
	createDefaultBackgroundJobRegistry,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createSceneLogHandler,
	createStaticSlotProvider,
	createSummarySlotProvider,
	createWorldsmithSession,
	detectTruncation,
	drainBackgroundJobs,
	evaluateOffscreenAgendaClock,
	isOpenRouterAnthropic,
	prepareBreakpointMessages,
	readBackgroundBudgetSnapshot,
	readRollingArchiveConfig,
	readStoryBackgroundSwitches,
	renderCodexConstantL0,
	renderCodexSceneL1,
	resolveStoryBackgroundKinds,
	runChatTurn,
	runScenePrefilter,
	runWorldsmithTurn,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeTempDiskDb(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-p0-"));
	onTestFinished(() => {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		});
	});
	return join(dir, "story.db");
}

function makeFakeStreamingClient(
	replies: readonly {
		readonly text: string;
		readonly toolCalls?: LlmResult["toolCalls"];
	}[],
): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	let idx = 0;
	const makeResult = (req: LlmRequest): LlmResult => {
		requests.push(req);
		const entry = replies[Math.min(idx, replies.length - 1)] ?? {
			text: "好。",
		};
		idx += 1;
		return {
			text: entry.text,
			reasoning: "",
			toolCalls: entry.toolCalls ?? [],
			finishReason: "stop",
			stopReason:
				entry.toolCalls && entry.toolCalls.length > 0 ? "toolUse" : "stop",
			model: "fake-writer",
			channel: "fake",
			usage: {
				promptTokens: 100,
				completionTokens: 20,
				totalTokens: 120,
				reasoningTokens: 0,
				cachedTokens: 0,
			},
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: { text: entry.text, reasoning: "" },
		};
	};
	const client: LlmStreamingClient = {
		async complete(req) {
			return makeResult(req);
		},
		stream(req) {
			const res = makeResult(req);
			return createEventStream(async (emit) => {
				if (res.text.length > 0) emit({ type: "text_delta", delta: res.text });
				return res;
			});
		},
	};
	return { client, requests };
}

describe("Phase 0 第一性原理 P0 回归套件（B1–B9 + SQLite WAL/v101）", () => {
	it("B1：rolling-archive 自动按 budgetTokens 缩放到 65%，且 30 楼长对话不会导致 history 被整块丢弃", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-b1", title: "长对话" });
		const derived = readRollingArchiveConfig(store, "s-b1", {
			budgetTokens: 12_000,
		});
		expect(derived.hMaxTokens).toBe(7_800);

		let parentId: string | null = null;
		for (let i = 1; i <= 25; i += 1) {
			const u = store.appendNode({
				storyId: "s-b1",
				parentId,
				role: "user",
				raw: `第${i}轮玩家发言：${"长街夜雨微凉青石反光。".repeat(35)}`,
			});
			const a = store.appendNode({
				storyId: "s-b1",
				parentId: u.id,
				role: "assistant",
				raw: `第${i}轮助手叙述：${"檐下灯笼轻轻晃动风声渐急。".repeat(45)}`,
			});
			parentId = a.id;
		}
		const { client, requests } = makeFakeStreamingClient([
			{ text: "雨停了。" },
		]);
		const res = await runChatTurn({
			store,
			client,
			storyId: "s-b1",
			userText: "我推开木门。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "守夜人。" }],
					"character",
				),
				history: createHistorySlotProvider(store),
				summary: createSummarySlotProvider(store),
			},
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});
		const historyEntry = res.trace.context.entries.find(
			(e) => e.segmentId === "history",
		);
		expect(historyEntry?.status).toBe("included");
		expect(
			requests[0]?.messages.some(
				(m) => m.role === "user" && m.content.includes("我推开木门。"),
			),
		).toBe(true);
	});

	it("B2：maxReadRounds 耗尽且模型未产正文时降级执行一次无工具终局生成而非崩溃", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-b2", title: "工具收束" });
		store.appendNode({
			storyId: "s-b2",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		const { client, requests } = makeFakeStreamingClient([
			{
				text: "",
				toolCalls: [{ id: "c1", name: "state_get", arguments: {} }],
			},
			{
				text: "",
				toolCalls: [{ id: "c2", name: "state_get", arguments: {} }],
			},
			{ text: "最终稳妥收束的正文。" },
		]);
		const res = await runChatTurn({
			store,
			client,
			storyId: "s-b2",
			userText: "继续。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "主角。" }],
					"character",
				),
				history: createHistorySlotProvider(store),
			},
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			maxReadRounds: 1,
		});
		expect(res.node.raw).toBe("最终稳妥收束的正文。");
		expect(res.trace.tools.capped).toBe(true);
		expect(requests).toHaveLength(3);
		expect(requests[2]?.tools).toBeUndefined();
	});

	it("B3：配置 extraOutputTokensPerRound 后 length 截断真正触发续写；正文 `<3` 不误判为未闭合标签", async () => {
		expect(
			detectTruncation(
				{ text: "她笑着比了个 <3 手势。", stopReason: "stop" },
				{ expectedTags: ["state_update"] },
			),
		).toBeNull();
		expect(
			detectTruncation(
				{ text: "正文写到一半 <state_up", stopReason: "stop" },
				{ expectedTags: ["state_update"] },
			),
		).toBe("unclosed_tag");

		const receivedMaxTokens: number[] = [];
		const channel: LlmChannel = {
			id: "ch1",
			baseUrl: "http://example.invalid",
			apiKey: "k",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 1,
			stream(req) {
				receivedMaxTokens.push(req.maxTokens ?? 0);
				const roundNo = receivedMaxTokens.length;
				const text = roundNo === 1 ? "前半段" : "后半段。";
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: text });
					return {
						text,
						reasoning: "",
						toolCalls: [],
						finishReason: roundNo === 1 ? "length" : "stop",
						stopReason: roundNo === 1 ? "length" : "stop",
						model: "m1",
						usage: {
							promptTokens: 50,
							completionTokens: roundNo === 1 ? 100 : 20,
							totalTokens: roundNo === 1 ? 150 : 70,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						retryable: false,
						status: 200,
						errorMessage: null,
						continuation: { text, reasoning: "" },
					};
				});
			},
		};
		const router = new LlmRouter({
			channels: new Map([["ch1", channel]]),
			routes: new Map([
				[
					"m1",
					{
						model: {
							id: "m1",
							contextWindow: 32_000,
							maxTokens: 4_096,
							reasoning: false,
						},
						channels: ["ch1"],
					},
				],
			]),
			defaultModel: "m1",
		});
		const out = await router.complete(
			{
				messages: [{ role: "user", content: "写一段" }],
				maxTokens: 100,
			},
			{
				continuation: {
					maxRounds: 1,
					continueOn: ["length"],
					extraOutputTokensPerRound: 200,
				},
			},
		);
		expect(out.rounds).toBe(2);
		expect(out.text).toBe("前半段后半段。");
		expect(receivedMaxTokens).toEqual([100, 200]);
	});

	it("B4：TextToolStreamFilter 按 match[0].length 完整剥离 `<tool>` 标签不向 SSE 泄漏残片", () => {
		const filter = new TextToolStreamFilter();
		const out =
			filter.push(
				'先看看。<tool name="state_get">{"path":["scene"]}</tool>看完了。',
			) + filter.finish();
		expect(out).toBe("先看看。看完了。");
		expect(out).not.toContain("<tool");
		expect(out).not.toContain("</tool>");
	});

	it("B5/B6：lite 省档抑制全部旧分散每楼任务；预筛不再被引号或默认 choices=true 否决", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-b5", title: "省档" });
		store.updateStorySettings("s-b5", { featureTier: "lite" });
		const registry = createDefaultBackgroundJobRegistry();
		const kinds = resolveStoryBackgroundKinds(
			registry,
			readStoryBackgroundSwitches(store, "s-b5"),
		);
		expect(kinds).not.toContain("scene_log");
		expect(kinds).not.toContain("events");
		expect(kinds).not.toContain("settle");
		expect(kinds).not.toContain("scene");
		expect(kinds).not.toContain("user_will");
		expect(kinds).not.toContain("summary");
		expect(kinds).not.toContain("compression");

		const a1 = store.appendNode({
			storyId: "s-b5",
			parentId: null,
			role: "assistant",
			raw: "他站在窗边。",
		});
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-b5",
			beat: "开场",
			present: ["林雪"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		const u1 = store.appendNode({
			storyId: "s-b5",
			parentId: a1.id,
			role: "user",
			raw: "嗯。",
		});
		const a2 = store.appendNode({
			storyId: "s-b5",
			parentId: u1.id,
			role: "assistant",
			raw: "林雪轻轻一笑：「茶还温着，先歇会儿吧。」",
		});
		const pre = runScenePrefilter({
			store,
			storyId: "s-b5",
			nodeId: a2.id,
			raw: a2.raw,
			sceneStarts: false,
			lastPlayerRaw: u1.raw,
			parts: { options: true, events: true, will: true },
		});
		expect(pre.shouldSkipLlm).toBe(true);
	});

	it("B7：BP1 冷前缀不含 dynamicNow/openThreads、L1 中文状态且无重复局部认知、OpenRouter Claude 支持 cache_control、Worldsmith 静态 system", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-b7", title: "缓存稳定" });
		const n1 = store.appendNode({
			storyId: "s-b7",
			parentId: null,
			role: "assistant",
			raw: "守夜人林雪点亮油灯。",
		});
		const lin = store.upsertEntity({
			storyId: "s-b7",
			kind: "character",
			name: "林雪",
			description: "旧港区守夜人。",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-b7",
			roleInStory: "main",
			summary: "",
			publicProfile: "旧港区守夜人。沉稳少言。",
			deepProfile: "",
			secrets: [],
			habits: [],
		});
		store.appendNotebookVersion({
			storyId: "s-b7",
			entityId: lin.id,
			nodeId: n1.id,
			base: "",
			now: "刚刚吹灭了走廊尽头的油灯",
			past: [],
			locked: [],
			source: "compile",
			note: null,
		});
		store.upsertOpenThread({
			id: "th-1",
			storyId: "s-b7",
			title: "铁匣密码的去向",
			status: "open",
		});
		store.saveSceneLog({
			nodeId: n1.id,
			storyId: "s-b7",
			beat: "巡夜",
			present: ["林雪"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendStateDiffs([
			{
				storyId: "s-b7",
				nodeId: n1.id,
				path: ["character", "林雪", "mood"],
				op: "set",
				value: "警觉",
				source: "settler",
			},
		]);

		const l0 = renderCodexConstantL0(store, "s-b7", n1.id, undefined, {
			includeThreads: false,
		});
		expect(l0?.text).toContain("旧港区守夜人");
		expect(l0?.text).not.toContain("刚刚吹灭了走廊尽头的油灯");
		expect(l0?.text).not.toContain("铁匣密码的去向");
		const providerL0 = await createCodexConstantSlotProvider(store).provide({
			slot: "lore_constant",
			storyId: "s-b7",
			nodeId: n1.id,
			switches: {},
			state: {},
		});
		expect(providerL0?.messages[0]?.content).not.toContain("铁匣密码的去向");

		const l1 = renderCodexSceneL1(store, "s-b7", n1.id);
		expect(l1?.text).toContain("情绪：警觉");
		expect(l1?.text).not.toContain("mood=");
		expect(l1?.text).toContain("铁匣密码的去向");

		// OpenRouter Anthropic cache_control
		expect(
			isOpenRouterAnthropic(
				"openrouter.ai/api/v1",
				"anthropic/claude-sonnet-4",
			),
		).toBe(true);
		expect(
			isOpenRouterAnthropic(
				"http://example.invalid/v1",
				"anthropic/claude-sonnet-4",
			),
		).toBe(false);
		const orMsgs: LlmMessage[] = [
			{ role: "system", content: "COLD" },
			{ role: "user", content: "HIST" },
			{ role: "system", content: "HOT1" },
			{ role: "system", content: "HOT2" },
			{ role: "user", content: "NOW" },
		];
		const prepOr = prepareBreakpointMessages(
			orMsgs,
			{ bp1MessageIndex: 0, bp2MessageIndex: null, bp3MessageIndex: 1 },
			"openai-completions",
			{ openRouterAnthropic: true },
		);
		expect(prepOr.messages).toHaveLength(3);
		expect(prepOr.messages[2]?.content).toContain(
			"<context>\nHOT1\n\nHOT2\n</context>",
		);
		expect(prepOr.messages[2]?.content.endsWith("NOW")).toBe(true);
		const orPayload = {
			messages: prepOr.messages.map((m) => ({ ...m })),
		};
		applyCacheBreakpointsToPayload(
			orPayload,
			"openai-completions",
			prepOr.plan,
			{ openRouterAnthropic: true, cacheRetention: "short" },
		);
		expect(orPayload.messages[0]?.content).toEqual([
			{ type: "text", text: "COLD", cache_control: { type: "ephemeral" } },
		]);
		expect(orPayload.messages[1]?.content).toEqual([
			{ type: "text", text: "HIST", cache_control: { type: "ephemeral" } },
		]);

		// Worldsmith 静态 system 保护 BP1
		const ws = createWorldsmithSession(store, { title: "测试世界" });
		const { client: wsClient, requests: wsReqs } = makeFakeStreamingClient([
			{ text: "好的，已记录。" },
		]);
		await runWorldsmithTurn({
			store,
			sessionId: ws.id,
			userText: "把主角改成海员",
			client: wsClient,
		});
		expect(wsReqs[0]?.messages[0]?.content).not.toContain("当前草案快照");
		expect(wsReqs[0]?.messages.at(-1)?.content).toContain("当前草案快照");
	});

	it("B9 + SQLite WAL/v101：磁盘库启用 WAL、v101 索引齐全、living-world 读 scene.current.place、废弃分支不挤占预算、stale 向量被过滤", () => {
		const dbPath = makeTempDiskDb();
		const store = StoryStore.open(dbPath);
		onTestFinished(() => store.close());

		expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
		expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(101);
		const probe = new Database(dbPath, { readonly: true });
		let journal = "";
		try {
			journal = String(probe.pragma("journal_mode", { simple: true }));
		} finally {
			probe.close();
		}
		expect(journal.toLowerCase()).toBe("wal");

		const indexes = (
			store.extensionDb
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'",
				)
				.all() as { name: string }[]
		).map((r) => r.name);
		for (const idx of [
			"idx_memory_event_quotes_story",
			"idx_memory_rejections_story_id",
			"idx_notebook_versions_story_id",
			"idx_player_edits_story_kind_id",
			"idx_summaries_story_end_node",
			"idx_state_snapshots_story",
		]) {
			expect(indexes).toContain(idx);
		}

		store.createStory({ id: "s-b9", title: "活体与预算" });
		const root = store.appendNode({
			storyId: "s-b9",
			parentId: null,
			role: "assistant",
			raw: "你在灯塔下停步。",
		});
		store.appendStateDiffs([
			{
				storyId: "s-b9",
				nodeId: root.id,
				path: ["scene", "current", "place"],
				op: "set",
				value: "旧灯塔",
				source: "settler",
			},
		]);
		const evalClock = evaluateOffscreenAgendaClock(store, "s-b9", root.id);
		expect(evalClock.currentLocation).toBe("旧灯塔");

		// 废弃分支的后台调用不计入当前活动分支的 regularUsed
		const u1 = store.appendNode({
			storyId: "s-b9",
			parentId: root.id,
			role: "user",
			raw: "分支一",
		});
		const aOld = store.appendNode({
			storyId: "s-b9",
			parentId: u1.id,
			role: "assistant",
			raw: "旧分支回复",
		});
		const [oldJob] = store.enqueueMissingBackgroundJobs({
			storyId: "s-b9",
			kinds: ["scene_log"],
			conditions: { scene_log: "settled" },
		});
		if (oldJob) {
			store.startBackgroundJob(oldJob.id);
			store.addBackgroundJobUsage(oldJob.id, { calls: 2, tokens: 100 });
			store.finishBackgroundJob(oldJob.id);
		}
		// 切到同父新分支，旧分支的 2 次调用不应再扣减新分支额度
		store.swipeNode(aOld.id, "新分支回复");
		const budgetAfterSwipe = readBackgroundBudgetSnapshot(store, "s-b9");
		expect(budgetAfterSwipe.regularUsed).toBe(0);

		// 标记为 stale 的向量不应在 searchVectors 中返回
		const chunks = store.listChunksMissingVectors(root.id);
		if (chunks[0]) {
			const vec = new Array<number>(1024).fill(0.1);
			store.insertChunkVectors([
				{
					chunkId: chunks[0].chunkId,
					embedding: vec,
					embeddingModelId: "m-old",
				},
			]);
			expect(
				store.searchVectors(vec, { storyId: "s-b9", limit: 5 }).length,
			).toBeGreaterThan(0);
			store.markStaleVectorsIfModelChanged("m-new", "s-b9");
			expect(
				store.searchVectors(vec, { storyId: "s-b9", limit: 5 }),
			).toHaveLength(0);
		}
	});

	it("B9-stale：scene_log 在 isStale() 为 true 时放弃写回不留脏状态", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-stale", title: "过期放弃" });
		const a1 = store.appendNode({
			storyId: "s-stale",
			parentId: null,
			role: "assistant",
			raw: "他走进房间，手中拿着钥匙。",
		});
		const handler = createSceneLogHandler();
		await handler({
			store,
			client: {
				async complete() {
					return {
						text: JSON.stringify({
							beat: "入室",
							present: ["主角"],
							sceneEnds: false,
							states: [],
						}),
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "m",
						channel: "c",
						usage: {
							promptTokens: 10,
							completionTokens: 10,
							totalTokens: 20,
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
				},
			},
			job: {
				id: 1,
				storyId: "s-stale",
				nodeId: a1.id,
				anchorNodeId: null,
				kind: "scene_log",
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: new Date().toISOString(),
				startedAt: new Date().toISOString(),
				finishedAt: null,
				llmCalls: 0,
				llmTokens: 0,
			},
			isStale: () => true,
		});
		expect(store.getSceneLog(a1.id)).toBeNull();
	});

	it("B9-zeroLlm：常规 2N 预算为 0 时仍放行 usesLlm=false 的 0-LLM 记账任务", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-zero", title: "零LLM任务" });
		store.appendNode({
			storyId: "s-zero",
			parentId: null,
			role: "user",
			raw: "开始。",
		});
		let ran = false;
		const registry = new Map([
			[
				"local_bookkeeping",
				{
					handler: () => {
						ran = true;
					},
					enqueue: "story" as const,
					tier: "gap" as const,
					usesLlm: false,
					needsRun: () => !ran,
				},
			],
		]);
		const res = await drainBackgroundJobs({
			store,
			registry,
			client: {
				async complete() {
					throw new Error("should not call LLM");
				},
			},
			storyId: "s-zero",
		});
		expect(ran).toBe(true);
		expect(res.runs).toHaveLength(1);
		expect(res.runs[0]?.status).toBe("done");
	});
});
