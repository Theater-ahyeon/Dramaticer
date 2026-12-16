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
import type { ExportChatResult, ImportChatResult } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const TEXT_A = "候选A正文";
const TEXT_B = "候选B正文";
const TEXT_C = "候选C正文";
const TEXT_D = TEXT_C;

const STAT = {
	A: { base: "B0", pick: "A" },
	B: { base: "B0", pick: "B" },
	C: { base: "B0", pick: "C" },
	D: { base: "B0" },
} as const;

const VARIABLES = [
	{ stat_data: STAT.A },
	{ stat_data: STAT.B },
	{ stat_data: STAT.C },
	{ stat_data: STAT.D },
];

const HEADER = {
	user_name: "合成用户",
	character_name: "合成角色",
	chat_metadata: { header_keep: "HEADER_META_KEEP" },
	header_extension: { keep: "HEADER_UNKNOWN_KEEP" },
};

const BASE_MESSAGE = {
	name: "合成用户",
	is_user: true,
	is_system: false,
	mes: "基础用户消息",
	send_date: "2024-01-01T00:00:00.000Z",
	variables: [{ stat_data: { base: "B0" } }],
	extra: { reasoning: "M0_REASON" },
};

const SWIPE_MESSAGE = {
	name: "合成角色",
	is_user: false,
	is_system: false,
	mes: TEXT_C,
	swipe_id: 2,
	swipes: [TEXT_A, TEXT_B, TEXT_C],
	swipe_info: [
		{
			send_date: "2024-01-01T00:00:01.000Z",
			extra: { reasoning: "A_INFO" },
			ext_flag: { a: 1 },
		},
		null,
		{
			send_date: "2024-01-01T00:00:03.000Z",
			extra: { reasoning: "C_INFO" },
			ext_flag: { c: 3 },
		},
	],
	variables: [
		{ stat_data: { base: "B0", pick: "A" } },
		{ stat_data: { base: "B0", pick: "B" } },
		{ stat_data: { base: "B0", pick: "C" } },
	],
	send_date: "2024-01-01T00:00:03.000Z",
	custom_message_field: { keep: "MSG_UNKNOWN_KEEP" },
	extra: { reasoning: "C_MSG_REASON", ext: { c_msg: true } },
};

const USAGE = {
	promptTokens: 1,
	completionTokens: 1,
	totalTokens: 2,
	reasoningTokens: 0,
	cachedTokens: 0,
};

class FixedReplyClient implements LlmStreamingClient {
	readonly requests: LlmRequest[] = [];
	constructor(private readonly replyText: string) {}

	async complete(request: LlmRequest): Promise<LlmResult> {
		this.requests.push(request);
		return this.result();
	}

	stream(request: LlmRequest, _options?: unknown): LlmStream {
		this.requests.push(request);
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
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-chat-retry-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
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

function chatJsonl(messages: readonly Record<string, unknown>[]): string {
	return [HEADER, ...messages].map((item) => JSON.stringify(item)).join("\n");
}

async function importChat(
	origin: string,
	content: string,
	title: string,
): Promise<{ response: Response; body: ImportChatResult }> {
	const response = await fetch(`${origin}/api/stories/from-chat`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title, content }),
	});
	return { response, body: (await response.json()) as ImportChatResult };
}

async function exportChat(origin: string, storyId: string): Promise<string> {
	const response = await fetch(`${origin}/api/stories/${storyId}/export-chat`);
	expect(response.status).toBe(200);
	const body = (await response.json()) as ExportChatResult;
	return body.content;
}

function parseJsonl(content: string): {
	header: Record<string, unknown>;
	messages: Record<string, unknown>[];
} {
	const lines = content
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
	return { header: lines[0] ?? {}, messages: lines.slice(1) };
}

function lastMessage(content: string): Record<string, unknown> {
	const { messages } = parseJsonl(content);
	const message = messages.at(-1);
	if (message === undefined) throw new Error("导出没有消息");
	return message;
}

async function storyChildren(
	origin: string,
	storyId: string,
	parentId: string,
): Promise<string[]> {
	const response = await fetch(`${origin}/api/stories/${storyId}/tree`);
	expect(response.status).toBe(200);
	const tree = (await response.json()) as {
		nodes: { id: string; childIds: string[] }[];
	};
	return tree.nodes.find((node) => node.id === parentId)?.childIds ?? [];
}

function statDataOf(state: Record<string, unknown>): unknown {
	const mvu = state.mvu;
	if (typeof mvu !== "object" || mvu === null) return {};
	const stat = (mvu as Record<string, unknown>).stat_data;
	return typeof stat === "object" && stat !== null ? stat : {};
}

async function ledgerStats(origin: string, nodeId: string): Promise<unknown> {
	const response = await fetch(`${origin}/api/nodes/${nodeId}/ledger`);
	expect(response.status).toBe(200);
	const body = (await response.json()) as { state?: Record<string, unknown> };
	return statDataOf(body.state ?? {});
}

async function retryNode(origin: string, userNodeId: string): Promise<string> {
	const response = await fetch(`${origin}/api/nodes/${userNodeId}/retry`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({}),
	});
	expect(response.status).toBe(200);
	const frames = (await response.text())
		.split(/\r?\n\r?\n/)
		.filter((block) => block.trim().length > 0);
	let nodeId: string | null = null;
	for (const block of frames) {
		let event = "message";
		const dataLines: string[] = [];
		for (const line of block.split(/\r?\n/)) {
			if (line.startsWith("event: ")) event = line.slice("event: ".length);
			if (line.startsWith("data: "))
				dataLines.push(line.slice("data: ".length));
		}
		if (event !== "turn.completed") continue;
		const data = JSON.parse(dataLines.join("\n")) as {
			node?: { id?: string };
		};
		nodeId = data.node?.id ?? null;
	}
	expect(nodeId).not.toBeNull();
	return nodeId as string;
}

function nodeIdBySwipeIndex(ids: readonly string[], index: number): string {
	const id = ids.find((item) => item.endsWith(`:s${index}`));
	if (id === undefined) throw new Error(`没有第 ${index} 个候选`);
	return id;
}

interface MatrixEntry {
	readonly swipes: unknown;
	readonly swipe_id: unknown;
	readonly mes: unknown;
	readonly variables: unknown;
	readonly selected_stat_data: unknown;
	readonly text_occurrences_of_c: number;
	readonly has_swipe_info: boolean;
}

function matrixEntry(
	message: Record<string, unknown>,
	selectedStat: unknown,
): MatrixEntry {
	const swipes = message.swipes;
	const textCount = Array.isArray(swipes)
		? swipes.filter((item) => item === TEXT_C).length
		: 0;
	return {
		swipes,
		swipe_id: message.swipe_id,
		mes: message.mes,
		variables: message.variables,
		selected_stat_data: selectedStat,
		text_occurrences_of_c: textCount,
		has_swipe_info: Object.hasOwn(message, "swipe_info"),
	};
}

describe("聊天 JSONL 导出在重试分支后的候选顺序与变量配对", () => {
	it("原样 ABC 选 C 立即导出并在重开与再导入后保持顺序、选中项和变量", async () => {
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
		const serverA = await openServer(dbA, webRoot, client);
		servers.push(serverA);
		const imported = await importChat(
			serverA.origin,
			chatJsonl([BASE_MESSAGE, SWIPE_MESSAGE]),
			"ABC_BASE",
		);
		expect(imported.response.status).toBe(201);
		expect(imported.body.mainPathNodeIds).toHaveLength(2);
		expect(imported.body.nodeCount).toBe(4);

		const expectedExport = {
			swipes: [TEXT_A, TEXT_B, TEXT_C],
			swipe_id: 2,
			mes: TEXT_C,
			variables: [
				{ stat_data: STAT.A },
				{ stat_data: STAT.B },
				{ stat_data: STAT.C },
			],
		};
		const sourceId = imported.body.story.id;
		const first = lastMessage(await exportChat(serverA.origin, sourceId));
		expect(first).toMatchObject(expectedExport);
		expect(first).not.toHaveProperty("swipe_info");
		expect(first).not.toHaveProperty("extra");
		expect(first).not.toHaveProperty("custom_message_field");
		const firstHeader = parseJsonl(
			await exportChat(serverA.origin, sourceId),
		).header;
		expect(firstHeader.chat_metadata).toEqual({
			header_keep: "HEADER_META_KEEP",
		});
		expect(firstHeader.header_extension).toEqual({
			keep: "HEADER_UNKNOWN_KEEP",
		});

		await serverA.close();
		const reopenedServerA = await openServer(dbA, webRoot, client);
		servers.push(reopenedServerA);
		const reopened = lastMessage(
			await exportChat(reopenedServerA.origin, sourceId),
		);
		expect(reopened).toMatchObject(expectedExport);

		const dbB = join(dir, "b.db");
		let serverB = await openServer(dbB, webRoot, client);
		servers.push(serverB);
		const exported = await exportChat(reopenedServerA.origin, sourceId);
		const reimported = await importChat(
			serverB.origin,
			exported,
			"ABC_REIMPORT",
		);
		expect(reimported.response.status).toBe(201);
		expect(reimported.body.nodeCount).toBe(4);
		await serverB.close();
		serverB = await openServer(dbB, webRoot, client);
		servers.push(serverB);
		const readback = lastMessage(
			await exportChat(serverB.origin, reimported.body.story.id),
		);
		expect(readback).toMatchObject(expectedExport);
		expect(
			await ledgerStats(
				serverB.origin,
				reimported.body.mainPathNodeIds[1] as string,
			),
		).toEqual(STAT.C);
	});

	it("重试新增同正文不同状态的 D 后，各选择 C/D/A/B 导出与重开读回保持原候选顺序和选中身份", async () => {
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
		const serverA = await openServer(dbA, webRoot, client);
		servers.push(serverA);
		const imported = await importChat(
			serverA.origin,
			chatJsonl([BASE_MESSAGE, SWIPE_MESSAGE]),
			"RETRY_ORDER",
		);
		expect(imported.response.status).toBe(201);
		const sourceId = imported.body.story.id;
		const parentId = imported.body.mainPathNodeIds[0] as string;
		const retryId = await retryNode(serverA.origin, parentId);
		const children = await storyChildren(serverA.origin, sourceId, parentId);
		const ids = {
			A: nodeIdBySwipeIndex(children, 0),
			B: nodeIdBySwipeIndex(children, 1),
			C: nodeIdBySwipeIndex(children, 2),
			D: retryId,
		};
		expect(new Set(children).size).toBe(4);
		expect(await ledgerStats(serverA.origin, ids.D)).toEqual(STAT.D);

		const observed: Record<string, unknown> = {};
		const exportsByName: Record<string, string> = {};
		for (const name of ["C", "D", "A", "B"] as const) {
			const head = await fetch(
				`${serverA.origin}/api/stories/${sourceId}/head`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ nodeId: ids[name] }),
				},
			);
			expect(head.status).toBe(200);
			const content = await exportChat(serverA.origin, sourceId);
			exportsByName[name] = content;
			const message = lastMessage(content);
			observed[name] = matrixEntry(
				message,
				await ledgerStats(serverA.origin, ids[name]),
			);
		}
		observed.sibling_states = {
			A: await ledgerStats(serverA.origin, ids.A),
			B: await ledgerStats(serverA.origin, ids.B),
			C: await ledgerStats(serverA.origin, ids.C),
			D: await ledgerStats(serverA.origin, ids.D),
		};

		const dbB = join(dir, "b.db");
		let serverB = await openServer(dbB, webRoot, client);
		servers.push(serverB);
		const reimported: Record<
			string,
			{ storyId: string; selectedNodeId: string; nodeCount: number }
		> = {};
		for (const name of ["C", "D", "A", "B"] as const) {
			const item = await importChat(
				serverB.origin,
				exportsByName[name] as string,
				`RT_${name}`,
			);
			expect(item.response.status).toBe(201);
			reimported[name] = {
				storyId: item.body.story.id,
				selectedNodeId: item.body.mainPathNodeIds[1] as string,
				nodeCount: item.body.nodeCount,
			};
		}
		await serverB.close();
		serverB = await openServer(dbB, webRoot, client);
		servers.push(serverB);
		for (const name of ["C", "D", "A", "B"] as const) {
			const item = reimported[name] as {
				storyId: string;
				selectedNodeId: string;
				nodeCount: number;
			};
			observed[`${name}_readback`] = {
				node_count: item.nodeCount,
				...(matrixEntry(
					lastMessage(await exportChat(serverB.origin, item.storyId)),
					await ledgerStats(serverB.origin, item.selectedNodeId),
				) as unknown as Record<string, unknown>),
			};
		}

		const expectedEntry = (name: "A" | "B" | "C" | "D") => ({
			swipes: [TEXT_A, TEXT_B, TEXT_C, TEXT_D],
			swipe_id: { A: 0, B: 1, C: 2, D: 3 }[name],
			mes: { A: TEXT_A, B: TEXT_B, C: TEXT_C, D: TEXT_C }[name],
			variables: VARIABLES,
			selected_stat_data: STAT[name],
			text_occurrences_of_c: 2,
			has_swipe_info: false,
		});
		const readbackEntry = (name: "A" | "B" | "C" | "D") => ({
			node_count: 5,
			...expectedEntry(name),
		});
		const expected = {
			C: expectedEntry("C"),
			D: expectedEntry("D"),
			A: expectedEntry("A"),
			B: expectedEntry("B"),
			sibling_states: {
				A: STAT.A,
				B: STAT.B,
				C: STAT.C,
				D: STAT.D,
			},
			C_readback: readbackEntry("C"),
			D_readback: readbackEntry("D"),
			A_readback: readbackEntry("A"),
			B_readback: readbackEntry("B"),
		};
		expect(observed).toEqual(expected);
	});

	it("缺失或空值的 variables 与 swipe_info 按既有约定处理，正文相同候选按状态区分", async () => {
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
		const db = join(dir, "edge.db");
		const server = await openServer(db, webRoot, client);
		servers.push(server);
		const edgeMessage = {
			...SWIPE_MESSAGE,
			mes: "边C",
			swipes: ["边A", "边B", "边C", "边D"],
			variables: [
				{ stat_data: { base: "B0", edge: "A" } },
				null,
				{ stat_data: { base: "B0", edge: "C" } },
			],
			swipe_info: [{ send_date: "2024-03-01T00:00:01.000Z" }, {}],
		};
		const imported = await importChat(
			server.origin,
			chatJsonl([BASE_MESSAGE, edgeMessage]),
			"EDGE_MISSING",
		);
		expect(imported.response.status).toBe(201);
		const parentId = imported.body.mainPathNodeIds[0] as string;
		const children = await storyChildren(
			server.origin,
			imported.body.story.id,
			parentId,
		);
		const states = {
			A: await ledgerStats(server.origin, nodeIdBySwipeIndex(children, 0)),
			B: await ledgerStats(server.origin, nodeIdBySwipeIndex(children, 1)),
			C: await ledgerStats(server.origin, nodeIdBySwipeIndex(children, 2)),
			D: await ledgerStats(server.origin, nodeIdBySwipeIndex(children, 3)),
		};
		expect(states).toEqual({
			A: { base: "B0", edge: "A" },
			B: { base: "B0" },
			C: { base: "B0", edge: "C" },
			D: { base: "B0" },
		});

		const exported = await exportChat(server.origin, imported.body.story.id);
		const message = lastMessage(exported);
		expect(message).toMatchObject({
			mes: "边C",
			swipe_id: 2,
			swipes: ["边A", "边B", "边C", "边D"],
			variables: [
				{ stat_data: { base: "B0", edge: "A" } },
				{ stat_data: { base: "B0" } },
				{ stat_data: { base: "B0", edge: "C" } },
				{ stat_data: { base: "B0" } },
			],
		});
		// HTTP 导出不携带源文档，store 不保存 swipe_info 与消息扩展字段属于既有格式约定。
		expect(message).not.toHaveProperty("swipe_info");
		expect(message).not.toHaveProperty("extra");
		expect(message).not.toHaveProperty("custom_message_field");
		expect(parseJsonl(exported).header).toMatchObject({
			chat_metadata: { header_keep: "HEADER_META_KEEP" },
			header_extension: { keep: "HEADER_UNKNOWN_KEEP" },
		});

		const reimported = await importChat(server.origin, exported, "EDGE_RT");
		expect(reimported.body.nodeCount).toBe(5);
		const rtChildren = await storyChildren(
			server.origin,
			reimported.body.story.id,
			reimported.body.mainPathNodeIds[0] as string,
		);
		expect(
			await ledgerStats(server.origin, nodeIdBySwipeIndex(rtChildren, 0)),
		).toEqual({ base: "B0", edge: "A" });
		expect(
			await ledgerStats(server.origin, nodeIdBySwipeIndex(rtChildren, 2)),
		).toEqual({ base: "B0", edge: "C" });
		expect(
			await ledgerStats(
				server.origin,
				reimported.body.mainPathNodeIds[1] as string,
			),
		).toEqual({ base: "B0", edge: "C" });
	});
});
