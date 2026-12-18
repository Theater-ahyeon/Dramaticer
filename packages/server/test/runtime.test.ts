import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	LlmAllChannelsFailedError,
	type LlmChannelsConfig,
	type LlmModelConfig,
	type LlmStreamingClient,
	StoryStore,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { StoryRuntimeManager } from "../src/runtime.js";

const unusedClient: LlmStreamingClient = {
	stream() {
		throw new Error("测试不发起模型请求");
	},
	async complete() {
		throw new Error("测试不发起模型请求");
	},
};

function tempStore(): StoryStore {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-runtime-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => store.close());
	store.createStory({ id: "s1", title: "测试故事" });
	return store;
}

function model(alias: string, id: string, maxTokens = 1_024): LlmModelConfig {
	return {
		alias,
		id,
		contextWindow: 8_192,
		maxTokens,
		reasoning: true,
		enabled: true,
		channels: ["gateway"],
		tools: null,
		probe: null,
	};
}

function configWith(
	models: readonly LlmModelConfig[],
	roles: ReadonlyMap<
		"writer" | "settler" | "planner" | "judge",
		string
	> = new Map(),
): LlmChannelsConfig {
	return {
		channels: new Map([
			[
				"gateway",
				{
					id: "gateway",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:9",
					apiKey: "",
					requestsPerMinute: 0,
					maxRetries: 0,
					retryBaseDelayMs: 0,
					timeoutMs: 1_000,
					cacheRetention: "none",
				},
			],
		]),
		models: new Map(models.map((item) => [item.alias, item])),
		roles,
		embeddings: new Map(),
		reranker: null,
	};
}

async function aliasesFor(config: LlmChannelsConfig): Promise<string[]> {
	const store = tempStore();
	const aliases: string[] = [];
	const manager = new StoryRuntimeManager({
		store,
		loadConfig: async () => config,
		createClient: (_config, alias) => {
			aliases.push(alias);
			return unusedClient;
		},
	});
	const runtime = await manager.get("s1");
	expect(runtime.chatClient).toBe(unusedClient);
	return aliases;
}

describe("StoryRuntimeManager 按角色创建客户端", () => {
	it("正文用 writer、后台任务用 settler、规划用 planner 配置的模型", async () => {
		const aliases = await aliasesFor(
			configWith(
				[
					model("main", "opendesign/deepseek-v4.1-flash"),
					model("background", "agy-gemini-3.8-flash-medium"),
					model("rp", "agy-gemini-3.8-flash-medium"),
					model("judge", "codex/gpt-6.1-terra"),
				],
				new Map([
					["writer", "rp"],
					["settler", "background"],
					["planner", "judge"],
					["judge", "judge"],
				]),
			),
		);
		expect(aliases).toEqual(["rp", "background", "judge"]);
	});

	it("没有配置角色时正文回落到 main、后台与规划回落到 background", async () => {
		const aliases = await aliasesFor(
			configWith([
				model("main", "opendesign/deepseek-v4.1-flash"),
				model("background", "agy-gemini-3.8-flash-medium"),
			]),
		);
		expect(aliases).toEqual(["main", "background", "background"]);
	});

	it("只改角色时也重建客户端", async () => {
		const store = tempStore();
		const models = [
			model("main", "opendesign/deepseek-v4.1-flash"),
			model("background", "agy-gemini-3.8-flash-medium"),
		];
		let config = configWith(models);
		const aliases: string[] = [];
		const manager = new StoryRuntimeManager({
			store,
			loadConfig: async () => config,
			createClient: (_config, alias) => {
				aliases.push(alias);
				return unusedClient;
			},
		});
		await manager.get("s1");
		expect(aliases).toEqual(["main", "background", "background"]);
		aliases.length = 0;
		config = configWith(models, new Map([["writer", "background"]]));
		await manager.get("s1");
		expect(aliases).toEqual(["background", "background", "background"]);
	});

	it("没有 background 也没有 settler 时后台客户端为空", async () => {
		const store = tempStore();
		const aliases: string[] = [];
		const manager = new StoryRuntimeManager({
			store,
			loadConfig: async () =>
				configWith([model("main", "opendesign/deepseek-v4.1-flash")]),
			createClient: (_config, alias) => {
				aliases.push(alias);
				return unusedClient;
			},
		});
		const runtime = await manager.get("s1");
		expect(runtime.backgroundClient).toBeNull();
		expect(aliases).toEqual(["main"]);
	});
});

describe("StoryRuntimeManager 计算输出上限", () => {
	async function maxTokensFor(
		config: LlmChannelsConfig,
		saved?: number,
	): Promise<number> {
		const store = tempStore();
		if (saved !== undefined) {
			store.updateStorySettings("s1", { maxTokens: saved });
		}
		const manager = new StoryRuntimeManager({
			store,
			loadConfig: async () => config,
			createClient: () => unusedClient,
		});
		return (await manager.get("s1")).maxTokens;
	}

	it("没有保存设置时按思考档位取默认上限（默认低思考 16384）与 writer 声明上限的较小值", async () => {
		expect(
			await maxTokensFor(
				configWith([model("main", "opendesign/deepseek-v4.1-flash", 32_768)]),
			),
		).toBe(16_384);
		expect(
			await maxTokensFor(
				configWith([model("main", "opendesign/deepseek-v4.1-flash", 8_192)]),
			),
		).toBe(8_192);
		expect(
			await maxTokensFor(
				configWith([model("main", "opendesign/deepseek-v4.1-flash", 2_048)]),
			),
		).toBe(2_048);
	});

	it("保存过设置时沿用设置值", async () => {
		expect(
			await maxTokensFor(
				configWith([model("main", "opendesign/deepseek-v4.1-flash", 8_192)]),
				1_500,
			),
		).toBe(1_500);
	});

	it("玩家或预设明确填写 4096 后，思考档位不能把它当成默认值放大", async () => {
		expect(
			await maxTokensFor(configWith([model("main", "writer", 32768)]), 4096),
		).toBe(4096);
	});

	it("跟随模型上限会随写作模型变化，修改温度保持选择，套用新数值后解除跟随", async () => {
		const store = tempStore();
		const manager = new StoryRuntimeManager({
			store,
			loadConfig: async () =>
				configWith([
					model("main", "writer", 32768),
					model("long", "longer", 65536),
				]),
			createClient: () => unusedClient,
		});
		store.updateStorySettings("s1", { maxTokens: 300 });
		store.updateStorySettings("s1", { followModelOutputLimit: true });
		expect((await manager.get("s1")).maxTokens).toBe(32768);
		store.updateStorySettings("s1", { temperature: 0.7, model: "long" });
		expect((await manager.get("s1")).maxTokens).toBe(65536);
		store.updateStorySettings("s1", { maxTokens: 4096 });
		expect((await manager.get("s1")).maxTokens).toBe(4096);
	});
});

describe("后台岗位的保底（refactor/03）", () => {
	it("后台模型配了 fallback 时，主模型所有渠道失败后改用保底；正文不受影响", async () => {
		const store = tempStore();
		const created: string[] = [];
		const answer = (alias: string): LlmStreamingClient => ({
			stream() {
				throw new Error("测试不走流式");
			},
			async complete() {
				if (alias === "background") {
					throw new LlmAllChannelsFailedError("deepseek/v4", [
						{ channel: "gateway", error: new Error("402") },
					]);
				}
				return {
					text: `${alias} 回答`,
					reasoning: "",
					stopReason: "stop",
				} as never;
			},
		});
		const manager = new StoryRuntimeManager({
			store,
			loadConfig: async () =>
				configWith([
					model("main", "writer-x"),
					{ ...model("background", "deepseek/v4"), fallback: "bg-fallback" },
					model("bg-fallback", "qwen/q3"),
				]),
			createClient: (_config, alias) => {
				created.push(alias);
				return answer(alias);
			},
		});
		const runtime = await manager.get("s1");
		const done = await runtime.backgroundClient?.complete({
			messages: [{ role: "user", content: "结算" }],
		} as never);
		expect(done?.text).toBe("bg-fallback 回答");
		expect(created).toContain("bg-fallback");
		await expect(
			runtime.chatClient.complete({ messages: [] } as never),
		).resolves.toMatchObject({ text: "main 回答" });
	});
});
