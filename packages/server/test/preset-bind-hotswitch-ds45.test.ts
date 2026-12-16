import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamingClient,
	StoryStore,
	createEventStream,
	importStoryPack,
} from "@dramaticer/core";
import type { WritingPresetDto, WritingView } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type PresetDraft,
	parsePresetJson as parseEditorPreset,
	serializePresetJson,
} from "../../web/src/features/studios/preset-codec.js";
import { type RunningServer, startServer } from "../src/index.js";

const SYNTHETIC_INPUT = {
	temperature: 0,
	top_p: 0.6,
	prompts: [
		{ identifier: "a", name: "同", content: "A" },
		{
			identifier: "b",
			name: "同",
			role: "model",
			content: "B",
			injection_position: 1,
			injection_depth: 0,
			x: 7,
		},
	],
	prompt_order: [
		{
			character_id: 100001,
			order: [
				{ identifier: "b", enabled: true },
				{ identifier: "a", enabled: false },
			],
		},
	],
};

const SYNTHETIC_RAW = JSON.stringify(SYNTHETIC_INPUT);
const HOTSWITCH_A_MARKER = "HOTSWITCH_PRESET_A_CONTENT";
const HOTSWITCH_B_MARKER = "HOTSWITCH_PRESET_B_CONTENT";

const USAGE = {
	promptTokens: 10,
	completionTokens: 10,
	totalTokens: 20,
	reasoningTokens: 0,
	cachedTokens: 0,
};

class RecordingClient implements LlmStreamingClient {
	readonly requests: LlmRequest[] = [];

	async complete(request: LlmRequest): Promise<LlmResult> {
		this.requests.push(request);
		return this.result("好的。");
	}

	stream(request: LlmRequest): LlmStream {
		this.requests.push(request);
		const text = "好的。";
		const result = this.result(text);
		return createEventStream(async (emit) => {
			emit({ type: "text_delta", delta: text });
			return result;
		});
	}

	private result(text: string): LlmResult {
		return {
			text,
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "fake-model",
			channel: "fake",
			usage: USAGE,
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: null,
		};
	}
}

function channelsConfig(): LlmChannelsConfig {
	return {
		channels: new Map([
			[
				"fake",
				{
					id: "fake",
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
		models: new Map(
			["main", "background"].map((alias) => [
				alias,
				{
					alias,
					id: `${alias}-model`,
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: true,
					enabled: true,
					channels: ["fake"],
					tools: null,
					probe: null,
				},
			]),
		),
		roles: new Map(),
		embeddings: new Map(),
		reranker: null,
	};
}

async function startTestServer(): Promise<{
	readonly running: RunningServer;
	readonly client: RecordingClient;
}> {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-preset-ds45-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const client = new RecordingClient();
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		channels: {
			load: async () => channelsConfig(),
			createClient: () => client,
		},
	});
	onTestFinished(() => running.close());
	return { running, client };
}

async function reqJson(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function createStory(origin: string, title: string): Promise<string> {
	const res = await reqJson(origin, "POST", "/api/stories", { title });
	expect(res.status).toBe(201);
	const body = (await res.json()) as { readonly id: string };
	return body.id;
}

async function bindPreset(
	origin: string,
	storyId: string,
	preset: string,
	name: string,
): Promise<void> {
	const res = await reqJson(
		origin,
		"POST",
		`/api/stories/${storyId}/writing/preset`,
		{ preset, name },
	);
	expect(res.status).toBe(200);
}

async function readWriting(
	origin: string,
	storyId: string,
): Promise<WritingView> {
	const res = await reqJson(origin, "GET", `/api/stories/${storyId}/writing`);
	expect(res.status).toBe(200);
	return (await res.json()) as WritingView;
}

async function enableCompatPreset(
	origin: string,
	storyId: string,
): Promise<void> {
	const res = await reqJson(origin, "PUT", `/api/stories/${storyId}/plugins`, {
		switches: { "compat.st-preset": true },
	});
	expect(res.status).toBe(200);
}

async function runTurn(
	origin: string,
	client: RecordingClient,
	storyId: string,
	text: string,
): Promise<LlmRequest[]> {
	const before = client.requests.length;
	const res = await reqJson(origin, "POST", `/api/stories/${storyId}/turns`, {
		text,
	});
	expect(res.status).toBe(200);
	await res.text();
	return client.requests.slice(before);
}

function hasExactMessage(
	requests: readonly LlmRequest[],
	marker: string,
): boolean {
	return requests.some((request) =>
		request.messages.some(
			(message) =>
				typeof message.content === "string" &&
				message.content.trim() === marker,
		),
	);
}

function editorDraft(): PresetDraft {
	return parseEditorPreset("preset-1", "同预设", false, SYNTHETIC_RAW);
}

function simplePreset(content: string): string {
	return JSON.stringify({
		prompts: [
			{
				identifier: "main",
				name: "主体",
				role: "system",
				content,
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [{ identifier: "main", enabled: true }],
			},
		],
	});
}

describe("预设编辑保存、绑定与故事热切（ds45）", () => {
	it("保存不改、仅改名称、仅改内容后绑定：写作条目与原件直传保持同一对外行为", async () => {
		const { running } = await startTestServer();
		const { origin } = running;
		const draft = editorDraft();
		const renamedDraft: PresetDraft = { ...draft, name: "改名预设" };
		const editedDraft: PresetDraft = {
			...draft,
			prompts: draft.prompts.map((prompt) =>
				prompt.identifier === "b" ? { ...prompt, content: "B2" } : prompt,
			),
		};
		const directContentEdited = {
			...SYNTHETIC_INPUT,
			prompts: [
				SYNTHETIC_INPUT.prompts[0],
				{ ...SYNTHETIC_INPUT.prompts[1], content: "B2" },
			],
		};
		const variants = [
			{
				label: "保存不改",
				directRaw: SYNTHETIC_RAW,
				editorRaw: serializePresetJson(draft),
				name: "同预设",
				expectedContent: "B",
			},
			{
				label: "仅改名称",
				directRaw: SYNTHETIC_RAW,
				editorRaw: serializePresetJson(renamedDraft),
				name: "改名预设",
				expectedContent: "B",
			},
			{
				label: "仅改一条内容",
				directRaw: JSON.stringify(directContentEdited),
				editorRaw: serializePresetJson(editedDraft),
				name: "同预设",
				expectedContent: "B2",
			},
		];
		for (const variant of variants) {
			const directId = await createStory(origin, `${variant.label}-原件`);
			await bindPreset(origin, directId, variant.directRaw, variant.name);
			const editorId = await createStory(origin, `${variant.label}-编辑保存`);
			await bindPreset(origin, editorId, variant.editorRaw, variant.name);
			const directWriting = await readWriting(origin, directId);
			const editorWriting = await readWriting(origin, editorId);
			expect(directWriting.entries).toEqual([
				expect.objectContaining({
					content: variant.expectedContent,
					role: "assistant",
					placement: "in-history",
					depth: 0,
					order: 100,
				}),
			]);
			expect(editorWriting.preset).toEqual(directWriting.preset);
			expect(editorWriting.entries).toEqual(directWriting.entries);
		}
	});

	it("保存不改后绑定并启用兼容预设：下一轮请求与原件直传一致，不混入停用的 A", async () => {
		const { running, client } = await startTestServer();
		const { origin } = running;
		const directId = await createStory(origin, "原件直传请求");
		await bindPreset(origin, directId, SYNTHETIC_RAW, "同预设");
		const editorId = await createStory(origin, "编辑保存请求");
		await bindPreset(
			origin,
			editorId,
			serializePresetJson(editorDraft()),
			"同预设",
		);
		await enableCompatPreset(origin, directId);
		await enableCompatPreset(origin, editorId);

		const directRequests = await runTurn(origin, client, directId, "第一轮");
		expect({
			hasA: hasExactMessage(directRequests, "A"),
			hasB: hasExactMessage(directRequests, "B"),
		}).toEqual({ hasA: false, hasB: true });

		const editorRequests = await runTurn(origin, client, editorId, "第一轮");
		expect({
			hasA: hasExactMessage(editorRequests, "A"),
			hasB: hasExactMessage(editorRequests, "B"),
		}).toEqual({ hasA: false, hasB: true });
	});

	it("启用兼容预设的故事热切 A 到 B：下一轮请求应使用 B；未启用兼容预设作为对照", async () => {
		const { running, client } = await startTestServer();
		const { origin } = running;
		const presetA = simplePreset(HOTSWITCH_A_MARKER);
		const presetB = simplePreset(HOTSWITCH_B_MARKER);

		const compatStoryId = await createStory(origin, "兼容预设热切故事");
		await enableCompatPreset(origin, compatStoryId);
		await bindPreset(origin, compatStoryId, presetA, "预设甲");
		const first = await runTurn(origin, client, compatStoryId, "第一步");
		expect({
			hasA: hasExactMessage(first, HOTSWITCH_A_MARKER),
			hasB: hasExactMessage(first, HOTSWITCH_B_MARKER),
		}).toEqual({ hasA: true, hasB: false });
		await bindPreset(origin, compatStoryId, presetB, "预设乙");
		const second = await runTurn(origin, client, compatStoryId, "第二步");
		expect({
			hasA: hasExactMessage(second, HOTSWITCH_A_MARKER),
			hasB: hasExactMessage(second, HOTSWITCH_B_MARKER),
		}).toEqual({ hasA: false, hasB: true });

		const nativeStoryId = await createStory(origin, "原生热切对照");
		await bindPreset(origin, nativeStoryId, presetA, "预设甲");
		const nativeFirst = await runTurn(origin, client, nativeStoryId, "第一步");
		expect({
			hasA: hasExactMessage(nativeFirst, HOTSWITCH_A_MARKER),
			hasB: hasExactMessage(nativeFirst, HOTSWITCH_B_MARKER),
		}).toEqual({ hasA: true, hasB: false });
		await bindPreset(origin, nativeStoryId, presetB, "预设乙");
		const nativeSecond = await runTurn(origin, client, nativeStoryId, "第二步");
		expect({
			hasA: hasExactMessage(nativeSecond, HOTSWITCH_A_MARKER),
			hasB: hasExactMessage(nativeSecond, HOTSWITCH_B_MARKER),
		}).toEqual({ hasA: false, hasB: true });
	});

	it("故事换绑到新预设后导出故事包：不得附带旧库预设", async () => {
		const { running } = await startTestServer();
		const { origin } = running;
		const createdPresetRes = await reqJson(origin, "POST", "/api/presets", {
			name: "库预设甲",
			rawJson: simplePreset(HOTSWITCH_A_MARKER),
		});
		expect(createdPresetRes.status).toBe(201);
		const libraryPreset = (await createdPresetRes.json()) as WritingPresetDto;
		const storyRes = await reqJson(origin, "POST", "/api/stories", {
			title: "换绑导出故事",
			presetLibraryId: libraryPreset.id,
		});
		expect(storyRes.status).toBe(201);
		const story = (await storyRes.json()) as { readonly id: string };
		const initialWriting = await readWriting(origin, story.id);
		expect(initialWriting.entries[0]?.content).toBe(HOTSWITCH_A_MARKER);

		await bindPreset(
			origin,
			story.id,
			simplePreset(HOTSWITCH_B_MARKER),
			"预设乙",
		);
		const reboundWriting = await readWriting(origin, story.id);
		expect(reboundWriting.entries[0]?.content).toBe(HOTSWITCH_B_MARKER);
		expect(
			running.store.getStoryValue(story.id, "writing.preset_library_id"),
		).toBe(libraryPreset.id);

		const exportRes = await fetch(
			`${origin}/api/stories/${story.id}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		const zipBytes = new Uint8Array(await exportRes.arrayBuffer());
		const targetDir = mkdtempSync(join(import.meta.dirname, ".tmp-pack-ds45-"));
		onTestFinished(() => {
			rmSync(targetDir, { recursive: true, force: true, maxRetries: 5 });
		});
		const target = StoryStore.open(join(targetDir, "story.db"));
		onTestFinished(() => target.close());
		importStoryPack(target, zipBytes, { imagesMediaDir: targetDir });
		expect(target.listWritingPresets().map((preset) => preset.name)).toEqual(
			[],
		);
	});
});
