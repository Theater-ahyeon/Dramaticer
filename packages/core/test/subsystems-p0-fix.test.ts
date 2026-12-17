import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	LEDGER_NAMESPACES,
	PROPOSE_LEDGER_CHANGE_TOOL_NAME,
	PiLlmChannel,
	type TurnTrace,
	applyDisableThinkingToOpenAiPayload,
	createAssistantProposalTools,
	createWorldsmithSession,
	createWorldsmithTools,
	isEnableThinkingRejectedError,
	isOfficialOpenAiBaseUrl,
	materializeWorldsmithDraft,
	readNodeContextDetail,
	updateWorldsmithSession,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function openAiSseBody(text: string): string {
	return [
		`data: ${JSON.stringify({
			id: "chatcmpl-test",
			object: "chat.completion.chunk",
			created: 1_700_000_000,
			model: "deepseek-v4.1-flash",
			choices: [
				{
					index: 0,
					delta: { role: "assistant", content: text },
					finish_reason: null,
				},
			],
		})}`,
		`data: ${JSON.stringify({
			id: "chatcmpl-test",
			object: "chat.completion.chunk",
			created: 1_700_000_000,
			model: "deepseek-v4.1-flash",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
		})}`,
		"data: [DONE]",
		"",
	].join("\n\n");
}

async function startMockOpenAiServer(
	handler: (
		body: Record<string, unknown>,
		attempt: number,
	) => {
		readonly status: number;
		readonly contentType: string;
		readonly body: string;
	},
): Promise<{
	readonly baseUrl: string;
	readonly bodies: Record<string, unknown>[];
}> {
	const bodies: Record<string, unknown>[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const parsed = JSON.parse(
				Buffer.concat(chunks).toString("utf8"),
			) as Record<string, unknown>;
			bodies.push(parsed);
			const reply = handler(parsed, bodies.length);
			res.writeHead(reply.status, { "Content-Type": reply.contentType });
			res.end(reply.body);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(
		() => new Promise<void>((resolve) => server.close(() => resolve())),
	);
	const { port } = server.address() as AddressInfo;
	return { baseUrl: `http://127.0.0.1:${port}/v1`, bodies };
}

describe("P0 子系统修复（核心内核）", () => {
	it("OpenAI 兼容渠道在 reasoning:false 或 reasoning:'off' 时按模型关闭思考，并跳过官方端点与已有字段", async () => {
		const httpsOrigin = (host: string) =>
			["https", "://", host, "/v1"].join("");
		expect(isOfficialOpenAiBaseUrl(httpsOrigin("api.openai.com"))).toBe(true);
		expect(isOfficialOpenAiBaseUrl(httpsOrigin("demo.openai.azure.com"))).toBe(
			true,
		);
		expect(isOfficialOpenAiBaseUrl("https://example.com/v1")).toBe(false);

		expect(applyDisableThinkingToOpenAiPayload({ model: "m" })).toEqual({
			model: "m",
			enable_thinking: false,
		});
		for (const model of [
			"deepseek-v4-pro",
			"opencode-go/deepseek-v4.1-flash",
		]) {
			expect(applyDisableThinkingToOpenAiPayload({ model })).toEqual({
				model,
				thinking: { type: "disabled" },
			});
			expect(
				applyDisableThinkingToOpenAiPayload({
					model,
					thinking: { type: "enabled" },
				}),
			).toBeUndefined();
		}
		expect(
			applyDisableThinkingToOpenAiPayload({
				model: "m",
				thinking: { type: "disabled" },
			}),
		).toBeUndefined();
		expect(
			applyDisableThinkingToOpenAiPayload({
				model: "m",
				reasoning: { effort: "none" },
			}),
		).toBeUndefined();
		expect(
			isEnableThinkingRejectedError(
				400,
				"Unknown parameter: 'enable_thinking'",
			),
		).toBe(true);
		expect(
			isEnableThinkingRejectedError(401, "Invalid api key enable_thinking"),
		).toBe(false);
		expect(isEnableThinkingRejectedError(500, "Internal error")).toBe(false);

		const mock = await startMockOpenAiServer(() => ({
			status: 200,
			contentType: "text/event-stream",
			body: openAiSseBody("ok"),
		}));
		const channel = new PiLlmChannel({
			id: "sf",
			api: "openai-completions",
			baseUrl: mock.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
		});

		const s1 = channel.stream({
			model: {
				id: "deepseek-v4.1-flash",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi" }],
		});
		for await (const _ of s1) {
		}
		await s1.result();
		expect(mock.bodies[0]?.thinking).toEqual({ type: "disabled" });

		const s2 = channel.stream({
			model: {
				id: "deepseek-v4.1-flash",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: true,
			},
			messages: [{ role: "user", content: "hi" }],
			reasoning: "low",
		});
		for await (const _ of s2) {
		}
		await s2.result();
		expect(mock.bodies[1]?.thinking).toBeUndefined();

		const s3 = channel.stream({
			model: {
				id: "deepseek-v4.1-flash",
				contextWindow: 64_000,
				maxTokens: 4_096,
				reasoning: true,
			},
			messages: [{ role: "user", content: "hi" }],
			reasoning: "off",
		});
		for await (const _ of s3) {
		}
		await s3.result();
		expect(mock.bodies[2]?.thinking).toEqual({ type: "disabled" });
	});

	it("对拒收 enable_thinking 的严格厂商自动降级重试并记住跳过", async () => {
		const mock = await startMockOpenAiServer((body) => {
			if (body.enable_thinking !== undefined) {
				return {
					status: 400,
					contentType: "application/json",
					body: JSON.stringify({
						error: {
							message:
								"Unrecognized request argument supplied: enable_thinking",
							type: "invalid_request_error",
						},
					}),
				};
			}
			return {
				status: 200,
				contentType: "text/event-stream",
				body: openAiSseBody("fallback ok"),
			};
		});
		const channel = new PiLlmChannel({
			id: "strict-openai",
			api: "openai-completions",
			baseUrl: mock.baseUrl,
			apiKey: "sk-test",
			requestsPerMinute: 60,
			maxRetries: 0,
			retryBaseDelayMs: 50,
			timeoutMs: 10_000,
		});

		const s1 = channel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi" }],
		});
		for await (const _ of s1) {
		}
		const r1 = await s1.result();
		expect(r1.stopReason).toBe("stop");
		expect(r1.text).toBe("fallback ok");
		expect(mock.bodies).toHaveLength(2);
		expect(mock.bodies[0]?.enable_thinking).toBe(false);
		expect(mock.bodies[1]?.enable_thinking).toBeUndefined();

		// 后续请求不再发送 enable_thinking
		const s2 = channel.stream({
			model: {
				id: "gpt-4o-mini",
				contextWindow: 128_000,
				maxTokens: 4_096,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi again" }],
		});
		for await (const _ of s2) {
		}
		const r2 = await s2.result();
		expect(r2.stopReason).toBe("stop");
		expect(mock.bodies).toHaveLength(3);
		expect(mock.bodies[2]?.enable_thinking).toBeUndefined();
	});

	it("Worldsmith draft_upsert_entity 完整暴露 secrets Schema，且 forceNew 允许定稿后再建新故事", () => {
		const { store } = openTempStore();
		const session = createWorldsmithSession(store, { title: "雾港" });
		const tools = createWorldsmithTools(session.id, store, () => {});
		const upsert = tools.find((tool) => tool.name === "draft_upsert_entity");
		const props = upsert?.parameters.properties as Record<
			string,
			Record<string, unknown>
		>;
		const secretItems = props.secrets?.items as Record<string, unknown>;
		const secretProps = secretItems?.properties as Record<string, unknown>;
		expect(Object.keys(secretProps).sort()).toEqual([
			"fact",
			"id",
			"knownBy",
			"mistakenBeliefs",
			"unlockWhen",
		]);
		expect(secretItems?.required).toEqual(["id", "fact"]);
		expect(secretItems?.additionalProperties).toBe(false);

		// 按 Schema 写入秘密应一次校验通过
		const res = upsert?.execute?.({
			name: "陈默",
			secrets: [
				{
					id: "sec-1",
					fact: "他曾伪造过港务署通行证",
					knownBy: ["陈默"],
					mistakenBeliefs: { 林雪: "以为他是正式警探" },
					unlockWhen: "出示旧通行证时",
				},
			],
		});
		expect(String(res)).toContain('"ok":true');

		const first = materializeWorldsmithDraft(store, session.id, {
			title: "雾港一局",
		});
		const same = materializeWorldsmithDraft(store, session.id, {
			title: "雾港一局",
		});
		expect(same.story.id).toBe(first.story.id);

		updateWorldsmithSession(store, session.id, { title: "雾港二局" });
		const second = materializeWorldsmithDraft(store, session.id, {
			title: "雾港二局",
			forceNew: true,
		});
		expect(second.story.id).not.toBe(first.story.id);
		expect(store.getStory(first.story.id)?.title).toBe("雾港一局");
		expect(store.getStory(second.story.id)?.title).toBe("雾港二局");
	});

	it("propose_ledger_change 描述与路径 Schema 完整列出全部 10 个台账命名空间", () => {
		const { store } = openTempStore();
		const tools = createAssistantProposalTools({
			store,
			storyId: "s1",
			conversationId: "c1",
			permission: "confirm",
		});
		const tool = tools.find((t) => t.name === PROPOSE_LEDGER_CHANGE_TOOL_NAME);
		expect(tool).toBeDefined();
		const diffsProps = (
			tool?.parameters.properties as Record<string, Record<string, unknown>>
		).diffs;
		const itemProps = (
			diffsProps?.items as Record<
				string,
				Record<string, Record<string, unknown>>
			>
		).properties;
		const pathDesc = String(itemProps?.path?.description ?? "");
		for (const ns of LEDGER_NAMESPACES) {
			expect(tool?.description).toContain(ns);
			expect(pathDesc).toContain(ns);
		}
	});

	it("readNodeContextDetail 透传 TurnTrace.cache 全量诊断字段", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-cache", title: "缓存透传" });
		const u = store.appendNode({
			id: "u1",
			storyId: "s-cache",
			parentId: null,
			role: "user",
			raw: "开始",
		});
		const a = store.appendNode({
			id: "a1",
			storyId: "s-cache",
			parentId: u.id,
			role: "assistant",
			raw: "夜雨落下。",
		});
		const trace: TurnTrace = {
			storyId: "s-cache",
			nodeId: a.id,
			parentNodeId: u.id,
			templateId: "tpl",
			turnMode: "fast",
			profile: "native",
			createdAt: a.createdAt,
			context: { budgetTokens: 8000, totalTokens: 1200, entries: [] },
			llm: {
				role: "writer",
				model: "m1",
				channel: "c1",
				stopReason: "stop",
				finishReason: "stop",
				truncations: [],
				usage: {
					promptTokens: 1200,
					completionTokens: 80,
					totalTokens: 1280,
					reasoningTokens: 0,
					cachedTokens: 960,
				},
				attempts: 1,
				rounds: 1,
				cached: false,
			},
			cache: {
				hitTokens: 960,
				promptTokens: 1200,
				source: "channel",
				prefixStabilityRate: 0.92,
				prefixRebuildReason: "chapter_archive_roll",
				cachedTokensRate: 0.8,
				degraded: true,
				degradationReason: "原样模式中插",
				breakFloor: 4,
				coldPrefixHash: "abcd1234ef567890",
				prefixBytes: 4000,
				previousPrefixBytes: 3800,
				stablePrefixBytes: 3500,
				zoneTokens: {
					coldPrefix: 300,
					chapterArchives: 200,
					historyBlocks: 500,
					hotSuffix: 150,
					contract: 50,
				},
			},
			tools: {
				transport: "native",
				rounds: 0,
				maxRounds: 3,
				capped: false,
				calls: [],
				rejected: [],
			},
			structured: {
				mode: "text-tags",
				acceptedStateUpdates: 0,
				acceptedNotes: 0,
				issues: [],
			},
			timing: { firstTokenMs: 500, durationMs: 1200 },
			deep: null,
			run: null,
		};
		store.saveTurnTrace(trace);
		const detail = readNodeContextDetail(store, a.id);
		expect(detail?.cache).toEqual({
			hitTokens: 960,
			promptTokens: 1200,
			source: "channel",
			prefixStabilityRate: 0.92,
			prefixRebuildReason: "chapter_archive_roll",
			cachedTokensRate: 0.8,
			degraded: true,
			degradationReason: "原样模式中插",
			breakFloor: 4,
			coldPrefixHash: "abcd1234ef567890",
			prefixBytes: 4000,
			previousPrefixBytes: 3800,
			stablePrefixBytes: 3500,
			zoneTokens: {
				coldPrefix: 300,
				chapterArchives: 200,
				historyBlocks: 500,
				hotSuffix: 150,
				contract: 50,
			},
		});
	});
});
