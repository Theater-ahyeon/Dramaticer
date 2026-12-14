import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../../../scripts/legacy-v109/migrations.js";
import { migrateLegacyDatabase } from "../../../scripts/migrate-legacy-v109.js";
import { DEFAULT_DIRECTOR_CONFIG, StoryStore } from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-g7-"));
	tempDirs.push(dir);
	return dir;
}

function createTempDbPath(): string {
	return join(createTempDir(), "story.sqlite");
}

function readUserVersion(dbPath: string): number {
	const db = new Database(dbPath, { readonly: true });
	try {
		return db.pragma("user_version", { simple: true }) as number;
	} finally {
		db.close();
	}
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

function readTableColumns(dbPath: string, tableName: string): string[] {
	const raw = new Database(dbPath, { readonly: true });
	try {
		const rows = raw.prepare(`PRAGMA table_info(${tableName})`).all() as {
			readonly name: string;
		}[];
		return rows.map((row) => row.name);
	} finally {
		raw.close();
	}
}

function seedLegacyDatabase(
	dbPath: string,
	legacyVersion: number,
	options: { readonly walMode?: boolean } = {},
): void {
	const db = new Database(dbPath);
	try {
		if (options.walMode) db.pragma("journal_mode = WAL");
		db.pragma("foreign_keys = ON");
		const vec0Available =
			process.env.DRAMATICER_SQLITE_DRIVER?.trim().toLowerCase() !== "node";
		if (vec0Available) sqliteVec.load(db);
		applyMigrations(
			db,
			buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS, { vec0Available }).slice(
				0,
				legacyVersion,
			),
		);

		const createdAt = "2026-01-15T08:00:00.000Z";
		const storyId = `story-v${legacyVersion}`;
		const userNodeId = `node-user-v${legacyVersion}`;
		const assistantNodeId = `node-asst-v${legacyVersion}`;
		if (legacyVersion >= 3) {
			db.prepare(
				"INSERT INTO stories (id, title, created_at, head_node_id) VALUES (?, ?, ?, NULL)",
			).run(storyId, `旧库故事 v${legacyVersion}`, createdAt);
		} else {
			db.prepare(
				"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
			).run(storyId, `旧库故事 v${legacyVersion}`, createdAt);
		}
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'user', ?, ?)",
		).run(userNodeId, storyId, `玩家开场 v${legacyVersion}`, createdAt);
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, 'assistant', ?, ?)",
		).run(
			assistantNodeId,
			storyId,
			userNodeId,
			`助手回应 v${legacyVersion}`,
			"2026-01-15T08:00:05.000Z",
		);
		if (legacyVersion >= 3) {
			db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
				assistantNodeId,
				storyId,
			);
		}
		db.prepare(
			`INSERT INTO state_diffs
				(story_id, node_id, ordinal, path, op, value, reason, source, created_at)
			VALUES (?, ?, 0, ?, 'set', ?, ?, 'model', ?)`,
		).run(
			storyId,
			assistantNodeId,
			JSON.stringify(["mvu", "hp"]),
			JSON.stringify(88),
			"旧库状态记录",
			createdAt,
		);
		if (legacyVersion >= 29) {
			if (legacyVersion >= 74) {
				db.prepare(
					`INSERT INTO background_jobs
						(id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at, llm_calls, llm_tokens)
					VALUES (1, ?, ?, 'events', 'done', 1, NULL, ?, ?, ?, 2, 345)`,
				).run(storyId, assistantNodeId, createdAt, createdAt, createdAt);
				db.prepare(
					`INSERT INTO background_jobs
						(id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at, llm_calls, llm_tokens)
					VALUES (2, ?, NULL, 'story_opening', 'pending', 0, NULL, ?, NULL, NULL, 0, 0)`,
				).run(storyId, createdAt);
			} else {
				db.prepare(
					`INSERT INTO background_jobs
						(id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at)
					VALUES (1, ?, ?, 'events', 'done', 1, NULL, ?, ?, ?)`,
				).run(storyId, assistantNodeId, createdAt, createdAt, createdAt);
				db.prepare(
					`INSERT INTO background_jobs
						(id, story_id, node_id, kind, status, attempts, last_error, created_at, started_at, finished_at)
					VALUES (2, ?, NULL, 'story_opening', 'pending', 0, NULL, ?, NULL, NULL)`,
				).run(storyId, createdAt);
			}
		}
		if (legacyVersion >= 24) {
			const cardDiffs = JSON.stringify([
				{ path: ["mvu", "hp"], op: "set", value: 90 },
			]);
			const cardBefore = JSON.stringify([
				{ path: ["mvu", "hp"], existed: true, value: 88 },
			]);
			if (legacyVersion >= 45) {
				db.prepare(
					`INSERT INTO ledger_change_cards
						(id, story_id, source, assistant_conversation_id, source_node_id, text, diffs, before, status, rejection_reason, created_at, decided_at)
					VALUES (?, ?, 'player', NULL, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
				).run(
					`card-v${legacyVersion}`,
					storyId,
					assistantNodeId,
					"生命调整为 90",
					cardDiffs,
					cardBefore,
					createdAt,
				);
			} else {
				db.prepare(
					`INSERT INTO ledger_change_cards
						(id, story_id, source, source_node_id, text, diffs, before, status, rejection_reason, created_at, decided_at)
					VALUES (?, ?, 'player', ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
				).run(
					`card-v${legacyVersion}`,
					storyId,
					assistantNodeId,
					"生命调整为 90",
					cardDiffs,
					cardBefore,
					createdAt,
				);
			}
		}
		if (legacyVersion >= 39) {
			db.prepare(
				`INSERT INTO story_settings
					(story_id, card_name, character_prompt, persona, template_id, model,
					 budget_tokens, structured_output, temperature, max_tokens, reasoning,
					 viewpoint, director_config, turn_mode, updated_at)
				VALUES (?, ?, ?, ?, NULL, NULL, 16000, 'function-call', 0.7, 2048, 'off', NULL, ?, 'deep', ?)`,
			).run(
				storyId,
				`测试角色 v${legacyVersion}`,
				"沉稳守望者",
				"旅人",
				JSON.stringify(DEFAULT_DIRECTOR_CONFIG),
				createdAt,
			);
		}
		if (legacyVersion >= 54) {
			db.prepare(
				`INSERT INTO scene_archives
					(end_node_id, story_id, start_node_id, floor_count, boundary, summary,
					 present, state_changes, clues_opened, clues_closed, created_at)
				VALUES (?, ?, ?, 2, 'scene-ends', ?, ?, ?, ?, ?, ?)`,
			).run(
				assistantNodeId,
				storyId,
				userNodeId,
				`第一场归档摘要 v${legacyVersion}`,
				JSON.stringify(["主角"]),
				JSON.stringify([{ path: ["mvu", "hp"], change: "生命变为 88" }]),
				JSON.stringify(["古钟暗号"]),
				JSON.stringify([]),
				createdAt,
			);
		}
		if (legacyVersion >= 64) {
			const blueprintDiffs = JSON.stringify([
				{
					action: "set",
					entry: {
						id: "premise-1",
						kind: "premise",
						source: "player",
						locked: false,
						coreQuestion: `谜团 v${legacyVersion}`,
						tone: "悬疑",
						endings: ["真相大白"],
						redLines: ["不违背设定"],
						tension: "medium",
					},
				},
			]);
			if (legacyVersion >= 65) {
				db.prepare(
					`INSERT INTO story_blueprints
						(node_id, seq, story_id, source, diffs, created_at)
					VALUES (?, 1, ?, 'player', ?, ?)`,
				).run(assistantNodeId, storyId, blueprintDiffs, createdAt);
			} else {
				db.prepare(
					`INSERT INTO story_blueprints
						(node_id, story_id, source, diffs, created_at)
					VALUES (?, ?, 'player', ?, ?)`,
				).run(assistantNodeId, storyId, blueprintDiffs, createdAt);
			}
		}
	} finally {
		db.close();
	}
}

afterEach(() => {
	Reflect.deleteProperty(process.env, "DRAMATICER_SQLITE_DRIVER");
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
});

describe("历史数据库离线迁移与运行时拒绝", () => {
	it.each([1, 39, 60, 64, 86])(
		"v%i 旧库离线迁移到版本 1 后保留故事数据并锁定双 Trigger",
		(legacyVersion) => {
			const inputPath = createTempDbPath();
			const outputPath = createTempDbPath();
			seedLegacyDatabase(inputPath, legacyVersion);

			const result = migrateLegacyDatabase(inputPath, outputPath);
			expect(result.schemaVersion).toBe(1);
			expect(result.normalizedSha256).toMatch(/^[0-9a-f]{64}$/);
			expect(readUserVersion(inputPath)).toBe(legacyVersion);

			const store = StoryStore.open(outputPath);
			try {
				const storyId = `story-v${legacyVersion}`;
				const assistantNodeId = `node-asst-v${legacyVersion}`;
				expect(store.getSchemaVersion()).toBe(1);
				expect(store.getStory(storyId)?.title).toBe(
					`旧库故事 v${legacyVersion}`,
				);
				expect(store.getHeadState(storyId).headRevision).toBe(0);
				expect(store.getStateSnapshot(assistantNodeId).state).toEqual({
					mvu: { hp: 88 },
				});
				if (legacyVersion >= 3) {
					expect(store.getPathToHead(storyId).map((node) => node.id)).toEqual([
						`node-user-v${legacyVersion}`,
						assistantNodeId,
					]);
				}
				if (legacyVersion >= 29) {
					expect(store.getBackgroundJob(1)).toMatchObject({
						status: "done",
						nodeId: assistantNodeId,
					});
					expect(store.getBackgroundJob(2)).toMatchObject({
						status: "pending",
						nodeId: null,
					});
				}
				if (legacyVersion >= 39) {
					expect(store.getStorySettings(storyId).turnMode).toBe("deep");
				}
				if (legacyVersion >= 64) {
					expect(store.readBlueprintEntries(assistantNodeId)).toHaveLength(1);
				}
			} finally {
				store.close();
			}
			const triggers = readNodeTriggers(outputPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");
		},
	);

	it("StoryStore 拒绝历史库且不修改源文件", () => {
		const inputPath = createTempDbPath();
		seedLegacyDatabase(inputPath, 86);
		expect(() => StoryStore.open(inputPath)).toThrow(/检测到旧版数据库 v86/);
		expect(readUserVersion(inputPath)).toBe(86);
	});

	it("输出文件已存在时拒绝覆盖", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		seedLegacyDatabase(inputPath, 86);
		const sentinel = Buffer.from("KEEP-EXISTING-OUTPUT");
		writeFileSync(outputPath, sentinel);
		expect(() => migrateLegacyDatabase(inputPath, outputPath)).toThrow(
			/已存在/,
		);
		expect(readFileSync(outputPath)).toEqual(sentinel);
		expect(readUserVersion(inputPath)).toBe(86);
	});

	it("迁移中途失败时清理输出并保留源库", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		seedLegacyDatabase(inputPath, 86);
		const conflict = new Database(inputPath);
		conflict.exec(
			"ALTER TABLE stories ADD COLUMN head_revision INTEGER NOT NULL DEFAULT 0",
		);
		conflict.close();

		expect(() => migrateLegacyDatabase(inputPath, outputPath)).toThrow(
			/head_revision/,
		);
		expect(existsSync(outputPath)).toBe(false);
		expect(readdirSync(dirname(outputPath))).toEqual([]);
		expect(readUserVersion(inputPath)).toBe(86);
		expect(readNodeTriggers(inputPath)).not.toContain("nodes_no_delete");
	});

	it("WAL 历史库被运行时拒绝且源数据保持不变", () => {
		const inputPath = createTempDbPath();
		seedLegacyDatabase(inputPath, 86, { walMode: true });
		const writer = new Database(inputPath);
		writer.pragma("wal_autocheckpoint = 0");
		writer
			.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
			)
			.run(
				"node-wal-only",
				"story-v86",
				"node-asst-v86",
				"仅存在于 WAL 帧中的玩家输入",
				"2026-01-15T09:00:00.000Z",
			);
		const reader = new Database(inputPath, { readonly: true });
		reader.exec("BEGIN");
		reader.prepare("SELECT count(*) FROM nodes").get();
		writer.close();
		reader.exec("COMMIT");
		reader.close();

		expect(() => StoryStore.open(inputPath)).toThrow(/检测到旧版数据库 v86/);
		expect(readUserVersion(inputPath)).toBe(86);
		const check = new Database(inputPath, { readonly: true });
		try {
			const row = check
				.prepare("SELECT raw FROM nodes WHERE id = 'node-wal-only'")
				.get() as { readonly raw: string } | undefined;
			expect(row?.raw).toBe("仅存在于 WAL 帧中的玩家输入");
		} finally {
			check.close();
		}
	});

	it("v89 离线迁移晋升 staged_axioms 并保留实体", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		seedLegacyDatabase(inputPath, 89);
		const db = new Database(inputPath);
		sqliteVec.load(db);
		db.prepare(
			`INSERT INTO entities (id, story_id, kind, name, normalized_name, description, source, created_at)
			 VALUES ('ent-lin', 'story-v89', 'character', '林雪', '林雪', '旧宅守夜人', 'character-card', '2026-01-15T08:00:00.000Z')`,
		).run();
		db.prepare(
			`INSERT INTO story_kv (story_id, key, value, updated_at)
			 VALUES ('story-v89', 'world_codex.staged_axioms', ?, '2026-01-15T08:05:00.000Z')`,
		).run(
			JSON.stringify([
				{
					id: "ax-1",
					title: "禁制",
					content: "午夜后不得离开主屋。",
					updatedAt: "2026-01-15T08:05:00.000Z",
				},
			]),
		);
		db.close();

		migrateLegacyDatabase(inputPath, outputPath);
		const store = StoryStore.open(outputPath);
		try {
			expect(
				store.getStoryValue("story-v89", "world_codex.staged_axioms"),
			).toBeNull();
			expect(
				store.listWorldAxioms("story-v89").map((item) => item.title),
			).toEqual(["禁制"]);
			expect(store.getEntity("ent-lin")?.name).toBe("林雪");
		} finally {
			store.close();
		}
	});

	it("v89 离线迁移回填中文二元检索并标记遗留向量", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		seedLegacyDatabase(inputPath, 89);
		const db = new Database(inputPath);
		sqliteVec.load(db);
		db.prepare(
			`INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at)
			 VALUES ('n-legacy-1', 'story-v89', NULL, 'assistant', '林雪把旧信放进木盒里。', '2026-01-15T08:00:00.000Z')`,
		).run();
		db.prepare(
			`INSERT INTO chunks (id, story_id, node_id, ordinal, text, parent_ordinal, parent_text)
			 VALUES (1, 'story-v89', 'n-legacy-1', 0, '林雪把旧信放进木盒里。', 0, '林雪把旧信放进木盒里。')`,
		).run();
		db.prepare(
			`INSERT INTO chunks_fts (rowid, text, node_id, story_id)
			 VALUES (1, '林雪把旧信放进木盒里', 'n-legacy-1', 'story-v89')`,
		).run();
		db.prepare(
			`INSERT INTO chunk_vectors (chunk_id, story_id, node_id, embedding)
			 VALUES (1, 'story-v89', 'n-legacy-1', ?)`,
		).run(Buffer.from(new Float32Array(1024).fill(0.1).buffer));
		db.close();

		migrateLegacyDatabase(inputPath, outputPath);
		const store = StoryStore.open(outputPath);
		try {
			expect(store.searchChunks("林雪", { storyId: "story-v89" })).toHaveLength(
				1,
			);
			expect(store.searchChunks("旧信", { storyId: "story-v89" })).toHaveLength(
				1,
			);
			expect(store.getStaleVectorStats("story-v89")).toMatchObject({
				staleCount: 1,
				driftedModel: "legacy-unknown",
			});
		} finally {
			store.close();
		}
	});

	it.each([95, 96] as const)(
		"v%i 离线迁移建立对应 STRICT 表并支持轻量备份恢复",
		async (legacyVersion) => {
			const inputPath = createTempDbPath();
			const outputPath = createTempDbPath();
			seedLegacyDatabase(inputPath, legacyVersion);
			migrateLegacyDatabase(inputPath, outputPath);
			const store = StoryStore.open(outputPath);
			try {
				const table =
					legacyVersion === 95 ? "background_assets" : "worldsmith_sessions";
				expect(readTableColumns(outputPath, table).length).toBeGreaterThan(0);
				const backupPath = join(createTempDir(), "light-backup.sqlite");
				await store.exportLightBackup(backupPath);
				const restoredPath = createTempDbPath();
				const restored = StoryStore.open(restoredPath);
				try {
					restored.replaceDatabaseFromFile(backupPath);
					expect(restored.getSchemaVersion()).toBe(1);
					expect(readNodeTriggers(restoredPath)).toContain("nodes_immutable");
					expect(readNodeTriggers(restoredPath)).toContain("nodes_no_delete");
				} finally {
					restored.close();
				}
			} finally {
				store.close();
			}
		},
	);

	it("v99 离线迁移补齐复合索引并保留楼层", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		seedLegacyDatabase(inputPath, 99);
		migrateLegacyDatabase(inputPath, outputPath);
		const store = StoryStore.open(outputPath);
		try {
			expect(store.countStoryNodesByRole("story-v99", "assistant")).toBe(1);
		} finally {
			store.close();
		}
		const raw = new Database(outputPath, { readonly: true });
		try {
			const indexes = (
				raw
					.prepare(
						"SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_nodes_story_parent_created', 'idx_nodes_story_role', 'idx_traces_created_at') ORDER BY name",
					)
					.all() as { readonly name: string }[]
			).map((row) => row.name);
			expect(indexes).toEqual([
				"idx_nodes_story_parent_created",
				"idx_nodes_story_role",
				"idx_traces_created_at",
			]);
		} finally {
			raw.close();
		}
	});
});
