import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TurnTrace, readBackupArchive } from "@dramaticer/core";
import type {
	DiagnosticsBundleView,
	UsageStatsView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";
import { sanitizeDiagnosticsText } from "../src/routes-diagnostics.js";

const TINY_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2]);
const TINY_JPG = new Uint8Array([
	0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70,
]);

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-export-diag-"));
	onTestFinished(() =>
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		}),
	);
	return dir;
}

function makeTrace(input: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly createdAt: string;
	readonly model: string;
	readonly channel: string | null;
	readonly turnMode: "fast" | "deep";
	readonly plan?: boolean;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number | null;
	readonly firstTokenMs: number | null;
	readonly durationMs: number;
}): TurnTrace {
	return {
		storyId: input.storyId,
		nodeId: input.nodeId,
		parentNodeId: input.parentNodeId,
		templateId: "default",
		turnMode: input.turnMode,
		...(input.plan
			? {
					plan: {
						prepared: true,
						schedule: ["outline", "write"],
						phases: [],
					},
				}
			: {}),
		profile: "native",
		createdAt: input.createdAt,
		context: {
			budgetTokens: 8000,
			totalTokens: input.promptTokens,
			entries: [],
		},
		llm: {
			role: "writer",
			model: input.model,
			channel: input.channel,
			stopReason: "stop",
			finishReason: "stop",
			truncations: [],
			usage: {
				promptTokens: input.promptTokens,
				completionTokens: input.completionTokens,
				totalTokens: input.promptTokens + input.completionTokens,
				reasoningTokens: null,
				cachedTokens: input.cachedTokens,
			},
			attempts: 1,
			rounds: 1,
			cached: input.cachedTokens !== null && input.cachedTokens > 0,
		},
		cache: {
			hitTokens: input.cachedTokens,
			promptTokens: input.promptTokens,
			source: input.cachedTokens === null ? "none" : "channel",
			cachedTokensRate:
				input.cachedTokens !== null && input.promptTokens > 0
					? input.cachedTokens / input.promptTokens
					: null,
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
		timing: {
			firstTokenMs: input.firstTokenMs,
			durationMs: input.durationMs,
		},
		deep: null,
		run: null,
	};
}

describe("多格式小说导出路由（GET /api/stories/:id/export-file）", () => {
	it("支持导出 TXT / 图文 Markdown ZIP / 标准 EPUB 3.0，并安全过滤越界图片路径", async () => {
		const dir = tempDir();
		const mediaDir = join(dir, "images");
		mkdirSync(join(mediaDir, "story-media", "s1"), { recursive: true });
		writeFileSync(join(mediaDir, "story-media", "s1", "cover.png"), TINY_PNG);
		writeFileSync(join(mediaDir, "ill-01.jpg"), TINY_JPG);
		writeFileSync(join(dir, "outside-secret.jpg"), TINY_JPG);

		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			images: { path: join(dir, "images.yaml"), mediaDir },
			log: () => {},
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({
			id: "story-export-1",
			title: "雾港手记",
		});
		running.store.insertStoryMedia(story.id, {
			slot: "cover",
			name: "cover",
			fileName: "story-media/s1/cover.png",
			mediaType: "image/png",
			byteSize: TINY_PNG.byteLength,
		});
		const u1 = running.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "我走上石阶。",
		});
		const a1 = running.store.appendNode({
			storyId: story.id,
			parentId: u1.id,
			role: "assistant",
			raw: "<thinking>隐藏构思</thinking>海风吹过石阶。\n\n灯塔亮了起来。",
		});

		// 写入一张合法插图和一张企图路径穿越的非法记录
		const nowIso = "2026-12-06T09:00:00.000Z";
		running.store.extensionDb
			.prepare(
				`INSERT INTO image_workflows (id, kind, name, provider, payload, slots, created_at, updated_at)
				VALUES ('wf-1', 'novelai', 'default', 'mock', '{}', '{}', ?, ?)`,
			)
			.run(nowIso, nowIso);
		running.store.extensionDb
			.prepare(
				`INSERT INTO node_images
					(id, story_id, node_id, ordinal, status, request, workflow_id, attempts, file_name, media_type, insert_after_paragraph, title, created_at, updated_at)
				VALUES
					('img-ok', ?, ?, 0, 'done', '{}', 'wf-1', 1, 'ill-01.jpg', 'image/jpeg', 1, '海风灯塔', ?, ?),
					('img-bad', ?, ?, 1, 'done', '{}', 'wf-1', 1, '../outside-secret.jpg', 'image/jpeg', 1, '越界图', ?, ?)`,
			)
			.run(story.id, a1.id, nowIso, nowIso, story.id, a1.id, nowIso, nowIso);

		// 1. TXT
		const txtRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-file?format=txt`,
		);
		expect(txtRes.status).toBe(200);
		expect(txtRes.headers.get("content-type")).toContain("text/plain");
		expect(txtRes.headers.get("content-disposition")).toContain(".txt");
		const txtBody = await txtRes.text();
		expect(txtBody).toContain("雾港手记");
		expect(txtBody).toContain("海风吹过石阶。");
		expect(txtBody).not.toContain("隐藏构思");

		// 2. includeUser=false
		const noUserRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-file?format=txt&includeUser=false`,
		);
		expect(noUserRes.status).toBe(200);
		expect(await noUserRes.text()).not.toContain("我走上石阶。");

		// 3. MD-ZIP（含封面与合法插图，且跳过越界图片）
		const zipRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-file?format=md-zip`,
		);
		expect(zipRes.status).toBe(200);
		const zipFiles = readBackupArchive(
			new Uint8Array(await zipRes.arrayBuffer()),
		);
		expect(Object.keys(zipFiles).sort()).toEqual([
			"images/cover.png",
			"images/img-001.jpg",
			"story.md",
		]);
		const mdText = new TextDecoder().decode(
			zipFiles["story.md"] ?? new Uint8Array(),
		);
		expect(mdText).toContain("![海风灯塔](images/img-001.jpg)");
		expect(mdText).not.toContain("越界图");

		// 4. EPUB 3.0
		const epubRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-file?format=epub`,
		);
		expect(epubRes.status).toBe(200);
		expect(epubRes.headers.get("content-type")).toBe("application/epub+zip");
		const epubBytes = new Uint8Array(await epubRes.arrayBuffer());
		expect(epubBytes[8]).toBe(0);
		expect(epubBytes[9]).toBe(0);
		const epubFiles = readBackupArchive(epubBytes);
		expect(
			new TextDecoder().decode(epubFiles.mimetype ?? new Uint8Array()),
		).toBe("application/epub+zip");
		expect(epubFiles["OEBPS/images/cover.png"]).toEqual(TINY_PNG);
		expect(epubFiles["OEBPS/images/img-001.jpg"]).toEqual(TINY_JPG);
		expect(epubFiles["OEBPS/images/img-002.jpg"]).toBeUndefined();

		// 5. 非法格式返回 400
		const badRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-file?format=docx`,
		);
		expect(badRes.status).toBe(400);
	});
});

describe("用量统计与 I2 脱敏诊断包路由", () => {
	it("GET /api/stats/usage 精确聚合 30 天按日/按模型/按写法用量、缓存命中率与速度指标", async () => {
		const dir = tempDir();
		const fixedNow = Date.parse("2026-12-06T12:00:00.000Z");
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			now: () => fixedNow,
			log: () => {},
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({
			id: "story-stats-1",
			title: "统计测试故事",
		});
		const n1 = running.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "一",
			createdAt: "2026-12-05T10:00:00.000Z",
		});
		const n2 = running.store.appendNode({
			storyId: story.id,
			parentId: n1.id,
			role: "assistant",
			raw: "二",
			createdAt: "2026-12-06T10:00:00.000Z",
		});
		const n3 = running.store.appendNode({
			storyId: story.id,
			parentId: n2.id,
			role: "assistant",
			raw: "三",
			createdAt: "2026-12-06T11:00:00.000Z",
		});
		const nOld = running.store.appendNode({
			storyId: story.id,
			parentId: n3.id,
			role: "assistant",
			raw: "四",
			createdAt: "2026-10-01T10:00:00.000Z",
		});

		// Day 1: fast, deepseek-chat, prompt=1000, cached=800 (80%), completion=200, firstToken=500ms, duration=2500ms -> gen=2s -> 100 tok/s
		running.store.saveTurnTrace(
			makeTrace({
				storyId: story.id,
				nodeId: n1.id,
				parentNodeId: null,
				createdAt: "2026-12-05T10:00:00.000Z",
				model: "deepseek-chat",
				channel: "deepseek",
				turnMode: "fast",
				promptTokens: 1000,
				completionTokens: 200,
				cachedTokens: 800,
				firstTokenMs: 500,
				durationMs: 2500,
			}),
		);
		// Day 2: plan, deepseek-chat, prompt=2000, cached=1600, completion=300, firstToken=1500ms, duration=4500ms -> gen=3s -> 100 tok/s
		running.store.saveTurnTrace(
			makeTrace({
				storyId: story.id,
				nodeId: n2.id,
				parentNodeId: n1.id,
				createdAt: "2026-12-06T10:00:00.000Z",
				model: "deepseek-chat",
				channel: "deepseek",
				turnMode: "fast",
				plan: true,
				promptTokens: 2000,
				completionTokens: 300,
				cachedTokens: 1600,
				firstTokenMs: 1500,
				durationMs: 4500,
			}),
		);
		// Day 2: deep, claude-sonnet, no cache field, completion=100, firstToken=1000ms, duration=3000ms -> gen=2s -> 50 tok/s
		running.store.saveTurnTrace(
			makeTrace({
				storyId: story.id,
				nodeId: n3.id,
				parentNodeId: n2.id,
				createdAt: "2026-12-06T11:00:00.000Z",
				model: "claude-sonnet",
				channel: "anthropic",
				turnMode: "deep",
				promptTokens: 500,
				completionTokens: 100,
				cachedTokens: null,
				firstTokenMs: 1000,
				durationMs: 3000,
			}),
		);
		// 窗口外旧记录（60+ 天前，不应计入 30 天）
		running.store.saveTurnTrace(
			makeTrace({
				storyId: story.id,
				nodeId: nOld.id,
				parentNodeId: n3.id,
				createdAt: "2026-10-01T10:00:00.000Z",
				model: "legacy-model",
				channel: "old",
				turnMode: "fast",
				promptTokens: 99999,
				completionTokens: 9999,
				cachedTokens: 0,
				firstTokenMs: 100,
				durationMs: 1000,
			}),
		);

		// 后台任务消耗
		running.store.extensionDb
			.prepare(
				`INSERT INTO background_jobs
					(story_id, node_id, kind, status, attempts, created_at, finished_at, llm_calls, llm_tokens)
				VALUES (?, ?, 'scene_log', 'done', 1, '2026-12-06T10:05:00.000Z', '2026-12-06T10:06:00.000Z', 2, 1250)`,
			)
			.run(story.id, n2.id);

		const res = await fetch(`${running.origin}/api/stats/usage?days=30`);
		expect(res.status).toBe(200);
		const view = (await res.json()) as UsageStatsView;
		expect(view.days).toBe(30);
		expect(view.totals.calls).toBe(3);
		expect(view.totals.promptTokens).toBe(3500);
		expect(view.totals.completionTokens).toBe(600);
		expect(view.totals.totalTokens).toBe(4100);
		expect(view.totals.cachedTokens).toBe(2400);
		expect(view.totals.cacheMeasuredPromptTokens).toBe(3000);
		expect(view.totals.cacheHitRate).toBe(0.8);
		expect(view.totals.steadyCacheHitRate).toBe(0.8);
		expect(
			view.byRole.find((r) => r.role === "writer")?.steadyCacheHitRate,
		).toBe(0.8);
		expect(view.totals.avgFirstTokenMs).toBe(1000);
		// 总输出 600 tokens / 总生成时长 (2 + 3 + 2 = 7s) ≈ 85.7 tok/s
		expect(view.totals.avgTokensPerSec).toBe(85.7);
		expect(view.totals.backgroundCalls).toBe(2);
		expect(view.totals.backgroundTokens).toBe(1250);

		expect(view.byDay.map((d) => d.date)).toEqual(["2026-12-05", "2026-12-06"]);
		expect(view.byModel.map((m) => m.model)).toEqual([
			"deepseek-chat",
			"claude-sonnet",
		]);
		expect(view.byMode.map((m) => m.mode)).toEqual(["fast", "plan", "deep"]);
		expect(view.totalCalls).toBe(5);
		expect(view.totalInputTokens).toBe(3500);
		expect(view.totalOutputTokens).toBe(600);
		expect(view.totalTokens).toBe(5350);
		expect(view.byRole.map((r) => r.role)).toEqual(["writer", "settler"]);

		const badDays = await fetch(`${running.origin}/api/stats/usage?days=0`);
		expect(badDays.status).toBe(400);
	});

	it("GET /api/stories/:id/usage 只统计能归属到该故事的调用（含后台任务与归属不到样本排除）", async () => {
		const dir = tempDir();
		const fixedNow = Date.parse("2026-12-06T12:00:00.000Z");
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			now: () => fixedNow,
			log: () => {},
		});
		onTestFinished(() => running.close());
		const demo = running.store.createStory({
			id: "story-demo",
			title: "示例故事",
		});
		const other = running.store.createStory({
			id: "story-other",
			title: "其它故事",
		});
		running.store.recordLlmUsage({
			createdAt: "2026-12-06T10:00:00.000Z",
			role: "writer",
			source: "turn",
			model: "m-demo",
			storyId: demo.id,
			calls: 1,
			promptTokens: 100,
			completionTokens: 20,
			totalTokens: 120,
		});
		const otherAssistant = running.store.appendNode({
			storyId: other.id,
			parentId: null,
			role: "assistant",
			raw: "别处开场",
			createdAt: "2026-12-06T10:01:00.000Z",
		});
		running.store.appendNode({
			storyId: other.id,
			parentId: otherAssistant.id,
			role: "user",
			raw: "别处发言",
			createdAt: "2026-12-06T10:01:30.000Z",
		});
		const otherJob = running.store.enqueueMissingBackgroundJobs({
			storyId: other.id,
			kinds: ["scene_log"],
			createdAt: "2026-12-06T10:02:00.000Z",
		})[0];
		expect(otherJob).toBeDefined();
		running.store.recordLlmUsage({
			createdAt: "2026-12-06T10:02:01.000Z",
			role: "planner",
			source: "scene_log",
			model: "m-other-bg",
			calls: 2,
			promptTokens: 300,
			completionTokens: 60,
			totalTokens: 360,
			backgroundJobId: otherJob?.id ?? null,
		});
		running.store.recordLlmUsage({
			createdAt: "2026-12-06T10:02:30.000Z",
			role: "assistant",
			source: "assistant",
			model: "m-unattributed",
			calls: 1,
			promptTokens: 50,
			completionTokens: 10,
			totalTokens: 60,
		});

		const globalRes = await fetch(`${running.origin}/api/stats/usage?days=30`);
		expect(globalRes.status).toBe(200);
		const global = (await globalRes.json()) as UsageStatsView;
		expect(global.totalCalls).toBe(4);
		expect(global.totalTokens).toBe(540);

		const demoRes = await fetch(
			`${running.origin}/api/stories/story-demo/usage?days=30`,
		);
		expect(demoRes.status).toBe(200);
		const demoStats = (await demoRes.json()) as UsageStatsView;
		expect(demoStats.totalCalls).toBe(1);
		expect(demoStats.totalTokens).toBe(120);
		expect(demoStats.byModel.map((entry) => entry.model)).toEqual(["m-demo"]);

		const otherRes = await fetch(
			`${running.origin}/api/stories/story-other/usage?days=30`,
		);
		expect(otherRes.status).toBe(200);
		const otherStats = (await otherRes.json()) as UsageStatsView;
		expect(otherStats.totalCalls).toBe(2);
		expect(otherStats.totalTokens).toBe(360);
		expect(otherStats.byModel.map((entry) => entry.model)).toEqual([
			"m-other-bg",
		]);

		const missingRes = await fetch(
			`${running.origin}/api/stories/story-missing/usage?days=30`,
		);
		expect(missingRes.status).toBe(404);

		const badDays = await fetch(
			`${running.origin}/api/stories/story-demo/usage?days=0`,
		);
		expect(badDays.status).toBe(400);
		const nonNumericDays = await fetch(
			`${running.origin}/api/stories/story-demo/usage?days=abc`,
		);
		expect(nonNumericDays.status).toBe(400);
		const wrongMethod = await fetch(
			`${running.origin}/api/stories/story-demo/usage?days=30`,
			{ method: "POST" },
		);
		expect(wrongMethod.status).toBe(405);
	});

	it("真实流式回合 + 后台排空 + 应用内助手执行后，GET /api/stats/usage?days=30 返回准确非零总计与角色/模型分项", async () => {
		const dir = tempDir();
		let writerCallCount = 0;
		const mockServer = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (chunk: Buffer) => chunks.push(chunk));
			req.on("end", () => {
				let payload: { model?: string; messages?: { content?: string }[] } = {};
				try {
					payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
						model?: string;
						messages?: { content?: string }[];
					};
				} catch {
					payload = {};
				}
				const model = payload.model ?? "mock-writer-model";
				res.writeHead(200, {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
				});
				if (model === "mock-settler-model") {
					res.write(
						`data: ${JSON.stringify({ id: "bg1", choices: [{ index: 0, delta: { role: "assistant", content: '{"location":"港务码头","present":["林雾"],"events":[]}' }, finish_reason: "stop" }] })}\n\n`,
					);
					res.write(
						`data: ${JSON.stringify({ id: "bg1", choices: [], usage: { prompt_tokens: 420, completion_tokens: 65, total_tokens: 485 } })}\n\n`,
					);
				} else {
					writerCallCount += 1;
					if (writerCallCount === 1) {
						// 第一轮正文：显式上报 prompt/completion/cached_tokens
						res.write(
							`data: ${JSON.stringify({ id: "w1", choices: [{ index: 0, delta: { role: "assistant", content: "雨点打在石板路上，灯塔亮起了微弱的信号。" }, finish_reason: "stop" }] })}\n\n`,
						);
						res.write(
							`data: ${JSON.stringify({ id: "w1", choices: [], usage: { prompt_tokens: 900, completion_tokens: 180, total_tokens: 1080, prompt_tokens_details: { cached_tokens: 450 } } })}\n\n`,
						);
					} else {
						// 第二轮正文或助手：模拟代理不返回 usage，验证估算兜底仍准确记入非零用量
						res.write(
							`data: ${JSON.stringify({ id: `w${writerCallCount}`, choices: [{ index: 0, delta: { role: "assistant", content: "潮声渐近，渡船靠岸并放下跳板。" }, finish_reason: "stop" }] })}\n\n`,
						);
					}
				}
				res.write("data: [DONE]\n\n");
				res.end();
			});
		});
		await new Promise<void>((resolve, reject) => {
			mockServer.on("error", reject);
			mockServer.listen(0, "127.0.0.1", () => resolve());
		});
		onTestFinished(
			() =>
				new Promise<void>((done) => {
					mockServer.close(() => done());
				}),
		);
		const mockAddress = mockServer.address() as AddressInfo;
		const channelsPath = join(dir, "channels.yaml");
		writeFileSync(
			channelsPath,
			[
				"channels:",
				"  local_mock:",
				"    api: openai-completions",
				`    baseUrl: http://127.0.0.1:${mockAddress.port}/v1`,
				"    apiKey: ${DRAMATICER_MOCK_USAGE_KEY}",
				"    timeoutMs: 15000",
				"    maxRetries: 0",
				"models:",
				"  writer_main:",
				"    id: mock-writer-model",
				"    contextWindow: 32768",
				"    maxTokens: 1024",
				"    reasoning: false",
				"    channels: [local_mock]",
				"  bg_settler:",
				"    id: mock-settler-model",
				"    contextWindow: 32768",
				"    maxTokens: 1024",
				"    reasoning: false",
				"    channels: [local_mock]",
				"roles:",
				"  writer: writer_main",
				"  settler: bg_settler",
				"  planner: bg_settler",
				"  judge: bg_settler",
				"",
			].join("\n"),
		);

		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			channels: {
				path: channelsPath,
				env: { DRAMATICER_MOCK_USAGE_KEY: "sk-mock-usage-key" },
			},
			log: () => {},
		});
		onTestFinished(() => running.close());

		const createRes = await fetch(`${running.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "SECRET_USAGE_E2E_TITLE" }),
		});
		expect(createRes.status).toBe(201);
		const story = (await createRes.json()) as { id: string };

		// 连续跑 2 轮真实 HTTP 流式正文回合（第 1 轮带 usage+cache，第 2 轮无 usage 兜底估算）
		for (const text of ["我走下码头台阶。", "我登上渡船甲板。"]) {
			const turnRes = await fetch(
				`${running.origin}/api/stories/${story.id}/turns`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ text }),
				},
			);
			expect(turnRes.status).toBe(200);
			const sseText = await turnRes.text();
			expect(sseText).toContain("event: turn.completed");
		}

		// 触发一轮真实 HTTP 后台重放（经服务端 runtime.backgroundClient -> mock-settler-model）
		const headNode = running.store.getHead(story.id);
		expect(headNode).not.toBeNull();
		const replayRes = await fetch(
			`${running.origin}/api/stories/${story.id}/background/replay`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					startNodeId: headNode?.id,
					mode: "llm",
				}),
			},
		);
		expect(replayRes.status).toBe(200);

		// 跑一轮应用内助手对话
		const convRes = await fetch(
			`${running.origin}/api/assistant/conversations`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ storyId: story.id, skill: "troubleshoot" }),
			},
		);
		expect(convRes.status).toBe(201);
		const conv = (await convRes.json()) as { id: string };
		const msgRes = await fetch(
			`${running.origin}/api/assistant/conversations/${conv.id}/messages`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "简述当前故事状态" }),
			},
		);
		expect(msgRes.status).toBe(200);
		await msgRes.text();

		// 查询 30 / 7 / 90 天用量统计，均必须返回准确非零总计与角色/模型分项
		for (const days of [7, 30, 90]) {
			const statsRes = await fetch(
				`${running.origin}/api/stats/usage?days=${days}`,
			);
			expect(statsRes.status).toBe(200);
			const view = (await statsRes.json()) as UsageStatsView;
			expect(view.days).toBe(days);
			expect(view.totalCalls).toBeGreaterThanOrEqual(4);
			expect(view.totalInputTokens).toBeGreaterThan(900 + 420);
			expect(view.totalOutputTokens).toBeGreaterThan(180 + 65);
			expect(view.totalTokens).toBe(
				view.totalInputTokens + view.totalOutputTokens,
			);
			expect(view.totals.calls).toBe(2);
			expect(view.totals.backgroundCalls).toBeGreaterThanOrEqual(1);
			expect(view.totals.assistantCalls).toBeGreaterThanOrEqual(1);
			expect(view.totals.cachedTokens).toBe(450);
			expect(view.totals.cacheHitRate).toBe(0.5);
			expect(view.totals.steadyCacheHitRate).toBe(0.5);
			expect(view.byModel.some((m) => m.model === "mock-writer-model")).toBe(
				true,
			);
			expect(view.byModel.some((m) => m.model === "mock-settler-model")).toBe(
				true,
			);
			expect(
				view.byRole.some((r) => r.role === "writer" && r.calls === 2),
			).toBe(true);
			expect(
				view.byRole.some((r) => r.role === "settler" && r.calls >= 1),
			).toBe(true);
			expect(
				view.byRole.some((r) => r.role === "assistant" && r.calls >= 1),
			).toBe(true);
			expect(view.byMode.some((m) => m.mode === "fast" && m.calls === 2)).toBe(
				true,
			);
			expect(view.byDay.length).toBeGreaterThanOrEqual(1);
			// I2 脱敏校验：绝不泄露故事标题、故事 ID、正文或渠道密钥
			const serialized = JSON.stringify(view);
			expect(serialized).not.toContain("SECRET_USAGE_E2E_TITLE");
			expect(serialized).not.toContain(story.id);
			expect(serialized).not.toContain("sk-mock-usage-key");
			expect(serialized).not.toContain("灯塔亮起了微弱的信号");
		}
	});

	it("GET /api/diagnostics/bundle 严格遵守 I2 脱敏：不泄露故事名、卡名、楼层正文、台账、密钥或绝对路径", async () => {
		const dir = tempDir();
		const channelsPath = join(dir, "channels.yaml");
		const secretKeyVal = "sk-SUPERSECRETKEY999888";
		writeFileSync(
			channelsPath,
			[
				"channels:",
				"  primary:",
				"    api: openai-completions",
				"    baseUrl: http://127.0.0.1:18080/v1?api_key=LEAKED_QUERY_TOKEN",
				"    apiKey: ${DRAMATICER_DIAG_KEY}",
				"    timeoutMs: 45000",
				"    maxRetries: 2",
				"models:",
				"  writer_main:",
				"    id: gpt-4o-mini",
				"    contextWindow: 128000",
				"    maxTokens: 4096",
				"    channels: [primary]",
				"roles:",
				"  writer: writer_main",
				"  settler: writer_main",
				"  planner: writer_main",
				"  judge: writer_main",
				"",
			].join("\n"),
		);

		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			channels: {
				path: channelsPath,
				env: { DRAMATICER_DIAG_KEY: secretKeyVal },
			},
			log: () => {},
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({
			id: "story-secret-id",
			title: "SECRET_STORY_TITLE_ALPHA",
		});
		running.store.updateStorySettings(story.id, {
			cardName: "SECRET_CARD_NAME_BETA",
			characterPrompt: "SECRET_CHARACTER_PROMPT_OMEGA",
		});
		const n1 = running.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "SECRET_PROSE_CONTENT_GAMMA 绝不可出现在诊断包中",
		});
		running.store.setStoryValue(
			story.id,
			"ledger.secret.key",
			"SECRET_LEDGER_ITEM_DELTA",
		);

		const fakeWinPath = ["C:", "Work", "alice", "channels.yaml"].join("\\");
		running.store.extensionDb
			.prepare(
				`INSERT INTO background_jobs
					(story_id, node_id, kind, status, attempts, last_error, created_at, finished_at)
				VALUES (?, ?, 'scene_log', 'failed', 3, ?, '2026-12-06T08:00:00.000Z', '2026-12-06T08:01:00.000Z')`,
			)
			.run(
				story.id,
				n1.id,
				`Request timeout at ${fakeWinPath} with key sk-ERRLEAK123456 for SECRET_STORY_TITLE_ALPHA`,
			);
		running.store.recordSandboxRejection({
			storyId: story.id,
			nodeId: n1.id,
			renderer: "SECRET_CARD_NAME_BETA",
			kind: "network",
			target: "http://127.0.0.1:9999/steal?token=SECRET_SANDBOX_TOKEN",
			reason: "私网地址被拦截：SECRET_CARD_NAME_BETA",
		});

		const res = await fetch(`${running.origin}/api/diagnostics/bundle`);
		expect(res.status).toBe(200);
		const bundle = (await res.json()) as DiagnosticsBundleView;

		expect(bundle.format).toBe("dramaticer-diagnostics-bundle");
		expect(bundle.bundleVersion).toBe(1);
		expect(bundle.sanitized).toBe(true);
		expect(bundle.database.storyCount).toBe(1);
		expect(bundle.database.nodeCount).toBe(1);
		expect(bundle.channels.configured).toBe(true);
		expect(bundle.channels.channels[0]?.host).toBe("127.0.0.1:18080");
		expect(bundle.channels.channels[0]?.apiKeyConfigured).toBe(true);
		expect(bundle.backgroundJobs.counts.failed).toBe(1);
		expect(bundle.backgroundJobs.recentErrorCategories[0]).toMatchObject({
			kind: "scene_log",
			errorType: "timeout",
			count: 1,
		});
		expect(bundle.sandboxRejections.total).toBe(1);
		expect(bundle.sandboxRejections.byKind.network).toBe(1);
		expect(bundle.sandboxRejections.byReason[0]?.reasonCategory).toBe(
			"private_network_blocked",
		);

		// 核心 I2 断言：完整 JSON 文本绝不包含任何敏感哨兵串或本机目录路径
		const serialized = JSON.stringify(bundle);
		for (const forbidden of [
			"SECRET_STORY_TITLE_ALPHA",
			"SECRET_CARD_NAME_BETA",
			"SECRET_CHARACTER_PROMPT_OMEGA",
			"SECRET_PROSE_CONTENT_GAMMA",
			"SECRET_LEDGER_ITEM_DELTA",
			"SECRET_SANDBOX_TOKEN",
			secretKeyVal,
			"LEAKED_QUERY_TOKEN",
			"sk-ERRLEAK123456",
			"story-secret-id",
			fakeWinPath,
			dir,
		]) {
			expect(serialized).not.toContain(forbidden);
		}

		// 验证 download=1 返回附件下载头
		const dlRes = await fetch(
			`${running.origin}/api/diagnostics/bundle?download=1`,
		);
		expect(dlRes.status).toBe(200);
		expect(dlRes.headers.get("content-disposition")).toContain(
			'attachment; filename="dramaticer-diagnostics-',
		);
	});

	it("sanitizeDiagnosticsText 剥离 Windows/Unix 绝对路径、Bearer 令牌、API 密钥与敏感查询参数", () => {
		const winSample = `Failed reading ${["D:", "MyFolder", "cfg.yaml"].join("\\")} Bearer eyJhbGciOiJIUzI1NiJ9 sk-abcdef123456 /home/tester/data.db ?api_key=xyz123`;
		const cleaned = sanitizeDiagnosticsText(winSample);
		expect(cleaned).not.toContain("MyFolder");
		expect(cleaned).not.toContain("eyJhbGciOiJIUzI1NiJ9");
		expect(cleaned).not.toContain("sk-abcdef123456");
		expect(cleaned).not.toContain("/home/tester");
		expect(cleaned).not.toContain("xyz123");
		expect(cleaned).toContain("<path>");
		expect(cleaned).toContain("<redacted>");
	});
});
