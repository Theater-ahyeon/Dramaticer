import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	EMBEDDINGS_JOB_KIND,
	compileWikiPages,
	createBackgroundJobRegistry,
	editWikiStatement,
	formatLocalizedLedgerError,
	parseLocalizedLedgerValue,
	reconcileEmbeddingModelDrift,
} from "@dramaticer/core";
import type { ChannelsView, StoryJobsView } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const ENV = {
	TEST_KEY: "secret-value",
	TEST_URL: "http://127.0.0.1:9/v1",
};

const SOURCE = `channels:
  gateway:
    baseUrl: \${TEST_URL}
    apiKey: \${TEST_KEY}
models:
  main:
    id: auto/deepseek-v4.1-flash
    channels: [gateway]
  background:
    id: agy-gemini-3.8-flash-medium
    channels: [gateway]
  judge:
    id: codex/gpt-6.1-terra
    channels: [gateway]
embeddings:
  default:
    api: openai-embeddings
    baseUrl: \${TEST_URL}
    apiKey: \${TEST_KEY}
    model: text-embed-v1
    dimensions: 1024
    batchSize: 8
    requestsPerMinute: 60
    maxRetries: 0
    retryBaseDelayMs: 100
    timeoutMs: 5000
roles:
  writer: main
  judge: judge
`;

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-ticket03-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(withChannels = false): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>app</title>",
	);
	let channelsPath: string | undefined;
	if (withChannels) {
		channelsPath = join(dir, "channels.yaml");
		writeFileSync(channelsPath, SOURCE);
	}
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => undefined,
		...(channelsPath === undefined
			? {}
			: {
					channels: {
						path: channelsPath,
						env: ENV,
						createBackgroundRegistry: () => createBackgroundJobRegistry({}),
					},
				}),
	});
	onTestFinished(() => running.close());
	return running;
}

describe("Ticket 03 server routes", () => {
	it("POST /api/stories/:id/memory/wiki/recompute 重算百科并保住同主题玩家锁", async () => {
		const running = await startTestServer();
		const store = running.store;
		store.createStory({ id: "s-wiki", title: "百科重算" });
		store.upsertEntity({
			storyId: "s-wiki",
			kind: "character",
			name: "林雪",
			description: "守夜人",
			source: "manual",
		});
		store.appendNode({
			id: "u1",
			storyId: "s-wiki",
			parentId: null,
			role: "user",
			raw: "林雪去哪了？",
		});
		store.appendNode({
			id: "a1",
			storyId: "s-wiki",
			parentId: "u1",
			role: "assistant",
			raw: "林雪待在旧阁楼。",
		});
		store.appendStateDiff({
			storyId: "s-wiki",
			nodeId: "a1",
			path: ["character", "林雪", "location"],
			op: "set",
			value: "教室",
			source: "settler",
		});
		const [page] = compileWikiPages(store, "s-wiki", "a1");
		if (page === undefined) throw new Error("缺少初始百科页");
		const locId = `state:${JSON.stringify(["character", "林雪", "location"])}`;
		editWikiStatement(store, "s-wiki", {
			pageId: page.id,
			statementId: `${locId}@0`,
			text: "location：旧阁楼",
			locked: true,
		});
		store.appendNode({
			id: "a2",
			storyId: "s-wiki",
			parentId: "a1",
			role: "assistant",
			raw: "林雪去了操场。",
		});
		store.appendStateDiff({
			storyId: "s-wiki",
			nodeId: "a2",
			path: ["character", "林雪", "location"],
			op: "set",
			value: "操场",
			source: "settler",
		});

		const res = await fetch(
			`${running.origin}/api/stories/s-wiki/memory/wiki/recompute`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ pageId: page.id }),
			},
		);
		expect(res.status).toBe(200);
		const json = (await res.json()) as {
			ok: boolean;
			page: { sections: Array<{ statements: Array<{ text: string }> }> } | null;
		};
		expect(json.ok).toBe(true);
		const texts =
			json.page?.sections.flatMap((s) => s.statements.map((st) => st.text)) ??
			[];
		expect(texts.some((t) => t.includes("旧阁楼"))).toBe(true);
		expect(texts.some((t) => t.includes("操场"))).toBe(false);
	});

	it("PUT /api/channels 持久化 cacheRetention 并触发 embedding 漂移标脏，POST /embeddings/rebuild 受 batchMaxFloors 限流", async () => {
		const running = await startTestServer(true);
		const store = running.store;
		store.createStory({ id: "s-drift", title: "漂移测试" });
		store.updateStorySettings("s-drift", { batchMaxFloors: 1 });
		let parent: string | null = null;
		for (let i = 1; i <= 2; i += 1) {
			const id = `n${i}`;
			store.appendNode({
				id,
				storyId: "s-drift",
				parentId: parent,
				role: "assistant",
				raw: `第 ${i} 楼文本块`,
			});
			const chunks = store.listChunksMissingVectors(id);
			store.insertChunkVectors(
				chunks.map((c) => ({
					chunkId: c.chunkId,
					embedding: new Array<number>(1024).fill(0.1),
					embeddingModelId: "text-embed-v1",
				})),
			);
			parent = id;
		}
		store.appendNode({
			id: "u-head",
			storyId: "s-drift",
			parentId: parent,
			role: "user",
			raw: "确认两楼",
		});

		const putRes = await fetch(`${running.origin}/api/channels`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				channels: {
					gateway: {
						api: "anthropic-messages",
						baseUrl: "${TEST_URL}",
						apiKeyEnv: "TEST_KEY",
						requestsPerMinute: 60,
						maxRetries: 1,
						retryBaseDelayMs: 100,
						timeoutMs: 10_000,
						cacheRetention: "long",
					},
				},
				models: {
					main: {
						id: "auto/deepseek-v4.1-flash",
						contextWindow: 65_536,
						maxTokens: 4_096,
						reasoning: true,
						enabled: true,
						channels: ["gateway"],
					},
					background: {
						id: "agy-gemini-3.8-flash-medium",
						contextWindow: 65_536,
						maxTokens: 4_096,
						reasoning: true,
						enabled: true,
						channels: ["gateway"],
					},
					judge: {
						id: "codex/gpt-6.1-terra",
						contextWindow: 65_536,
						maxTokens: 4_096,
						reasoning: true,
						enabled: true,
						channels: ["gateway"],
					},
				},
				embeddings: {
					default: {
						api: "openai-embeddings",
						baseUrl: "${TEST_URL}",
						apiKeyEnv: "TEST_KEY",
						model: "text-embed-v2",
						dimensions: 1024,
						batchSize: 8,
						requestsPerMinute: 60,
						maxRetries: 0,
						retryBaseDelayMs: 100,
						timeoutMs: 5_000,
					},
				},
				roles: { writer: "main", judge: "judge" },
			}),
		});
		expect(putRes.status).toBe(200);
		const view = (await putRes.json()) as ChannelsView;
		expect(view.channels[0]?.cacheRetention).toBe("long");

		const jobsRes = await fetch(`${running.origin}/api/stories/s-drift/jobs`);
		expect(jobsRes.status).toBe(200);
		const jobsView = (await jobsRes.json()) as StoryJobsView;
		expect(jobsView.staleVectorCount).toBe(2);
		expect(jobsView.driftedEmbeddingModel).toBe("text-embed-v1");

		const initialPending = store
			.listBackgroundJobs({
				storyId: "s-drift",
				kinds: [EMBEDDINGS_JOB_KIND],
			})
			.filter((j) => j.status === "pending");
		expect(initialPending).toHaveLength(1);
		const firstJob = initialPending[0];
		if (firstJob === undefined || firstJob.nodeId === null) {
			throw new Error("缺少首个待重建向量任务");
		}
		store.startBackgroundJob(firstJob.id);
		store.insertChunkVectors(
			store.listChunksMissingVectors(firstJob.nodeId).map((c) => ({
				chunkId: c.chunkId,
				embedding: new Array<number>(1024).fill(0.2),
				embeddingModelId: "text-embed-v2",
			})),
		);
		store.finishBackgroundJob(firstJob.id);

		const rebuildRes = await fetch(
			`${running.origin}/api/stories/s-drift/embeddings/rebuild`,
			{ method: "POST" },
		);
		expect(rebuildRes.status).toBe(200);
		const rebuildJson = (await rebuildRes.json()) as {
			requeued: number;
			staleVectorCount: number;
		};
		expect(rebuildJson.requeued).toBe(1);
		expect(rebuildJson.staleVectorCount).toBe(1);
		expect(
			store
				.listBackgroundJobs({
					storyId: "s-drift",
					kinds: [EMBEDDINGS_JOB_KIND],
				})
				.filter((j) => j.status === "pending"),
		).toHaveLength(1);

		// 即使已有 pending 任务，连续调用 /embeddings/rebuild 仍会跳过已入队节点推进到下一批（不卡死）
		store.updateStorySettings("s-drift", { batchMaxFloors: 1 });
		for (const [id, parentId] of [
			["n3", "u-head"],
			["n4", "n3"],
		] as const) {
			store.appendNode({
				id,
				storyId: "s-drift",
				parentId,
				role: "assistant",
				raw: `第 ${id} 楼新文本`,
			});
			store.insertChunkVectors(
				store.listChunksMissingVectors(id).map((c) => ({
					chunkId: c.chunkId,
					embedding: new Array<number>(1024).fill(0.1),
					embeddingModelId: "text-embed-v1",
				})),
			);
		}
		reconcileEmbeddingModelDrift(store, "text-embed-v2", {
			storyId: "s-drift",
		});
		const rebuild2Res = await fetch(
			`${running.origin}/api/stories/s-drift/embeddings/rebuild`,
			{ method: "POST" },
		);
		expect(rebuild2Res.status).toBe(200);
		const rebuild2Json = (await rebuild2Res.json()) as { requeued: number };
		expect(rebuild2Json.requeued).toBe(1);
		expect(
			store
				.listBackgroundJobs({
					storyId: "s-drift",
					kinds: [EMBEDDINGS_JOB_KIND],
				})
				.filter((j) => j.status === "pending"),
		).toHaveLength(3);
	});

	it("GET /api/stories/:id/floors 暴露 hintAction 非阻断角标并中文化状态批注", async () => {
		const running = await startTestServer();
		const store = running.store;
		store.createStory({ id: "s-floor", title: "楼层角标" });
		store.appendNode({
			id: "u1",
			storyId: "s-floor",
			parentId: null,
			role: "user",
			raw: "继续",
		});
		store.appendNode({
			id: "a1",
			storyId: "s-floor",
			parentId: "u1",
			role: "assistant",
			raw: "作为AI我提醒你。",
		});
		store.appendStateDiff({
			storyId: "s-floor",
			nodeId: "a1",
			path: ["character", "林雪", "location"],
			op: "set",
			value: "教室",
			source: "settler",
		});
		store.saveSceneLog({
			nodeId: "a1",
			storyId: "s-floor",
			beat: "过渡",
			present: ["林雪"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
			hints: [
				{
					kind: "suspectedOoc",
					reason: "疑似出现出戏表述「作为AI」",
					excerpt: "作为AI",
				},
			],
		});

		const res = await fetch(`${running.origin}/api/stories/s-floor/floors`);
		expect(res.status).toBe(200);
		const json = (await res.json()) as {
			floors: Array<{
				nodeId: string;
				notes: Array<{
					tone: string;
					title: string;
					text: string;
					hintAction?: { kind: string; excerpt?: string };
				}>;
			}>;
		};
		const a1 = json.floors.find((f) => f.nodeId === "a1");
		const hintNote = a1?.notes.find((n) => n.hintAction !== undefined);
		expect(hintNote?.tone).toBe("gold");
		expect(hintNote?.hintAction?.kind).toBe("suspectedOoc");
		expect(hintNote?.hintAction?.excerpt).toBe("作为AI");
		const stateNote = a1?.notes.find((n) => n.tone === "plain");
		expect(stateNote?.title).toBe("角色");
		expect(stateNote?.text).toContain("林雪的位置：教室");
	});

	it("L1 台账枚举中文反向映射提交 /memory/state 与 /memory/records 全量中文化且错误不泄露英文键", async () => {
		const running = await startTestServer();
		const store = running.store;
		store.createStory({ id: "s-l1", title: "台账中文化" });
		store.appendNode({
			id: "a1",
			storyId: "s-l1",
			parentId: null,
			role: "assistant",
			raw: "林雪发现了旧信。",
		});
		store.appendStateDiff({
			storyId: "s-l1",
			nodeId: "a1",
			path: ["clue", "旧信", "status"],
			op: "set",
			value: "open",
			source: "settler",
		});
		store.appendStateDiff({
			storyId: "s-l1",
			nodeId: "a1",
			path: ["character", "林雪", "tier"],
			op: "set",
			value: "lead",
			source: "settler",
		});

		const clueRes = await fetch(
			`${running.origin}/api/stories/s-l1/memory/state`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					path: ["clue", "旧信", "status"],
					value: parseLocalizedLedgerValue(
						"已兑现",
						["clue", "旧信", "status"],
						"open",
					),
				}),
			},
		);
		expect(clueRes.status).toBe(200);

		const tierRes = await fetch(
			`${running.origin}/api/stories/s-l1/memory/state`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					path: ["character", "林雪", "tier"],
					value: parseLocalizedLedgerValue(
						"次要",
						["character", "林雪", "tier"],
						"lead",
					),
				}),
			},
		);
		expect(tierRes.status).toBe(200);

		const badRes = await fetch(
			`${running.origin}/api/stories/s-l1/memory/state`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					path: ["clue", "旧信", "status"],
					value: "非法值",
				}),
			},
		);
		expect(badRes.status).toBe(400);
		const badText = formatLocalizedLedgerError(await badRes.text());
		expect(badText).toContain("未解、推进中、已兑现");
		expect(badText).not.toMatch(/\b(open|progress|fulfilled)\b/);

		const recordsRes = await fetch(
			`${running.origin}/api/stories/s-l1/memory/records`,
		);
		expect(recordsRes.status).toBe(200);
		const recordsJson = (await recordsRes.json()) as {
			records: Array<{ text: string }>;
		};
		const texts = recordsJson.records.map((r) => r.text);
		expect(texts).toEqual(
			expect.arrayContaining([
				"线索 · 旧信 · 状态：已兑现",
				"角色 · 林雪 · 角色层级：次要",
			]),
		);
		for (const text of texts) {
			expect(text).not.toMatch(/\b(status|tier|open|fulfilled|lead|minor)\b/);
		}
	});
});
