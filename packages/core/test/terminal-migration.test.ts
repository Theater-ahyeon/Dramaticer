import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	LEGACY_EMBEDDING_DIMENSIONS,
	LEGACY_GENERATOR_SEED,
	LEGACY_GENERATOR_VERSION,
	LEGACY_VERSIONS,
	generateLegacyDatabase,
} from "../../../scripts/legacy-v109/generator.js";
import {
	applyMigrations,
	buildMigrations,
} from "../../../scripts/legacy-v109/migrations.js";
import {
	type NormalizedExport,
	exportNormalizedDatabase,
	fileSha256,
} from "../../../scripts/legacy-v109/normalized-export.js";
import {
	migrateLegacyDatabase,
	runMigrationCli,
} from "../../../scripts/migrate-legacy-v109.js";
import { backfillMissingChunks } from "../src/storage/chunk-backfill.js";
import { CoreDb } from "../src/storage/core-db.js";
import { buildMigrations as buildRuntimeMigrations } from "../src/store/migrations.js";
import {
	openSqliteDatabase,
	tryLoadSqliteVec,
} from "../src/store/sqlite-driver.js";

const tempRoot = join(process.cwd(), ".scratch");
const tempDirs: string[] = [];
const isNodeDriver =
	process.env.DRAMATICER_SQLITE_DRIVER?.trim().toLowerCase() === "node";

const EXPECTED = {
	"better-sqlite3": {
		1: {
			sourceSha256:
				"e1729cba97b2bff39ef1dce3ca1520ed23eeff4af4b0b1b20d02f622e5cde461",
			normalizedSha256:
				"d1aa65a3a588c228aaf5526c32031201625abe2d8c993e4d48a9deaae548f3a8",
		},
		60: {
			sourceSha256:
				"9e8b94484d897e027eb30dc0f35d8ff0ff6ef9cafb6140efed0dc05d8b22799c",
			normalizedSha256:
				"dc7ec5a734a69a2c80423f12a5a21f693b62d3d591416ad00634d6fef53848dc",
		},
		109: {
			sourceSha256:
				"7062451a935d22c8deb26d460a99c39eb13491cdbad3fbee32f853332e0c2203",
			normalizedSha256:
				"b6d7fccd736b0d4377a2547adbfeda1b509f1cf357c327f5308e72945fcd0700",
		},
	},
	node: {
		1: {
			sourceSha256:
				"0fc27631b38c28468091af7fdb4dadb90dcf3531430e1f256be869f76bfc6983",
			normalizedSha256:
				"d1aa65a3a588c228aaf5526c32031201625abe2d8c993e4d48a9deaae548f3a8",
		},
		60: {
			sourceSha256:
				"6f1cdb5e324866c3f85c3d2032975f1cbb689171594ece187f87a1e2e730bac1",
			normalizedSha256:
				"dc7ec5a734a69a2c80423f12a5a21f693b62d3d591416ad00634d6fef53848dc",
		},
		109: {
			sourceSha256:
				"342d15bdd6e4ebe75bbe7b64f57761543e5421cd8b13239519247f6faaf6d86c",
			normalizedSha256:
				"b6d7fccd736b0d4377a2547adbfeda1b509f1cf357c327f5308e72945fcd0700",
		},
	},
} as const;

function tempDir(): string {
	mkdirSync(tempRoot, { recursive: true });
	const directory = mkdtempSync(join(tempRoot, "terminal-migration-"));
	tempDirs.push(directory);
	return directory;
}

function legacyReference(source: string, mediaDir: string): NormalizedExport {
	const reference = join(tempDir(), "reference.sqlite");
	copyFileSync(source, reference);
	const db = openSqliteDatabase(reference);
	try {
		applyMigrations(
			db,
			buildMigrations(LEGACY_EMBEDDING_DIMENSIONS, {
				vec0Available: tryLoadSqliteVec(db),
			}),
		);
		const coreDb = CoreDb.fromDatabase(db, reference, {
			embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
		});
		backfillMissingChunks(db, (node) =>
			coreDb.repositorySlots.nodes.indexNodeChunks(node),
		);
		return exportNormalizedDatabase(db, { mediaDir });
	} finally {
		db.close();
	}
}

function candidateStructure(path: string): string {
	const core = CoreDb.open(path, {
		embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
	});
	try {
		return exportNormalizedDatabase(core.database).structure;
	} finally {
		core.close();
	}
}

function assertNoTemporaryOutput(directory: string): void {
	expect(readdirSync(directory).filter((name) => name.startsWith("."))).toEqual(
		[],
	);
}

afterEach(() => {
	for (const directory of tempDirs.splice(0)) {
		rmSync(directory, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 50,
		});
	}
});

describe("K1-B 终态迁移入口", () => {
	it("内核只注册一个版本为 1 的迁移", () => {
		const migrations = buildRuntimeMigrations();
		expect(migrations.map((migration) => migration.version)).toEqual([1]);
	});

	it("提供离线旧库迁移器", () => {
		expect(migrateLegacyDatabase).toBeTypeOf("function");
		expect(runMigrationCli).toBeTypeOf("function");
	});
});

describe.each(LEGACY_VERSIONS)("v%i 确定性旧库字节级等价", (version) => {
	it("生成参数固定，迁移结果与历史参考逐字节相同", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, `legacy-v${version}.sqlite`);
		const sourceMedia = join(sourceDir, "media");
		const parameters = generateLegacyDatabase(source, version, sourceMedia);
		expect(parameters).toEqual({
			version,
			generator: LEGACY_GENERATOR_VERSION,
			seed: LEGACY_GENERATOR_SEED,
			embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
		});
		const sourceHash = fileSha256(source);
		const reference = legacyReference(source, sourceMedia);
		const outputDir = tempDir();
		const output = join(outputDir, "migrated.sqlite");
		const result = runMigrationCli([
			"--input",
			source,
			"--output",
			output,
			"--embedding-dimensions",
			String(LEGACY_EMBEDDING_DIMENSIONS),
		]);
		expect(result.sourceSha256).toBe(sourceHash);
		expect(result.schemaVersion).toBe(1);
		expect(fileSha256(source)).toBe(sourceHash);

		const canonTables =
			version === 109
				? [
						"canon_books",
						"canon_chapters",
						"canon_extractions",
						"canon_chapter_extractions",
						"canon_entities",
						"canon_events",
						"canon_voices",
						"canon_facts",
						"canon_compilations",
						"canon_compiled_entities",
						"story_canon",
						"canon_cursors",
						"canon_event_edits",
					]
				: [];
		const db = openSqliteDatabase(output, { readonly: true });
		let candidate: NormalizedExport;
		try {
			tryLoadSqliteVec(db);
			for (const table of canonTables) {
				expect(
					db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get(),
				).toEqual({ count: 1 });
			}
			candidate = exportNormalizedDatabase(db, {
				mediaDir: join(outputDir, "images"),
			});
		} finally {
			db.close();
		}
		expect(candidate.data).toBe(reference.data);
		expect(candidate.fts).toBe(reference.fts);
		expect(candidate.vectors).toBe(reference.vectors);
		expect(candidate.media).toBe(reference.media);
		expect(candidate.sha256).toBe(reference.sha256);
		expect(candidate.sha256).toBe(result.normalizedSha256);
		const structureDb = openSqliteDatabase(output, { readonly: true });
		try {
			tryLoadSqliteVec(structureDb);
			const actualStructure = exportNormalizedDatabase(structureDb).structure;
			expect(JSON.parse(actualStructure)).toEqual(
				JSON.parse(candidateStructure(output)),
			);
		} finally {
			structureDb.close();
		}

		const expected =
			EXPECTED[isNodeDriver ? "node" : "better-sqlite3"][version];
		expect(candidate.sha256).toBe(expected.normalizedSha256);
		expect(sourceHash).toBe(expected.sourceSha256);
		assertNoTemporaryOutput(outputDir);
	});
});

describe("迁移失败与比较器反例", () => {
	it("可通过真实 Node CLI 迁移并输出结果", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		const output = join(directory, "out.sqlite");
		generateLegacyDatabase(source, 1, join(directory, "source-media"));
		const stdout = execFileSync(
			process.execPath,
			[
				"--experimental-strip-types",
				"--experimental-transform-types",
				"--import",
				"./scripts/ts-loader.mjs",
				"./scripts/migrate-legacy-v109.ts",
				"--input",
				source,
				"--output",
				output,
				"--embedding-dimensions",
				String(LEGACY_EMBEDDING_DIMENSIONS),
			],
			{ encoding: "utf8", cwd: process.cwd() },
		);
		const result = JSON.parse(stdout) as { schemaVersion: number };
		expect(result.schemaVersion).toBe(1);
		expect(existsSync(output)).toBe(true);
	});

	it("拒绝原地迁移、已存在输出与不支持的版本，且不留下输出", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		generateLegacyDatabase(source, 1, join(directory, "source-media"));
		const sourceHash = fileSha256(source);
		expect(() => migrateLegacyDatabase(source, source)).toThrow("不同的新文件");
		const existing = join(directory, "existing.sqlite");
		writeFileSync(existing, "keep");
		expect(() => migrateLegacyDatabase(source, existing)).toThrow("已存在");
		expect(existsSync(existing)).toBe(true);
		const unsupported = join(directory, "unsupported.sqlite");
		writeFileSync(unsupported, "broken");
		expect(() =>
			migrateLegacyDatabase(unsupported, join(directory, "out.sqlite")),
		).toThrow();
		expect(fileSha256(source)).toBe(sourceHash);
		assertNoTemporaryOutput(directory);
	});

	it("读取 WAL 中已提交数据且不修改源库与 WAL", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		generateLegacyDatabase(source, 109, join(directory, "media"));
		const writer = openSqliteDatabase(source);
		try {
			writer.pragma("journal_mode = WAL");
			writer.pragma("wal_autocheckpoint = 0");
			writer
				.prepare("INSERT INTO app_kv(key, value, updated_at) VALUES (?, ?, ?)")
				.run("wal-only", "committed", "2026-01-15T08:00:00.000Z");
			const sourceHash = fileSha256(source);
			const walHash = fileSha256(`${source}-wal`);
			const output = join(directory, "out.sqlite");
			migrateLegacyDatabase(source, output, {
				embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
				mediaDir: join(directory, "output-media"),
			});
			const migrated = openSqliteDatabase(output, { readonly: true });
			try {
				expect(
					migrated
						.prepare("SELECT value FROM app_kv WHERE key='wal-only'")
						.get(),
				).toEqual({ value: "committed" });
			} finally {
				migrated.close();
			}
			expect(fileSha256(source)).toBe(sourceHash);
			expect(fileSha256(`${source}-wal`)).toBe(walHash);
		} finally {
			writer.close();
		}
	});

	it("拒绝与源向量维度不一致的配置且不留下输出", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		generateLegacyDatabase(source, 109, join(directory, "media"));
		const outputDir = tempDir();
		const output = join(outputDir, "out.sqlite");
		expect(() => migrateLegacyDatabase(source, output)).toThrow("维度");
		expect(existsSync(output)).toBe(false);
		assertNoTemporaryOutput(outputDir);
	});

	it("保留名称以下划线结尾的合法扩展表", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		generateLegacyDatabase(source, 1, join(directory, "media"));
		const raw = openSqliteDatabase(source);
		try {
			raw.exec(
				"CREATE TABLE plugin_data(id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT",
			);
			raw
				.prepare("INSERT INTO plugin_data(id, value) VALUES (?, ?)")
				.run("fixed", "keep");
		} finally {
			raw.close();
		}
		const output = join(directory, "out.sqlite");
		migrateLegacyDatabase(source, output, {
			embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
		});
		const migrated = openSqliteDatabase(output, { readonly: true });
		try {
			expect(
				migrated
					.prepare("SELECT value FROM plugin_data WHERE id='fixed'")
					.get(),
			).toEqual({
				value: "keep",
			});
		} finally {
			migrated.close();
		}
	});

	it("媒体目录链接被复制为独立文件", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		const sourceMedia = join(directory, "media");
		generateLegacyDatabase(source, 109, sourceMedia);
		const external = join(tempDir(), "external");
		mkdirSync(external);
		writeFileSync(join(external, "linked.bin"), "before");
		symlinkSync(external, join(sourceMedia, "linked"), "junction");
		const outputDir = tempDir();
		const output = join(outputDir, "out.sqlite");
		migrateLegacyDatabase(source, output, {
			embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
		});
		writeFileSync(join(external, "linked.bin"), "after");
		expect(
			lstatSync(join(outputDir, "images", "linked")).isSymbolicLink(),
		).toBe(false);
		expect(
			lstatSync(
				join(outputDir, "images", "linked", "linked.bin"),
			).isSymbolicLink(),
		).toBe(false);
		expect(
			readFileSync(join(outputDir, "images", "linked", "linked.bin"), "utf8"),
		).toBe("before");
	});

	it("迁移失败清理临时数据库和临时媒体，源库保持只读", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		generateLegacyDatabase(source, 109, join(directory, "media"));
		const sourceHash = fileSha256(source);
		const output = join(directory, "out.sqlite");
		expect(() =>
			migrateLegacyDatabase(source, output, { sourceMediaDir: source }),
		).toThrow();
		expect(existsSync(output)).toBe(false);
		expect(existsSync(join(directory, "media"))).toBe(true);
		expect(fileSha256(source)).toBe(sourceHash);
		assertNoTemporaryOutput(directory);
	});

	it("数据、触发器与媒体故意破坏均被判红", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "source.sqlite");
		const sourceMedia = join(sourceDir, "media");
		generateLegacyDatabase(source, 109, sourceMedia);
		const reference = legacyReference(source, sourceMedia);
		const outputDir = tempDir();
		const output = join(outputDir, "out.sqlite");
		migrateLegacyDatabase(source, output, {
			embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
		});
		const outputMedia = join(outputDir, "images");
		const baselineStructure = candidateStructure(output);
		const db = openSqliteDatabase(output);
		try {
			db.prepare("UPDATE stories SET title = ? WHERE id = ?").run(
				"故意破坏",
				"story-a",
			);
			db.prepare("UPDATE canon_events SET summary = ? WHERE id = 1").run(
				"故意破坏原著数据",
			);
			db.exec("DROP TRIGGER nodes_immutable");
		} finally {
			db.close();
		}
		writeFileSync(join(outputMedia, "cover.png"), Buffer.from("broken"));
		const corrupted = openSqliteDatabase(output, { readonly: true });
		try {
			tryLoadSqliteVec(corrupted);
			const candidate = exportNormalizedDatabase(corrupted, {
				mediaDir: outputMedia,
			});
			expect(candidate.data).not.toBe(reference.data);
			expect(exportNormalizedDatabase(corrupted).structure).not.toBe(
				baselineStructure,
			);
			expect(candidate.media).not.toBe(reference.media);
		} finally {
			corrupted.close();
		}
	});
});
