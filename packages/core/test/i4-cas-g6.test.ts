import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../../../scripts/legacy-v109/migrations.js";
import { migrateLegacyDatabase } from "../../../scripts/migrate-legacy-v109.js";
import {
	CasConflictError,
	LiteKernel,
	type LlmAssistantNative,
	type LlmClient,
	type LlmResult,
	type LlmStreamingClient,
	StoryStore,
	buildPiContext,
	createBackgroundJobRegistry,
	createDefaultContextTemplate,
	createEventStream,
	drainBackgroundJobs,
	extractReasoningSignature,
	isCasConflictError,
	rewriteFloorSegment,
	runChatTurn,
	runTurnHook,
} from "../src/index.js";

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

	it("历史旧库（v1 与 v86）离线迁移后双 Trigger 依然存在并生效", () => {
		for (const legacyVersion of [1, 86]) {
			const dbPath = createTempDbPath();
			const inputPath = createTempDbPath();
			const legacyDb = new Database(inputPath);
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

			migrateLegacyDatabase(inputPath, dbPath);
			const upgraded = StoryStore.open(dbPath);
			expect(upgraded.getSchemaVersion()).toBe(1);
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
		const native: LlmAssistantNative = {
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
			extension: "context.slot",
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

describe("G6 只读候选分页、兄弟计数与轻量树摘要", () => {
	it("25 个同楼冷候选分页按需加载，默认不返回完整正文且含子孙与最深叶节点信息", () => {
		const store = StoryStore.open(createTempDbPath());
		store.createStory({ id: "s1", title: "冷候选分页" });
		const user = store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "推开铁门。",
		});
		const candidateIds: string[] = [];
		for (let i = 1; i <= 25; i += 1) {
			const c = store.appendNode({
				id: `c-${i}`,
				storyId: "s1",
				parentId: user.id,
				role: "assistant",
				raw: `第 ${i} 版候选正文：${"风雪夜归人".repeat(25)}`,
				moveHead: i === 25,
			});
			candidateIds.push(c.id);
		}
		// 给第 2 个候选接上两层后续楼层
		const c2Child = store.appendNode({
			id: "c2-child",
			storyId: "s1",
			parentId: "c-2",
			role: "user",
			raw: "追上去。",
			moveHead: false,
		});
		const c2Leaf = store.appendNode({
			id: "c2-leaf",
			storyId: "s1",
			parentId: c2Child.id,
			role: "assistant",
			raw: "巷口已空。",
			moveHead: false,
		});

		const siblings = store.countSiblingsForNodes("s1", [
			user.id,
			"c-1",
			"c-25",
			c2Leaf.id,
		]);
		expect(siblings.get(user.id)).toEqual({ count: 1, index: 1 });
		expect(siblings.get("c-1")).toEqual({ count: 25, index: 1 });
		expect(siblings.get("c-25")).toEqual({ count: 25, index: 25 });
		expect(siblings.get(c2Leaf.id)).toEqual({ count: 1, index: 1 });

		const page1 = store.listNodeCandidates("c-1", { offset: 0, limit: 10 });
		expect(page1.total).toBe(25);
		expect(page1.offset).toBe(0);
		expect(page1.limit).toBe(10);
		expect(page1.candidates).toHaveLength(10);
		expect(page1.candidates.every((c) => c.content === undefined)).toBe(true);
		expect(page1.candidates[0]?.preview.length).toBeLessThanOrEqual(80);
		expect(page1.candidates[0]?.charCount).toBeGreaterThan(80);
		expect(page1.candidates[1]?.hasChildren).toBe(true);
		expect(page1.candidates[1]?.childCount).toBe(1);
		expect(page1.candidates[1]?.latestLeafId).toBe(c2Leaf.id);

		const page3 = store.listNodeCandidates("c-1", { offset: 20, limit: 10 });
		expect(page3.candidates).toHaveLength(5);
		expect(page3.candidates[4]?.id).toBe("c-25");
		expect(page3.candidates[4]?.isHead).toBe(true);

		const singleFull = store.listNodeCandidates("c-2", {
			offset: 1,
			limit: 1,
			includeContent: true,
		});
		expect(singleFull.candidates).toHaveLength(1);
		expect(singleFull.candidates[0]?.id).toBe("c-2");
		expect(singleFull.candidates[0]?.content).toContain("第 2 版候选正文");

		const nonFinite = store.listNodeCandidates("c-1", {
			offset: Number.NaN,
			limit: Number.POSITIVE_INFINITY,
		});
		expect(nonFinite.offset).toBe(0);
		expect(nonFinite.limit).toBe(10);
		expect(nonFinite.candidates).toHaveLength(10);

		const summaries = store.listStoryNodeSummaries("s1");
		expect(summaries).toHaveLength(28);
		expect(summaries[0]?.preview).toBe("推开铁门。");
		expect(
			summaries.every((s) => s.preview.length <= 80 && !("raw" in s)),
		).toBe(true);
		store.close();
	});

	it("局部重写（replace / truncate_continue）与 director_cue / ooc_directive 通过真触发器且不截断既有兄弟/子孙", async () => {
		const dbPath = createTempDbPath();
		const store = StoryStore.open(dbPath);
		let t1Id = "";
		let preservedChildId = "";
		try {
			store.createStory({ id: "s-rewrite", title: "局部重写与导演提示" });
			const template = createDefaultContextTemplate({
				structuredOutput: "text-tags",
			});

			const streamClient: LlmStreamingClient = {
				async complete(request) {
					const usr = request.messages.at(-1)?.content ?? "";
					const replacement = usr.includes("截断")
						? "铜钟突然在雾里响了三声。"
						: "夜风把港灯吹得微晃，远处的潮声更清晰了。";
					return {
						text: replacement,
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "fake",
						channel: "local",
						usage: {
							promptTokens: 20,
							completionTokens: 10,
							totalTokens: 30,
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
				},
				stream() {
					const text =
						"林雪站在码头边，远处旧灯塔的灯火一明一灭。门外传来了低沉的脚步声。";
					return createEventStream(async (emit) => {
						emit({ type: "text_delta", delta: text });
						return {
							text,
							reasoning: "",
							toolCalls: [],
							finishReason: "stop",
							stopReason: "stop",
							model: "fake",
							channel: "local",
							usage: {
								promptTokens: 30,
								completionTokens: 20,
								totalTokens: 50,
								reasoningTokens: 0,
								cachedTokens: 0,
							},
							raw: null,
							cached: false,
							attempts: 1,
							rounds: 1,
							truncation: null,
							continuation: { text, reasoning: "" },
						};
					});
				},
			};

			// 1) 正常回合 + OOC 批注，再分出既有子孙枝条
			const t1 = await runChatTurn({
				store,
				client: streamClient,
				storyId: "s-rewrite",
				userText: "我走向码头查看。",
				oocDirective: "保持克制冷静的悬疑基调",
				template,
				budgetTokens: 16_000,
				structuredOutput: "text-tags",
				model: "fake",
			});
			t1Id = t1.node.id;
			expect(store.getNodeMetadata(t1.userNode.id)?.oocDirective).toBe(
				"保持克制冷静的悬疑基调",
			);
			expect(store.getNodeMetadata(t1.userNode.id)?.turnKind ?? "normal").toBe(
				"normal",
			);

			// 2) director_cue 导演指示（无截断，且后续建一个兄弟与子孙验证零截断）
			const tCue = await runChatTurn({
				store,
				client: streamClient,
				storyId: "s-rewrite",
				userText: "",
				oocDirective: "让守港人推门进来并带出线索",
				turnKind: "director_cue",
				template,
				budgetTokens: 16_000,
				structuredOutput: "text-tags",
				model: "fake",
			});
			expect(store.getNodeMetadata(tCue.userNode.id)?.turnKind).toBe(
				"director_cue",
			);
			expect(store.getNode(tCue.userNode.id)?.raw).toBe(
				"让守港人推门进来并带出线索",
			);
			const preservedChild = store.appendNode({
				id: "child-descendant",
				storyId: "s-rewrite",
				parentId: tCue.node.id,
				role: "user",
				raw: "后续既有子孙节点",
			});
			preservedChildId = preservedChild.id;

			// 3) 对 t1.node（带既有子孙 tCue/preservedChild）做局部重写（replace 与 truncate_continue）
			const t1OriginalRaw = t1.node.raw;
			const replaced = await rewriteFloorSegment({
				store,
				client: streamClient,
				storyId: "s-rewrite",
				nodeId: t1.node.id,
				quote: "远处旧灯塔的灯火一明一灭。",
				instruction: "改写灯光氛围",
				mode: "replace",
			});
			expect(replaced.node.id).not.toBe(t1.node.id);
			expect(replaced.node.parentId).toBe(t1.node.parentId);
			expect(store.getNode(t1.node.id)?.raw).toBe(t1OriginalRaw);
			expect(store.getNode(preservedChild.id)?.raw).toBe("后续既有子孙节点");
			expect(store.getNodeMetadata(replaced.node.id)?.rewriteSourceNodeId).toBe(
				t1.node.id,
			);

			const truncated = await rewriteFloorSegment({
				store,
				client: streamClient,
				storyId: "s-rewrite",
				nodeId: t1.node.id,
				quote: "林雪站在码头边，",
				instruction: "从这里截断并转为钟声",
				mode: "truncate_continue",
			});
			expect(truncated.node.parentId).toBe(t1.node.parentId);
			expect(truncated.node.raw).toContain("铜钟突然在雾里响了三声。");
			expect(store.getNode(t1.node.id)?.raw).toBe(t1OriginalRaw);
			expect(store.getNode(preservedChild.id)?.raw).toBe("后续既有子孙节点");
			expect(store.getNodeMetadata(truncated.node.id)?.rewriteRange?.mode).toBe(
				"truncate_continue",
			);
		} finally {
			store.close();
		}

		// 4) 验证真数据库触发器 nodes_immutable & nodes_no_delete 拦截篡改/删除
		const rawDb = new Database(dbPath);
		try {
			expect(() =>
				rawDb.prepare("UPDATE nodes SET raw = '篡改' WHERE id = ?").run(t1Id),
			).toThrow(/原文不可修改/);
			expect(() =>
				rawDb.prepare("DELETE FROM nodes WHERE id = ?").run(preservedChildId),
			).toThrow(/I4 violation/);
		} finally {
			rawDb.close();
		}
	});
});
