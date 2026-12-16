import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamingClient,
	createEventStream,
} from "@dramaticer/core";
import type {
	ImportWritingPresetResult,
	PresetCompatReportView,
	WritingView,
} from "@dramaticer/protocol";
import { onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

export const COMPLEX_DEFINITION_COUNT = 411;
export const COMPLEX_ORDER_COUNT = 396;
export const COMPLEX_ENABLED_COUNT = 91;

const USAGE = {
	promptTokens: 10,
	completionTokens: 10,
	totalTokens: 20,
	reasoningTokens: 0,
	cachedTokens: 0,
};

export class RecordingClient implements LlmStreamingClient {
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

export function channelsConfig(): LlmChannelsConfig {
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

export function buildComplexPreset(name: string, marker: string) {
	const prompts: Record<string, unknown>[] = [];
	for (let index = 0; index < COMPLEX_DEFINITION_COUNT; index += 1) {
		const sharedName =
			index === 1 || index === 2 || index === 3 || index === 400;
		const prompt: Record<string, unknown> = {
			identifier: `p-${index}`,
			name: sharedName ? "同名条目" : `条目-${index}`,
			content: index === 0 ? marker : `c${index}`,
		};
		if (index === 0) prompt.role = "system";
		if (index === 1) {
			prompt.role = "model";
			prompt.injection_position = 1;
			prompt.injection_depth = 0;
			prompt.x = { nested: [1, 0, "0", { keep: true }] };
			prompt.custom_prompt_field = "保留";
		}
		if (index === 2) prompt.role = "user";
		if (index === 3) prompt.role = "assistant";
		if (index === 400) prompt.extra_marker = true;
		prompts.push(prompt);
	}
	const order = Array.from({ length: COMPLEX_ORDER_COUNT }, (_, index) => ({
		identifier: `p-${index}`,
		enabled: index < COMPLEX_ENABLED_COUNT,
		...(index === 0 ? { order_extra: { kept: true } } : {}),
	}));
	return {
		name,
		temperature: "0",
		top_p: "0.6",
		top_k: "40",
		top_a: "0.5",
		min_p: "0.0",
		frequency_penalty: "0",
		presence_penalty: 0,
		repetition_penalty: "1.1",
		openai_max_context: "8192",
		openai_max_tokens: "1024",
		thinking_budget_tokens: "256",
		seed: "0",
		n: "1",
		reasoning_effort: "low",
		assistant_prefill: "从此刻继续",
		prompt_post_processing: "merge_consecutive",
		prompts,
		prompt_order: [
			{
				character_id: 100000,
				order: [
					{ identifier: "p-2", enabled: false },
					{ identifier: "p-1", enabled: true },
				],
			},
			{
				character_id: 100001,
				order,
				group_extra: "保留",
			},
			{
				character_id: 999,
				order: [{ identifier: "p-0", enabled: false }],
			},
		],
		自定义顶层: { keep: ["0", 0, null, { nested: true }] },
		extensions: { custom_extension: { value: "保留" } },
	};
}

export function simplePreset(content: string): string {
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

export async function startRecordingServer(options?: {
	readonly dbPath?: string;
}): Promise<{
	readonly running: RunningServer;
	readonly client: RecordingClient;
	readonly dir: string;
}> {
	const dir =
		options?.dbPath === undefined
			? mkdtempSync(join(import.meta.dirname, ".tmp-preset-ds45-"))
			: dirname(options.dbPath);
	if (options?.dbPath === undefined) {
		onTestFinished(() => {
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		});
	}
	const webRoot = join(dir, "web-ds45");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const client = new RecordingClient();
	const running = await startServer({
		dbPath: options?.dbPath ?? join(dir, "story.db"),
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
	return { running, client, dir };
}

export async function reqJson(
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

export async function createStory(
	origin: string,
	title: string,
	extra: Record<string, unknown> = {},
): Promise<string> {
	const res = await reqJson(origin, "POST", "/api/stories", {
		title,
		...extra,
	});
	if (res.status !== 201) {
		throw new Error(`创建故事失败：${res.status} ${await res.text()}`);
	}
	const body = (await res.json()) as { readonly id: string };
	return body.id;
}

export async function bindPreset(
	origin: string,
	storyId: string,
	preset: string,
	name: string,
	options?: { readonly presetLibraryId?: string | null },
): Promise<ImportWritingPresetResult> {
	const body: Record<string, unknown> = { preset, name };
	if (options !== undefined && "presetLibraryId" in options) {
		body.presetLibraryId = options.presetLibraryId;
	}
	const res = await reqJson(
		origin,
		"POST",
		`/api/stories/${storyId}/writing/preset`,
		body,
	);
	if (res.status !== 200) {
		throw new Error(`绑定预设失败：${res.status} ${await res.text()}`);
	}
	return (await res.json()) as ImportWritingPresetResult;
}

export async function readWriting(
	origin: string,
	storyId: string,
): Promise<WritingView> {
	const res = await reqJson(origin, "GET", `/api/stories/${storyId}/writing`);
	if (res.status !== 200) {
		throw new Error(`读取写作预设失败：${res.status} ${await res.text()}`);
	}
	return (await res.json()) as WritingView;
}

export async function readPresetReport(
	origin: string,
	storyId: string,
): Promise<PresetCompatReportView> {
	const res = await reqJson(
		origin,
		"GET",
		`/api/stories/${storyId}/writing/preset/report`,
	);
	if (res.status !== 200) {
		throw new Error(`读取兼容报告失败：${res.status} ${await res.text()}`);
	}
	return (await res.json()) as PresetCompatReportView;
}

export async function enableCompatPreset(
	origin: string,
	storyId: string,
): Promise<void> {
	const res = await reqJson(origin, "PUT", `/api/stories/${storyId}/plugins`, {
		switches: { "compat.st-preset": true },
	});
	if (res.status !== 200) {
		throw new Error(`启用兼容预设失败：${res.status} ${await res.text()}`);
	}
}

export async function runTurn(
	origin: string,
	client: RecordingClient,
	storyId: string,
	text: string,
): Promise<LlmRequest[]> {
	const before = client.requests.length;
	const res = await reqJson(origin, "POST", `/api/stories/${storyId}/turns`, {
		text,
	});
	if (res.status !== 200) {
		throw new Error(`回合请求失败：${res.status} ${await res.text()}`);
	}
	await res.text();
	return client.requests.slice(before);
}

export function hasExactMessage(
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

export function messagesContain(
	requests: readonly LlmRequest[],
	marker: string,
): boolean {
	return requests.some((request) =>
		request.messages.some(
			(message) =>
				typeof message.content === "string" && message.content.includes(marker),
		),
	);
}
