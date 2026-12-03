import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it } from "vitest";
import {
	CasConflictError,
	LATEST_SCHEMA_VERSION,
	LiteKernel,
	type LlmClient,
	type LlmResult,
	StoryStore,
	buildPiContext,
	createBackgroundJobRegistry,
	drainBackgroundJobs,
	extractReasoningSignature,
	isCasConflictError,
	runTurnHook,
} from "../src/index.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../src/store/migrations.js";

const tempDirs: string[] = [];

function createTempDbPath(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-g6-"));
	tempDirs.push(dir);
	return join(dir, "story.sqlite");
}

function readNodeTriggers(dbPath: string): string[] {
	const raw = new Database(dbPath, { readonly: true });
	try {
		const rows = raw
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'nodes' ORDER BY name",
			)
			.all() as { readonly name: string }[];
		return rows.map((row) => row.name);
	} finally {
		raw.close();
	}
}

afterEach(() => {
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

describe("G6: 数据库引擎级 I4 双 Trigger 与迁移存续断言", () => {
	it("全新库全迁移链完成后 sqlite_master 含 nodes_immutable 与 nodes_no_delete，并物理拦截 UPDATE/DELETE", () => {
		const dbPath = createTempDbPath();
		const store = StoryStore.open(dbPath);
		store.createStory({ id: "s1", title: "不可变测试" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "初始正文",
		});
		store.close();

		const triggers = readNodeTriggers(dbPath);
		expect(triggers).toContain("nodes_immutable");
		expect(triggers).toContain("nodes_no_delete");

		const raw = new Database(dbPath);
		try {
			expect(() =>
				raw.prepare("UPDATE nodes SET raw = '篡改' WHERE id = ?").run(n1.id),
			).toThrow(/原文不可修改/);
			expect(() =>
				raw.prepare("DELETE FROM nodes WHERE id = ?").run(n1.id),
			).toThrow(/I4 violation: nodes cannot be deleted/);
		} finally {
			raw.close();
		}
	});

	it("从历史旧库（v1 与 v86）一路前向迁移至最新版后双 Trigger 依然存在并生效", () => {
		for (const legacyVersion of [1, 86]) {
			const dbPath = createTempDbPath();
			const legacyDb = new Database(dbPath);
			try {
				legacyDb.pragma("foreign_keys = ON");
				sqliteVec.load(legacyDb);
				const migrations = buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS).slice(
					0,
					legacyVersion,
				);
				applyMigrations(legacyDb, migrations);
				legacyDb
					.prepare(
						"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
					)
					.run("s-old", "旧库故事", "2026-01-01T00:00:00.000Z");
				legacyDb
					.prepare(
						"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
					)
					.run("n-old", "s-old", "历史楼层原文", "2026-01-01T00:00:01.000Z");
			} finally {
				legacyDb.close();
			}

			const upgraded = StoryStore.open(dbPath);
			expect(upgraded.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			expect(upgraded.getHeadState("s-old").headRevision).toBe(0);
			upgraded.close();

			const triggers = readNodeTriggers(dbPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");

			const raw = new Database(dbPath);
			try {
				expect(() =>
					raw.prepare("UPDATE nodes SET raw = '改' WHERE id = 'n-old'").run(),
				).toThrow(/原文不可修改/);
				expect(() =>
					raw.prepare("DELETE FROM nodes WHERE id = 'n-old'").run(),
				).toThrow(/I4 violation/);
			} finally {
				raw.close();
			}
		}
	});
});

describe("nodes CAS 乐观锁与在途过期后台任务标 stale", () => {
	it("head_revision 单调递增，过期 expectedHeadId 或 expectedRevision 抛 CasConflictError 且不污染分支", () => {
		const store = StoryStore.open(createTempDbPath());
		store.createStory({ id: "s1", title: "CAS 测试" });
		expect(store.getHeadState("s1")).toEqual({
			storyId: "s1",
			headNodeId: null,
			headRevision: 0,
		});

		const n1 = store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "一楼",
			cas: { expectedHeadId: null, expectedRevision: 0 },
		});
		expect(store.getHeadState("s1")).toEqual({
			storyId: "s1",
			headNodeId: n1.id,
			headRevision: 1,
		});

		const n2 = store.appendNode({
			id: "n2",
			storyId: "s1",
			parentId: n1.id,
			role: "user",
			raw: "二楼",
			cas: { expectedHeadId: n1.id, expectedRevision: 1 },
		});
		expect(store.getHeadState("s1").headRevision).toBe(2);

		// 携带过期 expectedHeadId 写楼被拒且不落库
		let caught: unknown;
		try {
			store.appendNode({
				id: "n-stale",
				storyId: "s1",
				parentId: n1.id,
				role: "user",
				raw: "过期并发写入",
				cas: { expectedHeadId: n1.id, expectedRevision: 1 },
			});
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(CasConflictError);
		expect(isCasConflictError(caught)).toBe(true);
		expect((caught as CasConflictError).details).toEqual({
			code: "CAS_CONFLICT",
			storyId: "s1",
			expectedHeadId: n1.id,
			actualHeadId: n2.id,
			expectedRevision: 1,
			actualRevision: 2,
		});
		expect(store.getNode("n-stale")).toBeNull();
		expect(store.getHeadState("s1")).toEqual({
			storyId: "s1",
			headNodeId: n2.id,
			headRevision: 2,
		});

		// setHead / swipeNode / editNode 携带过期版本号同样抛 409 冲突
		expect(() => store.setHead("s1", n1.id, { expectedRevision: 0 })).toThrow(
			CasConflictError,
		);
		expect(() =>
			store.swipeNode(n2.id, "新候选", { expectedRevision: 0 }),
		).toThrow(CasConflictError);
		expect(() =>
			store.editNode(n2.id, "编辑版", { expectedHeadId: n1.id }),
		).toThrow(CasConflictError);

		// 携带正确 revision 切分支成功并递增版本
		store.setHead("s1", n1.id, { expectedHeadId: n2.id, expectedRevision: 2 });
		expect(store.getHeadState("s1")).toEqual({
			storyId: "s1",
			headNodeId: n1.id,
			headRevision: 3,
		});
		store.close();
	});

	it("后台任务记录 anchorNodeId + storyRevision；在途期间切分支时自动标 stale 丢弃", async () => {
		const store = StoryStore.open(createTempDbPath());
		store.createStory({ id: "s1", title: "过期后台任务" });
		const root = store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "开场",
		});
		const branchA = store.appendNode({
			id: "n2a",
			storyId: "s1",
			parentId: root.id,
			role: "assistant",
			raw: "分支 A 回复",
		});
		const branchB = store.appendNode({
			id: "n2b",
			storyId: "s1",
			parentId: root.id,
			role: "assistant",
			raw: "分支 B 回复",
			moveHead: false,
		});

		let sawStaleInsideHandler = false;
		const registry = createBackgroundJobRegistry({
			"test-job": {
				enqueue: "settled",
				tier: "gap",
				handler: async (ctx) => {
					expect(ctx.job.anchorNodeId).toBe(branchA.id);
					expect(ctx.job.storyRevision).toBe(2);
					expect(ctx.isStale?.()).toBe(false);
					// 模拟在途 LLM 期间玩家切去了分支 B
					store.setHead("s1", branchB.id);
					sawStaleInsideHandler = ctx.isStale?.() ?? false;
				},
			},
		});
		const dummyClient: LlmClient = {
			complete: async () => ({}) as LlmResult,
		};

		const result = await drainBackgroundJobs({
			store,
			registry,
			client: dummyClient,
			storyId: "s1",
		});

		expect(sawStaleInsideHandler).toBe(true);
		expect(result.discarded).toBe(1);
		expect(result.runs).toHaveLength(1);
		expect(result.runs[0]?.status).toBe("stale");
		expect(store.getBackgroundJob(result.runs[0]?.jobId ?? 0)?.status).toBe(
			"stale",
		);
		expect(store.countBackgroundJobs({ storyId: "s1" }).stale).toBe(1);
		store.close();
	});
});

describe("node_metadata 推理签名独立持久化与透传", () => {
	it("保存与读取 reasoning_signature 不改写 nodes 也不触发 nodes_immutable，且续写透传 thinkingSignature", () => {
		const store = StoryStore.open(createTempDbPath());
		store.createStory({ id: "s1", title: "签名透传" });
		const node = store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "带思考签名的正文",
		});
		const native = {
			content: [
				{
					type: "thinking",
					thinking: "内部推理",
					thinkingSignature: "sig_gemini_thought_xyz",
				},
				{ type: "text", text: "带思考签名的正文" },
			],
		};
		const sig = extractReasoningSignature(native);
		expect(sig).toBe("sig_gemini_thought_xyz");

		const saved = store.saveNodeMetadata({
			nodeId: node.id,
			storyId: "s1",
			reasoningSignature: sig,
			native,
		});
		expect(saved.reasoningSignature).toBe("sig_gemini_thought_xyz");

		const loaded = store.getNodeMetadata(node.id);
		expect(loaded?.reasoningSignature).toBe("sig_gemini_thought_xyz");
		expect(loaded?.native).toEqual(native);
		expect(store.getNode(node.id)?.raw).toBe("带思考签名的正文");

		// 续写请求构建 PiContext 时原样回放 thinkingSignature
		const ctx = buildPiContext(
			[{ role: "user", content: "继续写" }],
			{
				text: "前半段",
				reasoning: "内部推理",
				reasoningSignature: loaded?.reasoningSignature ?? undefined,
			},
			{
				id: "test-model",
				name: "test-model",
				api: "google-generative-ai",
				provider: "google",
				baseUrl: "http://127.0.0.1:9",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 8192,
			},
			undefined,
		);
		const assistantMsg = ctx.messages.find((m) => m.role === "assistant");
		expect(assistantMsg?.role).toBe("assistant");
		if (assistantMsg?.role === "assistant") {
			const thinking = assistantMsg.content.find((b) => b.type === "thinking");
			expect(thinking).toMatchObject({
				type: "thinking",
				thinkingSignature: "sig_gemini_thought_xyz",
			});
		}
		store.close();
	});
});

describe("G6 / I17: 插件热路径超时熔断并写入 Trace", () => {
	it("runTurnHook 超时跳过并产出 timeout Trace 记录，renderFloor 超时降级兜底", async () => {
		const hookResult = await runTurnHook({
			extension: "context.contributor",
			hook: "slot:lore",
			plugin: "slow-plugin",
			budgetMs: 25,
			run: () =>
				new Promise((resolve) => setTimeout(() => resolve("late"), 200)),
		});
		expect(hookResult.trace.outcome).toBe("timeout");
		expect(hookResult.trace.plugin).toBe("slow-plugin");
		expect(hookResult.trace.reason).toMatch(/超过时间预算/);

		const kernel = new LiteKernel();
		await kernel.load({
			name: "slow-renderer-plugin",
			apply(ctx) {
				ctx.floorRenderer({
					id: "slow-renderer",
					name: "慢渲染器",
					patterns: [/正文/],
					render: () =>
						new Promise((resolve) =>
							setTimeout(() => resolve({ html: "<p>late</p>" }), 200),
						),
				});
			},
		});
		const outcome = await kernel.renderFloor(
			{ nodeId: "n1", raw: "正文", state: {} },
			25,
		);
		expect(outcome.floor).toBeNull();
		expect(outcome.failures).toHaveLength(1);
		expect(outcome.failures[0]?.renderer).toBe("slow-renderer");
		expect(outcome.failures[0]?.error).toMatch(/超过楼层渲染时间预算/);
		await kernel.dispose();
	});
});
