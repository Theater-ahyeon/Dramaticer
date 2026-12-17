import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmMessage,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	type StoryAssembledScope,
	StoryPluginAssembler,
	StoryStore,
	createDefaultContextTemplate,
	createEventStream,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { createStCompatHostExtensions } from "../src/host-extensions.js";

const ORIGINAL_HISTORY = [
	"ORIG-H1-U",
	"ORIG-H2-A",
	"ORIG-H3-U",
	"ORIG-H4-A",
	"ORIG-H5-U",
	"ORIG-H6-A",
] as const;

type ScenarioMode =
	| "card-only"
	| "preset-only"
	| "worldbook-only"
	| "card-preset"
	| "card-worldbook"
	| "card-preset-worldbook";

type PromptRole = "system" | "user" | "assistant";

interface ExpectedPrompt {
	readonly content: string;
	readonly role: PromptRole;
	readonly depth: number;
}

interface Scenario {
	readonly label: string;
	readonly mode: ScenarioMode;
	readonly cardDepth?: number;
	readonly presetDepth?: number;
	readonly worldbookDepth?: number;
	readonly expects: readonly ExpectedPrompt[];
}

interface AttachmentValue {
	readonly mediaId: string;
	readonly sha256: string;
	readonly mimeType: string;
	readonly filename: string;
}

interface ScenarioResult {
	readonly messages: readonly LlmMessage[];
	readonly attachment: AttachmentValue;
}

function cardDepthContent(depth: number): string {
	return `CARD-DEPTH-${depth}`;
}

function presetDepthContent(depth: number): string {
	return `PRESET-DEPTH-${depth}`;
}

function worldbookDepthContent(depth: number): string {
	return `WB-DEPTH-${depth}`;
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

function fakeClient(): { client: LlmStreamingClient; requests: LlmRequest[] } {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			return makeResult("PROBE-REPLY");
		},
		stream(request) {
			requests.push(request);
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: "PROBE-REPLY" });
				return makeResult("PROBE-REPLY");
			});
		},
	};
	return { client, requests };
}

function scopeOptions(mode: ScenarioMode): {
	readonly profileId: "next-gen-native" | "full-st-verbatim";
	readonly switches?: Readonly<Record<string, boolean>>;
} {
	switch (mode) {
		case "card-only":
			return { profileId: "next-gen-native" };
		case "preset-only":
		case "card-preset":
			return {
				profileId: "next-gen-native",
				switches: { "compat.st-preset": true },
			};
		case "worldbook-only":
		case "card-worldbook":
			return {
				profileId: "next-gen-native",
				switches: {
					"native.world-codex": false,
					"compat.st-worldbook": true,
				},
			};
		case "card-preset-worldbook":
			return { profileId: "full-st-verbatim" };
	}
}

function characterCardData(scenario: Scenario): Record<string, unknown> {
	const extensions: Record<string, unknown> = {};
	if (scenario.cardDepth !== undefined) {
		extensions.depth_prompt = {
			prompt: cardDepthContent(scenario.cardDepth),
			role: "system",
			depth: scenario.cardDepth,
		};
	}
	const data: Record<string, unknown> = {
		name: "PROBE-CARD",
		description: "PROBE-CARD-DESCRIPTION",
		first_mes: "PROBE-OPENING",
		extensions,
	};
	if (scenario.worldbookDepth !== undefined) {
		data.character_book = {
			name: "PROBE-BOOK",
			entries: [
				{
					id: 1,
					keys: ["PROBE-WB-KEY"],
					comment: "PROBE-WB-ENTRY",
					content: worldbookDepthContent(scenario.worldbookDepth),
					enabled: true,
					constant: true,
					extensions: {
						position: 4,
						depth: scenario.worldbookDepth,
						role: 2,
					},
				},
			],
		};
	}
	return data;
}

function importScenarioPreset(
	store: StoryStore,
	extensions: ReturnType<typeof createStCompatHostExtensions>,
	storyId: string,
	depth: number,
): void {
	const presetCodec = extensions.content.preset;
	if (presetCodec === undefined || presetCodec === null) {
		throw new Error("预设编解码器缺失");
	}
	presetCodec.importPreset(store, storyId, {
		preset: JSON.stringify({
			name: "PROBE-PRESET",
			squash_system_messages: false,
			prompts: [
				{
					identifier: "chatHistory",
					name: "Chat History",
					marker: true,
					enabled: true,
				},
				{
					identifier: "preset-depth",
					name: "Preset Depth",
					role: "user",
					content: presetDepthContent(depth),
					enabled: true,
					injection_position: 1,
					injection_depth: depth,
					injection_order: 100,
				},
			],
			prompt_order: [
				{
					character_id: 100001,
					order: [
						{ identifier: "chatHistory", enabled: true },
						{ identifier: "preset-depth", enabled: true },
					],
				},
			],
		}),
	});
}

async function runScenario(scenario: Scenario): Promise<ScenarioResult> {
	const mediaDir = mkdtempSync(
		join(import.meta.dirname, ".tmp-card-depth-interop-"),
	);
	const store = StoryStore.open(":memory:", { mediaDir });
	let scope: StoryAssembledScope | null = null;
	try {
		store.createStory({ id: "probe-story", title: "深度组合探针" });
		const extensions = createStCompatHostExtensions();
		const cardCodec = extensions.content.card;
		if (cardCodec === undefined || cardCodec === null) {
			throw new Error("角色卡编解码器缺失");
		}
		const card = cardCodec.parseCard({
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: characterCardData(scenario),
			}),
		});
		const imported = cardCodec.importContent(store, "probe-story", { card });
		store.updateStorySettings("probe-story", {
			cardName: imported.cardName,
			characterPrompt: imported.characterPrompt,
		});
		if (scenario.presetDepth !== undefined) {
			importScenarioPreset(
				store,
				extensions,
				"probe-story",
				scenario.presetDepth,
			);
		}
		const blob = store.putMediaBlob({
			content: new Uint8Array([1, 2, 3, 4]),
			mimeType: "image/png",
			kind: "attachment",
			filename: "probe.png",
		});
		let parentId: string | null = null;
		for (const [index, raw] of ORIGINAL_HISTORY.entries()) {
			const node = store.appendNode({
				storyId: "probe-story",
				parentId,
				role: index % 2 === 0 ? "user" : "assistant",
				raw,
			});
			if (index === 0) {
				store.addNodeAttachment({
					storyId: "probe-story",
					nodeId: node.id,
					mediaId: blob.id,
					mimeType: "image/png",
					filename: "probe.png",
				});
			}
			parentId = node.id;
		}
		const options = scopeOptions(scenario.mode);
		const updated = updateStoryPluginScope(
			store,
			"probe-story",
			options.switches === undefined
				? { profileId: options.profileId }
				: { profileId: options.profileId, switches: options.switches },
		);
		if (!updated.ok) throw new Error("插件作用域配置冲突");
		scope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "probe-story",
			characterPrompt: store.getStorySettings("probe-story").characterPrompt,
			extensions,
		});
		const { client, requests } = fakeClient();
		await runChatTurn({
			store,
			client,
			storyId: "probe-story",
			userText: "CURRENT-INPUT",
			template: createDefaultContextTemplate({
				structuredOutput: "text-tags",
			}),
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		const messages = requests.at(-1)?.messages ?? [];
		return {
			messages,
			attachment: {
				mediaId: blob.id,
				sha256: blob.sha256,
				mimeType: "image/png",
				filename: "probe.png",
			},
		};
	} finally {
		if (scope !== null) await scope.dispose();
		store.close();
		rmSync(mediaDir, { recursive: true, force: true, maxRetries: 5 });
	}
}

function expectOriginalHistory(messages: readonly LlmMessage[]): void {
	const indices: number[] = [];
	for (const [index, text] of ORIGINAL_HISTORY.entries()) {
		const matches = messages.flatMap((message, messageIndex) =>
			message.content === text ? [messageIndex] : [],
		);
		expect(matches).toHaveLength(1);
		const messageIndex = matches[0];
		if (messageIndex === undefined) throw new Error("原始历史消息缺失");
		expect(messages[messageIndex]?.role).toBe(
			index % 2 === 0 ? "user" : "assistant",
		);
		indices.push(messageIndex);
	}
	for (let index = 1; index < indices.length; index += 1) {
		const previous = indices[index - 1];
		const current = indices[index];
		if (previous === undefined || current === undefined) {
			throw new Error("原始历史下标缺失");
		}
		expect(current).toBeGreaterThan(previous);
	}
}

function expectPromptAtHistoryDepth(
	messages: readonly LlmMessage[],
	expected: ExpectedPrompt,
): void {
	const matching = messages.flatMap((message, index) =>
		message.content === expected.content ? [index] : [],
	);
	expect(matching).toHaveLength(1);
	const promptIndex = matching[0];
	if (promptIndex === undefined) throw new Error("深度提示消息缺失");
	const promptMessage = messages[promptIndex];
	expect(promptMessage?.role).toBe(expected.role);
	expect(
		messages.filter((message) => message.content.includes(expected.content)),
	).toHaveLength(1);
	const historyIndices = ORIGINAL_HISTORY.map((text) =>
		messages.findIndex((message) => message.content === text),
	);
	expect(historyIndices.every((index) => index >= 0)).toBe(true);
	const historyAfter = historyIndices.filter(
		(index) => index > promptIndex,
	).length;
	expect(historyAfter).toBe(Math.min(ORIGINAL_HISTORY.length, expected.depth));
}

function expectAttachmentPreserved(
	messages: readonly LlmMessage[],
	attachment: AttachmentValue,
): void {
	const matching = messages.flatMap((message, index) =>
		message.content === ORIGINAL_HISTORY[0] ? [index] : [],
	);
	expect(matching).toHaveLength(1);
	const messageIndex = matching[0];
	if (messageIndex === undefined) throw new Error("带附件原始消息缺失");
	const message = messages[messageIndex];
	if (message === undefined || message.role === "tool") {
		throw new Error("带附件原始消息角色不合法");
	}
	expect(message.role).toBe("user");
	expect(message.attachments).toEqual([attachment]);
}

const POSITION_CASES: readonly Scenario[] = [
	{
		label: "仅角色深度提示，深度 2",
		mode: "card-only",
		cardDepth: 2,
		expects: [{ content: cardDepthContent(2), role: "system", depth: 2 }],
	},
	{
		label: "仅预设深度项，深度 2",
		mode: "preset-only",
		presetDepth: 2,
		expects: [{ content: presetDepthContent(2), role: "user", depth: 2 }],
	},
	{
		label: "仅世界书深度项，深度 2",
		mode: "worldbook-only",
		worldbookDepth: 2,
		expects: [
			{ content: worldbookDepthContent(2), role: "assistant", depth: 2 },
		],
	},
	{
		label: "角色提示与预设，同深度 2",
		mode: "card-preset",
		cardDepth: 2,
		presetDepth: 2,
		expects: [
			{ content: cardDepthContent(2), role: "system", depth: 2 },
			{ content: presetDepthContent(2), role: "user", depth: 2 },
		],
	},
	{
		label: "角色提示与预设，不同深度（预设更深 4）",
		mode: "card-preset",
		cardDepth: 2,
		presetDepth: 4,
		expects: [
			{ content: cardDepthContent(2), role: "system", depth: 2 },
			{ content: presetDepthContent(4), role: "user", depth: 4 },
		],
	},
	{
		label: "角色提示与预设，角色提示深度 0",
		mode: "card-preset",
		cardDepth: 0,
		presetDepth: 2,
		expects: [
			{ content: cardDepthContent(0), role: "system", depth: 0 },
			{ content: presetDepthContent(2), role: "user", depth: 2 },
		],
	},
	{
		label: "角色提示与预设，预设深度 0",
		mode: "card-preset",
		cardDepth: 2,
		presetDepth: 0,
		expects: [
			{ content: cardDepthContent(2), role: "system", depth: 2 },
			{ content: presetDepthContent(0), role: "user", depth: 0 },
		],
	},
	{
		label: "角色提示与世界书，同深度 2",
		mode: "card-worldbook",
		cardDepth: 2,
		worldbookDepth: 2,
		expects: [
			{ content: cardDepthContent(2), role: "system", depth: 2 },
			{ content: worldbookDepthContent(2), role: "assistant", depth: 2 },
		],
	},
	{
		label: "角色提示与世界书，不同深度（世界书更深 4）",
		mode: "card-worldbook",
		cardDepth: 2,
		worldbookDepth: 4,
		expects: [
			{ content: cardDepthContent(2), role: "system", depth: 2 },
			{ content: worldbookDepthContent(4), role: "assistant", depth: 4 },
		],
	},
	{
		label: "角色提示与世界书，角色提示深度 0",
		mode: "card-worldbook",
		cardDepth: 0,
		worldbookDepth: 2,
		expects: [
			{ content: cardDepthContent(0), role: "system", depth: 0 },
			{ content: worldbookDepthContent(2), role: "assistant", depth: 2 },
		],
	},
	{
		label: "角色提示与世界书，世界书深度 0",
		mode: "card-worldbook",
		cardDepth: 2,
		worldbookDepth: 0,
		expects: [
			{ content: cardDepthContent(2), role: "system", depth: 2 },
			{ content: worldbookDepthContent(0), role: "assistant", depth: 0 },
		],
	},
	{
		label: "角色提示、预设与世界书同时开启，不同深度",
		mode: "card-preset-worldbook",
		cardDepth: 2,
		presetDepth: 4,
		worldbookDepth: 4,
		expects: [
			{ content: cardDepthContent(2), role: "system", depth: 2 },
			{ content: presetDepthContent(4), role: "user", depth: 4 },
			{ content: worldbookDepthContent(4), role: "assistant", depth: 4 },
		],
	},
];

describe("角色深度提示与 ST 深度项在原始历史上的定位", () => {
	it.each(POSITION_CASES)("$label", async (scenario) => {
		const result = await runScenario(scenario);
		expectOriginalHistory(result.messages);
		for (const expected of scenario.expects) {
			expectPromptAtHistoryDepth(result.messages, expected);
		}
	});
});

const ATTACHMENT_CASES: readonly Scenario[] = [
	{
		label: "仅角色提示时附件保留",
		mode: "card-only",
		cardDepth: 2,
		expects: [],
	},
	{
		label: "仅预设时附件保留",
		mode: "preset-only",
		presetDepth: 2,
		expects: [],
	},
	{
		label: "仅世界书时附件保留",
		mode: "worldbook-only",
		worldbookDepth: 2,
		expects: [],
	},
	{
		label: "角色提示与预设组合时附件保留",
		mode: "card-preset",
		cardDepth: 2,
		presetDepth: 4,
		expects: [],
	},
	{
		label: "角色提示与世界书组合时附件保留",
		mode: "card-worldbook",
		cardDepth: 2,
		worldbookDepth: 4,
		expects: [],
	},
	{
		label: "角色提示、预设与世界书组合时附件保留",
		mode: "card-preset-worldbook",
		cardDepth: 2,
		presetDepth: 4,
		worldbookDepth: 4,
		expects: [],
	},
];

describe("角色提示与 ST 深度项组合下原始历史附件保留", () => {
	it.each(ATTACHMENT_CASES)("$label", async (scenario) => {
		const result = await runScenario(scenario);
		expectOriginalHistory(result.messages);
		expectAttachmentPreserved(result.messages, result.attachment);
	});
});
