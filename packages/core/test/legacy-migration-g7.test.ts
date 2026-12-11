import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_DIRECTOR_CONFIG,
	LATEST_SCHEMA_VERSION,
	StoryStore,
} from "../src/index.js";
import { ensurePreMigrationSnapshot } from "../src/store/migration-snapshot.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	type Migration,
	applyMigrations,
	buildMigrations,
} from "../src/store/migrations.js";

const tempDirs: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-g7-"));
	tempDirs.push(dir);
	return dir;
}

function createTempDbPath(): string {
	return join(createTempDir(), "story.sqlite");
}

function findVersionedMigrationSnapshots(
	dbPath: string,
	currentVersion: number,
	targetVersion: number = LATEST_SCHEMA_VERSION,
): string[] {
	const directory = dirname(dbPath);
	const prefix = `${basename(dbPath)}.pre-v${currentVersion}-to-v${targetVersion}-`;
	return readdirSync(directory)
		.filter(
			(name) =>
				name.startsWith(prefix) &&
				/^\d{8}T\d{9}Z-\d+\.bak$/.test(name.slice(prefix.length)),
		)
		.sort()
		.map((name) => join(directory, name));
}

function requireVersionedMigrationSnapshot(
	dbPath: string,
	currentVersion: number,
	targetVersion: number = LATEST_SCHEMA_VERSION,
): string {
	const snapshots = findVersionedMigrationSnapshots(
		dbPath,
		currentVersion,
		targetVersion,
	);
	if (snapshots.length !== 1) {
		throw new Error(
			`期望恰好一份版本化迁移快照，实际为 ${snapshots.length} 份`,
		);
	}
	const snapshot = snapshots[0];
	if (snapshot === undefined) {
		throw new Error("版本化迁移快照路径为空");
	}
	return snapshot;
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
		if (options.walMode) {
			db.pragma("journal_mode = WAL");
		}
		db.pragma("foreign_keys = ON");
		const vec0Available =
			process.env.DRAMATICER_SQLITE_DRIVER?.trim().toLowerCase() !== "node";
		if (vec0Available) {
			sqliteVec.load(db);
		}
		const migrations = buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS, {
			vec0Available,
		}).slice(0, legacyVersion);
		applyMigrations(db, migrations);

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

describe("G6/G7: 跨版本首次启动版本化快照与旧库前向迁移", () => {
	it.each([1, 39, 60, 64, 86])(
		"从 v%i 合成旧库前向迁移至最新版，生成独立版本化快照、保住 _next 重建表数据并锁定双 Trigger",
		(legacyVersion) => {
			const dbPath = createTempDbPath();
			seedLegacyDatabase(dbPath, legacyVersion);

			const store = StoryStore.open(dbPath);
			try {
				expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);

				const storyId = `story-v${legacyVersion}`;
				const userNodeId = `node-user-v${legacyVersion}`;
				const assistantNodeId = `node-asst-v${legacyVersion}`;

				const story = store.getStory(storyId);
				expect(story?.title).toBe(`旧库故事 v${legacyVersion}`);
				expect(store.getHeadState(storyId).headRevision).toBe(0);

				const snapshot = store.getStateSnapshot(assistantNodeId);
				expect(snapshot.state).toEqual({ mvu: { hp: 88 } });

				if (legacyVersion >= 3) {
					const pathNodes = store.getPathToHead(storyId);
					expect(pathNodes.map((n) => n.id)).toEqual([
						userNodeId,
						assistantNodeId,
					]);
				} else {
					const pathNodes = store.getPathToNode(assistantNodeId);
					expect(pathNodes.map((n) => n.id)).toEqual([
						userNodeId,
						assistantNodeId,
					]);
				}

				if (legacyVersion >= 29) {
					const job1 = store.getBackgroundJob(1);
					const job2 = store.getBackgroundJob(2);
					expect(job1?.status).toBe("done");
					expect(job1?.nodeId).toBe(assistantNodeId);
					expect(job1?.anchorNodeId).toBeNull();
					expect(job1?.storyRevision).toBeNull();
					expect(job2?.status).toBe("pending");
					expect(job2?.nodeId).toBeNull();
					if (legacyVersion >= 74) {
						expect(job1?.llmCalls).toBe(2);
						expect(job1?.llmTokens).toBe(345);
					}
				}

				if (legacyVersion >= 24) {
					const card = store.getLedgerChangeCard(`card-v${legacyVersion}`);
					expect(card?.text).toBe("生命调整为 90");
					expect(card?.status).toBe("pending");
					expect(card?.assistantConversationId).toBeNull();
				}

				if (legacyVersion >= 39) {
					const settings = store.getStorySettings(storyId);
					expect(settings.cardName).toBe(`测试角色 v${legacyVersion}`);
					expect(settings.turnMode).toBe("deep");
				}

				if (legacyVersion >= 54) {
					const archive = store.getSceneArchive(assistantNodeId);
					expect(archive?.summary).toBe(`第一场归档摘要 v${legacyVersion}`);
					expect(archive?.present).toEqual(["主角"]);
					expect(archive?.stateChanges).toEqual([
						{ path: ["mvu", "hp"], change: "生命变为 88" },
					]);
					expect(archive?.cluesOpened).toEqual(["古钟暗号"]);
				}

				if (legacyVersion >= 64) {
					const entries = store.readBlueprintEntries(assistantNodeId);
					expect(entries).toHaveLength(1);
					expect(entries[0]).toMatchObject({
						id: "premise-1",
						kind: "premise",
						coreQuestion: `谜团 v${legacyVersion}`,
					});
				}
			} finally {
				store.close();
			}

			// 1. 校验版本化快照独立可读、保留旧版本与旧表结构/行
			const bakPath = requireVersionedMigrationSnapshot(dbPath, legacyVersion);
			expect(existsSync(bakPath)).toBe(true);
			const bakDb = new Database(bakPath, { readonly: true });
			try {
				expect(bakDb.pragma("user_version", { simple: true })).toBe(
					legacyVersion,
				);
				const bakStories = bakDb
					.prepare("SELECT id, title FROM stories")
					.all() as { readonly id: string; readonly title: string }[];
				expect(bakStories).toEqual([
					{
						id: `story-v${legacyVersion}`,
						title: `旧库故事 v${legacyVersion}`,
					},
				]);
				const bakNodes = bakDb
					.prepare("SELECT id, raw FROM nodes ORDER BY row_id")
					.all() as { readonly id: string; readonly raw: string }[];
				expect(bakNodes).toHaveLength(2);
				expect(bakNodes[1]?.raw).toBe(`助手回应 v${legacyVersion}`);
			} finally {
				bakDb.close();
			}

			// 校验关键历史检查点上的备份保留的是迁移前的旧 schema
			if (legacyVersion === 39) {
				expect(readTableColumns(bakPath, "ledger_change_cards")).not.toContain(
					"assistant_conversation_id",
				);
				expect(readTableColumns(bakPath, "story_settings")).not.toContain(
					"director_organization",
				);
			}
			if (legacyVersion === 60) {
				expect(readTableColumns(bakPath, "scene_archives")).not.toContain(
					"profiles",
				);
			}
			if (legacyVersion === 64) {
				expect(readTableColumns(bakPath, "story_blueprints")).not.toContain(
					"seq",
				);
			}
			if (legacyVersion === 86) {
				expect(readTableColumns(bakPath, "stories")).not.toContain(
					"head_revision",
				);
				expect(readTableColumns(bakPath, "background_jobs")).not.toContain(
					"anchor_node_id",
				);
			}

			// 2. 校验升级后主库 sqlite_master 双 Trigger 并物理拦截 UPDATE / DELETE
			const triggers = readNodeTriggers(dbPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");
			expect(triggers).not.toContain("nodes_fts_insert");
			expect(triggers).not.toContain("nodes_fts_delete");

			const raw = new Database(dbPath);
			try {
				const allTables = (
					raw
						.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
						.all() as { readonly name: string }[]
				).map((row) => row.name);
				for (const dropped of [
					"node_text",
					"world_wiki_revisions",
					"entity_candidates",
					"event_pool",
					"story_director_bits",
					"story_director_bit_judgments",
				]) {
					expect(allTables).not.toContain(dropped);
				}
				for (const tierB of [
					"gap_pass_runs",
					"ledger_change_cards",
					"story_arcs",
					"director_decisions",
					"scene_analyses",
					"context_templates",
					"opening_packs",
					"replay_runs",
					"replay_stale_branches",
					"replay_run_nodes",
				]) {
					expect(allTables).toContain(tierB);
				}
				expect(readTableColumns(dbPath, "memory_events")).toContain(
					"replay_generation",
				);
				expect(readTableColumns(dbPath, "state_diffs")).toContain(
					"replay_generation",
				);
				const allTriggers = (
					raw
						.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
						.all() as { readonly name: string }[]
				).map((row) => row.name);
				expect(allTriggers).toContain("memory_events_immutable");
				expect(allTriggers).toContain("memory_events_no_delete");
				raw
					.prepare(
						`INSERT INTO memory_events
							(id, story_id, source_node_id, ordinal, story_time, location, participants, importance, knowers, text, source, created_at)
						VALUES (?, ?, ?, 0, NULL, NULL, '[]', 0.5, '["*"]', '迁移前事件', 'events', '2026-01-15T08:00:05.000Z')`,
					)
					.run(
						`evt-v${legacyVersion}`,
						`story-v${legacyVersion}`,
						`node-asst-v${legacyVersion}`,
					);
				expect(() =>
					raw
						.prepare(
							"UPDATE memory_events SET text = '篡改事件' WHERE story_id = ?",
						)
						.run(`story-v${legacyVersion}`),
				).toThrow();
				expect(() =>
					raw
						.prepare("DELETE FROM memory_events WHERE story_id = ?")
						.run(`story-v${legacyVersion}`),
				).toThrow();
				expect(() =>
					raw
						.prepare("UPDATE nodes SET raw = '篡改' WHERE id = ?")
						.run(`node-asst-v${legacyVersion}`),
				).toThrow(/原文不可修改/);
				expect(() =>
					raw
						.prepare("DELETE FROM nodes WHERE id = ?")
						.run(`node-asst-v${legacyVersion}`),
				).toThrow(/I4 violation: nodes cannot be deleted/);
			} finally {
				raw.close();
			}

			// 3. 再次打开已升级至最新版的数据库时绝不覆盖既有版本化快照
			const sentinel = Buffer.from("KEEP-EXISTING-SNAPSHOT-SENTINEL");
			writeFileSync(bakPath, sentinel);
			const mtimeBefore = statSync(bakPath).mtimeMs;

			const reopened = StoryStore.open(dbPath);
			expect(reopened.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			reopened.close();

			expect(readFileSync(bakPath).equals(sentinel)).toBe(true);
			expect(statSync(bakPath).mtimeMs).toBe(mtimeBefore);
		},
	);

	it("WAL 模式下未 checkpoint 的旧库行会被 VACUUM INTO 完整写入版本化快照", () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 86, { walMode: true });

		// 打开 WAL 连接写入新楼层并关闭 checkpoint，同时用只读快照连接阻断 close() 自动截断 WAL
		const writer = new Database(dbPath);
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
		const reader = new Database(dbPath, { readonly: true });
		reader.exec("BEGIN");
		reader.prepare("SELECT count(*) FROM nodes").get();
		writer.close();
		// 此时 reader 已持有快照，writer 关闭无法回收 WAL；先结束读事务再继续让 StoryStore 接管写锁
		reader.exec("COMMIT");

		expect(existsSync(`${dbPath}-wal`)).toBe(true);
		expect(statSync(`${dbPath}-wal`).size).toBeGreaterThan(0);

		const store = StoryStore.open(dbPath);
		try {
			expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			expect(store.getNode("node-wal-only")?.raw).toBe(
				"仅存在于 WAL 帧中的玩家输入",
			);
		} finally {
			reader.close();
			store.close();
		}

		// 校验版本化快照是独立单文件且包含 WAL 帧里的那行数据
		const bakPath = requireVersionedMigrationSnapshot(dbPath, 86);
		expect(existsSync(`${bakPath}-wal`)).toBe(false);
		const bakDb = new Database(bakPath, { readonly: true });
		try {
			expect(bakDb.pragma("user_version", { simple: true })).toBe(86);
			const row = bakDb
				.prepare("SELECT raw FROM nodes WHERE id = 'node-wal-only'")
				.get() as { readonly raw: string } | undefined;
			expect(row?.raw).toBe("仅存在于 WAL 帧中的玩家输入");
		} finally {
			bakDb.close();
		}
	});

	it("全新空库、:memory: 与 file::memory: 不生成版本化快照也不覆盖旧 .sqlite.bak", () => {
		const memStore = StoryStore.open(":memory:");
		expect(memStore.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
		memStore.close();

		const memDb = new Database(":memory:");
		try {
			memDb.pragma("user_version = 86");
			expect(
				ensurePreMigrationSnapshot(memDb, ":memory:", LATEST_SCHEMA_VERSION),
			).toBeNull();
			expect(
				ensurePreMigrationSnapshot(
					memDb,
					"file::memory:?cache=shared",
					LATEST_SCHEMA_VERSION,
				),
			).toBeNull();
			expect(
				ensurePreMigrationSnapshot(
					memDb,
					"file:story?mode=memory",
					LATEST_SCHEMA_VERSION,
				),
			).toBeNull();
		} finally {
			memDb.close();
		}

		const dbPath = createTempDbPath();
		const bakPath = `${dbPath}.sqlite.bak`;
		const freshStore = StoryStore.open(dbPath);
		expect(freshStore.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
		freshStore.close();
		expect(existsSync(bakPath)).toBe(false);
		expect(
			readdirSync(dirname(dbPath)).filter((name) => name.includes(".pre-v")),
		).toEqual([]);

		// 已有 user_version = 0 的空库文件与已有 .sqlite.bak 共存时，不覆盖已有 .sqlite.bak
		const emptyDbPath = createTempDbPath();
		const emptyBakPath = `${emptyDbPath}.sqlite.bak`;
		const rawEmpty = new Database(emptyDbPath);
		rawEmpty.exec("CREATE TABLE scratch (id INTEGER PRIMARY KEY) STRICT");
		rawEmpty.close();
		const sentinel = Buffer.from("DO-NOT-TOUCH-WHEN-USER-VERSION-ZERO");
		writeFileSync(emptyBakPath, sentinel);

		const zeroVerDb = new Database(emptyDbPath);
		try {
			expect(
				ensurePreMigrationSnapshot(
					zeroVerDb,
					emptyDbPath,
					LATEST_SCHEMA_VERSION,
				),
			).toBeNull();
		} finally {
			zeroVerDb.close();
		}
		expect(readFileSync(emptyBakPath).equals(sentinel)).toBe(true);
		expect(
			readdirSync(dirname(emptyDbPath)).some((name) => name.includes(".pre-v")),
		).toBe(false);
	});

	it("迁移途中抛错触发事务回滚时，主库 user_version 与旧行不变，版本化快照完好无损", () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 86);

		// 预先制造 v87 第 2 条语句冲突（stories.head_revision 已存在），
		// 使 v87 在执行完第 1 条 CREATE TRIGGER nodes_no_delete 后失败并回滚。
		const raw = new Database(dbPath);
		raw.exec(
			"ALTER TABLE stories ADD COLUMN head_revision INTEGER NOT NULL DEFAULT 0",
		);
		raw.close();

		expect(() => StoryStore.open(dbPath)).toThrow(/head_revision/);

		const bakPath = requireVersionedMigrationSnapshot(dbPath, 86);
		expect(existsSync(bakPath)).toBe(true);
		const bakDb = new Database(bakPath, { readonly: true });
		try {
			expect(bakDb.pragma("user_version", { simple: true })).toBe(86);
			const story = bakDb
				.prepare("SELECT title FROM stories WHERE id = 'story-v86'")
				.get() as { readonly title: string } | undefined;
			expect(story?.title).toBe("旧库故事 v86");
		} finally {
			bakDb.close();
		}

		const mainDb = new Database(dbPath, { readonly: true });
		try {
			expect(mainDb.pragma("user_version", { simple: true })).toBe(86);
			const node = mainDb
				.prepare("SELECT raw FROM nodes WHERE id = 'node-asst-v86'")
				.get() as { readonly raw: string } | undefined;
			expect(node?.raw).toBe("助手回应 v86");
		} finally {
			mainDb.close();
		}
		expect(readNodeTriggers(dbPath)).not.toContain("nodes_no_delete");

		// 另外验证多语句迁移中第 2 条语句失败时整个事务原子回滚
		const dbPath2 = createTempDbPath();
		seedLegacyDatabase(dbPath2, 39);
		const baseMigs = buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS).slice(0, 39);
		const failingMigs: readonly Migration[] = [
			...baseMigs,
			{
				version: 40,
				description: "模拟中途失败的迁移",
				statements: [
					"CREATE TABLE should_rollback (id TEXT PRIMARY KEY NOT NULL) STRICT",
					"INSERT INTO should_rollback (id) VALUES (NULL)",
				],
			},
		];
		const db2 = new Database(dbPath2);
		try {
			const snap = ensurePreMigrationSnapshot(db2, dbPath2, 40);
			expect(snap).toBe(requireVersionedMigrationSnapshot(dbPath2, 39, 40));
			expect(() => applyMigrations(db2, failingMigs)).toThrow(
				/NOT NULL constraint failed/,
			);
			expect(db2.pragma("user_version", { simple: true })).toBe(39);
			const leakedTable = db2
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'should_rollback'",
				)
				.get();
			expect(leakedTable).toBeUndefined();
		} finally {
			db2.close();
		}
	});

	it("快照创建失败时中止迁移且不留残留临时文件", () => {
		const dir = createTempDir();
		const dbPath = join(dir, "story.sqlite");
		seedLegacyDatabase(dbPath, 86);

		// 目标路径所在目录不存在 -> VACUUM INTO 失败
		const badSnapshotPath = join(dir, "missing-dir", "story.sqlite.bak");
		const db1 = new Database(dbPath);
		try {
			expect(() =>
				ensurePreMigrationSnapshot(db1, dbPath, LATEST_SCHEMA_VERSION, {
					snapshotPath: badSnapshotPath,
				}),
			).toThrow();
			expect(db1.pragma("user_version", { simple: true })).toBe(86);
		} finally {
			db1.close();
		}

		const existingSnapshotPath = join(dir, "existing.sqlite.bak");
		const existingSentinel = Buffer.from("DO-NOT-OVERWRITE-SNAPSHOT");
		writeFileSync(existingSnapshotPath, existingSentinel);
		const dbExisting = new Database(dbPath);
		try {
			expect(() =>
				ensurePreMigrationSnapshot(dbExisting, dbPath, LATEST_SCHEMA_VERSION, {
					snapshotPath: existingSnapshotPath,
				}),
			).toThrow(/已存在/);
		} finally {
			dbExisting.close();
		}
		expect(readFileSync(existingSnapshotPath).equals(existingSentinel)).toBe(
			true,
		);

		// 自定义目标路径是已存在的目录 -> 拒绝覆盖且不留临时文件
		const occupiedDirAsBak = join(dir, "occupied.sqlite.bak");
		mkdirSync(occupiedDirAsBak);
		writeFileSync(join(occupiedDirAsBak, "keep.txt"), "keep");
		const db2 = new Database(dbPath);
		try {
			expect(() =>
				ensurePreMigrationSnapshot(db2, dbPath, LATEST_SCHEMA_VERSION, {
					snapshotPath: occupiedDirAsBak,
				}),
			).toThrow(/目录/);
			expect(db2.pragma("user_version", { simple: true })).toBe(86);
		} finally {
			db2.close();
		}
		expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual(
			[],
		);
		expect(readNodeTriggers(dbPath)).not.toContain("nodes_no_delete");
	});

	it("已有旧 .sqlite.bak 时生成版本化快照并保持旧文件内容不变", () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 86);
		const legacyBakPath = `${dbPath}.sqlite.bak`;
		const sentinel = Buffer.from("KEEP-LEGACY-SQLITE-BAK");
		writeFileSync(legacyBakPath, sentinel);

		const store = StoryStore.open(dbPath);
		try {
			expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			expect(requireVersionedMigrationSnapshot(dbPath, 86)).not.toBe(
				legacyBakPath,
			);
		} finally {
			store.close();
		}
		expect(readFileSync(legacyBakPath).equals(sentinel)).toBe(true);
	});

	it("从 v89 升级至 v90：晋升 world_codex.staged_axioms 到 world_axioms，保持 nodes 双 Trigger 与 entities 完整", () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 89);

		const db = new Database(dbPath);
		sqliteVec.load(db);
		try {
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
					{
						id: "ax-2",
						title: "银器",
						content: "旧宅门环皆为纯银。",
						updatedAt: "2026-01-15T08:05:00.000Z",
					},
				]),
			);
		} finally {
			db.close();
		}

		const store = StoryStore.open(dbPath);
		try {
			expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			expect(
				store.getStoryValue("story-v89", "world_codex.staged_axioms"),
			).toBeNull();
			const axioms = store.listWorldAxioms("story-v89");
			expect(axioms.map((item) => item.title)).toEqual(["禁制", "银器"]);
			expect(axioms[0]?.content).toBe("午夜后不得离开主屋。");
			expect(store.getEntity("ent-lin")?.name).toBe("林雪");
			const triggers = readNodeTriggers(dbPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");
		} finally {
			store.close();
		}
	});

	it("升级至 v91：回填 chunks_fts_bigram 支持 2 字中文检索，回填 chunk_vector_meta('legacy-unknown', stale=1)，保留 v1..v90 与 Trigger", () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 89);

		const db = new Database(dbPath);
		sqliteVec.load(db);
		try {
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
			const vec = Buffer.from(new Float32Array(1024).fill(0.1).buffer);
			db.prepare(
				`INSERT INTO chunk_vectors (chunk_id, story_id, node_id, embedding)
				 VALUES (1, 'story-v89', 'n-legacy-1', ?)`,
			).run(vec);
		} finally {
			db.close();
		}

		const store = StoryStore.open(dbPath);
		try {
			expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			// 2 字中文精准召回
			const hits = store.searchChunks("林雪", { storyId: "story-v89" });
			expect(hits).toHaveLength(1);
			expect(hits[0]?.nodeId).toBe("n-legacy-1");
			const hits2 = store.searchChunks("旧信", { storyId: "story-v89" });
			expect(hits2).toHaveLength(1);

			// legacy 向量自动标记为 legacy-unknown + stale=1
			const stale = store.getStaleVectorStats("story-v89");
			expect(stale.staleCount).toBe(1);
			expect(stale.driftedModel).toBe("legacy-unknown");
			expect(store.listChunksMissingVectors("n-legacy-1")).toHaveLength(1);

			// story_settings 与触发器完整
			expect(store.getStorySettings("story-v89").excludedLorePatterns).toEqual(
				[],
			);
			expect(store.getStorySettings("story-v89").batchMaxFloors).toBe(20);
			const triggers = readNodeTriggers(dbPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");

			// v94: personas 表与索引完整建立，可写入与查询
			const persona = store.createPersona({
				name: "旧库迁移旅人",
				description: "从旧版数据库迁移后新建的预设身份。",
			});
			expect(persona.name).toBe("旧库迁移旅人");
			expect(store.listPersonas().some((item) => item.id === persona.id)).toBe(
				true,
			);
		} finally {
			store.close();
		}
	});

	it("从 v95 升级至 v96：建立 background_assets STRICT 表与同故事触发器，保持 nodes_immutable/nodes_no_delete 并支持备份恢复", async () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 95);

		const store = StoryStore.open(dbPath);
		try {
			expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(100);
			expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			const columns = readTableColumns(dbPath, "background_assets");
			expect(columns).toEqual([
				"id",
				"story_id",
				"scene_key",
				"location",
				"mood_tag",
				"prompt_summary",
				"media_path",
				"source_node_id",
				"created_at",
				"updated_at",
			]);

			const triggers = readNodeTriggers(dbPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");

			store.createStory({ id: "story-other", title: "另一个故事" });
			const otherNode = store.appendNode({
				storyId: "story-other",
				parentId: null,
				role: "assistant",
				raw: "其他故事楼层",
			});

			const db = store.extensionDb;
			const now = "2026-02-01T00:00:00.000Z";
			db.prepare(
				`INSERT INTO background_assets (
					id, story_id, scene_key, location, mood_tag, prompt_summary, media_path, source_node_id, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				"bg-1",
				"story-v95",
				"station-rain",
				"站台",
				"夜雨",
				"rainy station",
				"backgrounds/story-v95/bg-1.png",
				"node-asst-v95",
				now,
				now,
			);

			expect(() =>
				db
					.prepare(
						`INSERT INTO background_assets (
							id, story_id, scene_key, location, mood_tag, prompt_summary, media_path, source_node_id, created_at, updated_at
						) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					)
					.run(
						"bg-cross",
						"story-v95",
						"cross-story",
						"站台",
						"夜雨",
						"cross",
						null,
						otherNode.id,
						now,
						now,
					),
			).toThrow(/同一个故事/);

			expect(() =>
				db
					.prepare("UPDATE background_assets SET story_id = ? WHERE id = ?")
					.run("story-other", "bg-1"),
			).toThrow(/跨故事/);

			// 轻量备份并恢复到新库后仍保留 background_assets
			const backupPath = join(createTempDir(), "light-backup.sqlite");
			await store.exportLightBackup(backupPath);
			const restoredPath = createTempDbPath();
			const restored = StoryStore.open(restoredPath);
			try {
				restored.replaceDatabaseFromFile(backupPath);
				expect(restored.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
				const row = restored.extensionDb
					.prepare(
						"SELECT scene_key, media_path FROM background_assets WHERE id = ?",
					)
					.get("bg-1") as
					| { scene_key: string; media_path: string | null }
					| undefined;
				expect(row).toEqual({
					scene_key: "station-rain",
					media_path: "backgrounds/story-v95/bg-1.png",
				});
				const restoredTriggers = readNodeTriggers(restoredPath);
				expect(restoredTriggers).toContain("nodes_immutable");
				expect(restoredTriggers).toContain("nodes_no_delete");
			} finally {
				restored.close();
			}
		} finally {
			store.close();
		}
	});

	it("从 v96 升级至 v97：建立 worldsmith_sessions STRICT 表，保持 nodes_immutable/nodes_no_delete 并支持备份恢复", async () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 96);

		const store = StoryStore.open(dbPath);
		try {
			expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(100);
			expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			const columns = readTableColumns(dbPath, "worldsmith_sessions");
			expect(columns).toEqual([
				"id",
				"title",
				"status",
				"model_alias",
				"thinking",
				"draft_json",
				"messages_json",
				"finalized_story_id",
				"created_at",
				"updated_at",
			]);

			const triggers = readNodeTriggers(dbPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");

			const now = "2026-03-01T00:00:00.000Z";
			store.extensionDb
				.prepare(
					`INSERT INTO worldsmith_sessions (
							id, title, status, model_alias, thinking, draft_json, messages_json, finalized_story_id, created_at, updated_at
						) VALUES (?, ?, 'idle', NULL, 'low', ?, '[]', NULL, ?, ?)`,
				)
				.run(
					"ws-v96",
					"旧库构思",
					JSON.stringify({ title: "新故事" }),
					now,
					now,
				);

			expect(() =>
				store.extensionDb
					.prepare(
						`INSERT INTO worldsmith_sessions (
								id, title, status, model_alias, thinking, draft_json, messages_json, finalized_story_id, created_at, updated_at
							) VALUES (?, ?, 'bad_status', NULL, 'low', '{}', '[]', NULL, ?, ?)`,
					)
					.run("ws-bad", "非法状态", now, now),
			).toThrow();

			const backupPath = join(createTempDir(), "light-backup-v97.sqlite");
			await store.exportLightBackup(backupPath);
			const restoredPath = createTempDbPath();
			const restored = StoryStore.open(restoredPath);
			try {
				restored.replaceDatabaseFromFile(backupPath);
				expect(restored.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
				const row = restored.extensionDb
					.prepare("SELECT title, status FROM worldsmith_sessions WHERE id = ?")
					.get("ws-v96") as { title: string; status: string } | undefined;
				expect(row).toEqual({ title: "旧库构思", status: "idle" });
				const restoredTriggers = readNodeTriggers(restoredPath);
				expect(restoredTriggers).toContain("nodes_immutable");
				expect(restoredTriggers).toContain("nodes_no_delete");
			} finally {
				restored.close();
			}
		} finally {
			store.close();
		}
	});

	it("从 v99 升级至 v100：补齐 3 条复合索引并保留既有行与 nodes 双 Trigger", () => {
		const dbPath = createTempDbPath();
		seedLegacyDatabase(dbPath, 99);

		const store = StoryStore.open(dbPath);
		try {
			expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(100);
			expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			expect(store.countStoryNodesByRole("story-v99", "assistant")).toBe(1);
			const triggers = readNodeTriggers(dbPath);
			expect(triggers).toContain("nodes_immutable");
			expect(triggers).toContain("nodes_no_delete");
		} finally {
			store.close();
		}

		const raw = new Database(dbPath, { readonly: true });
		try {
			const idxNames = (
				raw
					.prepare(
						"SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_nodes_story_parent_created', 'idx_nodes_story_role', 'idx_traces_created_at') ORDER BY name",
					)
					.all() as { readonly name: string }[]
			).map((r) => r.name);
			expect(idxNames).toEqual([
				"idx_nodes_story_parent_created",
				"idx_nodes_story_role",
				"idx_traces_created_at",
			]);
		} finally {
			raw.close();
		}
	});
});
