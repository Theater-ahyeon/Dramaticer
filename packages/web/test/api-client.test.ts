import { describe, expect, it } from "vitest";
import { ApiClient, ApiError, isCasConflictApiError } from "../src/api/client";

interface FetchCall {
	readonly url: string;
	readonly init: RequestInit;
}

function clientFor(response: () => Response): {
	client: ApiClient;
	calls: FetchCall[];
} {
	const calls: FetchCall[] = [];
	const client = new ApiClient({
		fetch: async (url, init) => {
			calls.push({ url, init });
			return response();
		},
	});
	return { client, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function sseResponse(text: string): Response {
	return new Response(text, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

function readBody(init: RequestInit): unknown {
	if (typeof init.body !== "string") {
		throw new Error("请求体不是字符串");
	}
	return JSON.parse(init.body) as unknown;
}

describe("ApiClient", () => {
	it("登录使用 cookie 凭据与 JSON 请求体", async () => {
		const { client, calls } = clientFor(
			() => new Response(null, { status: 204 }),
		);
		await client.login("secret");
		expect(calls).toHaveLength(1);
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(call.url).toBe("/api/login");
		expect(call.init.method).toBe("POST");
		expect(call.init.credentials).toBe("include");
		expect(readBody(call.init)).toEqual({ password: "secret" });
	});

	it("路径接口按参数拼查询串并对 id 编码", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({
				storyId: "s 1",
				headNodeId: "n2",
				nodes: [],
				hasMore: false,
			}),
		);
		await client.getPath("s 1", { nodeId: "n2", limit: 60, before: "n0" });
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(call.url).toBe(
			"/api/stories/s%201/path?nodeId=n2&limit=60&before=n0",
		);
	});

	it("变更卡动作对 id 编码并使用 POST", async () => {
		const { client, calls } = clientFor(() => jsonResponse({}));
		await client.decideProposal("card/1", "rollback");
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(call.url).toBe("/api/proposals/card%2F1/rollback");
		expect(call.init.method).toBe("POST");
	});

	it("玩家编辑台账发到故事下的 proposals 并带上编辑", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({ card: { id: "card-1" }, ledger: null }),
		);
		await client.createProposal("s 1", {
			text: "云裳现在很警觉",
			diffs: [
				{ path: ["character", "云裳", "status"], op: "set", value: "警觉" },
			],
		});
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(call.url).toBe("/api/stories/s%201/proposals");
		expect(call.init.method).toBe("POST");
		expect(readBody(call.init)).toEqual({
			text: "云裳现在很警觉",
			diffs: [
				{ path: ["character", "云裳", "status"], op: "set", value: "警觉" },
			],
		});
	});

	it("服务端错误转成 ApiError 并保留字段路径", async () => {
		const { client } = clientFor(() =>
			jsonResponse(
				{
					error: {
						code: "bad_request",
						message: "limit 必须在 1 到 200 之间",
						details: { path: "limit" },
					},
				},
				400,
			),
		);
		const error = await client.listStories().catch((value: unknown) => value);
		if (!(error instanceof ApiError)) throw new Error("没有抛出 ApiError");
		expect(error.status).toBe(400);
		expect(error.body.code).toBe("bad_request");
		expect(error.body.details).toEqual({ path: "limit" });
	});

	it("非 JSON 错误响应保留状态码", async () => {
		const { client } = clientFor(() => new Response("oops", { status: 500 }));
		await expect(client.listStories()).rejects.toMatchObject({
			status: 500,
			message: "请求失败（HTTP 500）",
		});
	});

	it("回合流解析事件、带上 mode 与 signal", async () => {
		const { client, calls } = clientFor(() =>
			sseResponse(
				'event: text.delta\ndata: {"delta":"甲"}\n\n' +
					'event: turn.completed\ndata: {"storyId":"s1"}\n\n',
			),
		);
		const controller = new AbortController();
		const events = [];
		for await (const event of client.streamTurn(
			"s1",
			{ text: "继续", mode: "fast" },
			controller.signal,
		)) {
			events.push(event);
		}
		expect(events.map((event) => event.event)).toEqual([
			"text.delta",
			"turn.completed",
		]);
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(call.url).toBe("/api/stories/s1/turns");
		expect(call.init.signal).toBe(controller.signal);
		expect(readBody(call.init)).toEqual({
			text: "继续",
			mode: "fast",
		});
	});

	it("turn.error 事件抛 ApiError", async () => {
		const { client } = clientFor(() =>
			sseResponse(
				'event: text.delta\ndata: {"delta":"甲"}\n\n' +
					'event: turn.error\ndata: {"code":"unauthorized","message":"需要先登录"}\n\n',
			),
		);
		const iterator = client.streamTurn("s1", { text: "继续" });
		const first = await iterator.next();
		if (first.done === true) throw new Error("流提前结束");
		expect(first.value.event).toBe("text.delta");
		const error = await iterator.next().catch((value: unknown) => value);
		if (!(error instanceof ApiError)) throw new Error("没有抛出 ApiError");
		expect(error.body).toEqual({
			code: "unauthorized",
			message: "需要先登录",
		});
	});

	it("重新生成不发请求体", async () => {
		const { client, calls } = clientFor(() =>
			sseResponse(
				'event: turn.started\ndata: {"storyId":"s1","userNodeId":"n1"}\n\n',
			),
		);
		const iterator = client.streamRegenerate("n1");
		await iterator.next();
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(call.url).toBe("/api/nodes/n1/regenerate");
		expect(call.init.body).toBeUndefined();
	});

	it("带原因的重 roll 只发原因字段", async () => {
		const { client, calls } = clientFor(() =>
			sseResponse(
				'event: turn.started\ndata: {"storyId":"s1","userNodeId":"n1"}\n\n',
			),
		);
		const iterator = client.streamRegenerate("n1", {
			reason: "not-progressed",
		});
		await iterator.next();
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(readBody(call.init)).toEqual({ reason: "not-progressed" });
	});

	it("推进档位随回合请求发送", async () => {
		const { client, calls } = clientFor(() =>
			sseResponse(
				'event: turn.started\ndata: {"storyId":"s1","userNodeId":"n1"}\n\n',
			),
		);
		const iterator = client.streamTurn("s1", {
			text: "（让故事自己走）",
			push: "jump",
		});
		await iterator.next();
		const call = calls[0];
		if (call === undefined) throw new Error("缺少请求");
		expect(readBody(call.init)).toEqual({
			text: "（让故事自己走）",
			push: "jump",
		});
	});

	it("渠道接口读取、整份更新与体检走固定路径", async () => {
		const { client, calls } = clientFor(() => jsonResponse({}));
		await client.getChannels();
		await client.updateChannels({
			channels: {},
			models: {},
			embeddings: {},
			roles: { writer: "main" },
		});
		await client.probeChannel({ alias: "main" });
		expect(calls.map((call) => [call.init.method, call.url])).toEqual([
			["GET", "/api/channels"],
			["PUT", "/api/channels"],
			["POST", "/api/channels/probe"],
		]);
		const updateCall = calls[1];
		const probeCall = calls[2];
		if (updateCall === undefined || probeCall === undefined) {
			throw new Error("缺少渠道请求");
		}
		expect(readBody(updateCall.init)).toEqual({
			channels: {},
			models: {},
			embeddings: {},
			roles: { writer: "main" },
		});
		expect(readBody(probeCall.init)).toEqual({ alias: "main" });
	});

	it("导入体检读取与逐条调整对来源编码", async () => {
		const { client, calls } = clientFor(() => jsonResponse({}));
		await client.getImportAudit("s 1");
		await client.updateImportAuditEntry("s 1", "world:旧宅:门厅", {
			kind: "common",
		});
		await client.updateImportAuditEntry("s 1", "world:旧宅:门厅", {
			kind: "entity",
			kindSource: "rule",
		});
		expect(calls.map((call) => [call.init.method, call.url])).toEqual([
			["GET", "/api/stories/s%201/import-audit"],
			[
				"PATCH",
				"/api/stories/s%201/import-audit/entries/world%3A%E6%97%A7%E5%AE%85%3A%E9%97%A8%E5%8E%85",
			],
			[
				"PATCH",
				"/api/stories/s%201/import-audit/entries/world%3A%E6%97%A7%E5%AE%85%3A%E9%97%A8%E5%8E%85",
			],
		]);
		const patchCall = calls[1];
		if (patchCall === undefined) throw new Error("缺少调整请求");
		expect(readBody(patchCall.init)).toEqual({ kind: "common" });
		const restoreCall = calls[2];
		if (restoreCall === undefined) throw new Error("缺少恢复请求");
		expect(readBody(restoreCall.init)).toEqual({
			kind: "entity",
			kindSource: "rule",
		});
	});

	it("连载视图的 nodeId 按参数拼查询串", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({
				storyId: "s1",
				nodeId: null,
				chapters: [],
				cast: [],
				timeline: [],
				recap: {
					stale: false,
					staleHours: 12,
					lastPlayedAt: null,
					scenes: [],
				},
			}),
		);
		await client.getSerial("s1");
		await client.getSerial("s1", "n 1");
		expect(calls.map((call) => call.url)).toEqual([
			"/api/stories/s1/serial",
			"/api/stories/s1/serial?nodeId=n+1",
		]);
	});

	it("导出成书的 nodeId 按参数拼查询串", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({
				storyId: "s1",
				nodeId: "n1",
				fileName: "连载.md",
				markdown: "# 连载\n",
			}),
		);
		const book = await client.exportBook("s1", "n 1");
		expect(book.fileName).toBe("连载.md");
		expect(calls.map((call) => call.url)).toEqual([
			"/api/stories/s1/serial/export?nodeId=n+1",
		]);
	});

	it("剧情走向按故事读写", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({ storyId: "s1", wants: [], opens: [] }),
		);
		await client.getDirection("s 1");
		await client.editDirection("s 1", {
			op: "edit-want",
			id: "premise:question",
			text: "换个问题",
		});

		expect(calls.map((call) => [call.init.method, call.url])).toEqual([
			["GET", "/api/stories/s%201/direction"],
			["POST", "/api/stories/s%201/direction/edit"],
		]);
		const editCall = calls[1];
		if (editCall === undefined) throw new Error("缺少请求");
		expect(readBody(editCall.init)).toEqual({
			op: "edit-want",
			id: "premise:question",
			text: "换个问题",
		});
	});

	it("蓝图建议按故事登记与列出，决定走上层路径", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({ storyId: "s1", status: "pending", suggestions: [] }),
		);
		await client.requestBlueprintSuggestions("s 1", {
			operation: "find-flaws",
			note: "查一下矛盾",
		});
		await client.getBlueprintSuggestions("s 1", "accepted");
		await client.getBlueprintDeviation("s 1");
		await client.getStoryBlueprint("s 1", "n 1");
		await client.acceptBlueprintSuggestion(7, { nodeId: "n 1" });
		await client.rejectBlueprintSuggestion(8);

		expect(calls.map((call) => [call.init.method, call.url])).toEqual([
			["POST", "/api/stories/s%201/blueprint/suggestions"],
			["GET", "/api/stories/s%201/blueprint/suggestions?status=accepted"],
			["GET", "/api/stories/s%201/blueprint/deviation"],
			["GET", "/api/stories/s%201/blueprint?nodeId=n+1"],
			["POST", "/api/blueprint-suggestions/7/accept"],
			["POST", "/api/blueprint-suggestions/8/reject"],
		]);
		const createCall = calls[0];
		if (createCall === undefined) throw new Error("缺少请求");
		expect(readBody(createCall.init)).toEqual({
			operation: "find-flaws",
			note: "查一下矛盾",
		});
		const acceptCall = calls[4];
		if (acceptCall === undefined) throw new Error("缺少请求");
		expect(readBody(acceptCall.init)).toEqual({ nodeId: "n 1" });
	});

	it("中止信号按原样向上传递", async () => {
		const controller = new AbortController();
		const client = new ApiClient({
			fetch: (_url, init) => {
				const { promise, reject } = Promise.withResolvers<Response>();
				init.signal?.addEventListener("abort", () => {
					reject(new DOMException("aborted", "AbortError"));
				});
				return promise;
			},
		});
		const iterator = client.streamTurn(
			"s1",
			{ text: "继续" },
			controller.signal,
		);
		const next = iterator.next();
		controller.abort();
		await expect(next).rejects.toMatchObject({ name: "AbortError" });
	});

	it("候选分页查询拼装查询参数并识别 409 CAS 冲突", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({
				nodeId: "n1",
				parentId: "u1",
				storyId: "s1",
				total: 25,
				offset: 10,
				limit: 10,
				candidates: [],
			}),
		);
		await client.getNodeCandidates("n/1", {
			offset: 10,
			limit: 10,
			includeContent: false,
		});
		expect(calls[0]?.url).toBe(
			"/api/nodes/n%2F1/candidates?offset=10&limit=10&includeContent=0",
		);

		const casError = new ApiError(409, {
			code: "conflict",
			message: "并发冲突",
			details: { code: "CAS_CONFLICT", storyId: "s1" },
		});
		const busyError = new ApiError(409, {
			code: "conflict",
			message: "正在生成上一轮回复",
		});
		expect(isCasConflictApiError(casError)).toBe(true);
		expect(isCasConflictApiError(busyError)).toBe(false);
		expect(isCasConflictApiError(new Error("other"))).toBe(false);
	});

	it("上下文全文与再注入接口拼装正确路径与参数", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({
				storyId: "s 1",
				items: [],
			}),
		);
		await client.getNodeContextDetail("n/1");
		await client.listContextReinjects("s 1");
		await client.reinjectContext("s 1", {
			segmentId: "memory",
			label: "记忆检索",
		});
		await client.cancelContextReinject("s 1", "seg:memory");
		await client.cancelContextReinject("s 1");

		expect(calls[0]?.url).toBe("/api/nodes/n%2F1/context-detail");
		expect(calls[0]?.init.method).toBe("GET");
		expect(calls[1]?.url).toBe("/api/stories/s%201/context/reinject");
		expect(calls[1]?.init.method).toBe("GET");
		expect(calls[2]?.url).toBe("/api/stories/s%201/context/reinject");
		expect(calls[2]?.init.method).toBe("POST");
		const postCall = calls[2];
		if (postCall === undefined) throw new Error("缺少 POST 请求");
		expect(readBody(postCall.init)).toEqual({
			segmentId: "memory",
			label: "记忆检索",
		});
		expect(calls[3]?.url).toBe(
			"/api/stories/s%201/context/reinject?id=seg%3Amemory",
		);
		expect(calls[3]?.init.method).toBe("DELETE");
		expect(calls[4]?.url).toBe("/api/stories/s%201/context/reinject");
		expect(calls[4]?.init.method).toBe("DELETE");
	});

	it("聊天记录导入导出与书架归档列表恢复拼装正确路径与参数", async () => {
		const { client, calls } = clientFor(() => jsonResponse({}));
		await client.listStories();
		await client.listStories({ archived: "archived" });
		await client.importChat({
			title: "导入故事",
			content: '{"character_name":"甲"}\n{"mes":"开场"}\n',
		});
		await client.exportChat("s 1");
		await client.restoreStory("s 1");

		expect(calls.map((call) => [call.init.method, call.url])).toEqual([
			["GET", "/api/stories"],
			["GET", "/api/stories?archived=archived"],
			["POST", "/api/stories/from-chat"],
			["GET", "/api/stories/s%201/export-chat"],
			["POST", "/api/stories/s%201/restore"],
		]);
		const importCall = calls[2];
		if (importCall === undefined) throw new Error("缺少导入请求");
		expect(readBody(importCall.init)).toEqual({
			title: "导入故事",
			content: '{"character_name":"甲"}\n{"mes":"开场"}\n',
		});
	});

	it("后台健康状态与重放接口拼装正确路径与参数", async () => {
		const { client, calls } = clientFor(() =>
			jsonResponse({
				light: "green",
				paused: false,
				failures: 0,
				failedNodeId: null,
				failedFloorNo: null,
				kind: null,
				model: null,
				channel: null,
				error: null,
				at: null,
				pendingCount: 0,
				runningCount: 0,
				staleBranches: [],
				activeReplay: null,
				roles: ["settler"],
			}),
		);
		await client.getBackgroundHealth("s 1");
		await client.replayBackground("s 1", {
			startNodeId: "n1",
			mode: "deterministic",
			expectedHeadId: "n2",
			expectedRevision: 3,
		});
		await client.listBackgroundReplayRuns("s 1");

		expect(calls.map((call) => [call.init.method, call.url])).toEqual([
			["GET", "/api/stories/s%201/background/health"],
			["POST", "/api/stories/s%201/background/replay"],
			["GET", "/api/stories/s%201/background/replay-runs"],
		]);
		const replayCall = calls[1];
		if (replayCall === undefined) throw new Error("缺少重放请求");
		expect(readBody(replayCall.init)).toEqual({
			startNodeId: "n1",
			mode: "deterministic",
			expectedHeadId: "n2",
			expectedRevision: 3,
		});
	});

	it("活跃回合查询、?from=<seq> 续接流与显式中止接口拼装正确路径与方法", async () => {
		const { client: statusClient, calls: statusCalls } = clientFor(() =>
			jsonResponse({
				storyId: "s 1",
				active: true,
				status: "running",
				runId: "turn-1",
				deepRunId: null,
				userNodeId: "u1",
				mode: "fast",
				lastSeq: 5,
				firstSeq: 1,
				startedAt: 1000,
				firstTokenMs: 120,
				finishedAt: null,
			}),
		);
		const status = await statusClient.getActiveTurn("s 1");
		expect(status.active).toBe(true);
		expect(status.runId).toBe("turn-1");
		expect(statusCalls[0]?.init.method).toBe("GET");
		expect(statusCalls[0]?.url).toBe("/api/stories/s%201/turns/active");

		const { client: streamClient, calls: streamCalls } = clientFor(() =>
			sseResponse(
				'id: 6\nevent: text.delta\ndata: {"delta":"续"}\n\n' +
					'id: 7\nevent: turn.completed\ndata: {"storyId":"s 1"}\n\n',
			),
		);
		const controller = new AbortController();
		const events = [];
		for await (const event of streamClient.streamActiveTurn(
			"s 1",
			5,
			controller.signal,
		)) {
			events.push(event);
		}
		expect(events.map((e) => e.event)).toEqual([
			"text.delta",
			"turn.completed",
		]);
		expect(streamCalls[0]?.init.method).toBe("GET");
		expect(streamCalls[0]?.url).toBe("/api/stories/s%201/turns/active?from=5");
		expect(streamCalls[0]?.init.signal).toBe(controller.signal);

		const { client: errStreamClient } = clientFor(() =>
			sseResponse(
				'id: 8\nevent: turn.error\ndata: {"code":"upstream_error","message":"回合已中止"}\n\n',
			),
		);
		await expect(async () => {
			for await (const _ of errStreamClient.streamActiveTurn("s 1", 7)) {
				// consume
			}
		}).rejects.toMatchObject({
			body: { code: "upstream_error", message: "回合已中止" },
		});

		const { client: abortClient, calls: abortCalls } = clientFor(() =>
			jsonResponse({
				storyId: "s 1",
				runId: "run/1",
				aborted: true,
				status: "aborted",
			}),
		);
		const aborted = await abortClient.abortTurn("s 1", "run/1");
		expect(aborted.aborted).toBe(true);
		expect(abortCalls[0]?.init.method).toBe("POST");
		expect(abortCalls[0]?.url).toBe("/api/stories/s%201/turns/run%2F1/abort");
	});
});
