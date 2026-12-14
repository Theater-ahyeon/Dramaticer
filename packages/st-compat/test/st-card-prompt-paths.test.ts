import {
	type BackgroundJob,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryPluginAssembler,
	StoryStore,
	createDefaultContextTemplate,
	createEventStream,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { afterEach, describe, expect, it } from "vitest";
import { parseCharacterCardJson } from "../src/character-card.js";
import {
	createCardPromptRegexClient,
	createCardPromptRegexStreamingClient,
} from "../src/chat/card-prompt.js";
import { createChatProviders } from "../src/chat/session.js";
import { createStCompatHostExtensions } from "../src/host-extensions.js";
import { ST_PRESET_RAW_KV_KEY } from "../src/subplugins/importer.js";
import { readArchivedCardFields } from "../src/subplugins/st-card-fields.js";

const stores: StoryStore[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function seedStory(): StoryStore {
	const store = StoryStore.open(":memory:");
	stores.push(store);
	store.createStory({ id: "s1", title: "卡正则提示词路径" });
	const extensions = createStCompatHostExtensions();
	const codec = extensions.content.card;
	if (codec === undefined || codec === null) throw new Error("卡编解码器缺失");
	const card = codec.parseCard({
		format: "json",
		data: JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "林雪",
				description: "林雪持有SECRET，提示词标记PROMPT_ONLY。",
				first_mes: "门关着。",
				extensions: {
					regex_scripts: [
						{
							id: "plain",
							scriptName: "普通脱敏",
							findRegex: "/SECRET/g",
							replaceString: "【已脱敏】",
							trimStrings: [],
							placement: [1, 2],
							disabled: false,
							markdownOnly: false,
							promptOnly: false,
							runOnEdit: false,
						},
						{
							id: "count-once",
							scriptName: "验证单次执行",
							findRegex: "/【已脱敏】/g",
							replaceString: "【已脱敏】【已脱敏】",
							trimStrings: [],
							placement: [1, 2],
							disabled: false,
							markdownOnly: false,
							promptOnly: true,
							runOnEdit: false,
						},
						{
							id: "prompt-only",
							scriptName: "提示词脱敏",
							findRegex: "/PROMPT_ONLY/g",
							replaceString: "【提示词已脱敏】",
							trimStrings: [],
							placement: [1, 2],
							disabled: false,
							markdownOnly: false,
							promptOnly: true,
							runOnEdit: false,
						},
					],
				},
			},
		}),
	});
	const imported = codec.importContent(store, "s1", { card });
	store.updateStorySettings("s1", {
		cardName: imported.cardName,
		characterPrompt: imported.characterPrompt,
	});
	store.setStoryValue("s1", ST_PRESET_RAW_KV_KEY, { prompts: [] });
	updateStoryPluginScope(store, "s1", {
		switches: { "compat.st-card-sandbox": true },
	});
	return store;
}

function result(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: {
			promptTokens: 10,
			completionTokens: 20,
			totalTokens: 30,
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

function recordingClient(text: string): {
	client: LlmStreamingClient;
	requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const reply = (): LlmResult => result(text);
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			return reply();
		},
		stream(request) {
			requests.push(request);
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: text });
				return reply();
			});
		},
	};
	return { client, requests };
}

async function assemble(store: StoryStore) {
	const scope = await new StoryPluginAssembler().assemble({
		store,
		storyId: "s1",
		characterPrompt: store.getStorySettings("s1").characterPrompt,
		extensions: createStCompatHostExtensions(),
	});
	return scope;
}

function job(kind: string): BackgroundJob {
	return {
		id: 1,
		storyId: "s1",
		nodeId: null,
		kind,
		status: "running",
		attempts: 1,
		lastError: null,
		createdAt: "2026-12-13T00:00:00.000Z",
		startedAt: null,
		finishedAt: null,
	};
}

function expectRedacted(text: string, expectedCount = 2): void {
	expect(text).toContain("【已脱敏】");
	expect(text).toContain("【提示词已脱敏】");
	expect(text).not.toContain("SECRET");
	expect(text.split("【已脱敏】").length - 1).toBe(expectedCount);
}

describe("卡正则覆盖卡片描述进入提示词的路径", () => {
	it("直接装配聊天槽位时也应用卡正则", async () => {
		const store = seedStory();
		const card = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "林雪",
					description: "林雪持有SECRET。",
					extensions: {
						regex_scripts: [
							{
								id: "direct",
								scriptName: "直接装配脱敏",
								findRegex: "/SECRET/g",
								replaceString: "【已脱敏】",
								trimStrings: [],
								placement: [1, 2],
								disabled: false,
								markdownOnly: false,
								promptOnly: false,
								runOnEdit: false,
							},
						],
					},
				},
			}),
		);
		if (card === null) throw new Error("测试角色卡解析失败");
		const providers = await createChatProviders(store, { card });
		const { client, requests } = recordingClient("正文。");
		await runChatTurn({
			store,
			client,
			storyId: "s1",
			userText: "推门。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(requests).toHaveLength(1);
		expect(
			requests[0]?.messages.map((message) => message.content).join("\n"),
		).toContain("林雪持有【已脱敏】。");
	});
	it("主回合装配后的系统角色卡描述应用普通与 promptOnly 规则", async () => {
		const store = seedStory();
		const scope = await assemble(store);
		const { client, requests } = recordingClient("正文。");
		await runChatTurn({
			store,
			client: createCardPromptRegexStreamingClient(client, store, "s1"),
			storyId: "s1",
			userText: "推门。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(requests).toHaveLength(1);
		const cardMessage = requests[0]?.messages.find((message) =>
			message.content.includes("林雪持有"),
		);
		expect(cardMessage).toBeDefined();
		expectRedacted(cardMessage?.content ?? "", 4);
		expect(store.getStorySettings("s1").characterPrompt).not.toContain(
			"SECRET",
		);
		expect(readArchivedCardFields(store, "s1")?.description).toContain(
			"SECRET",
		);
		await scope.dispose();
	});

	it("导演计划后台任务装配后的用户消息应用卡正则", async () => {
		const store = seedStory();
		const scope = await assemble(store);
		const { client, requests } = recordingClient('{"arcs":[]}');
		const entry = scope.backgroundRegistry.get("director_plan");
		if (entry === undefined) throw new Error("导演计划任务未注册");
		await entry.handler({
			store,
			client: createCardPromptRegexClient(client, store, "s1"),
			job: job("director_plan"),
		});
		expect(requests).toHaveLength(1);
		expectRedacted(
			requests[0]?.messages.map((message) => message.content).join("\n") ?? "",
			4,
		);
		await scope.dispose();
	});

	it("开局生成后台任务装配后的用户消息应用卡正则", async () => {
		const store = seedStory();
		const scope = await assemble(store);
		const { client, requests } = recordingClient(
			JSON.stringify({
				place: "门厅",
				time: "清晨",
				participants: [{ name: "林雪", wants: "守住秘密" }],
				conflict: "门外传来脚步声",
				directions: ["开门", "询问", "等待"],
			}),
		);
		const entry = scope.backgroundRegistry.get("opening");
		if (entry === undefined) throw new Error("开局任务未注册");
		await entry.handler({
			store,
			client: createCardPromptRegexClient(client, store, "s1"),
			job: job("opening"),
		});
		expect(requests).toHaveLength(1);
		expectRedacted(
			requests[0]?.messages.map((message) => message.content).join("\n") ?? "",
			4,
		);
		await scope.dispose();
	});

	it("开场候选后台任务装配后的用户消息应用卡正则", async () => {
		const store = seedStory();
		const scope = await assemble(store);
		const { client, requests } = recordingClient(
			JSON.stringify({ candidates: ["候选一", "候选二", "候选三"] }),
		);
		const entry = scope.backgroundRegistry.get("opening_candidates");
		if (entry === undefined) throw new Error("开场候选任务未注册");
		await entry.handler({
			store,
			client: createCardPromptRegexClient(client, store, "s1"),
			job: job("opening_candidates"),
		});
		expect(requests).toHaveLength(1);
		expectRedacted(
			requests[0]?.messages.map((message) => message.content).join("\n") ?? "",
			4,
		);
		await scope.dispose();
	});
});
