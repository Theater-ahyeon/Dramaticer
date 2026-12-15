import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it } from "vitest";
import {
	applyMigrations,
	buildMigrations,
} from "../../../scripts/legacy-v109/migrations.js";
import { AsyncUnitOfWorkError } from "../src/domain/ports.js";
import {
	CORE_SCHEMA_VERSION,
	CORE_TABLE_NAMES,
	CoreDb,
} from "../src/storage/core-db.js";
import {
	applyMigrations as applyRuntimeMigrations,
	buildMigrations as buildRuntimeMigrations,
} from "../src/store/migrations.js";

const tempDirs: string[] = [];

function tempDatabasePath(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-core-db-"));
	tempDirs.push(dir);
	return join(dir, "story.sqlite");
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 50,
		});
	}
});

interface MasterRow {
	readonly type: string;
	readonly name: string;
	readonly tbl_name: string;
	readonly sql: string;
}

interface NamedRow {
	readonly name: string;
}

function normalizeSql(sql: string): string {
	return sql.replaceAll(/\s+/g, " ").trim();
}

function captureSchema(db: Database.Database): MasterRow[] {
	const rows = db
		.prepare(
			`SELECT type, name, tbl_name, sql FROM sqlite_master
			 WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
			 ORDER BY type, name`,
		)
		.all() as MasterRow[];
	return rows.map((row) => ({ ...row, sql: normalizeSql(row.sql) }));
}

function tableNames(db: Database.Database): Set<string> {
	const rows = db
		.prepare("SELECT name FROM sqlite_master WHERE type='table'")
		.all() as NamedRow[];
	return new Set(rows.map((row) => row.name));
}

function tableInfo(db: Database.Database, name: string): unknown[] {
	return db.prepare(`PRAGMA table_info("${name}")`).all();
}

function foreignKeys(db: Database.Database, name: string): unknown[] {
	return db.prepare(`PRAGMA foreign_key_list("${name}")`).all();
}

function createFrozenDatabase(vec0Available: boolean): Database.Database {
	const db = new Database(":memory:");
	if (vec0Available) sqliteVec.load(db);
	db.pragma("auto_vacuum = INCREMENTAL");
	applyRuntimeMigrations(db, buildRuntimeMigrations(1024, { vec0Available }));
	return db;
}

function createLegacyDatabase(vec0Available: boolean): Database.Database {
	const db = new Database(":memory:");
	if (vec0Available) sqliteVec.load(db);
	applyMigrations(db, buildMigrations(1024, { vec0Available }));
	return db;
}

describe("CoreDb frozen schema", () => {
	it("新建库包含历史迁移创建的全部表，包括 canon 扩展表", () => {
		const legacy = createLegacyDatabase(false);
		const frozen = createFrozenDatabase(false);
		try {
			const legacyTables = [...tableNames(legacy)].sort();
			const frozenTables = [...tableNames(frozen)].sort();
			expect(frozenTables).toContain("canon_extractions");
			expect(frozenTables).toEqual([...legacyTables, "story_payloads"].sort());
		} finally {
			frozen.close();
			legacy.close();
		}
	});

	it.each([false, true])(
		"matches v109 full structure except the intentional ledger change (vec0=%s)",
		(vec0Available) => {
			const legacy = createLegacyDatabase(vec0Available);
			const frozen = createFrozenDatabase(vec0Available);
			try {
				const legacyTables = tableNames(legacy);
				const legacySchema = captureSchema(legacy);
				const frozenSchema = captureSchema(frozen);
				const changedNames = frozenSchema
					.filter(
						(row) =>
							!legacySchema.some(
								(previous) =>
									previous.type === row.type &&
									previous.name === row.name &&
									previous.sql === row.sql,
							),
					)
					.map((row) => row.name);
				expect(changedNames).toEqual([
					"image_workflows",
					"ledger_change_cards",
					"story_payloads",
				]);
				expect(
					legacySchema
						.filter(
							(row) =>
								!frozenSchema.some(
									(current) =>
										current.type === row.type &&
										current.name === row.name &&
										current.sql === row.sql,
								),
						)
						.map((row) => row.name),
				).toEqual(["image_workflows", "ledger_change_cards"]);
				expect(
					captureSchema(frozen).filter(
						(row) =>
							row.name !== "story_payloads" &&
							row.name !== "ledger_change_cards" &&
							row.name !== "image_workflows",
					),
				).toEqual(
					captureSchema(legacy).filter(
						(row) =>
							row.name !== "ledger_change_cards" &&
							row.name !== "image_workflows",
					),
				);
				for (const table of CORE_TABLE_NAMES) {
					if (!legacyTables.has(table)) continue;
					expect(tableInfo(frozen, table)).toEqual(tableInfo(legacy, table));
					if (table !== "ledger_change_cards") {
						expect(foreignKeys(frozen, table)).toEqual(
							foreignKeys(legacy, table),
						);
					}
				}
			} finally {
				frozen.close();
				legacy.close();
			}
		},
	);

	it("defines 24 core tables and removes the ledger conversation foreign key", () => {
		const db = createFrozenDatabase(false);
		try {
			expect(CORE_TABLE_NAMES).toHaveLength(24);
			for (const name of CORE_TABLE_NAMES) {
				expect(
					db
						.prepare(
							"SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
						)
						.get(name),
				).toBeDefined();
			}
			expect(foreignKeys(db, "ledger_change_cards")).not.toEqual(
				expect.arrayContaining([
					expect.objectContaining({ table: "assistant_conversations" }),
				]),
			);
			expect(
				tableInfo(db, "story_payloads").map(
					(column) => (column as NamedRow).name,
				),
			).toEqual([
				"story_id",
				"kind",
				"record_key",
				"payload",
				"created_at",
				"updated_at",
			]);
		} finally {
			db.close();
		}
	});

	it("preserves raw immutability and the player lock triggers", () => {
		const db = createFrozenDatabase(false);
		try {
			db.prepare(
				"INSERT INTO stories(id,title,created_at) VALUES ('s','合成故事','2026-01-01')",
			).run();
			db.prepare(
				"INSERT INTO nodes(id,story_id,role,raw,created_at) VALUES ('n','s','user','原文','2026-01-01')",
			).run();
			expect(() =>
				db.prepare("UPDATE nodes SET raw='改写' WHERE id='n'").run(),
			).toThrow("原文不可修改");
			expect(() => db.prepare("DELETE FROM nodes WHERE id='n'").run()).toThrow(
				"I4 violation",
			);
			db.prepare(
				"INSERT INTO player_edits(story_id,kind,target,source,created_at) VALUES ('s','path','a','player','2026-01-01')",
			).run();
			expect(() =>
				db.prepare("UPDATE player_edits SET locked=1").run(),
			).toThrow("不可修改");
			expect(() => db.prepare("DELETE FROM player_edits").run()).toThrow(
				"不可删除",
			);
		} finally {
			db.close();
		}
	});
});

describe("CoreDb and synchronous UnitOfWork", () => {
	it("opens a new V1 database and reopens it without migration", () => {
		const path = tempDatabasePath();
		const db = CoreDb.open(path);
		try {
			expect(db.getSchemaVersion()).toBe(1);
			expect(db.getDatabasePath()).toBe(path);
			expect(db.isFileBacked()).toBe(true);
			db.uow.run(({ sqlite }) => {
				sqlite.exec(
					"INSERT INTO app_kv(key,value,updated_at) VALUES ('a','1','now')",
				);
			});
		} finally {
			db.close();
		}
		const reopened = CoreDb.open(path);
		try {
			expect(reopened.getSchemaVersion()).toBe(1);
			expect(
				reopened.uow.run(({ sqlite }) =>
					sqlite.prepare("SELECT value FROM app_kv WHERE key='a'").get(),
				),
			).toEqual({ value: "1" });
		} finally {
			reopened.close();
		}
	});

	it("rolls back all writes when the callback throws", () => {
		const db = CoreDb.open(":memory:");
		try {
			const error = new Error("合成失败");
			expect(() =>
				db.uow.run(({ sqlite }) => {
					sqlite.exec(
						"INSERT INTO app_kv(key,value,updated_at) VALUES ('a','1','now')",
					);
					throw error;
				}),
			).toThrow(error);
			expect(
				db.uow.run(({ sqlite }) =>
					sqlite.prepare("SELECT * FROM app_kv").all(),
				),
			).toEqual([]);
		} finally {
			db.close();
		}
	});

	it("supports nested savepoints and rejects asynchronous callbacks synchronously", () => {
		const db = CoreDb.open(":memory:");
		try {
			db.uow.run(({ sqlite }) => {
				sqlite.exec(
					"INSERT INTO app_kv(key,value,updated_at) VALUES ('outer','1','now')",
				);
				expect(() =>
					db.uow.run(({ sqlite: nested }) => {
						nested.exec(
							"INSERT INTO app_kv(key,value,updated_at) VALUES ('inner','1','now')",
						);
						throw new Error("内层失败");
					}),
				).toThrow("内层失败");
			});
			expect(
				db.uow.run(({ sqlite }) =>
					sqlite.prepare("SELECT key FROM app_kv").all(),
				),
			).toEqual([{ key: "outer" }]);
			expect(() =>
				db.uow.run(({ sqlite }) => {
					sqlite.exec(
						"INSERT INTO app_kv(key,value,updated_at) VALUES ('async','1','now')",
					);
					return (async () => "完成")();
				}),
			).toThrow(AsyncUnitOfWorkError);
			expect(() =>
				db.uow.run(({ sqlite }) => {
					sqlite.exec(
						"INSERT INTO app_kv(key,value,updated_at) VALUES ('thenable','1','now')",
					);
					// biome-ignore lint/suspicious/noThenProperty: 构造 Thenable 验证同步事务防护。
					return Object.defineProperty({}, "then", {
						value: (resolve: (value: string) => void) => resolve("完成"),
					});
				}),
			).toThrow(AsyncUnitOfWorkError);
			expect(
				db.uow.run(({ sqlite }) =>
					sqlite.prepare("SELECT key FROM app_kv").all(),
				),
			).toEqual([{ key: "outer" }]);
		} finally {
			db.close();
		}
	});

	it("rejects legacy and future schema versions without changing them", () => {
		const legacyPath = tempDatabasePath();
		const legacy = new Database(legacyPath);
		legacy.pragma("user_version = 109");
		legacy.close();
		const legacyHash = createHash("sha256")
			.update(readFileSync(legacyPath))
			.digest("hex");
		expect(() => CoreDb.open(legacyPath)).toThrow("migrate-legacy-v109.ts");
		expect(
			createHash("sha256").update(readFileSync(legacyPath)).digest("hex"),
		).toBe(legacyHash);
		const reopened = new Database(legacyPath);
		expect(reopened.pragma("user_version", { simple: true })).toBe(109);
		reopened.pragma("user_version = 110");
		reopened.close();
		expect(() => CoreDb.open(legacyPath)).toThrow("高于");
	});

	it("honors custom embedding dimensions and rejects invalid dimensions", () => {
		const db = CoreDb.open(":memory:", { embeddingDimensions: 1536 });
		try {
			const row = db.uow.run(({ sqlite }) =>
				sqlite
					.prepare("SELECT sql FROM sqlite_master WHERE name='chunk_vectors'")
					.get(),
			) as { readonly sql: string };
			expect(row.sql).toContain("float[1536]");
		} finally {
			db.close();
		}
		expect(() => CoreDb.open(":memory:", { embeddingDimensions: 0 })).toThrow(
			"正整数",
		);
	});

	it("uses the node driver when selected", () => {
		if (process.env.DRAMATICER_SQLITE_DRIVER !== "node") return;
		const db = CoreDb.open(":memory:");
		try {
			expect(db.getSchemaVersion()).toBe(1);
			db.uow.run(({ sqlite }) =>
				sqlite.exec("INSERT INTO app_kv VALUES ('node','1','now')"),
			);
		} finally {
			db.close();
		}
	});
});
