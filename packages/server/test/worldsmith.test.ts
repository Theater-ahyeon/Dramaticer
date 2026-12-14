import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmCallOptions,
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	type LlmToolCall,
	StoryStore,
	importStoryPack,
	readStorySkills,
} from "@dramaticer/core";
import type {
	DeleteStorySkillResponse,
	ImportStoryResult,
	ParseWorldsmithSkillResponse,
	StorySkillMutationResponse,
	StorySkillsListResponse,
	StoryView,
	WorldCodexView,
	WorldsmithCancelResponse,
	WorldsmithDeleteResponse,
	WorldsmithFinalizeResult,
	WorldsmithSessionListResponse,
	WorldsmithSessionView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-worldsmith-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function fakeConfig(modelId = "fake-worldsmith"): LlmChannelsConfig {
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
					id: modelId,
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: false,
					enabled: true,
					channels: ["fake"],
					fallback: null,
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

function writeChannelsConfig(dir: string): string {
	const path = join(dir, "channels.yaml");
	writeFileSync(path, "channels: {}\nmodels: {}\nroles: {}\n");
	return path;
}

class ScriptedClient implements LlmStreamingClient {
	readonly #replies: readonly {
		readonly text: string;
		readonly toolCalls?: readonly LlmToolCall[];
		readonly hangAfterText?: boolean;
	}[];
	#idx = 0;

	constructor(
		replies: readonly {
			readonly text: string;
			readonly toolCalls?: readonly LlmToolCall[];
			readonly hangAfterText?: boolean;
		}[],
	) {
		this.#replies = replies;
	}

	async complete(): Promise<LlmResult> {
		throw new Error("unexpected complete call");
	}

	stream(request: LlmRequest, _options?: LlmCallOptions): LlmStream {
		const reply = this.#replies[this.#idx++];
		if (!reply) throw new Error("missing scripted reply");
		const events: LlmStreamEvent[] = reply.text
			? [{ type: "text_delta", delta: reply.text }]
			: [];
		const result: LlmResult = {
			text: reply.text,
			reasoning: "",
			toolCalls: reply.toolCalls ?? [],
			finishReason: (reply.toolCalls ?? []).length > 0 ? "tool_calls" : "stop",
			stopReason: (reply.toolCalls ?? []).length > 0 ? "toolUse" : "stop",
			model: "fake-worldsmith",
			channel: "fake",
			usage: {
				promptTokens: 10,
				completionTokens: 10,
				totalTokens: 20,
				reasoningTokens: 0,
				cachedTokens: 0,
			},
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: null,
		};
		let pos = 0;
		const stream: LlmStream & AsyncIterator<LlmStreamEvent> = {
			[Symbol.asyncIterator]() {
				return stream;
			},
			async next(): Promise<IteratorResult<LlmStreamEvent>> {
				const signal = request.signal;
				if (signal?.aborted) throw signal.reason;
				if (pos < events.length) {
					return { done: false, value: events[pos++] as LlmStreamEvent };
				}
				if (reply.hangAfterText) {
					if (!signal) throw new Error("missing signal");
					const deferred = Promise.withResolvers<never>();
					signal.addEventListener(
						"abort",
						() => deferred.reject(signal.reason),
						{
							once: true,
						},
					);
					await deferred.promise;
				}
				return { done: true, value: undefined };
			},
			async result(): Promise<LlmResult> {
				return result;
			},
		};
		return stream;
	}
}

async function startTestServer(
	client: LlmStreamingClient,
	existingDbPath?: string,
): Promise<{ running: RunningServer; dbPath: string }> {
	const dir = tempDir();
	const dbPath = existingDbPath ?? join(dir, "story.db");
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>App</title>",
	);
	const running = await startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		heartbeatMs: 20,
		channels: {
			path: writeChannelsConfig(dir),
			env: { FAKE_KEY: "sk-test" },
			load: async () => fakeConfig(),
			createClient: () => client,
		},
	});
	onTestFinished(() => running.close());
	return { running, dbPath };
}

function parseSseFrames(raw: string): { event?: string; data?: unknown }[] {
	return raw
		.split("\n\n")
		.filter((b) => b.trim().length > 0)
		.map((block) => {
			let event: string | undefined;
			const dataLines: string[] = [];
			for (const line of block.split("\n")) {
				if (line.startsWith("event: ")) event = line.slice(7);
				if (line.startsWith("data: ")) dataLines.push(line.slice(6));
			}
			return {
				event,
				data:
					dataLines.length > 0 ? JSON.parse(dataLines.join("\n")) : undefined,
			};
		});
}

describe("worldsmith 与故事技能服务端路由", () => {
	it("支持 /api/stories/:id/plugins/skills CRUD 与角色卡内建 skill 插件安装", async () => {
		const { running } = await startTestServer(new ScriptedClient([]));
		const createRes = await fetch(`${running.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "技能路由故事" }),
		});
		expect(createRes.status).toBe(201);
		const story = (await createRes.json()) as StoryView;

		const installRes = await fetch(
			`${running.origin}/api/stories/${story.id}/plugins/skills`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					markdown: [
						"---",
						"name: route-auditor",
						"description: 路由安装审计规则",
						"audience: auditor",
						"bannedWords: [禁止测试词]",
						"---",
						"禁止测试内容",
					].join("\n"),
				}),
			},
		);
		expect(installRes.status).toBe(201);
		const installed = (await installRes.json()) as StorySkillMutationResponse;
		expect(installed.skill.id).toBe("skill.route-auditor");
		expect(installed.skill.audience).toBe("auditor");
		expect(installed.skill.bannedWords).toEqual(["禁止测试词"]);

		const patchRes = await fetch(
			`${running.origin}/api/stories/${story.id}/plugins/skills/skill.route-auditor`,
			{
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: false, audience: "both" }),
			},
		);
		expect(patchRes.status).toBe(200);
		const patched = (await patchRes.json()) as StorySkillMutationResponse;
		expect(patched.skill.enabled).toBe(false);
		expect(patched.skill.audience).toBe("both");

		const listRes = await fetch(
			`${running.origin}/api/stories/${story.id}/plugins/skills`,
		);
		expect(listRes.status).toBe(200);
		const listed = (await listRes.json()) as StorySkillsListResponse;
		expect(listed.skills).toHaveLength(1);

		const delRes = await fetch(
			`${running.origin}/api/stories/${story.id}/plugins/skills/skill.route-auditor`,
			{ method: "DELETE" },
		);
		expect(delRes.status).toBe(200);
		const deleted = (await delRes.json()) as DeleteStorySkillResponse;
		expect(deleted.deleted).toBe(true);

		// 通过角色卡导入携带 skill 插件
		const card = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "携技能角色卡",
				description: "测试卡",
				first_mes: "初见你好。",
				extensions: {
					dramaticer: {
						plugins: [
							{
								format: "dramaticer.plugin",
								formatVersion: 1,
								name: "card-skill",
								version: "1.0.0",
								kind: "skill",
								payload: {
									name: "卡内审计规范",
									description: "角色卡附带",
									audience: "auditor",
									bannedWords: ["卡内违禁词"],
									content: "Keep character voice consistent.",
								},
							},
						],
					},
				},
			},
		};
		const cardImportRes = await fetch(
			`${running.origin}/api/stories/from-card`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					card: { format: "json", data: JSON.stringify(card) },
				}),
			},
		);
		expect(cardImportRes.status).toBe(201);
		const imported = (await cardImportRes.json()) as ImportStoryResult;
		const cardSkillsRes = await fetch(
			`${running.origin}/api/stories/${imported.story.id}/plugins/skills`,
		);
		const cardSkills = (await cardSkillsRes.json()) as StorySkillsListResponse;
		expect(cardSkills.skills.map((s) => s.id)).toContain("card-skill");
		expect(cardSkills.skills[0]?.source).toBe("card");
	});

	it("跑通 worldsmith 会话 CRUD、SSE 对话、导出 .dramaticer.zip 与定稿开局", async () => {
		const client = new ScriptedClient([
			{
				text: "",
				toolCalls: [
					{
						id: "ws-1",
						name: "draft_set_story_meta",
						arguments: {
							title: "钟楼谜局",
							summary: "冬夜钟楼停摆后的悬疑剧。",
							openingGreeting: "午夜钟声在第十一下骤然停顿。",
						},
					},
					{
						id: "ws-2",
						name: "draft_upsert_world_axiom",
						arguments: {
							key: "bell-law",
							title: "钟声即时间",
							content: "钟楼停摆期间全城无法入眠。",
							enabled: true,
						},
					},
					{
						id: "ws-3",
						name: "draft_upsert_skill",
						arguments: {
							id: "clock-audit",
							name: "钟楼防出戏规则",
							description: "禁词与基调审计",
							audience: "auditor",
							bannedWords: ["智能手机"],
							content: "严禁现代电子设备描述。",
							enabled: true,
						},
					},
				],
			},
			{ text: "《钟楼谜局》草案已更新。" },
		]);

		const { running } = await startTestServer(client);
		const createRes = await fetch(`${running.origin}/api/worldsmith/sessions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "新建构思" }),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as WorldsmithSessionView;

		const listRes = await fetch(`${running.origin}/api/worldsmith/sessions`);
		const listed = (await listRes.json()) as WorldsmithSessionListResponse;
		expect(listed.sessions.map((s) => s.id)).toContain(created.id);

		const sseRes = await fetch(
			`${running.origin}/api/worldsmith/sessions/${created.id}/turns`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "设定一个停摆钟楼的悬疑世界。" }),
			},
		);
		expect(sseRes.status).toBe(200);
		const frames = parseSseFrames(await sseRes.text());
		expect(frames.some((f) => f.event === "draft_updated")).toBe(true);
		expect(frames.some((f) => f.event === "done")).toBe(true);

		// 导出故事包（未定稿前）
		const exportRes = await fetch(
			`${running.origin}/api/worldsmith/sessions/${created.id}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		expect(exportRes.headers.get("content-type")).toBe("application/zip");
		const packBytes = new Uint8Array(await exportRes.arrayBuffer());
		const memStore = StoryStore.open(":memory:");
		try {
			const restoredPack = importStoryPack(memStore, packBytes, {
				imagesMediaDir: "",
			});
			expect(restoredPack.title).toBe("钟楼谜局");
			expect(
				readStorySkills(memStore, restoredPack.storyId).map((s) => s.id),
			).toContain("clock-audit");
		} finally {
			memStore.close();
		}

		// 定稿创建故事
		const finalizeRes = await fetch(
			`${running.origin}/api/worldsmith/sessions/${created.id}/finalize`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			},
		);
		expect(finalizeRes.status).toBe(201);
		const finalized = (await finalizeRes.json()) as WorldsmithFinalizeResult;
		expect(finalized.story.title).toBe("钟楼谜局");
		expect(finalized.story.headNodeId).not.toBeNull();

		const codexRes = await fetch(
			`${running.origin}/api/stories/${finalized.story.id}/codex`,
		);
		const codex = (await codexRes.json()) as WorldCodexView;
		expect(codex.axioms.map((a) => a.title)).toContain("钟声即时间");

		const skillsRes = await fetch(
			`${running.origin}/api/stories/${finalized.story.id}/plugins/skills`,
		);
		const skillsBody = (await skillsRes.json()) as StorySkillsListResponse;
		expect(skillsBody.skills.map((s) => s.id)).toContain("clock-audit");

		// 删除临时构思会话
		const delRes = await fetch(
			`${running.origin}/api/worldsmith/sessions/${created.id}`,
			{ method: "DELETE" },
		);
		const delBody = (await delRes.json()) as WorldsmithDeleteResponse;
		expect(delBody.deleted).toBe(true);
	});

	it("支持 SSE 运行中取消并能正确处理服务重启中断状态", async () => {
		const hangingClient = new ScriptedClient([
			{ text: "正在生成一半……", hangAfterText: true },
		]);
		const dir = tempDir();
		const dbPath = join(dir, "restart.db");
		const { running } = await startTestServer(hangingClient, dbPath);

		const created = (await (
			await fetch(`${running.origin}/api/worldsmith/sessions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "中断测试" }),
			})
		).json()) as WorldsmithSessionView;

		const turnPromise = fetch(
			`${running.origin}/api/worldsmith/sessions/${created.id}/turns`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "开始构思" }),
			},
		);

		// 等状态变成 running 后发起取消
		for (let i = 0; i < 40; i++) {
			const check = (await (
				await fetch(`${running.origin}/api/worldsmith/sessions/${created.id}`)
			).json()) as WorldsmithSessionView;
			if (check.status === "running") break;
			await new Promise((r) => setTimeout(r, 20));
		}

		const cancelRes = await fetch(
			`${running.origin}/api/worldsmith/sessions/${created.id}/cancel`,
			{ method: "POST" },
		);
		expect(cancelRes.status).toBe(200);
		const cancelBody = (await cancelRes.json()) as WorldsmithCancelResponse;
		expect(cancelBody.cancelled).toBe(true);
		expect(cancelBody.session.status).toBe("interrupted");

		const sseRes = await turnPromise;
		await sseRes.text();
		const afterCancel = (await (
			await fetch(`${running.origin}/api/worldsmith/sessions/${created.id}`)
		).json()) as WorldsmithSessionView;
		expect(afterCancel.status).toBe("interrupted");
	});

	it("POST /api/worldsmith/parse-skill 复用核心 YAML 解析并保留 id、enabled、多行描述与带逗号禁词", async () => {
		const { running } = await startTestServer(new ScriptedClient([]));
		const res = await fetch(`${running.origin}/api/worldsmith/parse-skill`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				fallbackName: "fallback.md",
				markdown: [
					"---",
					"id: custom-client-id",
					"name: _my_skill",
					"description: |",
					"  多行描述内容",
					"audience: auditor",
					'bannedWords: ["甲,乙", "丙"]',
					"enabled: false",
					"---",
					"规则正文内容。",
				].join("\n"),
			}),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as ParseWorldsmithSkillResponse;
		expect(body.skill).toEqual({
			id: "custom-client-id",
			name: "_my_skill",
			description: "多行描述内容",
			audience: "auditor",
			bannedWords: ["甲,乙", "丙"],
			content: "规则正文内容。",
			enabled: false,
		});

		const slugRes = await fetch(
			`${running.origin}/api/worldsmith/parse-skill`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					markdown: [
						"---",
						"name: _my_skill",
						"description: 去前导下划线",
						"---",
						"正文",
					].join("\n"),
				}),
			},
		);
		expect(slugRes.status).toBe(200);
		const slugBody = (await slugRes.json()) as ParseWorldsmithSkillResponse;
		expect(slugBody.skill.id).toBe("skill.my_skill");

		const badRes = await fetch(`${running.origin}/api/worldsmith/parse-skill`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ markdown: "   " }),
		});
		expect(badRes.status).toBe(400);
	});
});
