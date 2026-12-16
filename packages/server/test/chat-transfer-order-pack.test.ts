import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamingClient,
	createEventStream,
} from "@dramaticer/core";
import type {
	ExportChatResult,
	ImportChatResult,
	ImportStoryPackResult,
	SandboxFloorsView,
	StoryPath,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const TEXT_A = "候选A正文";
const TEXT_B = "候选B正文";
const TEXT_C = "候选C正文";
const TEXT_D = "候选D正文";

const HEADER = {
	user_name: "合成用户",
	character_name: "合成角色",
	chat_metadata: { header_keep: "HEADER_META_KEEP" },
};

const BASE_MESSAGE = {
	name: "合成用户",
	is_user: true,
	is_system: false,
	mes: "基础用户消息",
	send_date: "2024-01-01T00:00:00.000Z",
	variables: [{ stat_data: { base: "B0" } }],
};

const SWIPE_MESSAGE = {
	name: "合成角色",
	is_user: false,
	is_system: false,
	mes: TEXT_C,
	swipe_id: 2,
	swipes: [TEXT_A, TEXT_B, TEXT_C],
	variables: [
		{ stat_data: { base: "B0", pick: "A" } },
		{ stat_data: { base: "B0", pick: "B" } },
		{ stat_data: { base: "B0", pick: "C" } },
	],
	send_date: "2024-01-01T00:00:03.000Z",
};

const CARD = {
	spec: "chara_card_v3",
	spec_version: "3.0",
	data: {
		name: "合成沙箱卡",
		description: "合成角色描述",
		personality: "合成性格",
		scenario: "合成场景",
		first_mes: "",
		mes_example: "",
		creator_notes: "",
		system_prompt: "",
		post_history_instructions: "",
		alternate_greetings: [],
		tags: [],
		creator: "synthetic",
		character_version: "1.0",
		extensions: {
			tavern_helper: {
				scripts: [
					{
						id: "synthetic-helper",
						name: "合成助手",
						enabled: true,
						type: "script",
						info: "",
						button: {},
						data: {},
						content: "window.__SYNTHETIC_HELPER = true;",
					},
				],
			},
		},
	},
};

const EXPECTED_SWIPES = [TEXT_A, TEXT_B, TEXT_C, TEXT_D];
const EXPECTED_VARIABLES = [
	{ stat_data: { base: "B0", pick: "A" } },
	{ stat_data: { base: "B0", pick: "B" } },
	{ stat_data: { base: "B0", pick: "C" } },
	{ stat_data: { base: "B0" } },
];
const EXPECTED_SELECTED_BY_INDEX: readonly {
	readonly text: string;
	readonly pick: string | null;
}[] = [
	{ text: TEXT_A, pick: "A" },
	{ text: TEXT_B, pick: "B" },
	{ text: TEXT_C, pick: "C" },
	{ text: TEXT_D, pick: null },
];

const USAGE = {
	promptTokens: 1,
	completionTokens: 1,
	totalTokens: 2,
	reasoningTokens: 0,
	cachedTokens: 0,
};

class FixedReplyClient implements LlmStreamingClient {
	constructor(private readonly replyText: string) {}

	async complete(_request: LlmRequest): Promise<LlmResult> {
		return this.result();
	}

	stream(_request: LlmRequest, _options?: unknown): LlmStream {
		const text = this.replyText;
		return createEventStream(async (emit) => {
			emit({ type: "text_delta", delta: text });
			return this.result();
		});
	}

	private result(): LlmResult {
		return {
			text: this.replyText,
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "fake-writer",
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

function fakeConfig(): LlmChannelsConfig {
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
		models: new Map([
			[
				"main",
				{
					alias: "main",
					id: "fake-writer",
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: false,
					enabled: true,
					channels: ["fake"],
					tools: null,
					probe: null,
				},
			],
		]),
		roles: new Map(),
		embeddings: new Map(),
		reranker: null,
	};
}

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-chat-order-pack-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function jsonHeaders(): Record<string, string> {
	return { "Content-Type": "application/json" };
}

async function openServer(
	dbPath: string,
	webRoot: string,
	client: FixedReplyClient,
): Promise<RunningServer> {
	return startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		channels: {
			load: async () => fakeConfig(),
			createClient: () => client,
		},
	});
}

async function importChatRequest(
	origin: string,
	content: string,
): Promise<ImportChatResult> {
	const response = await fetch(`${origin}/api/stories/from-chat`, {
		method: "POST",
		headers: jsonHeaders(),
		body: JSON.stringify({
			title: "顺序兼容",
			content,
			card: { format: "json", data: JSON.stringify(CARD) },
		}),
	});
	expect(response.status).toBe(201);
	return (await response.json()) as ImportChatResult;
}

async function retryRequest(
	origin: string,
	userNodeId: string,
): Promise<{ status: number; nodeId: string; raw: string }> {
	const response = await fetch(`${origin}/api/nodes/${userNodeId}/retry`, {
		method: "POST",
		headers: jsonHeaders(),
		body: JSON.stringify({}),
	});
	const text = await response.text();
	let nodeId = "";
	let raw = "";
	for (const block of text.split(/\r?\n\r?\n/)) {
		if (!block.trim()) continue;
		let event = "message";
		const dataLines: string[] = [];
		for (const line of block.split(/\r?\n/)) {
			if (line.startsWith("event: ")) event = line.slice("event: ".length);
			if (line.startsWith("data: "))
				dataLines.push(line.slice("data: ".length));
		}
		if (event !== "turn.completed") continue;
		const data = JSON.parse(dataLines.join("\n")) as {
			node?: { id?: string; raw?: string };
		};
		nodeId = data.node?.id ?? "";
		raw = data.node?.raw ?? "";
	}
	return { status: response.status, nodeId, raw };
}

function parseExportLast(content: string): Record<string, unknown> {
	const lines = content
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
	const last = lines.at(-1);
	if (last === undefined) throw new Error("导出缺少消息");
	return last;
}

async function exportLast(
	origin: string,
	storyId: string,
): Promise<Record<string, unknown>> {
	const response = await fetch(`${origin}/api/stories/${storyId}/export-chat`);
	expect(response.status).toBe(200);
	const body = (await response.json()) as ExportChatResult;
	return parseExportLast(body.content);
}

async function switchSandboxSwipe(
	origin: string,
	storyId: string,
	messageId: number,
	swipeId: number,
): Promise<Response> {
	return fetch(`${origin}/api/stories/${storyId}/sandbox/floors`, {
		method: "POST",
		headers: jsonHeaders(),
		body: JSON.stringify({
			renderer: "st-helper-host",
			operations: [{ op: "set", message_id: messageId, swipe_id: swipeId }],
		}),
	});
}

async function sandboxFloors(
	origin: string,
	storyId: string,
): Promise<SandboxFloorsView> {
	const response = await fetch(
		`${origin}/api/stories/${storyId}/sandbox/floors?includeSwipes=true`,
	);
	expect(response.status).toBe(200);
	return (await response.json()) as SandboxFloorsView;
}

async function headStatePick(
	origin: string,
	storyId: string,
): Promise<string | null> {
	const pathRes = await fetch(`${origin}/api/stories/${storyId}/path?limit=2`);
	expect(pathRes.status).toBe(200);
	const path = (await pathRes.json()) as StoryPath;
	const head = path.nodes.at(-1);
	if (head === undefined) return null;
	const ledgerRes = await fetch(`${origin}/api/nodes/${head.id}/ledger`);
	expect(ledgerRes.status).toBe(200);
	const ledger = (await ledgerRes.json()) as {
		state?: { mvu?: { stat_data?: { pick?: string } } };
	};
	return ledger.state?.mvu?.stat_data?.pick ?? null;
}

describe("JSONL 导入加重试后的故事包顺序兼容", () => {
	it("故事包换库重开后保持 ABCD 原顺序、swipe_id 与正文状态对应，沙箱读楼层与按下标切换一致", async () => {
		const dir = tempDir();
		const webRoot = join(dir, "web");
		mkdirSync(webRoot, { recursive: true });
		writeFileSync(
			join(webRoot, "index.html"),
			"<!doctype html><title>应用</title>",
		);
		const servers: RunningServer[] = [];
		onTestFinished(async () => {
			for (const server of servers) await server.close();
		});
		const client = new FixedReplyClient(TEXT_D);
		const dbA = join(dir, "a.db");
		const dbB = join(dir, "b.db");
		const serverA = await openServer(dbA, webRoot, client);
		servers.push(serverA);
		const content = [HEADER, BASE_MESSAGE, SWIPE_MESSAGE]
			.map((item) => JSON.stringify(item))
			.join("\n");
		const imported = await importChatRequest(serverA.origin, content);
		expect(imported.mainPathNodeIds).toHaveLength(2);
		expect(imported.nodeCount).toBe(4);
		const parentId = imported.mainPathNodeIds[0] as string;
		const selectedCId = imported.mainPathNodeIds[1] as string;
		expect(selectedCId.endsWith(":s2")).toBe(true);

		const retry = await retryRequest(serverA.origin, parentId);
		expect(retry.status).toBe(200);
		expect(retry.nodeId.length).toBeGreaterThan(0);
		expect(retry.raw).toBe(TEXT_D);

		const headC = await fetch(
			`${serverA.origin}/api/stories/${imported.story.id}/head`,
			{
				method: "POST",
				headers: jsonHeaders(),
				body: JSON.stringify({ nodeId: selectedCId }),
			},
		);
		expect(headC.status).toBe(200);

		const packRes = await fetch(
			`${serverA.origin}/api/stories/${imported.story.id}/export-pack`,
		);
		expect(packRes.status).toBe(200);
		const packBytes = new Uint8Array(await packRes.arrayBuffer());

		let serverB = await openServer(dbB, webRoot, client);
		servers.push(serverB);
		const packImport = await fetch(`${serverB.origin}/api/stories/from-pack`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: packBytes,
		});
		expect(packImport.status).toBe(201);
		const packBody = (await packImport.json()) as ImportStoryPackResult;
		const freshId = packBody.story.id;
		expect(freshId).not.toBe(imported.story.id);
		expect(packBody.counts.nodes).toBe(5);

		await serverB.close();
		serverB = await openServer(dbB, webRoot, client);
		servers.push(serverB);
		const origin = serverB.origin;

		const freshTreeRes = await fetch(`${origin}/api/stories/${freshId}/tree`);
		expect(freshTreeRes.status).toBe(200);
		const freshTree = (await freshTreeRes.json()) as {
			nodes: { id: string }[];
		};
		expect(freshTree.nodes.some((node) => node.id === selectedCId)).toBe(false);

		const exported = await exportLast(origin, freshId);
		expect(exported).toMatchObject({
			swipes: EXPECTED_SWIPES,
			variables: EXPECTED_VARIABLES,
			swipe_id: 2,
			mes: TEXT_C,
		});
		expect(await headStatePick(origin, freshId)).toBe("C");

		const floors = await sandboxFloors(origin, freshId);
		expect(floors.totalFloors).toBe(2);
		const floor = floors.messages.find((message) => message.message_id === 1);
		expect(floor).toMatchObject({
			role: "assistant",
			message: TEXT_C,
			swipe_id: 2,
			swipes: EXPECTED_SWIPES,
		});

		const pluginRes = await fetch(`${origin}/api/stories/${freshId}/plugins`, {
			method: "PUT",
			headers: jsonHeaders(),
			body: JSON.stringify({
				switches: { "compat.st-card-sandbox": true },
			}),
		});
		expect(pluginRes.status).toBe(200);
		const grantRes = await fetch(
			`${origin}/api/stories/${freshId}/sandbox/capabilities`,
			{
				method: "POST",
				headers: jsonHeaders(),
				body: JSON.stringify({ capability: "mutateFloors", granted: true }),
			},
		);
		expect(grantRes.status).toBe(200);

		for (const target of [0, 3, 1, 2]) {
			const selected = EXPECTED_SELECTED_BY_INDEX[target];
			if (selected === undefined) throw new Error("缺少目标候选");
			const switchRes = await switchSandboxSwipe(origin, freshId, 1, target);
			expect(switchRes.status).toBe(200);
			const view = await sandboxFloors(origin, freshId);
			const switched = view.messages.find(
				(message) => message.message_id === 1,
			);
			expect(switched).toMatchObject({
				message: selected.text,
				swipe_id: target,
				swipes: EXPECTED_SWIPES,
			});
			const last = await exportLast(origin, freshId);
			expect(last).toMatchObject({
				swipes: EXPECTED_SWIPES,
				variables: EXPECTED_VARIABLES,
				swipe_id: target,
				mes: selected.text,
			});
			expect(await headStatePick(origin, freshId)).toBe(selected.pick);
		}
	});
});
