import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	LlmChannelsConfig,
	LlmResult,
	LlmStream,
	LlmStreamingClient,
} from "@dramaticer/core";
import type {
	ActiveTurnAttachView,
	ActiveTurnTakeoverResponse,
	ApiErrorResponse,
	EditKeepDownstreamResponse,
	NodeAttachmentCreateResponse,
	NodeAttachmentsListResponse,
	NodeFlagsUpdateResponse,
	UndoPlayerEditResponse,
} from "@dramaticer/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { DetachedStreamHub } from "../src/detached-stream-hub.js";
import { type RunningServer, startServer } from "../src/index.js";

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

function fakeChannelsConfig(): LlmChannelsConfig {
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
					timeoutMs: 2_000,
					cacheRetention: "none",
				},
			],
		]),
		models: new Map([
			[
				"main",
				{
					alias: "main",
					id: "fake-model",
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
		roles: new Map<"writer" | "settler" | "planner" | "judge", string>([
			["writer", "main"],
			["settler", "main"],
			["planner", "main"],
			["judge", "main"],
		]),
		embeddings: new Map(),
		reranker: null,
	};
}

function createControllableClient(options?: {
	readonly gate?: Promise<void>;
	readonly reply?: string;
}): LlmStreamingClient {
	const reply = options?.reply ?? "代笔或回合生成内容。";
	const usage = {
		promptTokens: 12,
		completionTokens: 8,
		totalTokens: 20,
		reasoningTokens: 0,
		cachedTokens: 0,
	};
	const makeResult = (): LlmResult => ({
		text: reply,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake",
		usage,
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	});
	return {
		complete: async () => {
			if (options?.gate) await options.gate;
			return makeResult();
		},
		stream: (): LlmStream => ({
			async *[Symbol.asyncIterator]() {
				yield { type: "text_delta", delta: reply.slice(0, 3) };
				if (options?.gate) await options.gate;
				yield { type: "text_delta", delta: reply.slice(3) };
			},
			result: async () => makeResult(),
		}),
	};
}

async function startTestServer(
	chatClient?: LlmStreamingClient,
): Promise<RunningServer> {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-w2c-http-"));
	tempDirs.push(dir);
	const server = await startServer({
		dbPath: join(dir, "story.sqlite"),
		webRoot: dir,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		...(chatClient === undefined
			? {}
			: {
					channels: {
						load: async () => fakeChannelsConfig(),
						createClient: () => chatClient,
					},
				}),
	});
	servers.push(server);
	return server;
}

afterEach(async () => {
	while (servers.length > 0) {
		const s = servers.pop();
		if (s) await s.close();
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		}
	}
});

function must<T>(value: T | null | undefined, label = "value"): T {
	if (value === null || value === undefined) {
		throw new Error(`Expected ${label} to be defined`);
	}
	return value;
}

describe("DetachedStreamHub 多端只读挂接与接管", () => {
	it("attachReadOnly 返回缓冲事件且不抢占写入锁，takeoverRun 切换 ownerClientId", () => {
		const hub = new DetachedStreamHub<{
			"text.delta": { delta: string };
		}>({ idPrefix: "test" });
		const session = must(
			hub.begin("s1", {
				meta: undefined,
				ownerClientId: "device-a",
			}),
			"session",
		);
		session.emit("text.delta", { delta: "甲" });
		session.emit("text.delta", { delta: "乙" });

		const ro = hub.attachReadOnly("s1");
		expect(ro).not.toBeNull();
		expect(ro?.readOnly).toBe(true);
		expect(ro?.ownerClientId).toBe("device-a");
		expect(ro?.takeoverCount).toBe(0);
		expect(ro?.bufferedEvents.map((e) => e.data.delta)).toEqual(["甲", "乙"]);
		// 只读挂接不会修改写入者
		expect(session.ownerClientId).toBe("device-a");

		const taken = hub.takeoverRun("s1", "device-b");
		expect(taken).toMatchObject({
			key: "s1",
			previousOwnerClientId: "device-a",
			ownerClientId: "device-b",
			takeoverCount: 1,
			status: "running",
			lastSeq: 2,
		});
		expect(session.ownerClientId).toBe("device-b");
		session.finish("completed");
		// 完成后接管返回 null
		expect(hub.takeoverRun("s1", "device-c")).toBeNull();
	});
});

describe("W2-C RP 高频动作、附件、撤销与多端挂接 HTTP 路由", () => {
	it("覆盖 flags / attachments / edit-keep-downstream / undo-edit CAS 路由契约", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s1", title: "测试故事" });
		const n1 = running.store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "旧第一楼",
		});
		const n2 = running.store.appendNode({
			id: "n2",
			storyId: "s1",
			parentId: n1.id,
			role: "assistant",
			raw: "旧第二楼",
		});

		// 1. PATCH /api/nodes/:id/flags
		const flagRes = await fetch(`${running.origin}/api/nodes/${n2.id}/flags`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ hiddenFromPrompt: true, branchArchived: true }),
		});
		expect(flagRes.status).toBe(200);
		const flagBody = (await flagRes.json()) as NodeFlagsUpdateResponse;
		expect(flagBody.flags.hiddenFromPrompt).toBe(true);
		expect(flagBody.flags.branchArchived).toBe(true);
		expect(flagBody.editRevision).toBe(1);
		expect(flagBody.headRevision).toBe(2);

		// 2. POST/GET /api/nodes/:id/attachments
		const missingAtt = await fetch(
			`${running.origin}/api/nodes/${n1.id}/attachments`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mediaId: "non-existent" }),
			},
		);
		expect(missingAtt.status).toBe(404);

		const blob = running.store.putMediaBlob({
			kind: "attachment",
			mimeType: "image/png",
			content: Uint8Array.from([137, 80, 78, 71]),
			filename: "poster.png",
		});
		const addAttRes = await fetch(
			`${running.origin}/api/nodes/${n2.id}/attachments`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					mediaId: blob.id,
					filename: "poster.png",
					caption: "酒馆告示",
				}),
			},
		);
		expect(addAttRes.status).toBe(201);
		const addAttBody = (await addAttRes.json()) as NodeAttachmentCreateResponse;
		expect(addAttBody.attachment.mediaId).toBe(blob.id);

		const listAttRes = await fetch(
			`${running.origin}/api/nodes/${n2.id}/attachments`,
		);
		expect(listAttRes.status).toBe(200);
		const listAttBody =
			(await listAttRes.json()) as NodeAttachmentsListResponse;
		expect(listAttBody.attachments).toHaveLength(1);

		// 3. POST /api/nodes/:id/edit-keep-downstream
		const editRes = await fetch(
			`${running.origin}/api/nodes/${n1.id}/edit-keep-downstream`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ raw: "新第一楼" }),
			},
		);
		expect(editRes.status).toBe(201);
		const editBody = (await editRes.json()) as EditKeepDownstreamResponse;
		expect(editBody.rootNode.raw).toBe("新第一楼");
		expect(editBody.clonedNodeCount).toBe(1);
		expect(running.store.getNode(n1.id)?.raw).toBe("旧第一楼");
		const clonedN2Id = must(editBody.remappedNodeIds[n2.id], "clonedN2Id");
		expect(running.store.getNodeFlags(clonedN2Id)?.hiddenFromPrompt).toBe(true);
		expect(running.store.listNodeAttachments(clonedN2Id)).toHaveLength(1);

		// 4. POST /api/stories/:id/undo-edit (D17 CAS)
		running.store.savePlayerEdit({
			storyId: "s1",
			nodeId: editBody.headNode.id,
			kind: "state",
			target: JSON.stringify(["hero", "mood"]),
			value: "tense",
			locked: true,
			disabled: false,
			source: "player",
		});
		const curEditRev = running.store.getEditRevision("s1");

		const staleUndo = await fetch(
			`${running.origin}/api/stories/s1/undo-edit`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ expectedEditRevision: curEditRev - 1 }),
			},
		);
		expect(staleUndo.status).toBe(409);
		const staleBody = (await staleUndo.json()) as ApiErrorResponse;
		expect(staleBody.error.code).toBe("conflict");

		const okUndo = await fetch(`${running.origin}/api/stories/s1/undo-edit`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ expectedEditRevision: curEditRev }),
		});
		expect(okUndo.status).toBe(200);
		const undoBody = (await okUndo.json()) as UndoPlayerEditResponse;
		expect(undoBody.reverseEdit.source).toBe("restore");
		expect(undoBody.editRevision).toBe(curEditRev + 1);
	});

	it("支持 POST /impersonate SSE 流式代笔与 GET /turns/attach + POST /turns/takeover", async () => {
		const gate = Promise.withResolvers<void>();
		const running = await startTestServer(
			createControllableClient({
				gate: gate.promise,
				reply: "推开木门，走向吧台。",
			}),
		);
		running.store.createStory({ id: "s-live", title: "实时流测试" });
		running.store.appendNode({
			id: "n0",
			storyId: "s-live",
			parentId: null,
			role: "assistant",
			raw: "酒馆里灯火通明。",
		});

		// 启动一个后台卡住的回合流
		const turnPromise = fetch(`${running.origin}/api/stories/s-live/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "看看四周" }),
		});

		// 等待活跃回合进入 running 状态
		let attachView: ActiveTurnAttachView | null = null;
		for (let i = 0; i < 40; i += 1) {
			const res = await fetch(
				`${running.origin}/api/stories/s-live/turns/attach`,
			);
			const body = (await res.json()) as ActiveTurnAttachView;
			if (body.active && body.lastSeq > 0) {
				attachView = body;
				break;
			}
			await new Promise((r) => setTimeout(r, 20));
		}
		expect(attachView).not.toBeNull();
		expect(attachView?.readOnly).toBe(true);
		expect(attachView?.active).toBe(true);
		expect(attachView?.ownerClientId).toBeNull();

		// 多端接管
		const takeoverRes = await fetch(
			`${running.origin}/api/stories/s-live/turns/takeover`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ clientId: "tablet-1" }),
			},
		);
		expect(takeoverRes.status).toBe(200);
		const takeoverBody =
			(await takeoverRes.json()) as ActiveTurnTakeoverResponse;
		expect(takeoverBody.ownerClientId).toBe("tablet-1");
		expect(takeoverBody.takeoverCount).toBe(1);

		// 另一台设备以只读 SSE 旁观，不改 ownerClientId
		const roSsePromise = fetch(
			`${running.origin}/api/stories/s-live/turns/attach?from=0`,
			{ headers: { Accept: "text/event-stream" } },
		);

		// 放行生成完成
		gate.resolve();
		const [turnRes, roSseRes] = await Promise.all([turnPromise, roSsePromise]);
		expect(turnRes.status).toBe(200);
		expect(roSseRes.status).toBe(200);
		const roText = await roSseRes.text();
		expect(roText).toContain("event: text.delta");
		expect(roText).toContain("event: turn.completed");
		await turnRes.text();

		// 回合完成后再 takeover 返回 404
		const idleTakeover = await fetch(
			`${running.origin}/api/stories/s-live/turns/takeover`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ clientId: "phone-2" }),
			},
		);
		expect(idleTakeover.status).toBe(404);

		// POST /api/stories/:id/impersonate 流式代笔，且不增加楼层数
		const countBefore = running.store.listStoryNodes("s-live").length;
		const impRes = await fetch(
			`${running.origin}/api/stories/s-live/impersonate`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ draftHint: "上前搭话" }),
			},
		);
		expect(impRes.status).toBe(200);
		const impSse = await impRes.text();
		expect(impSse).toContain("event: impersonate.started");
		expect(impSse).toContain("event: text.delta");
		expect(impSse).toContain("event: impersonate.completed");
		expect(impSse).toContain("推开木门，走向吧台。");
		expect(running.store.listStoryNodes("s-live").length).toBe(countBefore);
	});
});
