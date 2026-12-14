import { describe, expect, it } from "vitest";
import {
	type ContextSlotProviders,
	type LlmCallOptions,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	type StoryStore,
	type TurnHookBudget,
	assembleContext,
	collectSlotProviders,
	createDefaultContextTemplate,
	createEventStream,
	createPluginKernel,
	createStandardChatSlots,
	createStaticSlotProvider,
	runChatTurn,
	runTurnHook,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 10,
	completionTokens: 20,
	totalTokens: 30,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function createFakeClient(resultText: string): {
	client: LlmStreamingClient;
	requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const result: LlmResult = {
		text: resultText,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: USAGE,
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: { text: resultText, reasoning: "" },
	};
	return {
		requests,
		client: {
			async complete() {
				return result;
			},
			stream(request, _options?: LlmCallOptions) {
				requests.push(request);
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: resultText });
					return result;
				});
			},
		},
	};
}

function seedStory(store: StoryStore): void {
	store.createStory({ id: "s1", title: "钩子测试" });
}

/** 永远不返回的提供者；用真实的预算计时验证超时跳过，不依赖额外延时时长。 */
function slowProvider(plugin: string, content: string) {
	return {
		plugin,
		async provide() {
			await new Promise<never>(() => {});
			return {
				messages: [{ role: "system" as const, content }],
				source: `${plugin}:slow`,
			};
		},
	};
}

describe("槽位提供者的时间预算", () => {
	it("超时的提供者按缺失处理，并记录扩展点、插件、耗时与原因", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const providers: ContextSlotProviders = {
			character: {
				...createStaticSlotProvider(
					[{ role: "system", content: "角色设定" }],
					"card:角色",
				),
				plugin: "test/character",
			},
			memory: slowProvider("test/slow-memory", "慢记忆"),
		};

		const assembled = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 4_000,
			storyId: "s1",
			providers,
			hookBudgetMs: 20,
		});

		const memory = assembled.trace.entries.find(
			(entry) => entry.slot === "memory",
		);
		expect(memory?.status).toBe("missing-slot");
		expect(
			assembled.messages.some((message) => message.content.includes("慢记忆")),
		).toBe(false);

		const timeout = assembled.hooks?.find(
			(hook) => hook.plugin === "test/slow-memory",
		);
		expect(timeout).toMatchObject({
			extension: "context.slot",
			hook: "memory",
			outcome: "timeout",
		});
		expect(timeout?.reason).toContain("超过时间预算 20 毫秒");
		expect(timeout?.durationMs).toBeGreaterThanOrEqual(20);

		const normal = assembled.hooks?.find(
			(hook) => hook.plugin === "test/character",
		);
		expect(normal?.outcome).toBe("ok");
		expect(normal?.reason).toBeNull();
		expect(typeof normal?.durationMs).toBe("number");
	});

	it("没有插件名的提供者不做计时，Trace 里没有钩子字段", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "角色设定" }],
				"card:角色",
			),
		};

		const assembled = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 4_000,
			storyId: "s1",
			providers,
		});

		expect(assembled.hooks).toBeUndefined();
		expect(
			assembled.messages.some((message) => message.content === "角色设定"),
		).toBe(true);
	});

	it("提供者拿到时间预算，模板执行记录写进 Trace", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const providers: ContextSlotProviders = {
			character: {
				plugin: "test/ejs",
				provide(request) {
					expect(request.budget?.budgetMs).toBe(5_000);
					request.budget?.recordTemplate({
						source: "世界书 卡:开场",
						durationMs: 7,
						outcome: "ok",
						reason: null,
						functions: ["getvar", "getwi"],
					});
					return {
						messages: [{ role: "system" as const, content: "渲染结果" }],
						source: "st-ejs:character",
					};
				},
			},
		};

		const assembled = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 4_000,
			storyId: "s1",
			providers,
		});

		expect(assembled.hooks).toHaveLength(1);
		expect(assembled.hooks?.[0]).toMatchObject({
			extension: "context.slot",
			plugin: "test/ejs",
			hook: "character",
			outcome: "ok",
		});
		expect(assembled.hooks?.[0].templates).toEqual([
			{
				source: "世界书 卡:开场",
				durationMs: 7,
				outcome: "ok",
				reason: null,
				functions: ["getvar", "getwi"],
			},
		]);
		expect(
			assembled.messages.some((message) => message.content === "渲染结果"),
		).toBe(true);
	});

	it("钩子超时后保留已记录的模板，之后的记录不再写入", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const capture: { budget: TurnHookBudget | null } = { budget: null };
		const providers: ContextSlotProviders = {
			character: {
				plugin: "test/ejs-slow",
				async provide(request) {
					capture.budget = request.budget ?? null;
					request.budget?.recordTemplate({
						source: "世界书 卡:循环",
						durationMs: 20,
						outcome: "timeout",
						reason: "超过时间预算 20 毫秒",
						functions: ["getvar"],
					});
					await new Promise<never>(() => {});
					throw new Error("不可达");
				},
			},
		};

		const assembled = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 4_000,
			storyId: "s1",
			providers,
			hookBudgetMs: 20,
		});

		const hook = assembled.hooks?.[0];
		expect(hook?.outcome).toBe("timeout");
		expect(hook?.templates).toHaveLength(1);
		expect(hook?.templates?.[0].source).toBe("世界书 卡:循环");

		if (capture.budget === null) throw new Error("提供者没有拿到时间预算");
		expect(capture.budget.remainingMs()).toBe(0);
		capture.budget.recordTemplate({
			source: "迟到的模板",
			durationMs: 1,
			outcome: "ok",
			reason: null,
			functions: [],
		});
		expect(hook?.templates).toHaveLength(1);
	});
});

describe("钩子时间预算", () => {
	it("结束后剩余时间为 0，预算值原样可见", async () => {
		let remainingDuringRun = -1;
		const run = await runTurnHook({
			extension: "context.slot",
			hook: "character",
			plugin: "test/ejs",
			budgetMs: 500,
			run(budget) {
				remainingDuringRun = budget.remainingMs();
				expect(budget.budgetMs).toBe(500);
				return "内容";
			},
		});
		expect(run.value).toBe("内容");
		expect(remainingDuringRun).toBeGreaterThan(0);
		expect(remainingDuringRun).toBeLessThanOrEqual(500);
	});

	it("没有记录模板时 Trace 不带 templates 字段", async () => {
		const run = await runTurnHook({
			extension: "context.slot",
			hook: "character",
			plugin: "test/character",
			run: () => [],
		});
		expect(run.trace).not.toHaveProperty("templates");
	});
});

describe("废除 request.rewrite 旁路，改为显式 TransportRewriter", () => {
	it("插件内核不再暴露无约束的 rewriteRequest 钩子（G4）", async () => {
		const kernel = await createPluginKernel({ plugins: [] });
		expect("rewriteRequest" in kernel).toBe(false);
		await kernel.dispose();
	});

	it("显式 TransportRewriter 转换 CompiledTurnIR 并强制标记 cache-degraded", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const { client, requests } = createFakeClient("山门打开。");
		const result = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我推门。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "角色设定" }],
					"card:角色",
				),
			},
			transportRewriter: (ir) => ({
				messages: [
					...ir.coldPrefix,
					{ role: "system", content: "原样布局注入" },
					...ir.historyBlocks.map((b) => ({
						role: b.role,
						content: b.content,
					})),
					...ir.hotSuffix,
					...(ir.contract === null ? [] : [ir.contract]),
				],
				degraded: true,
				degradationReason: "故事开启原样布局",
				breakFloor: 1,
			}),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			model: "fake",
		});

		expect(
			requests[0]?.messages.some((m) => m.content === "原样布局注入"),
		).toBe(true);
		expect(result.trace.cache?.degraded).toBe(true);
		expect(result.trace.cache?.degradationReason).toContain("原样布局");
		expect(result.trace.cache?.breakFloor).toBe(1);
	});
});

describe("回合内钩子", () => {
	it("超时槽位不进入请求，回合继续，Trace 记录槽位钩子", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const { client, requests } = createFakeClient("山门打开。");
		const providers: ContextSlotProviders = {
			character: {
				...createStaticSlotProvider(
					[{ role: "system", content: "角色设定" }],
					"card:角色",
				),
				plugin: "test/character",
			},
			memory: slowProvider("test/slow-memory", "慢记忆"),
		};

		const result = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我推门。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers,
			hookBudgetMs: 20,
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			model: "fake",
		});

		expect(requests).toHaveLength(1);
		const sent = requests[0]?.messages ?? [];
		expect(sent.some((message) => message.content.includes("慢记忆"))).toBe(
			false,
		);
		expect(
			sent.some((message) => message.content.includes("【写作要求】")),
		).toBe(true);
		expect(sent.at(-1)?.content).toContain("写作契约");
		expect(result.node.raw).toBe("山门打开。");
		const hooks = result.trace.hooks ?? [];
		expect(hooks.map((hook) => hook.plugin)).toEqual(
			expect.arrayContaining(["test/character", "test/slow-memory"]),
		);
		expect(
			hooks.find((hook) => hook.plugin === "test/slow-memory")?.outcome,
		).toBe("timeout");
		expect(
			hooks.find((hook) => hook.plugin === "test/character")?.outcome,
		).toBe("ok");
	});

	it("内核收集的槽位带插件名，每个提供者都有耗时记录", async () => {
		const { store } = openTempStore();
		seedStory(store);
		store.appendNode({
			id: "n0",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "你好。",
		});
		const slots = await createStandardChatSlots({
			store,
			characterPrompt: "你扮演山神。",
		});
		const { client } = createFakeClient("山门打开。");

		const result = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我推门。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: collectSlotProviders(slots.kernel),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			model: "fake",
		});

		const hooks = result.trace.hooks ?? [];
		expect(hooks.map((hook) => hook.plugin)).toEqual(
			expect.arrayContaining(["slot.character", "slot.history"]),
		);
		expect(hooks.every((hook) => hook.extension === "context.slot")).toBe(true);
		expect(hooks.every((hook) => hook.outcome === "ok")).toBe(true);
		expect(hooks.every((hook) => typeof hook.durationMs === "number")).toBe(
			true,
		);

		await slots.kernel.dispose();
	});

	it("没有插件提供者与改写入口时 Trace 不新增钩子字段", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const { client } = createFakeClient("山门打开。");

		const result = await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "我推门。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "角色设定" }],
					"card:角色",
				),
			},
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			model: "fake",
		});

		expect(result.trace.hooks).toBeUndefined();
	});
});
