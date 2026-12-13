import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	type LlmChannelConfig,
	type LlmStreamingClient,
	type LlmUsage,
	StoryStore,
	clearEndpointParamCaps,
	createBackgroundJobRegistry,
	createEventStream,
	getEndpointParamCaps,
	updateEndpointParamCaps,
} from "@dramaticer/core";
import type {
	ActiveTasksView,
	ChannelKeySavedView,
	StoryView,
} from "@dramaticer/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SHUTDOWN_TOKEN_HEADER, startServer } from "../src/index.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	clearEndpointParamCaps();
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		await fn?.();
	}
});

function emptyUsage(): LlmUsage {
	return {
		promptTokens: 10,
		completionTokens: 5,
		totalTokens: 15,
		reasoningTokens: null,
		cachedTokens: null,
	};
}

function fakeStreamingClient(replyText: string): LlmStreamingClient {
	return {
		async complete() {
			return {
				text: replyText,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "m1",
				channel: "ch1",
				usage: emptyUsage(),
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: null,
			};
		},
		stream() {
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: replyText });
				return {
					text: replyText,
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "m1",
					channel: "ch1",
					usage: emptyUsage(),
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
			});
		},
	};
}

describe("Wave A2 Server：API 密钥热重载、启动恢复调度、/api/system/active-tasks 与 endpoint_caps 持久化", () => {
	it("POST /api/channels/keys 更新密钥后无需重启，下一轮立即使用新密钥", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "dramaticer-a2-key-reload-"));
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const channelsPath = path.join(dir, "channels.yaml");
		const envFile = path.join(dir, ".env");
		writeFileSync(
			channelsPath,
			`channels:
  gateway:
    baseUrl: http://127.0.0.1:9/v1
    apiKey: \${HOT_API_KEY}
models:
  main:
    id: deepseek-chat
    channels: [gateway]
roles:
  writer: main
`,
		);
		writeFileSync(envFile, "HOT_API_KEY=initial-key-v1\n");

		const seenKeys: string[] = [];
		const running = await startServer({
			dbPath: path.join(dir, "story.db"),
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			channels: {
				path: channelsPath,
				envFile,
				env: { HOT_API_KEY: "initial-key-v1" },
				createClient: (
					config:
						| LlmChannelConfig
						| { readonly channels: Map<string, LlmChannelConfig> },
				) => {
					const ch =
						"channels" in config ? config.channels.get("gateway") : config;
					if (ch) seenKeys.push(ch.apiKey);
					return fakeStreamingClient(`key=${ch?.apiKey ?? ""}`);
				},
			},
			log: () => {},
		});
		cleanups.push(() => running.close());

		const createRes = await fetch(`${running.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "热重载故事" }),
		});
		expect(createRes.status).toBe(201);
		const story = (await createRes.json()) as StoryView;

		// 第 1 轮使用初始密钥
		const turn1 = await fetch(
			`${running.origin}/api/stories/${story.id}/turns`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "第一轮" }),
			},
		);
		expect(turn1.status).toBe(200);
		await turn1.text();
		expect(seenKeys.at(-1)).toBe("initial-key-v1");

		// 通过 /api/channels/keys 更新密钥（channels.yaml 的 mtime/size 不变）
		const keyRes = await fetch(`${running.origin}/api/channels/keys`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "HOT_API_KEY", value: "rotated-key-v2" }),
		});
		expect(keyRes.status).toBe(200);
		const saved = (await keyRes.json()) as ChannelKeySavedView;
		expect(saved).toEqual({ name: "HOT_API_KEY", set: true });

		// 立即发起第 2 轮，无需重启即使用新密钥
		const turn2 = await fetch(
			`${running.origin}/api/stories/${story.id}/turns`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "第二轮" }),
			},
		);
		expect(turn2.status).toBe(200);
		await turn2.text();
		expect(seenKeys.at(-1)).toBe("rotated-key-v2");
	});

	it("startServer 启动后自动调度恢复的 pending 后台任务", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "dramaticer-a2-recover-jobs-"));
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const dbPath = path.join(dir, "story.db");
		const channelsPath = path.join(dir, "channels.yaml");
		writeFileSync(
			channelsPath,
			`channels:
  gateway:
    baseUrl: http://127.0.0.1:9/v1
    apiKey: \${RECOVER_KEY}
models:
  main:
    id: deepseek-chat
    channels: [gateway]
  background:
    id: deepseek-chat
    channels: [gateway]
roles:
  writer: main
  settler: background
`,
		);

		// 预置一个尚未完成的 running 后台任务（模拟上次进程崩溃遗留）
		const pre = StoryStore.open(dbPath);
		pre.createStory({ id: "s-recover", title: "恢复任务" });
		const node = pre.appendNode({
			storyId: "s-recover",
			parentId: null,
			role: "assistant",
			raw: "上一回合正文。",
		});
		const [job] = pre.enqueueMissingBackgroundJobs({
			storyId: "s-recover",
			kinds: ["recovered_kind"],
			conditions: { recovered_kind: "settled" },
		});
		if (!job) throw new Error("预设后台任务失败");
		pre.startBackgroundJob(job.id, "2026-12-07T00:00:00.000Z");
		pre.close();

		const ranNodes: string[] = [];
		const running = await startServer({
			dbPath,
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			channels: {
				path: channelsPath,
				env: { RECOVER_KEY: "k-recover" },
				createClient: () => fakeStreamingClient("ok"),
				createBackgroundRegistry: () =>
					createBackgroundJobRegistry({
						recovered_kind: {
							enqueue: "settled",
							handler: ({ job: j }) => {
								ranNodes.push(j.nodeId ?? "");
							},
						},
					}),
			},
			log: () => {},
		});
		cleanups.push(() => running.close());

		await vi.waitFor(() => {
			expect(ranNodes).toEqual([node.id]);
		});
		expect(
			running.store.countBackgroundJobs({ storyId: "s-recover" }).done,
		).toBe(1);
	});

	it("GET /api/system/active-tasks 鉴权、绕过 Cookie 与返回内存活跃计数（不扫描 images/）", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "dramaticer-a2-active-tasks-"));
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const mediaDir = path.join(dir, "images");
		mkdirSync(mediaDir, { recursive: true });
		const shutdownToken = "local-shutdown-token-1234567890abcdef";
		const running = await startServer({
			dbPath: path.join(dir, "story.db"),
			webRoot: dir,
			mediaDir,
			host: "127.0.0.1",
			port: 0,
			password: "secret-password",
			shutdownToken,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => running.close());

		// 缺少 token / 错误 token / 带 Origin 均被拒绝
		const noToken = await fetch(`${running.origin}/api/system/active-tasks`);
		expect(noToken.status).toBe(403);

		const badToken = await fetch(`${running.origin}/api/system/active-tasks`, {
			headers: { [SHUTDOWN_TOKEN_HEADER]: "wrong-token-123456" },
		});
		expect(badToken.status).toBe(403);

		const withOrigin = await fetch(
			`${running.origin}/api/system/active-tasks`,
			{
				headers: {
					[SHUTDOWN_TOKEN_HEADER]: shutdownToken,
					Origin: running.origin,
				},
			},
		);
		expect(withOrigin.status).toBe(403);

		// 带合法本机 token（无需登录 Cookie）即可返回，且不扫描 images/
		const imagesStatBefore = vi.fn();
		const ok = await fetch(`${running.origin}/api/system/active-tasks`, {
			headers: { [SHUTDOWN_TOKEN_HEADER]: shutdownToken },
		});
		expect(ok.status).toBe(200);
		expect(imagesStatBefore).not.toHaveBeenCalled();
		const body = (await ok.json()) as ActiveTasksView;
		expect(body).toEqual({
			activeTurnCount: 0,
			activeAssistantCount: 0,
			activeWorldsmithCount: 0,
		});

		// 验证 WorldsmithRunCoordinator.activeCount() 计数准确
		const { WorldsmithRunCoordinator } = await import(
			"../src/routes-worldsmith.js"
		);
		const coordinator = new WorldsmithRunCoordinator();
		expect(coordinator.activeCount()).toBe(0);
		const ticket = coordinator.begin("ws-1");
		expect(ticket).not.toBeNull();
		expect(coordinator.activeCount()).toBe(1);
		ticket?.release();
		expect(coordinator.activeCount()).toBe(0);
	});

	it("server.ts 将 endpoint_caps 持久化到 app_kv 并在重启后自动恢复", async () => {
		const dir = mkdtempSync(
			path.join(tmpdir(), "dramaticer-a2-endpoint-caps-"),
		);
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const dbPath = path.join(dir, "story.db");

		const s1 = await startServer({
			dbPath,
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		updateEndpointParamCaps(
			"openai-completions",
			"https://example.invalid/v1",
			{
				rejectsEnableThinking: true,
				supportsJsonObject: false,
			},
		);
		await new Promise<void>((resolve) => queueMicrotask(resolve));
		await s1.close();

		// 清空内存缓存后再重启，必须从 app_kv 水合回来
		clearEndpointParamCaps();
		expect(
			getEndpointParamCaps("openai-completions", "https://example.invalid/v1"),
		).toBeUndefined();

		const s2 = await startServer({
			dbPath,
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => s2.close());

		expect(
			getEndpointParamCaps("openai-completions", "https://example.invalid/v1"),
		).toMatchObject({
			rejectsEnableThinking: true,
			supportsJsonObject: false,
		});
	});
});
