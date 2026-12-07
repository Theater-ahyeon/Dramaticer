import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	createBackgroundJobRegistry,
	createEventStream,
} from "@dramaticer/core";
import type {
	BackgroundReplayResult,
	ImportChatResult,
	MemoryRecomputeWikiResult,
	StoryJobsView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const CHANNELS_YAML = `channels:
  gateway:
    baseUrl: \${TEST_URL}
    apiKey: \${TEST_KEY}
models:
  main:
    id: fake-writer
    channels: [gateway]
  background:
    id: fake-bg
    channels: [gateway]
roles:
  writer: main
  settler: background
`;

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-chat-backfill-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startBackfillServer(
	client?: LlmStreamingClient,
): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>app</title>",
	);
	const channelsFile = join(dir, "channels.yaml");
	if (client !== undefined) {
		writeFileSync(channelsFile, CHANNELS_YAML);
	}
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		...(client === undefined
			? {}
			: {
					channels: {
						path: channelsFile,
						env: {
							TEST_KEY: "test-key",
							TEST_URL: "http://127.0.0.1:9/v1",
						},
						createClient: () => client,
						createBackgroundRegistry: () => createBackgroundJobRegistry([]),
					},
				}),
	});
	onTestFinished(() => running.close());
	return running;
}

function makeStubClient(
	onComplete: (req: LlmRequest) => LlmResult,
): LlmStreamingClient {
	return {
		async complete(request) {
			return onComplete(request);
		},
		stream() {
			return createEventStream(async () => ({
				text: "",
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-writer",
				channel: "gateway",
				usage: {
					promptTokens: 1,
					completionTokens: 1,
					totalTokens: 2,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: null,
			}));
		},
	};
}

describe("老存档 .jsonl 导入与一键补建记忆与百科（守 I11 豁免预算）", () => {
	it("导入 .jsonl 不自动触发 LLM 后台调用，点击补建后回填事件/百科且不占用常规 2N 间隙预算", async () => {
		const completeCalls: LlmRequest[] = [];
		const client = makeStubClient((req) => {
			completeCalls.push(req);
			const userText = req.messages
				.filter((m) => m.role === "user")
				.map((m) => m.content)
				.join("\n");
			const isSecondFloor = userText.includes("玉佩");
			return {
				text: JSON.stringify({
					beat: isSecondFloor ? "线索揭示" : "山门初见",
					present: ["云裳", "旅人"],
					sceneEnds: false,
					states: [
						{
							path: ["characters", "云裳", "location"],
							op: "set",
							value: isSecondFloor ? "青云阁" : "山门外",
							confidence: 0.95,
							sourceQuote: isSecondFloor
								? "云裳在青云阁取出了那枚青玉佩。"
								: "云裳立在山门外迎着寒风等候。",
						},
					],
					events: [
						{
							text: isSecondFloor
								? "云裳在青云阁出示了青玉佩"
								: "云裳在山门外迎接了旅人",
							participants: ["云裳", "旅人"],
							knowers: ["*"],
							importance: 0.8,
							quote: isSecondFloor
								? "云裳在青云阁取出了那枚青玉佩。"
								: "云裳立在山门外迎着寒风等候。",
						},
					],
				}),
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-bg",
				channel: "gateway",
				usage: {
					promptTokens: 40,
					completionTokens: 30,
					totalTokens: 70,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: { text: "{}", reasoning: "" },
			};
		});

		const running = await startBackfillServer(client);
		// 含末尾多余空行 + 2 个助手楼层 + 1 个玩家楼层 + 1 个 OOC 导演指令楼层
		const chatJsonl = `${[
			JSON.stringify({ user_name: "旅人", character_name: "云裳" }),
			JSON.stringify({
				name: "云裳",
				is_user: false,
				mes: "山门外的雪还未停，云裳立在山门外迎着寒风等候。长剑未出鞘，却已隐隐透出寒意。",
			}),
			JSON.stringify({
				name: "旅人",
				is_user: true,
				mes: "我拱手行礼，请她带路前往青云阁。",
			}),
			JSON.stringify({
				name: "System",
				is_user: false,
				is_system: true,
				mes: "下一段放慢节奏",
				extra: { dramaticer: { turnKind: "director_cue" } },
			}),
			JSON.stringify({
				name: "云裳",
				is_user: false,
				mes: "两人步入内殿之后，云裳在青云阁取出了那枚青玉佩。玉佩在灯火下泛着微光。",
			}),
		].join("\n")}\n\n`;

		const importRes = await fetch(`${running.origin}/api/stories/from-chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ content: chatJsonl }),
		});
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportChatResult;
		expect(imported.story.title).toBe("云裳");
		expect(imported.mainPathNodeIds).toHaveLength(4);

		// 1. 导入完成瞬间必须零 LLM 自动花钱、零待执行任务，并已预置主角实体供百科汇编。
		expect(completeCalls).toHaveLength(0);
		expect(
			running.store.findEntityByName(imported.story.id, "云裳"),
		).not.toBeNull();

		const jobsBeforeRes = await fetch(
			`${running.origin}/api/stories/${imported.story.id}/jobs`,
		);
		expect(jobsBeforeRes.status).toBe(200);
		const jobsBefore = (await jobsBeforeRes.json()) as StoryJobsView;
		expect(jobsBefore.counts.pending).toBe(0);
		expect(jobsBefore.counts.done).toBe(0);
		expect(jobsBefore.budget?.regularUsed).toBe(0);

		// 2. 玩家点击「补建记忆与百科」：触发全路径 LLM 重放 + 确定性重算百科。
		const startNodeId = imported.mainPathNodeIds[0];
		expect(startNodeId).toBeDefined();
		const replayRes = await fetch(
			`${running.origin}/api/stories/${imported.story.id}/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ startNodeId, mode: "llm" }),
			},
		);
		expect(replayRes.status).toBe(200);
		const replay = (await replayRes.json()) as BackgroundReplayResult;
		expect(replay.status).toBe("committed");
		expect(replay.recomputedNodes).toBe(4);
		// 仅对 2 个助手楼层发起调用，跳过玩家与 OOC 楼层。
		expect(completeCalls).toHaveLength(2);

		const wikiRes = await fetch(
			`${running.origin}/api/stories/${imported.story.id}/memory/wiki/recompute`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			},
		);
		expect(wikiRes.status).toBe(200);
		const wiki = (await wikiRes.json()) as MemoryRecomputeWikiResult;
		expect(wiki.ok).toBe(true);
		const yunshangPage = wiki.pages.find((p) => p.name === "云裳");
		expect(yunshangPage).toBeDefined();
		expect(
			yunshangPage?.sections.some((sec) =>
				sec.statements.some((st) => st.text.includes("青玉佩")),
			),
		).toBe(true);

		// 3. 核验 I11 预算隔离：回填消耗全部记入豁免配额，不占用常规 2N 间隙预算。
		const jobsAfterRes = await fetch(
			`${running.origin}/api/stories/${imported.story.id}/jobs`,
		);
		expect(jobsAfterRes.status).toBe(200);
		const jobsAfter = (await jobsAfterRes.json()) as StoryJobsView;
		expect(jobsAfter.calls?.perFloor).toBe(0);
		expect(jobsAfter.budget?.regularUsed).toBe(0);
		expect(jobsAfter.budget?.remainingRegular).toBe(
			jobsAfter.budget?.regularLimit,
		);
		expect(jobsAfter.budget?.exemptUsed.replay).toBe(2);
		expect(jobsAfter.budget?.exemptUsed.total).toBe(2);
	});

	it("未配置后台模型时请求补建返回 400 明确提示，且占位角色名不创建垃圾实体", async () => {
		const running = await startBackfillServer();
		const chatJsonl = [
			JSON.stringify({ character_name: "unused" }),
			JSON.stringify({
				name: "NPC",
				is_user: false,
				mes: "旧存档里的一句开场白。",
			}),
		].join("\n");

		const importRes = await fetch(`${running.origin}/api/stories/from-chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ content: chatJsonl }),
		});
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportChatResult;
		expect(imported.story.title).toBe("导入的聊天");
		expect(running.store.listEntities(imported.story.id)).toHaveLength(0);

		const replayRes = await fetch(
			`${running.origin}/api/stories/${imported.story.id}/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					startNodeId: imported.mainPathNodeIds[0],
					mode: "llm",
				}),
			},
		);
		expect(replayRes.status).toBe(400);
		const body = (await replayRes.json()) as { error?: { message?: string } };
		expect(body.error?.message).toContain("没有可用的后台模型");
	});
});
