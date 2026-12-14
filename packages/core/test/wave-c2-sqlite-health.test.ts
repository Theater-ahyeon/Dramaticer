import {
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	LATEST_SCHEMA_VERSION,
	StoryStore,
	createDefaultBackgroundJobRegistry,
	drainBackgroundJobs,
	isBackgroundJobStale,
} from "../src/index.js";
import type { LlmClient } from "../src/llm/types.js";
import { ensureNonVec0ChunkVectorsIndex } from "../src/store/housekeeping.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../src/store/migrations.js";
import { searchVectorsInMemoryFallbackAsync } from "../src/store/repos/memory-vectors.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "dramaticer-c2-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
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

interface SchemaSnapshot {
	readonly tables: ReadonlyMap<
		string,
		readonly {
			readonly name: string;
			readonly type: string;
			readonly notnull: number;
			readonly dflt_value: string | null;
			readonly pk: number;
		}[]
	>;
	readonly indexes: ReadonlyMap<string, readonly string[]>;
	readonly triggers: readonly {
		readonly name: string;
		readonly tbl_name: string;
	}[];
}

function captureUserSchema(db: Database.Database): SchemaSnapshot {
	const tableRows = db
		.prepare(
			`SELECT name FROM sqlite_master
			WHERE type = 'table'
				AND name NOT LIKE 'sqlite_%'
				AND name NOT LIKE 'chunks_fts%'
				AND name NOT LIKE 'assistant_message_text%'
				AND name NOT LIKE 'chunk_vectors_%'
			ORDER BY name`,
		)
		.all() as { readonly name: string }[];

	const tables = new Map<
		string,
		readonly {
			readonly name: string;
			readonly type: string;
			readonly notnull: number;
			readonly dflt_value: string | null;
			readonly pk: number;
		}[]
	>();
	const indexes = new Map<string, readonly string[]>();

	for (const { name } of tableRows) {
		const cols = db.prepare(`PRAGMA table_info("${name}")`).all() as {
			readonly name: string;
			readonly type: string;
			readonly notnull: number;
			readonly dflt_value: string | null;
			readonly pk: number;
		}[];
		tables.set(
			name,
			cols.map((c) => ({
				name: c.name,
				type: c.type,
				notnull: c.notnull,
				dflt_value: c.dflt_value,
				pk: c.pk,
			})),
		);

		const idxRows = db.prepare(`PRAGMA index_list("${name}")`).all() as {
			readonly name: string;
			readonly unique: number;
			readonly origin: string;
		}[];
		for (const idx of idxRows) {
			if (idx.origin === "pk" || idx.origin === "u") continue;
			const idxCols = db.prepare(`PRAGMA index_info("${idx.name}")`).all() as {
				readonly name: string | null;
			}[];
			indexes.set(
				`${name}:${idx.name}:${idx.unique}`,
				idxCols.map((c) => c.name ?? "<expr>"),
			);
		}
	}

	const triggers = db
		.prepare(
			"SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
		)
		.all() as { readonly name: string; readonly tbl_name: string }[];

	return { tables, indexes, triggers };
}

function makeDummyTraceJson(params: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly createdAt: string;
}): string {
	return JSON.stringify({
		storyId: params.storyId,
		nodeId: params.nodeId,
		parentNodeId: params.parentNodeId,
		templateId: "default",
		turnMode: "fast",
		profile: "native",
		createdAt: params.createdAt,
		context: {
			budgetTokens: 4096,
			totalTokens: 512,
			entries: [
				{
					segmentId: "history",
					kind: "slot",
					slot: "history",
					source: "history:10",
					priority: 100,
					tokens: 400,
					status: "included",
					preview: "超长上下文预览".repeat(40),
				},
			],
		},
		llm: {
			role: "writer",
			model: "test-model",
			channel: "test-ch",
			stopReason: "stop",
			finishReason: "stop",
			truncations: [],
			usage: {
				promptTokens: 400,
				completionTokens: 112,
				totalTokens: 512,
				reasoningTokens: 0,
				cachedTokens: 200,
			},
			attempts: 1,
			rounds: 1,
			cached: true,
		},
		cache: {
			hitTokens: 200,
			promptTokens: 400,
			source: "channel",
			prefixZones: { cold: "a".repeat(200) },
		},
		tools: {
			transport: "function-call",
			rounds: 1,
			maxRounds: 3,
			capped: false,
			calls: [
				{ name: "ledger_read", ok: true, error: null, permission: "read" },
			],
			rejected: [],
		},
		structured: {
			mode: "function-call",
			acceptedStateUpdates: 1,
			acceptedNotes: 0,
			issues: [{ code: "minor", message: "detail" }],
		},
		timing: { firstTokenMs: 40, durationMs: 180 },
		deep: null,
		run: null,
	});
}

describe("Wave C2: 基准 DDL、INCREMENTAL auto_vacuum、保洁裁剪、分支隔离与非阻塞向量回退", () => {
	it.each([true, false])(
		"BASELINE_DDL (vec0=%s) 与 v1..LATEST 增量迁移表/列/索引/触发器严格等价，且开启 INCREMENTAL auto_vacuum",
		(vec0Available) => {
			const baselineDb = new Database(":memory:");
			const incrementalDb = new Database(":memory:");
			try {
				if (vec0Available) {
					sqliteVec.load(baselineDb);
					sqliteVec.load(incrementalDb);
				}
				const migrations = buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS, {
					vec0Available,
				});
				applyMigrations(baselineDb, migrations);
				applyMigrations(incrementalDb, [...migrations], {
					forceIncremental: true,
				});

				expect(baselineDb.pragma("user_version", { simple: true })).toBe(
					LATEST_SCHEMA_VERSION,
				);
				expect(incrementalDb.pragma("user_version", { simple: true })).toBe(
					LATEST_SCHEMA_VERSION,
				);
				expect(baselineDb.pragma("auto_vacuum", { simple: true })).toBe(2);

				const baseSnap = captureUserSchema(baselineDb);
				const incSnap = captureUserSchema(incrementalDb);

				expect([...baseSnap.tables.keys()]).toEqual([...incSnap.tables.keys()]);
				for (const [tableName, cols] of incSnap.tables) {
					expect(baseSnap.tables.get(tableName)).toEqual(cols);
				}

				expect([...baseSnap.indexes.keys()].sort()).toEqual(
					[...incSnap.indexes.keys()].sort(),
				);
				for (const [idxKey, idxCols] of incSnap.indexes) {
					expect(baseSnap.indexes.get(idxKey)).toEqual(idxCols);
				}

				expect(baseSnap.triggers).toEqual(incSnap.triggers);
				const triggerNames = baseSnap.triggers.map((t) => t.name);
				expect(triggerNames).toContain("nodes_immutable");
				expect(triggerNames).toContain("nodes_no_delete");
				expect(triggerNames).toContain("player_edits_immutable");
				expect(triggerNames).toContain("player_edits_no_delete");

				if (!vec0Available) {
					expect(
						baseSnap.indexes.has("chunk_vectors:chunk_vectors_story_idx:0"),
					).toBe(true);
				}
			} finally {
				baselineDb.close();
				incrementalDb.close();
			}
		},
	);

	it("StoryStore.open(':memory:') 冷启启用 INCREMENTAL 且显著快于 102 版线性迁移", () => {
		const warmupStore = StoryStore.open(":memory:");
		warmupStore.close();

		const warmupInc = new Database(":memory:");
		sqliteVec.load(warmupInc);
		applyMigrations(
			warmupInc,
			[...buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS)],
			{ forceIncremental: true },
		);
		warmupInc.close();

		const openSamples: number[] = [];
		const incSamples: number[] = [];
		for (let i = 0; i < 5; i += 1) {
			const start = performance.now();
			const store = StoryStore.open(":memory:");
			const elapsedMs = performance.now() - start;
			openSamples.push(elapsedMs);
			try {
				expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
				const av = store.extensionDb.prepare("PRAGMA auto_vacuum").get() as {
					readonly auto_vacuum: number;
				};
				expect(av.auto_vacuum).toBe(2);
			} finally {
				store.close();
			}

			const rawInc = new Database(":memory:");
			try {
				sqliteVec.load(rawInc);
				const incStart = performance.now();
				applyMigrations(
					rawInc,
					[...buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS)],
					{ forceIncremental: true },
				);
				incSamples.push(performance.now() - incStart);
			} finally {
				rawInc.close();
			}
		}

		openSamples.sort((a, b) => a - b);
		incSamples.sort((a, b) => a - b);
		const medianOpenMs = openSamples[Math.floor(openSamples.length / 2)] ?? 0;
		const medianIncMs = incSamples[Math.floor(incSamples.length / 2)] ?? 0;

		// 同一 worker 并发负载下对比 102 版线性迁移：包含建库与 vec0 的完整 StoryStore.open 仍应显著更快
		expect(medianOpenMs).toBeLessThan(medianIncMs * 0.7);
		expect(medianOpenMs).toBeLessThan(120);
	});

	it("存量 auto_vacuum=0 磁盘库普通启动不阻塞 VACUUM；仅跨版本升级或显式维护开启 INCREMENTAL", () => {
		const dir = createTempDir();
		const currentDbPath = join(dir, "current-none.sqlite");

		// 1. 构造已是最新版的 auto_vacuum=0 旧库
		const rawCurrent = new Database(currentDbPath);
		sqliteVec.load(rawCurrent);
		rawCurrent.pragma("auto_vacuum = NONE");
		applyMigrations(
			rawCurrent,
			[...buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS)],
			{ forceIncremental: true },
		);
		rawCurrent.pragma("auto_vacuum = NONE");
		rawCurrent.exec("VACUUM");
		expect(rawCurrent.pragma("auto_vacuum", { simple: true })).toBe(0);
		rawCurrent.close();

		// 普通重启绝不偷偷 VACUUM 改写 auto_vacuum
		const reopened = StoryStore.open(currentDbPath);
		try {
			const avBefore = reopened.extensionDb
				.prepare("PRAGMA auto_vacuum")
				.get() as { readonly auto_vacuum: number };
			expect(avBefore.auto_vacuum).toBe(0);
			const hkNoConvert = reopened.runHousekeeping();
			expect(hkNoConvert.convertedAutoVacuum).toBe(false);
			expect(hkNoConvert.incrementalVacuumRan).toBe(false);
			expect(hkNoConvert.autoVacuumMode).toBe(0);

			// 显式 compactAutoVacuum: true 才一次性转换
			const hkConvert = reopened.runHousekeeping({ compactAutoVacuum: true });
			expect(hkConvert.convertedAutoVacuum).toBe(true);
			expect(hkConvert.autoVacuumMode).toBe(2);
			expect(hkConvert.incrementalVacuumRan).toBe(true);
		} finally {
			reopened.close();
		}

		// 2. 跨版本升级（v100 -> LATEST）时，有版本化快照护航并一次性开启 INCREMENTAL
		const legacyDbPath = join(dir, "legacy-v100.sqlite");
		const rawLegacy = new Database(legacyDbPath);
		sqliteVec.load(rawLegacy);
		rawLegacy.pragma("auto_vacuum = NONE");
		const upTo100 = buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS).slice(0, 100);
		applyMigrations(rawLegacy, upTo100);
		rawLegacy.pragma("auto_vacuum = NONE");
		rawLegacy.exec("VACUUM");
		expect(rawLegacy.pragma("auto_vacuum", { simple: true })).toBe(0);
		rawLegacy.close();

		const upgraded = StoryStore.open(legacyDbPath);
		try {
			expect(upgraded.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			const avAfterUpgrade = upgraded.extensionDb
				.prepare("PRAGMA auto_vacuum")
				.get() as { readonly auto_vacuum: number };
			expect(avAfterUpgrade.auto_vacuum).toBe(2);
			const snapshotNames = readdirSync(dir).filter(
				(name) =>
					name.startsWith(
						`legacy-v100.sqlite.pre-v100-to-v${LATEST_SCHEMA_VERSION}-`,
					) &&
					/^\d{8}T\d{9}Z-\d+\.bak$/.test(
						name.slice(
							`legacy-v100.sqlite.pre-v100-to-v${LATEST_SCHEMA_VERSION}-`
								.length,
						),
					),
			);
			expect(snapshotNames).toHaveLength(1);
		} finally {
			upgraded.close();
		}
	});

	it("runHousekeeping 确定性裁剪 traces/background_jobs/context_packs/sandbox_rejections 与孤儿备份，且严守 I4 不碰 nodes/player_edits", () => {
		const dir = createTempDir();
		const dbPath = join(dir, "housekeeping.db");
		const store = StoryStore.open(dbPath);
		try {
			store.createStory({ id: "s1", title: "保洁测试" });
			const baseMs = Date.UTC(2026, 11, 8, 12, 0, 0);
			let parentId: string | null = null;

			// 写入 210 层节点、210 条 traces、60 条 context_packs
			for (let i = 0; i < 210; i += 1) {
				const createdAt = new Date(baseMs - (210 - i) * 60_000).toISOString();
				const node = store.appendNode({
					id: `n-${i}`,
					storyId: "s1",
					parentId,
					role: "assistant",
					raw: `第 ${i} 楼不可变原文`,
					createdAt,
				});
				parentId = node.id;
				store.extensionDb
					.prepare(
						"INSERT INTO traces (node_id, story_id, trace, created_at) VALUES (?, ?, ?, ?)",
					)
					.run(
						node.id,
						"s1",
						makeDummyTraceJson({
							storyId: "s1",
							nodeId: node.id,
							parentNodeId: node.parentId,
							createdAt,
						}),
						createdAt,
					);
				if (i < 60) {
					store.extensionDb
						.prepare(
							"INSERT INTO context_packs (node_id, story_id, payload, created_at) VALUES (?, ?, ?, ?)",
						)
						.run(node.id, "s1", JSON.stringify({ idx: i }), createdAt);
				}
			}

			// 写入 520 条 sandbox_rejections
			for (let i = 0; i < 520; i += 1) {
				store.recordSandboxRejection({
					storyId: "s1",
					nodeId: "n-0",
					renderer: "card",
					kind: "network",
					target: `https://example.invalid/${i}`,
					reason: "blocked",
				});
			}

			// 写入 background_jobs（旧 done、旧 stale、新 done、旧 pending、旧 failed）
			const oldIso = new Date(baseMs - 40 * 86_400_000).toISOString();
			const freshIso = new Date(baseMs - 5 * 86_400_000).toISOString();
			const insertJob = store.extensionDb.prepare(
				`INSERT INTO background_jobs (story_id, node_id, kind, status, attempts, created_at, finished_at)
				VALUES (?, ?, ?, ?, 1, ?, ?)`,
			);
			insertJob.run("s1", "n-0", "events", "done", oldIso, oldIso);
			insertJob.run("s1", "n-1", "events", "stale", oldIso, oldIso);
			insertJob.run("s1", "n-2", "events", "done", freshIso, freshIso);
			insertJob.run("s1", "n-3", "events", "pending", oldIso, null);
			insertJob.run("s1", "n-4", "events", "failed", oldIso, oldIso);

			// 写入 player_edits（I4 绝不删改）
			store.savePlayerEdit({
				storyId: "s1",
				nodeId: "n-0",
				kind: "state",
				target: "hp",
				value: 99,
				locked: true,
				source: "player",
			});

			// 写入孤儿 .pre-restore-*.bak 与受保护的 .sqlite.bak
			writeFileSync(
				`${dbPath}.pre-restore-1700000000000.sqlite.bak`,
				"orphan1",
			);
			writeFileSync(`${dbPath}.pre-restore-1700000000001.bak`, "orphan2");
			writeFileSync(`${dbPath}.sqlite.bak`, "keep-me");

			const res = store.runHousekeeping({ nowMs: baseMs });
			expect(res.autoVacuumMode).toBe(2);
			expect(res.incrementalVacuumRan).toBe(true);
			expect(res.compactedTraces).toBe(10);
			expect(res.purgedBackgroundJobs).toBe(2);
			expect(res.prunedContextPacks).toBe(10);
			expect(res.prunedSandboxRejections).toBe(20);
			expect(res.removedOrphanRestoreBaks).toBe(2);

			// 幂等性二次运行不再裁剪
			const res2 = store.runHousekeeping({ nowMs: baseMs });
			expect(res2.compactedTraces).toBe(0);
			expect(res2.purgedBackgroundJobs).toBe(0);
			expect(res2.prunedContextPacks).toBe(0);
			expect(res2.prunedSandboxRejections).toBe(0);
			expect(res2.removedOrphanRestoreBaks).toBe(0);

			// 验证旧 trace 已压缩但仍可正常读取核心统计，新 trace 保留明细
			const oldTrace = store.getTurnTrace("n-0");
			expect(oldTrace?.context.entries).toEqual([]);
			expect(oldTrace?.context.totalTokens).toBe(512);
			expect(oldTrace?.llm.usage.totalTokens).toBe(512);
			expect(oldTrace?.cache?.prefixZones).toBeUndefined();
			const recentTrace = store.getTurnTrace("n-209");
			expect(recentTrace?.context.entries).toHaveLength(1);
			expect(recentTrace?.cache?.prefixZones).toBeDefined();

			// 验证剩余行数
			const counts = {
				nodes: (
					store.extensionDb
						.prepare("SELECT COUNT(*) AS c FROM nodes")
						.get() as { readonly c: number }
				).c,
				playerEdits: store.listPlayerEdits("s1").length,
				contextPacks: (
					store.extensionDb
						.prepare("SELECT COUNT(*) AS c FROM context_packs")
						.get() as { readonly c: number }
				).c,
				sandboxRejections: (
					store.extensionDb
						.prepare("SELECT COUNT(*) AS c FROM sandbox_rejections")
						.get() as { readonly c: number }
				).c,
				jobs: (
					store.extensionDb
						.prepare("SELECT COUNT(*) AS c FROM background_jobs")
						.get() as { readonly c: number }
				).c,
			};
			expect(counts.nodes).toBe(210);
			expect(counts.playerEdits).toBe(1);
			expect(counts.contextPacks).toBe(50);
			expect(counts.sandboxRejections).toBe(500);
			expect(counts.jobs).toBe(3);

			expect(existsSync(`${dbPath}.pre-restore-1700000000000.sqlite.bak`)).toBe(
				false,
			);
			expect(existsSync(`${dbPath}.pre-restore-1700000000001.bak`)).toBe(false);
			expect(existsSync(`${dbPath}.sqlite.bak`)).toBe(true);
		} finally {
			store.close();
		}
	});

	it("分支 SQL 隔离：listEntityRelations / listOpenThreads / listPendingWorldBeats 按祖先路径严格隔离旁支", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-branch", title: "分支隔离" });
			const root = store.appendNode({
				id: "n0",
				storyId: "s-branch",
				parentId: null,
				role: "system",
				raw: "开端",
			});
			const shared = store.appendNode({
				id: "n1",
				storyId: "s-branch",
				parentId: root.id,
				role: "assistant",
				raw: "公共节点",
			});
			const branchA = store.appendNode({
				id: "a1",
				storyId: "s-branch",
				parentId: shared.id,
				role: "assistant",
				raw: "分支 A",
			});
			const branchB = store.appendNode({
				id: "b1",
				storyId: "s-branch",
				parentId: shared.id,
				role: "assistant",
				raw: "分支 B",
				moveHead: false,
			});

			const alice = store.upsertEntity({
				storyId: "s-branch",
				kind: "character",
				name: "Alice",
				source: "manual",
			});
			const bob = store.upsertEntity({
				storyId: "s-branch",
				kind: "character",
				name: "Bob",
				source: "manual",
			});

			store.upsertEntityRelation({
				id: "rel-global",
				storyId: "s-branch",
				sourceEntityId: alice.id,
				relationType: "认识",
				targetEntityId: bob.id,
				anchorNodeId: null,
			});
			store.upsertEntityRelation({
				id: "rel-shared",
				storyId: "s-branch",
				sourceEntityId: alice.id,
				relationType: "同行",
				targetEntityId: bob.id,
				anchorNodeId: shared.id,
			});
			store.upsertEntityRelation({
				id: "rel-a",
				storyId: "s-branch",
				sourceEntityId: alice.id,
				relationType: "结盟",
				targetEntityId: bob.id,
				anchorNodeId: branchA.id,
			});
			store.upsertEntityRelation({
				id: "rel-b",
				storyId: "s-branch",
				sourceEntityId: alice.id,
				relationType: "决裂",
				targetEntityId: bob.id,
				anchorNodeId: branchB.id,
			});

			expect(
				store
					.listEntityRelations("s-branch", { anchorNodeId: branchA.id })
					.map((r) => r.id)
					.sort(),
			).toEqual(["rel-a", "rel-global", "rel-shared"]);
			expect(
				store
					.listEntityRelations("s-branch", { anchorNodeId: branchB.id })
					.map((r) => r.id)
					.sort(),
			).toEqual(["rel-b", "rel-global", "rel-shared"]);
			expect(store.listEntityRelations("s-branch")).toHaveLength(4);

			store.upsertOpenThread({
				id: "th-global",
				storyId: "s-branch",
				title: "全局伏笔",
				sourceNodeId: null,
			});
			store.upsertOpenThread({
				id: "th-shared",
				storyId: "s-branch",
				title: "公共伏笔",
				sourceNodeId: shared.id,
			});
			store.upsertOpenThread({
				id: "th-a",
				storyId: "s-branch",
				title: "分支 A 伏笔",
				sourceNodeId: branchA.id,
			});
			store.upsertOpenThread({
				id: "th-b",
				storyId: "s-branch",
				title: "分支 B 伏笔",
				sourceNodeId: branchB.id,
			});
			store.upsertOpenThread({
				id: "th-resolved-b",
				storyId: "s-branch",
				title: "仅在 B 兑现的伏笔",
				status: "resolved",
				sourceNodeId: shared.id,
				resolvedNodeId: branchB.id,
			});

			expect(
				store
					.listOpenThreads("s-branch", { anchorNodeId: branchA.id })
					.map((t) => t.id)
					.sort(),
			).toEqual(["th-a", "th-global", "th-shared"]);
			expect(
				store
					.listOpenThreads("s-branch", { nodeId: branchB.id })
					.map((t) => t.id)
					.sort(),
			).toEqual(["th-b", "th-global", "th-resolved-b", "th-shared"]);

			store.insertPendingWorldBeats([
				{
					id: "beat-shared",
					storyId: "s-branch",
					sourceNodeId: shared.id,
					title: "公共幕后",
					summary: "共同路径产生的提案",
					visibility: "rumor",
				},
				{
					id: "beat-a",
					storyId: "s-branch",
					sourceNodeId: branchA.id,
					title: "分支 A 幕后",
					summary: "仅 A 可见",
					visibility: "approach",
				},
				{
					id: "beat-b",
					storyId: "s-branch",
					sourceNodeId: branchB.id,
					title: "分支 B 幕后",
					summary: "仅 B 可见",
					visibility: "approach",
				},
			]);
			store.updatePendingWorldBeatStatus(
				"s-branch",
				"beat-shared",
				"surfaced",
				branchB.id,
			);

			expect(
				store
					.listPendingWorldBeats("s-branch", { anchorNodeId: branchA.id })
					.map((b) => b.id),
			).toEqual(["beat-a"]);
			expect(
				store
					.listPendingWorldBeats("s-branch", { nodeId: branchB.id })
					.map((b) => b.id),
			).toEqual(["beat-shared", "beat-b"]);
		} finally {
			store.close();
		}
	});

	it("drainBackgroundJobs 与 isBackgroundJobStale 切换为 getPathMetaToNode，不加载全正文", async () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-drain", title: "轻路径排空" });
			const u1 = store.appendNode({
				id: "u1",
				storyId: "s-drain",
				parentId: null,
				role: "user",
				raw: "进入大厅",
			});
			store.appendNode({
				id: "a1",
				storyId: "s-drain",
				parentId: u1.id,
				role: "assistant",
				raw: "大厅空无一人。",
			});
			const metaSpy = vi.spyOn(store, "getPathMetaToNode");
			const headSpy = vi.spyOn(store, "getPathToHead");
			const registry = createDefaultBackgroundJobRegistry();
			const dummyClient: LlmClient = {
				async complete() {
					throw new Error("should not call LLM");
				},
			};
			await drainBackgroundJobs({
				store,
				registry,
				client: dummyClient,
				storyId: "s-drain",
				kinds: [],
			});
			expect(metaSpy).toHaveBeenCalledWith("a1");

			headSpy.mockClear();
			metaSpy.mockClear();
			const stale = isBackgroundJobStale(store, {
				id: 1,
				storyId: "s-drain",
				nodeId: "a1",
				kind: "events",
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: "2026-12-08T00:00:00.000Z",
				startedAt: "2026-12-08T00:00:00.000Z",
				finishedAt: null,
				llmCalls: 0,
				llmTokens: 0,
				anchorNodeId: null,
				storyRevision: null,
			});
			expect(stale).toBe(false);
			expect(metaSpy).toHaveBeenCalledWith("a1");
			expect(headSpy).not.toHaveBeenCalled();
		} finally {
			store.close();
		}
	});

	it("非 vec0 回退表补齐 (story_id, node_id) 索引，且异步分批向量检索在批间让出事件循环", async () => {
		const db = new Database(":memory:");
		try {
			const migrations = buildMigrations(4, { vec0Available: false });
			applyMigrations(db, migrations);

			// 模拟缺失索引的存量非 vec0 库也能自动补齐 chunk_vectors_story_idx
			db.exec("DROP INDEX chunk_vectors_story_idx");
			ensureNonVec0ChunkVectorsIndex(db);

			const idxList = db
				.prepare("PRAGMA index_list('chunk_vectors')")
				.all() as { readonly name: string }[];
			expect(idxList.map((r) => r.name)).toContain("chunk_vectors_story_idx");

			const plan = (
				db
					.prepare(
						"EXPLAIN QUERY PLAN SELECT chunk_id FROM chunk_vectors WHERE story_id = ? AND node_id = ?",
					)
					.all("s-vec", "n-1") as { readonly detail: string }[]
			)
				.map((r) => r.detail)
				.join(" | ");
			expect(plan).toContain("chunk_vectors_story_idx");

			db.prepare(
				"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
			).run("s-vec", "向量测试", "2026-12-08T00:00:00.000Z");
			db.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
			).run("n-1", "s-vec", "正文", "2026-12-08T00:00:00.000Z");

			const insertChunk = db.prepare(
				"INSERT INTO chunks (id, story_id, node_id, ordinal, text, parent_ordinal, parent_text) VALUES (?, ?, ?, ?, ?, ?, ?)",
			);
			const insertVec = db.prepare(
				"INSERT INTO chunk_vectors (chunk_id, story_id, node_id, embedding) VALUES (?, ?, ?, ?)",
			);
			db.transaction(() => {
				for (let i = 1; i <= 250; i += 1) {
					insertChunk.run(
						i,
						"s-vec",
						"n-1",
						i - 1,
						`段落 ${i}`,
						i - 1,
						`父段 ${i}`,
					);
					const vec =
						i === 240
							? [1, 0, 0, 0]
							: i === 120
								? [0.95, 0.05, 0, 0]
								: [0, 1, 0, 0];
					insertVec.run(
						i,
						"s-vec",
						"n-1",
						Buffer.from(new Float32Array(vec).buffer),
					);
				}
			})();

			let yieldedDuringScan = false;
			const timer = setImmediate(() => {
				yieldedDuringScan = true;
			});

			const hits = await searchVectorsInMemoryFallbackAsync(db, [1, 0, 0, 0], {
				storyId: "s-vec",
				limit: 2,
				batchSize: 50,
			});
			clearImmediate(timer);

			expect(yieldedDuringScan).toBe(true);
			expect(hits.map((h) => h.chunkId)).toEqual([240, 120]);
			expect(hits[0]?.distance).toBeCloseTo(0, 6);
		} finally {
			db.close();
		}
	});
});
