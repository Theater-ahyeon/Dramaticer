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
import { StoryStore } from "../src/index.js";

const tempDirs: string[] = [];

function createTempDbPath(): string {
	const directory = mkdtempSync(
		join(tmpdir(), "dramaticer-migration-rollback-"),
	);
	tempDirs.push(directory);
	return join(directory, "story.sqlite");
}

function createLegacyDatabase(
	dbPath: string,
	legacyVersion: 103 | 104,
	conflict = false,
): void {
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

function readLegacyState(dbPath: string): {
	version: number;
	storyTitle: string | undefined;
	nodeRaw: string | undefined;
	sandboxValue: string | undefined;
} {
	const db = new Database(dbPath, { readonly: true });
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
		return {
			version: db.pragma("user_version", { simple: true }) as number,
			storyTitle: story?.title,
			nodeRaw: node?.raw,
			sandboxValue: sandbox?.value,
		};
	} finally {
		db.close();
	}
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const directory = tempDirs.pop();
		if (directory) {
			rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
		}
	}
});

describe("历史数据库运行时拒绝与离线失败清理", () => {
	it.each([103, 104] as const)("StoryStore 拒绝 v%i 历史库", (version) => {
		const inputPath = createTempDbPath();
		createLegacyDatabase(inputPath, version);
		expect(() => StoryStore.open(inputPath)).toThrow(
			new RegExp(`检测到旧版数据库 v${version}`),
		);
		expect(readLegacyState(inputPath)).toEqual({
			version,
			storyTitle: "回滚验证故事",
			nodeRaw: "回滚验证楼层",
			sandboxValue: "17",
		});
	});

	it("v103 离线迁移中途失败时清理输出并保留源库", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		createLegacyDatabase(inputPath, 103, true);

		expect(() => migrateLegacyDatabase(inputPath, outputPath)).toThrow(
			/sandbox_storage_v104/,
		);
		expect(existsSync(outputPath)).toBe(false);
		expect(readdirSync(dirname(outputPath))).toEqual([]);
		expect(readLegacyState(inputPath)).toEqual({
			version: 103,
			storyTitle: "回滚验证故事",
			nodeRaw: "回滚验证楼层",
			sandboxValue: "17",
		});
	});

	it("输出文件已存在时拒绝覆盖", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		createLegacyDatabase(inputPath, 103);
		const sentinel = Buffer.from("KEEP-EXISTING-OUTPUT");
		writeFileSync(outputPath, sentinel);

		expect(() => migrateLegacyDatabase(inputPath, outputPath)).toThrow(
			/已存在/,
		);
		expect(readFileSync(outputPath)).toEqual(sentinel);
		expect(readLegacyState(inputPath).version).toBe(103);
	});

	it("迁移配置错误不创建输出或残留临时文件", () => {
		const inputPath = createTempDbPath();
		const outputPath = createTempDbPath();
		createLegacyDatabase(inputPath, 103);

		expect(() =>
			migrateLegacyDatabase(inputPath, outputPath, { embeddingDimensions: 0 }),
		).toThrow(/正整数/);
		expect(existsSync(outputPath)).toBe(false);
		expect(readdirSync(dirname(outputPath))).toEqual([]);
		expect(readLegacyState(inputPath).version).toBe(103);
	});
});
