import {
	type LlmMessage,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryStore,
	createCompiledTurnIR,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { createCardPromptRegexStreamingClient } from "../src/chat/card-prompt.js";
import { type StRegexScript, parsePresetJson } from "../src/preset.js";
import {
	ST_REGEX_PLACEMENT,
	parseStRegexScript,
} from "../src/st-content/regex.js";
import {
	applyPromptOrderAndSPreset,
	parseSPresetConfig,
} from "../src/st-content/spreset.js";
import {
	ST_CARD_ASSETS_KV_KEY,
	ST_PRESET_RAW_KV_KEY,
} from "../src/subplugins/importer.js";

function openStore(): StoryStore {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	store.createStory({ id: "story-1", title: "卡正则客户端契约" });
	return store;
}

function regexScript(overrides: Record<string, unknown>) {
	const script = parseStRegexScript({
		id: "regex-1",
		scriptName: "契约正则",
		findRegex: "/SECRET/g",
		replaceString: "公开内容",
		trimStrings: [],
		placement: [ST_REGEX_PLACEMENT.userInput, ST_REGEX_PLACEMENT.aiOutput],
		disabled: false,
		markdownOnly: false,
		promptOnly: true,
		runOnEdit: false,
		...overrides,
	});
	if (script === null) throw new Error("测试正则解析失败");
	return script;
}

function archiveScripts(
	store: StoryStore,
	scripts: readonly StRegexScript[],
): void {
	store.setStoryValue("story-1", ST_CARD_ASSETS_KV_KEY, {
		regexScripts: scripts.map((script) => ({
			...script,
			trimStrings: [...script.trimStrings],
			placement: [...script.placement],
		})),
	});
}

async function rewrite(
	store: StoryStore,
	messages: readonly LlmMessage[],
): Promise<readonly LlmMessage[]> {
	let request: LlmRequest | undefined;
	const result: LlmResult = {
		text: "正文。",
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
	const client: LlmStreamingClient = {
		async complete(input) {
			request = input;
			return result;
		},
		stream() {
			throw new Error("测试仅调用 complete");
		},
	};
	await createCardPromptRegexStreamingClient(client, store, "story-1").complete(
		{
			messages,
		},
	);
	if (request === undefined) throw new Error("客户端未收到请求");
	return request.messages;
}

describe("W0-3 卡片 promptOnly 客户端接线", () => {
	it("普通卡片正则与预设同时启用时按卡片、预设顺序作用于提示词", async () => {
		const store = openStore();
		store.appendNode({
			id: "u1",
			storyId: "story-1",
			parentId: null,
			role: "user",
			raw: "SECRET",
		});
		store.setHead("story-1", "u1");
		archiveScripts(store, [regexScript({ promptOnly: false })]);
		const preset = parsePresetJson(
			JSON.stringify({
				prompts: [],
				extensions: {
					regex_scripts: [
						{
							id: "preset-rule",
							scriptName: "预设规则",
							findRegex: "/公开内容/g",
							replaceString: "预设处理",
							placement: [ST_REGEX_PLACEMENT.userInput],
							promptOnly: true,
						},
					],
				},
			}),
		);
		if (preset === null) throw new Error("测试预设解析失败");
		const cardMessages = await rewrite(store, [
			{ role: "system", content: "角色定义" },
			{ role: "user", content: "SECRET" },
		]);
		expect(cardMessages.map((message) => message.content)).toEqual([
			"角色定义",
			"公开内容",
		]);
		const finalIR = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色定义" }],
			historyBlocks: cardMessages
				.filter((message) => message.role !== "system")
				.map((message, index) => ({
					nodeId: `n${index}`,
					role: message.role === "user" ? "user" : "assistant",
					content: message.content,
				})),
			hotSuffix: [],
		});
		const finalResult = applyPromptOrderAndSPreset({
			baseIR: finalIR,
			preset,
			spreset: parseSPresetConfig(preset),
			substitute: (text) => text,
		});
		expect(finalResult.messages.map((message) => message.content)).toEqual([
			"角色定义",
			"预设处理",
		]);
		expect(store.getNode("u1")?.raw).toBe("SECRET");
	});

	it("卡片提示词正则遵守 markdownOnly、disabled、placement 与深度范围", async () => {
		const store = openStore();
		archiveScripts(store, [
			regexScript({
				id: "card-user",
				replaceString: "用户公开",
				placement: [ST_REGEX_PLACEMENT.userInput],
				promptOnly: false,
			}),
			regexScript({
				id: "card-markdown",
				findRegex: "/用户公开/g",
				replaceString: "显示专用",
				markdownOnly: true,
				promptOnly: false,
			}),
			regexScript({
				id: "card-disabled",
				findRegex: "/用户公开/g",
				replaceString: "停用规则",
				disabled: true,
				promptOnly: false,
			}),
			regexScript({
				id: "card-assistant",
				replaceString: "助手公开",
				placement: [ST_REGEX_PLACEMENT.aiOutput],
				promptOnly: false,
			}),
			regexScript({
				id: "card-latest",
				findRegex: "/助手公开/g",
				replaceString: "最新助手",
				placement: [ST_REGEX_PLACEMENT.aiOutput],
				maxDepth: 0,
				promptOnly: false,
			}),
		]);
		const messages = await rewrite(store, [
			{ role: "system", content: "角色定义" },
			{ role: "user", content: "SECRET" },
			{ role: "assistant", content: "SECRET" },
		]);
		expect(messages.map((message) => message.content)).toEqual([
			"角色定义",
			"用户公开",
			"最新助手",
		]);
	});

	it("未启用 compat.st-preset 时，卡片 promptOnly 正则仍作用于发送上下文", async () => {
		const store = openStore();
		store.appendNode({
			id: "u1",
			storyId: "story-1",
			parentId: null,
			role: "user",
			raw: "SECRET",
		});
		store.setHead("story-1", "u1");
		archiveScripts(store, [
			regexScript({ replaceString: "{{user}} 的公开内容" }),
		]);
		store.setStoryValue("story-1", ST_PRESET_RAW_KV_KEY, { prompts: [] });
		const messages = await rewrite(store, [
			{ role: "system", content: "角色定义" },
			{ role: "user", content: "SECRET" },
		]);
		expect(messages.map((message) => message.content).join("\n")).toContain(
			"玩家 的公开内容",
		);
		expect(store.getNode("u1")?.raw).toBe("SECRET");
	});
});
