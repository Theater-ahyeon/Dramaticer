import { copyFileSync, existsSync, rmSync } from "node:fs";
import { unzipSync, zipSync } from "fflate";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	LATEST_SCHEMA_VERSION,
	applyMigrations,
	buildMigrations,
} from "./migrations.js";
import { openSqliteDatabase, tryLoadSqliteVec } from "./sqlite-driver.js";

/** 完整备份归档解压上限（512 MiB），防止恶意 ZIP 炸弹耗尽内存。 */
export const MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

export interface ValidateSqliteBackupOptions {
	readonly requireNoDeleteTrigger: boolean;
	readonly expectedEmbeddingDimensions?: number;
}

/**
 * 校验单个 SQLite 备份/恢复文件：
 * 1. `PRAGMA integrity_check === 'ok'`
 * 2. `user_version` 在 `1..LATEST_SCHEMA_VERSION` 范围内
 * 3. `stories`、`nodes` 表存在，且 `nodes_immutable`（与 `>= 87` 时的 `nodes_no_delete`）触发器完整（I4 / G6）
 * 4. 可选校验 `chunk_vectors` 维度与当前配置一致
 */
export function validateSqliteBackupFile(
	dbPath: string,
	options: ValidateSqliteBackupOptions,
): { readonly schemaVersion: number } {
	if (!existsSync(dbPath)) {
		throw new Error(`备份数据库文件不存在：${dbPath}`);
	}
	const db = openSqliteDatabase(dbPath, { readonly: true });
	try {
		if (options.expectedEmbeddingDimensions !== undefined) {
			tryLoadSqliteVec(db);
		}
		const integrityRows = db.pragma("integrity_check") as {
			readonly integrity_check: string;
		}[];
		if (
			integrityRows.length !== 1 ||
			integrityRows[0]?.integrity_check !== "ok"
		) {
			throw new Error("数据库完整性检查（integrity_check）未通过");
		}
		const schemaVersion = db.pragma("user_version", {
			simple: true,
		}) as number;
		if (
			!Number.isInteger(schemaVersion) ||
			schemaVersion <= 0 ||
			schemaVersion > LATEST_SCHEMA_VERSION
		) {
			throw new Error(
				`数据库 schema 版本不合法（${String(schemaVersion)}），当前支持 1..${LATEST_SCHEMA_VERSION}`,
			);
		}
		const tables = new Set(
			(
				db
					.prepare(
						"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('stories', 'nodes')",
					)
					.all() as { readonly name: string }[]
			).map((row) => row.name),
		);
		if (!tables.has("stories") || !tables.has("nodes")) {
			throw new Error("备份数据库缺少核心表（stories 或 nodes）");
		}
		const triggers = db
			.prepare(
				"SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'nodes'",
			)
			.all() as { readonly name: string; readonly sql: string | null }[];
		const immutableTrigger = triggers.find(
			(item) => item.name === "nodes_immutable",
		);
		if (
			immutableTrigger === undefined ||
			typeof immutableTrigger.sql !== "string" ||
			!/BEFORE\s+UPDATE/i.test(immutableTrigger.sql)
		) {
			throw new Error("备份数据库缺少 nodes_immutable 不可变触发器（I4）");
		}
		if (options.requireNoDeleteTrigger) {
			const noDeleteTrigger = triggers.find(
				(item) => item.name === "nodes_no_delete",
			);
			if (
				noDeleteTrigger === undefined ||
				typeof noDeleteTrigger.sql !== "string" ||
				!/BEFORE\s+DELETE/i.test(noDeleteTrigger.sql)
			) {
				throw new Error("备份数据库缺少 nodes_no_delete 防删触发器（I4）");
			}
		}
		if (options.expectedEmbeddingDimensions !== undefined) {
			const vecRow = db
				.prepare(
					"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunk_vectors'",
				)
				.get() as { readonly sql: string } | undefined;
			if (vecRow !== undefined) {
				const match = /embedding\s+float\[(\d+)\]/i.exec(vecRow.sql);
				if (
					match === null ||
					Number(match[1]) !== options.expectedEmbeddingDimensions
				) {
					throw new Error(
						`备份数据库向量维度不匹配（期望 ${options.expectedEmbeddingDimensions}）`,
					);
				}
			}
		}
		return { schemaVersion };
	} finally {
		db.close();
	}
}

/**
 * 在暂存路径上验证并前向迁移待恢复数据库至最新版本，最后转回单文件 DELETE 模式并二次校验。
 */
export function prepareMigratedRestoreFile(
	sourcePath: string,
	stagedDestPath: string,
	embeddingDimensions: number = DEFAULT_EMBEDDING_DIMENSIONS,
): { readonly schemaVersion: number } {
	const initial = validateSqliteBackupFile(sourcePath, {
		requireNoDeleteTrigger: false,
	});
	if (initial.schemaVersion >= 87) {
		validateSqliteBackupFile(sourcePath, {
			requireNoDeleteTrigger: true,
		});
	}
	copyFileSync(sourcePath, stagedDestPath);
	try {
		const db = openSqliteDatabase(stagedDestPath);
		try {
			db.pragma("foreign_keys = ON");
			const vec0Available = tryLoadSqliteVec(db);
			applyMigrations(
				db,
				buildMigrations(embeddingDimensions, { vec0Available }),
			);
			db.pragma("wal_checkpoint(TRUNCATE)");
			db.pragma("journal_mode = DELETE");
		} finally {
			db.close();
		}
		const verified = validateSqliteBackupFile(stagedDestPath, {
			requireNoDeleteTrigger: true,
			expectedEmbeddingDimensions: embeddingDimensions,
		});
		return verified;
	} catch (error) {
		if (existsSync(stagedDestPath)) {
			try {
				rmSync(stagedDestPath, { force: true });
			} catch {
				// 保留原始错误。
			}
		}
		throw error;
	}
}

/** 校验 ZIP 归档内的相对路径，阻断路径穿越（`..`、绝对路径、反斜杠、盘符、空字节）。 */
export function assertSafeArchiveEntryPath(entryPath: string): string {
	if (
		entryPath.length === 0 ||
		entryPath.includes("\0") ||
		entryPath.includes("\\") ||
		entryPath.startsWith("/") ||
		/^[A-Za-z]:/.test(entryPath)
	) {
		throw new Error(`归档路径不合法：${entryPath}`);
	}
	const segments = entryPath.split("/");
	for (const seg of segments) {
		if (seg === "" || seg === "." || seg === "..") {
			throw new Error(`归档路径包含非法目录段：${entryPath}`);
		}
	}
	return entryPath;
}

export function createBackupArchive(
	entries: Readonly<Record<string, Uint8Array>>,
): Uint8Array {
	const safeEntries: Record<string, Uint8Array> = {};
	for (const [entryPath, data] of Object.entries(entries)) {
		assertSafeArchiveEntryPath(entryPath);
		safeEntries[entryPath] = data;
	}
	return zipSync(safeEntries, { level: 6 });
}

export function readBackupArchive(
	zipBytes: Uint8Array,
	maxUncompressedBytes: number = MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES,
): Record<string, Uint8Array> {
	if (zipBytes.byteLength === 0) {
		throw new Error("归档文件为空");
	}
	let totalBytes = 0;
	const entries = unzipSync(zipBytes, {
		filter: (file) => {
			assertSafeArchiveEntryPath(file.name);
			totalBytes += file.originalSize;
			if (totalBytes > maxUncompressedBytes) {
				throw new Error("归档解压后体积超过安全上限");
			}
			return true;
		},
	});
	const out: Record<string, Uint8Array> = {};
	for (const [entryPath, bytes] of Object.entries(entries)) {
		if (entryPath.endsWith("/")) continue;
		assertSafeArchiveEntryPath(entryPath);
		out[entryPath] = bytes;
	}
	return out;
}
