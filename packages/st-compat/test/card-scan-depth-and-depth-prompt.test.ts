import {
	type HostExtensions,
	type JsonObject,
	type LlmCallOptions,
	type LlmMessage,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	type StoryAssembledScope,
	StoryPluginAssembler,
	StoryStore,
	createDefaultContextTemplate,
	createEventStream,
	isJsonObject,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildStoryCharacterCardPayloads,
	exportStoryCharacterCard,
} from "../src/card-export.js";
import {
	parseCharacterCardCharx,
	parseCharacterCardPng,
} from "../src/character-card.js";
import { createStCompatHostExtensions } from "../src/host-extensions.js";

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) {
		await cleanup();
	}
});

function openStore(): StoryStore {
	const store = StoryStore.open(":memory:");
	cleanups.push(() => store.close());
	return store;
}

interface FakeClient {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
}

function fakeClient(replies: readonly string[]): FakeClient {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			return makeResult(replies[requests.length - 1] ?? "无词回应。");
		},
		stream(request: LlmRequest, _options?: LlmCallOptions) {
			requests.push(request);
			const text = replies[requests.length - 1] ?? "无词回应。";
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: text });
				return makeResult(text);
			});
		},
	};
	return { client, requests };
}

function makeResult(text: string): LlmResult {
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
		continuation: { text, reasoning: "" },
	};
}

function seedCardStory(
	store: StoryStore,
	storyId: string,
	data: Record<string, unknown>,
) {
	store.createStory({ id: storyId, title: "合成卡验证" });
	const extensions = createStCompatHostExtensions();
	const codec = extensions.content.card;
	if (codec === undefined || codec === null) {
		throw new Error("角色卡编解码器缺失");
	}
	const card = codec.parseCard({
		format: "json",
		data: JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data,
		}),
	});
	const imported = codec.importContent(store, storyId, { card });
	store.updateStorySettings(storyId, {
		cardName: imported.cardName,
		characterPrompt: imported.characterPrompt,
	});
	return { extensions, codec, imported };
}

async function assembleStory(
	store: StoryStore,
	extensions: HostExtensions<StoryStore>,
	storyId: string,
	profileId: "next-gen-native" | "full-st-verbatim",
): Promise<StoryAssembledScope> {
	const scopeResult = updateStoryPluginScope(store, storyId, { profileId });
	expect(scopeResult.ok).toBe(true);
	const scope = await new StoryPluginAssembler().assemble({
		store,
		storyId,
		characterPrompt: store.getStorySettings(storyId).characterPrompt,
		extensions,
	});
	cleanups.push(() => scope.dispose());
	return scope;
}

async function sendTurn(
	store: StoryStore,
	scope: StoryAssembledScope,
	storyId: string,
	recorder: FakeClient,
	userText: string,
): Promise<readonly LlmMessage[]> {
	await runChatTurn({
		store,
		client: recorder.client,
		storyId,
		userText,
		template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
		providers: scope.providers,
		transportRewriter: scope.transportRewriter,
		afterTurnHooks: scope.afterTurnHooks,
		activePluginIds: scope.activePluginIds,
		budgetTokens: 4000,
		structuredOutput: "text-tags",
	});
	return recorder.requests.at(-1)?.messages ?? [];
}

function appendSentinelHistory(
	store: StoryStore,
	storyId: string,
	count: number,
): string[] {
	let parentId: string | null = store.getHead(storyId)?.id ?? null;
	const sentinels: string[] = [];
	for (let index = 0; index < count; index += 1) {
		const sentinel = `H${index + 1}-${index % 2 === 0 ? "U" : "A"}`;
		const node = store.appendNode({
			storyId,
			parentId,
			role: index % 2 === 0 ? "user" : "assistant",
			raw: sentinel,
		});
		sentinels.push(sentinel);
		parentId = node.id;
	}
	return sentinels;
}

const PROMPT_TOKEN = "__DEPTH_PROMPT__";

function expectDepthPromptAt(
	messages: readonly LlmMessage[],
	history: readonly string[],
	expected: {
		readonly content: string;
		readonly role: "system" | "user" | "assistant";
		readonly depth: number;
	},
): void {
	const matches = messages.filter((message) =>
		message.content.includes(expected.content),
	);
	expect(matches).toHaveLength(1);
	expect(matches[0]?.content).toBe(expected.content);
	expect(matches[0]?.role).toBe(expected.role);
	const historySet = new Set(history);
	const sequence = messages.flatMap((message) => {
		if (historySet.has(message.content)) return [message.content];
		if (message.content === expected.content) return [PROMPT_TOKEN];
		return [];
	});
	const target = Math.max(
		0,
		history.length - Math.max(0, Math.min(history.length, expected.depth)),
	);
	const expectedSequence = [
		...history.slice(0, target),
		PROMPT_TOKEN,
		...history.slice(target),
	];
	expect(sequence).toEqual(expectedSequence);
	const promptIndex = sequence.indexOf(PROMPT_TOKEN);
	const historyAfter = sequence.length - 1 - promptIndex;
	expect(historyAfter).toBe(
		Math.min(history.length, Math.max(0, expected.depth)),
	);
}

describe("expectDepthPromptAt 断言自检（手构消息）", () => {
	const history = ["H1-U", "H2-A", "H3-U", "H4-A", "H5-U", "H6-A"];

	function handMessages(
		depth: number,
		prompt = "DEPTH-PROMPT",
		role: "system" | "user" | "assistant" = "system",
	): LlmMessage[] {
		const target = Math.max(0, history.length - depth);
		return [
			{ role: "system", content: "CARD" },
			...history.slice(0, target).map(
				(content, index): LlmMessage => ({
					role: index % 2 === 0 ? "user" : "assistant",
					content,
				}),
			),
			{ role, content: prompt },
			...history.slice(target).map(
				(content, index): LlmMessage => ({
					role: (index + target) % 2 === 0 ? "user" : "assistant",
					content,
				}),
			),
			{ role: "system", content: "PROTOCOL" },
			{ role: "user", content: "CURRENT-U" },
		];
	}

	it("接受 depth 0、2、默认 4 的正例，不要求历史哨兵彼此紧邻", () => {
		expect(() =>
			expectDepthPromptAt(handMessages(0), history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 0,
			}),
		).not.toThrow();
		expect(() =>
			expectDepthPromptAt(handMessages(2), history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 2,
			}),
		).not.toThrow();
		const withGap = handMessages(2);
		withGap.splice(3, 0, { role: "system", content: "UNRELATED" });
		expect(() =>
			expectDepthPromptAt(withGap, history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 2,
			}),
		).not.toThrow();
		expect(() =>
			expectDepthPromptAt(handMessages(4), history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 4,
			}),
		).not.toThrow();
	});

	it("拒绝错位、重复、角色不符与塞进其他字段", () => {
		expect(() =>
			expectDepthPromptAt(handMessages(3), history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 2,
			}),
		).toThrow();
		expect(() =>
			expectDepthPromptAt(handMessages(0).slice(0, -2), history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 0,
			}),
		).not.toThrow();
		const wrongZero = handMessages(0);
		wrongZero.splice(
			wrongZero.findIndex((message) => message.content === "DEPTH-PROMPT"),
			1,
		);
		wrongZero.splice(2, 0, { role: "system", content: "DEPTH-PROMPT" });
		expect(() =>
			expectDepthPromptAt(wrongZero, history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 0,
			}),
		).toThrow();
		const repeated = handMessages(2);
		const promptIndex = repeated.findIndex(
			(message) => message.content === "DEPTH-PROMPT",
		);
		repeated.splice(promptIndex + 1, 0, {
			role: "system",
			content: "DEPTH-PROMPT",
		});
		expect(() =>
			expectDepthPromptAt(repeated, history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 2,
			}),
		).toThrow();
		expect(() =>
			expectDepthPromptAt(
				handMessages(2, "DEPTH-PROMPT", "assistant"),
				history,
				{
					content: "DEPTH-PROMPT",
					role: "user",
					depth: 2,
				},
			),
		).toThrow();
		const stuffed = handMessages(2);
		const card = stuffed[0];
		if (card === undefined) throw new Error("手构消息缺少卡消息");
		stuffed[0] = { role: "system", content: `${card.content} DEPTH-PROMPT` };
		expect(() =>
			expectDepthPromptAt(stuffed, history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 2,
			}),
		).toThrow();
		const onlyStuffed = handMessages(2);
		const dedicatedIndex = onlyStuffed.findIndex(
			(message) => message.content === "DEPTH-PROMPT",
		);
		onlyStuffed.splice(dedicatedIndex, 1);
		const onlyCard = onlyStuffed[0];
		if (onlyCard === undefined) throw new Error("手构消息缺少卡消息");
		onlyStuffed[0] = {
			role: "system",
			content: `${onlyCard.content} DEPTH-PROMPT`,
		};
		expect(() =>
			expectDepthPromptAt(onlyStuffed, history, {
				content: "DEPTH-PROMPT",
				role: "system",
				depth: 2,
			}),
		).toThrow();
	});
});

describe("角色卡世界书扫描深度（酒馆完整兼容）", () => {
	it("character_book.scan_depth=3 命中上一回用户，助手与当前无词仍可见，更早消息退出", async () => {
		const store = openStore();
		const storyId = "s-scan-book-depth";
		const { extensions, codec } = seedCardStory(store, storyId, {
			name: "SCAN-CARD",
			description: "无词描述。",
			first_mes: "无词开场。",
			character_book: {
				name: "合成世界书",
				scan_depth: 3,
				entries: [
					{
						id: 1,
						keys: ["SCANKEY"],
						comment: "上一回用户命中条",
						content: "WB-FULL-ENTRY-CONTENT",
						enabled: true,
						constant: false,
						extensions: { position: 0 },
					},
					{
						id: 2,
						keys: ["SCANOV1"],
						comment: "条目覆盖为一层",
						content: "WB-OVERRIDDEN-ONE",
						enabled: true,
						constant: false,
						extensions: { position: 0, scan_depth: 1 },
					},
					{
						id: 3,
						keys: ["SCANOV0"],
						comment: "条目覆盖为零层",
						content: "WB-OVERRIDDEN-ZERO",
						enabled: true,
						constant: false,
						extensions: { position: 0, scan_depth: 0 },
					},
				],
			},
		});
		expect(codec.listEmbeddedWorldEntries).toBeTypeOf("function");
		const scope = await assembleStory(
			store,
			extensions,
			storyId,
			"full-st-verbatim",
		);
		expect(scope.isPluginEnabled("compat.st-worldbook")).toBe(true);
		const recorder = fakeClient(["无词回应。", "无词回应。", "无词回应。"]);
		const messages1 = await sendTurn(
			store,
			scope,
			storyId,
			recorder,
			"SCANKEY SCANOV1 SCANOV0",
		);
		const joined1 = messages1.map((message) => message.content).join("\n");
		expect(joined1).toContain("WB-FULL-ENTRY-CONTENT");
		expect(joined1).toContain("WB-OVERRIDDEN-ONE");
		expect(joined1).not.toContain("WB-OVERRIDDEN-ZERO");
		const messages2 = await sendTurn(store, scope, storyId, recorder, "继续");
		const joined2 = messages2.map((message) => message.content).join("\n");
		expect(joined2).not.toContain("WB-OVERRIDDEN-ONE");
		expect(joined2).not.toContain("WB-OVERRIDDEN-ZERO");
		expect(
			messages2.filter((message) =>
				message.content.includes("WB-FULL-ENTRY-CONTENT"),
			),
		).toHaveLength(1);
		expect(
			messages2.find((message) =>
				message.content.includes("WB-FULL-ENTRY-CONTENT"),
			)?.content,
		).toBe("WB-FULL-ENTRY-CONTENT");
		const messages3 = await sendTurn(store, scope, storyId, recorder, "继续");
		expect(
			messages3.map((message) => message.content).join("\n"),
		).not.toContain("WB-FULL-ENTRY-CONTENT");
		expect(recorder.requests).toHaveLength(3);
	});

	it("条目 extensions.scan_depth 的 0/1 与显式数值覆盖默认，缺省回退 2", async () => {
		const store = openStore();
		const storyId = "s-scan-entry-override";
		const { extensions } = seedCardStory(store, storyId, {
			name: "SCAN-OVERRIDE-CARD",
			description: "无词描述。",
			first_mes: "无词开场。",
			character_book: {
				name: "合成覆盖世界书",
				entries: [
					{
						id: 1,
						keys: ["OVKEY-THREE"],
						content: "OV-EXPLICIT-THREE",
						enabled: true,
						extensions: { position: 0, scan_depth: 3 },
					},
					{
						id: 2,
						keys: ["OVKEY-ZERO"],
						content: "OV-ZERO-NEVER",
						enabled: true,
						extensions: { position: 0, scan_depth: 0 },
					},
					{
						id: 3,
						keys: ["OVKEY-ONE"],
						content: "OV-ONE-CURRENT",
						enabled: true,
						extensions: { position: 0, scan_depth: 1 },
					},
					{
						id: 4,
						keys: ["OVKEY-DEFAULT"],
						content: "OV-DEFAULT-TWO",
						enabled: true,
						extensions: { position: 0 },
					},
				],
			},
		});
		const scope = await assembleStory(
			store,
			extensions,
			storyId,
			"full-st-verbatim",
		);
		const recorder = fakeClient(["无词回应。", "无词回应。"]);
		const messages1 = await sendTurn(
			store,
			scope,
			storyId,
			recorder,
			"OVKEY-THREE OVKEY-ZERO OVKEY-ONE OVKEY-DEFAULT",
		);
		const joined1 = messages1.map((message) => message.content).join("\n");
		expect(joined1).toContain("OV-EXPLICIT-THREE");
		expect(joined1).toContain("OV-ONE-CURRENT");
		expect(joined1).toContain("OV-DEFAULT-TWO");
		expect(joined1).not.toContain("OV-ZERO-NEVER");
		const messages2 = await sendTurn(store, scope, storyId, recorder, "继续");
		const joined2 = messages2.map((message) => message.content).join("\n");
		expect(joined2).toContain("OV-EXPLICIT-THREE");
		expect(joined2).not.toContain("OV-ZERO-NEVER");
		expect(joined2).not.toContain("OV-ONE-CURRENT");
		expect(joined2).not.toContain("OV-DEFAULT-TWO");
	});

	it("孤立故事不继承另一个故事的角色卡扫描深度", async () => {
		const store = openStore();
		const cardA = seedCardStory(store, "s-scan-isolated-a", {
			name: "SCAN-A",
			description: "无词描述。",
			first_mes: "无词开场。",
			character_book: {
				name: "三深书",
				scan_depth: 3,
				entries: [
					{
						id: 1,
						keys: ["ISOLATED-KEY"],
						content: "ISOLATED-A-CONTENT",
						enabled: true,
						extensions: { position: 0 },
					},
				],
			},
		});
		const cardB = seedCardStory(store, "s-scan-isolated-b", {
			name: "SCAN-B",
			description: "无词描述。",
			first_mes: "无词开场。",
			character_book: {
				name: "默认深书",
				entries: [
					{
						id: 1,
						keys: ["ISOLATED-KEY"],
						content: "ISOLATED-B-CONTENT",
						enabled: true,
						extensions: { position: 0 },
					},
				],
			},
		});
		const scopeA = await assembleStory(
			store,
			cardA.extensions,
			"s-scan-isolated-a",
			"full-st-verbatim",
		);
		const scopeB = await assembleStory(
			store,
			cardB.extensions,
			"s-scan-isolated-b",
			"full-st-verbatim",
		);
		const recorderA = fakeClient(["无词回应。", "无词回应。"]);
		const recorderB = fakeClient(["无词回应。", "无词回应。"]);
		await sendTurn(
			store,
			scopeA,
			"s-scan-isolated-a",
			recorderA,
			"ISOLATED-KEY",
		);
		await sendTurn(
			store,
			scopeB,
			"s-scan-isolated-b",
			recorderB,
			"ISOLATED-KEY",
		);
		const a2 = await sendTurn(
			store,
			scopeA,
			"s-scan-isolated-a",
			recorderA,
			"继续",
		);
		const b2 = await sendTurn(
			store,
			scopeB,
			"s-scan-isolated-b",
			recorderB,
			"继续",
		);
		expect(a2.map((message) => message.content).join("\n")).toContain(
			"ISOLATED-A-CONTENT",
		);
		expect(b2.map((message) => message.content).join("\n")).not.toContain(
			"ISOLATED-B-CONTENT",
		);
	});
});

describe("角色卡扩展 depth_prompt 的实际请求位置", () => {
	it("默认模式下 role=user、depth=0 恰好离开历史末尾", async () => {
		const store = openStore();
		const storyId = "s-depth-default-mode";
		const { extensions } = seedCardStory(store, storyId, {
			name: "DEPTH-DEFAULT-MODE",
			description: "DESC-DEFAULT-MODE",
			first_mes: "无词开场。",
			extensions: {
				depth_prompt: {
					prompt: "DEPTH-USER-ZERO",
					role: "user",
					depth: 0,
				},
			},
		});
		const history = appendSentinelHistory(store, storyId, 6);
		const scope = await assembleStory(
			store,
			extensions,
			storyId,
			"next-gen-native",
		);
		const recorder = fakeClient(["无词回应。"]);
		const messages = await sendTurn(
			store,
			scope,
			storyId,
			recorder,
			"CURRENT-U",
		);
		expectDepthPromptAt(messages, history, {
			content: "DEPTH-USER-ZERO",
			role: "user",
			depth: 0,
		});
	});

	it("酒馆兼容模式下 role=assistant、depth=2 位于倒数第二条历史之前", async () => {
		const store = openStore();
		const storyId = "s-depth-full-compat";
		const { extensions } = seedCardStory(store, storyId, {
			name: "DEPTH-FULL-COMPAT",
			description: "DESC-FULL-COMPAT",
			first_mes: "无词开场。",
			extensions: {
				depth_prompt: {
					prompt: "DEPTH-ASSISTANT-TWO",
					role: "assistant",
					depth: 2,
				},
			},
		});
		const history = appendSentinelHistory(store, storyId, 6);
		const scope = await assembleStory(
			store,
			extensions,
			storyId,
			"full-st-verbatim",
		);
		const recorder = fakeClient(["无词回应。"]);
		const messages = await sendTurn(
			store,
			scope,
			storyId,
			recorder,
			"CURRENT-U",
		);
		expectDepthPromptAt(messages, history, {
			content: "DEPTH-ASSISTANT-TWO",
			role: "assistant",
			depth: 2,
		});
	});

	it("酒馆兼容且含预设时 role=system、缺省 depth=4 仍按历史深度注入", async () => {
		const store = openStore();
		const storyId = "s-depth-with-preset";
		const { extensions } = seedCardStory(store, storyId, {
			name: "DEPTH-PRESET-CARD",
			description: "DESC-PRESET-CARD",
			first_mes: "无词开场。",
			extensions: {
				depth_prompt: {
					prompt: "DEPTH-SYSTEM-DEFAULT",
					role: "system",
				},
			},
		});
		const presetCodec = extensions.content.preset;
		if (presetCodec === undefined || presetCodec === null) {
			throw new Error("预设编解码器缺失");
		}
		presetCodec.importPreset(store, storyId, {
			preset: JSON.stringify({
				name: "合成预设",
				squash_system_messages: false,
				prompts: [
					{
						identifier: "main",
						name: "Main",
						role: "system",
						content: "PRESET-MAIN-CONTENT",
						enabled: true,
					},
					{
						identifier: "chatHistory",
						name: "Chat History",
						marker: true,
						enabled: true,
					},
				],
				prompt_order: [
					{
						character_id: 100001,
						order: [
							{ identifier: "main", enabled: true },
							{ identifier: "chatHistory", enabled: true },
						],
					},
				],
			}),
		});
		const history = appendSentinelHistory(store, storyId, 6);
		const scope = await assembleStory(
			store,
			extensions,
			storyId,
			"full-st-verbatim",
		);
		expect(scope.isPluginEnabled("compat.st-preset")).toBe(true);
		const recorder = fakeClient(["无词回应。"]);
		const messages = await sendTurn(
			store,
			scope,
			storyId,
			recorder,
			"CURRENT-U",
		);
		expect(
			messages.filter((message) => message.content === "PRESET-MAIN-CONTENT"),
		).toHaveLength(1);
		expectDepthPromptAt(messages, history, {
			content: "DEPTH-SYSTEM-DEFAULT",
			role: "system",
			depth: 4,
		});
	});

	it("缺省 role 采用 system，空值与无 depth_prompt 不产生角色指令", async () => {
		const cases: readonly {
			readonly storyId: string;
			readonly extensions: Record<string, unknown>;
			readonly expectPrompt: boolean;
			readonly promptText?: string;
			readonly role?: "system" | "user" | "assistant";
			readonly depth?: number;
		}[] = [
			{
				storyId: "s-depth-role-fallback",
				extensions: {
					depth_prompt: { prompt: "DEPTH-ROLE-FALLBACK", depth: 2 },
				},
				expectPrompt: true,
				promptText: "DEPTH-ROLE-FALLBACK",
				role: "system",
				depth: 2,
			},
			{
				storyId: "s-depth-absent",
				extensions: {},
				expectPrompt: false,
			},
			{
				storyId: "s-depth-null",
				extensions: { depth_prompt: null },
				expectPrompt: false,
			},
			{
				storyId: "s-depth-empty",
				extensions: {
					depth_prompt: { prompt: "", role: "system", depth: 2 },
				},
				expectPrompt: false,
			},
			{
				storyId: "s-depth-blank",
				extensions: {
					depth_prompt: { prompt: "   ", role: "user", depth: 0 },
				},
				expectPrompt: false,
			},
		];
		for (const item of cases) {
			const store = openStore();
			const { extensions } = seedCardStory(store, item.storyId, {
				name: `CARD-${item.storyId}`,
				description: "无词描述。",
				first_mes: "无词开场。",
				extensions: item.extensions,
			});
			const history = appendSentinelHistory(store, item.storyId, 6);
			const scope = await assembleStory(
				store,
				extensions,
				item.storyId,
				"next-gen-native",
			);
			const recorder = fakeClient(["无词回应。"]);
			const messages = await sendTurn(
				store,
				scope,
				item.storyId,
				recorder,
				"CURRENT-U",
			);
			if (item.expectPrompt && item.promptText !== undefined) {
				expectDepthPromptAt(messages, history, {
					content: item.promptText,
					role: item.role ?? "system",
					depth: item.depth ?? 4,
				});
			} else {
				const joined = messages.map((message) => message.content).join("\n");
				expect(joined).not.toContain("DEPTH-ROLE-FALLBACK");
				expect(joined).not.toContain("depth_prompt");
			}
		}
	});
});

function readPayloadExtensions(payload: JsonObject): JsonObject {
	const data = payload.data;
	if (!isJsonObject(data) || !isJsonObject(data.extensions)) {
		throw new Error("导出卡缺少扩展对象");
	}
	return data.extensions;
}

describe("角色卡重新导出时带出 depth_prompt", () => {
	it("PNG 与 CharX 导出均保留扩展 depth_prompt 且不塞进其他提示字段", () => {
		const store = openStore();
		const storyId = "s-export-depth-prompt";
		const depthPrompt = {
			prompt: "EXPORT-DEPTH-PROMPT",
			role: "assistant",
			depth: 2,
		};
		seedCardStory(store, storyId, {
			name: "EXPORT-CARD",
			description: "DESC-EXPORT",
			first_mes: "无词开场。",
			extensions: { depth_prompt: depthPrompt },
		});
		const payloads = buildStoryCharacterCardPayloads(store, storyId);
		expect(readPayloadExtensions(payloads.ccv2).depth_prompt).toEqual(
			depthPrompt,
		);
		expect(readPayloadExtensions(payloads.ccv3).depth_prompt).toEqual(
			depthPrompt,
		);
		const png = exportStoryCharacterCard(store, storyId, { format: "png" });
		const parsedPng = parseCharacterCardPng(png.bytes);
		expect(parsedPng.extensions.depth_prompt).toEqual(depthPrompt);
		expect(parsedPng.description).not.toContain(depthPrompt.prompt);
		expect(parsedPng.systemPrompt).not.toContain(depthPrompt.prompt);
		expect(parsedPng.postHistoryInstructions).not.toContain(depthPrompt.prompt);
		const charx = exportStoryCharacterCard(store, storyId, {
			format: "charx",
		});
		const parsedCharx = parseCharacterCardCharx(charx.bytes);
		expect(parsedCharx.card.extensions.depth_prompt).toEqual(depthPrompt);
		expect(parsedCharx.card.description).not.toContain(depthPrompt.prompt);
	});
});
