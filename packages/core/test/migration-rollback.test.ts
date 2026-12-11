import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, StoryStore } from "../src/index.js";
import {
	ensurePreMigrationSnapshot,
	restorePreMigrationSnapshot,
} from "../src/store/migration-snapshot.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../src/store/migrations.js";
import { openSqliteDatabase } from "../src/store/sqlite-driver.js";

const tempDirs: string[] = [];
const legacyVersion = 103;

interface LegacyDatabaseState {
	readonly version: number;
	readonly storyTitle: string | undefined;
	readonly nodeRaw: string | undefined;
	readonly sandboxValue: string | undefined;
	readonly playerEditValue: string | undefined;
	readonly tables: readonly string[];
	readonly playerEditColumns: readonly string[];
	readonly sandboxColumns: readonly string[];
}

function createTempDbPath(): string {
	const directory = mkdtempSync(
		join(tmpdir(), "dramaticer-migration-rollback-"),
	);
	tempDirs.push(directory);
	return join(directory, "story.sqlite");
}

function createLegacyDatabase(dbPath: string, conflict = false): void {
	const db = new Database(dbPath);
	try {
		db.pragma("foreign_keys = ON");
		sqliteVec.load(db);
		applyMigrations(
			db,
			buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS).slice(0, legacyVersion),
			{ forceIncremental: true },
		);
		const createdAt = "2026-01-15T08:00:00.000Z";
		db.prepare(
			"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
		).run("story-rollback", "回滚验证故事", createdAt);
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'user', ?, ?)",
		).run("node-rollback", "story-rollback", "回滚验证楼层", createdAt);
		db.prepare(
			"INSERT INTO sandbox_storage (story_id, scope, key, value, updated_at) VALUES (?, 'local', 'counter', '17', ?)",
		).run("story-rollback", createdAt);
		db.prepare(
			`INSERT INTO player_edits
			(story_id, node_id, kind, target, value, locked, disabled, source, note, created_at)
			VALUES (?, NULL, 'state', 'hp', '88', 0, 0, 'player', NULL, ?)`,
		).run("story-rollback", createdAt);
		if (conflict) {
			db.exec(
				"CREATE TABLE sandbox_storage_v104 (id INTEGER PRIMARY KEY) STRICT",
			);
			db.exec("INSERT INTO sandbox_storage_v104 (id) VALUES (1)");
		}
	} finally {
		db.close();
	}
}

function listMigrationSnapshots(dbPath: string): string[] {
	const directory = dirname(dbPath);
	const prefix = `${basename(dbPath)}.pre-v${legacyVersion}-to-v${LATEST_SCHEMA_VERSION}-`;
	return readdirSync(directory)
		.filter(
			(name) =>
				name.startsWith(prefix) &&
				/^\d{8}T\d{9}Z-\d+\.bak$/.test(name.slice(prefix.length)),
		)
		.sort()
		.map((name) => join(directory, name));
}

function readLegacyState(dbPath: string): LegacyDatabaseState {
	const db = openSqliteDatabase(dbPath, { readonly: true });
	try {
		const story = db
			.prepare("SELECT title FROM stories WHERE id = 'story-rollback'")
			.get() as { readonly title: string } | undefined;
		const node = db
			.prepare("SELECT raw FROM nodes WHERE id = 'node-rollback'")
			.get() as { readonly raw: string } | undefined;
		const sandbox = db
			.prepare(
				"SELECT value FROM sandbox_storage WHERE story_id = 'story-rollback' AND scope = 'local' AND key = 'counter'",
			)
			.get() as { readonly value: string } | undefined;
		const playerEdit = db
			.prepare(
				"SELECT value FROM player_edits WHERE story_id = 'story-rollback' AND target = 'hp'",
			)
			.get() as { readonly value: string } | undefined;
		const tables = (
			db
				.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
				.all() as { readonly name: string }[]
		).map((row) => row.name);
		const playerEditColumns = (
			db.prepare("PRAGMA table_info(player_edits)").all() as {
				readonly name: string;
			}[]
		).map((row) => row.name);
		const sandboxColumns = (
			db.prepare("PRAGMA table_info(sandbox_storage)").all() as {
				readonly name: string;
			}[]
		).map((row) => row.name);
		return {
			version: db.pragma("user_version", { simple: true }) as number,
			storyTitle: story?.title,
			nodeRaw: node?.raw,
			sandboxValue: sandbox?.value,
			playerEditValue: playerEdit?.value,
			tables,
			playerEditColumns,
			sandboxColumns,
		};
	} finally {
		db.close();
	}
}

function expectLegacyState(state: LegacyDatabaseState): void {
	expect(state.version).toBe(legacyVersion);
	expect(state.storyTitle).toBe("回滚验证故事");
	expect(state.nodeRaw).toBe("回滚验证楼层");
	expect(state.sandboxValue).toBe("17");
	expect(state.playerEditValue).toBe("88");
	expect(state.tables).not.toContain("media_blobs");
	expect(state.tables).toContain("sandbox_storage_v104");
	expect(state.playerEditColumns).not.toContain("sync_uid");
	expect(state.sandboxColumns).not.toContain("scope_kind");
}

afterEach(() => {
	Reflect.deleteProperty(process.env, "DRAMATICER_SQLITE_DRIVER");
	while (tempDirs.length > 0) {
		const directory = tempDirs.pop();
		if (directory !== undefined) {
			rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
		}
	}
});

describe.each(["better-sqlite3", "node"] as const)(
	"版本化迁移快照与失败回滚（%s 驱动）",
	(driver) => {
		it("v103 升级中途失败后恢复原库，重试升级生成新快照且不覆盖旧快照", () => {
			process.env.DRAMATICER_SQLITE_DRIVER = driver;
			const dbPath = createTempDbPath();
			createLegacyDatabase(dbPath, true);

			let failure: unknown;
			try {
				StoryStore.open(dbPath);
			} catch (error) {
				failure = error;
			}
			expect(failure).toBeInstanceOf(Error);
			const message = failure instanceof Error ? failure.message : "";
			expect(message).toContain(`原版本 v${legacyVersion}`);
			expect(message).toContain(`目标版本 v${LATEST_SCHEMA_VERSION}`);
			expect(message).toContain("已恢复迁移前快照");
			expect(message).toMatch(/already exists/i);
			expect((failure as Error).cause).toBeInstanceOf(Error);

			const snapshots = listMigrationSnapshots(dbPath);
			expect(snapshots).toHaveLength(1);
			const firstSnapshot = snapshots[0];
			if (firstSnapshot === undefined) {
				throw new Error("迁移失败后未生成版本化快照");
			}
			const firstSnapshotBytes = readFileSync(firstSnapshot);
			const firstSnapshotMtime = statSync(firstSnapshot).mtimeMs;
			expectLegacyState(readLegacyState(firstSnapshot));
			expectLegacyState(readLegacyState(dbPath));
			expect(existsSync(`${dbPath}-wal`)).toBe(false);
			expect(existsSync(`${dbPath}-shm`)).toBe(false);

			const repair = new Database(dbPath);
			try {
				repair.exec("DROP TABLE sandbox_storage_v104");
			} finally {
				repair.close();
			}
			const upgraded = StoryStore.open(dbPath);
			try {
				expect(upgraded.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
			} finally {
				upgraded.close();
			}

			const retrySnapshots = listMigrationSnapshots(dbPath);
			expect(retrySnapshots).toHaveLength(2);
			expect(retrySnapshots).toContain(firstSnapshot);
			expect(readFileSync(firstSnapshot).equals(firstSnapshotBytes)).toBe(true);
			expect(statSync(firstSnapshot).mtimeMs).toBe(firstSnapshotMtime);
			const secondSnapshot = retrySnapshots.find(
				(snapshot) => snapshot !== firstSnapshot,
			);
			if (secondSnapshot === undefined) {
				throw new Error("重试升级未生成新的版本化快照");
			}
			expect(readLegacyState(secondSnapshot).version).toBe(legacyVersion);
		});

		it("迁移配置错误不生成快照或触发回滚", () => {
			process.env.DRAMATICER_SQLITE_DRIVER = driver;
			const dbPath = createTempDbPath();
			createLegacyDatabase(dbPath);

			expect(() => StoryStore.open(dbPath, { embeddingDimensions: 0 })).toThrow(
				/正整数/,
			);
			expect(listMigrationSnapshots(dbPath)).toEqual([]);
			expect(readLegacyState(dbPath).version).toBe(legacyVersion);
		});

		it("快照版本不符时拒绝恢复并保留主库原版本", () => {
			process.env.DRAMATICER_SQLITE_DRIVER = driver;
			const dbPath = createTempDbPath();
			createLegacyDatabase(dbPath);
			const db = openSqliteDatabase(dbPath);
			let snapshotPath: string | null = null;
			try {
				snapshotPath = ensurePreMigrationSnapshot(
					db,
					dbPath,
					LATEST_SCHEMA_VERSION,
				);
			} finally {
				db.close();
			}
			if (snapshotPath === null) {
				throw new Error("未生成迁移前快照");
			}

			expect(() =>
				restorePreMigrationSnapshot(dbPath, snapshotPath, legacyVersion - 1),
			).toThrow(/快照版本号校验失败/);
			expect(readLegacyState(dbPath).version).toBe(legacyVersion);
			expect(existsSync(snapshotPath)).toBe(true);
		});

		it("v104 升级到 v105 中途冲突失败后原子回滚至 v104 原库", () => {
			process.env.DRAMATICER_SQLITE_DRIVER = driver;
			const dbPath = createTempDbPath();
			const db = new Database(dbPath);
			try {
				db.pragma("foreign_keys = ON");
				sqliteVec.load(db);
				applyMigrations(
					db,
					buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS).slice(0, 104),
					{ forceIncremental: true },
				);
				const now = "2026-01-15T08:00:00.000Z";
				db.prepare(
					"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
				).run("story-v104", "v104 故事", now);
				db.prepare(
					`INSERT INTO character_cards (id, name, avatar_media_id, format, payload_json, created_at, updated_at)
					VALUES ('c-1', '旧卡', NULL, 'dramaticer', '{}', ?, ?)`,
				).run(now, now);
				// 注入冲突表阻断 v105 创建 character_profiles
				db.exec(
					"CREATE TABLE character_profiles (id INTEGER PRIMARY KEY) STRICT",
				);
			} finally {
				db.close();
			}

			expect(() => StoryStore.open(dbPath)).toThrow(
				/已恢复迁移前快照.*原版本 v104/,
			);

			const check = openSqliteDatabase(dbPath, { readonly: true });
			try {
				expect(check.pragma("user_version", { simple: true })).toBe(104);
				const card = check
					.prepare("SELECT name FROM character_cards WHERE id = 'c-1'")
					.get() as { readonly name: string } | undefined;
				expect(card?.name).toBe("旧卡");
			} finally {
				check.close();
			}
		});
	},
);
