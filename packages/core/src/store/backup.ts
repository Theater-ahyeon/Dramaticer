import {
	closeSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	openSync,
	readSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type Database from "better-sqlite3";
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

/** 高风险操作前自动本地安全点存放目录名（位于数据目录下）。 */
export const SAFETY_BACKUPS_DIR_NAME = "safety-backups";

/** 自动本地安全点默认滚动保留份数。 */
export const MAX_SAFETY_SNAPSHOTS = 3;

const SAFE_SAFETY_SNAPSHOT_NAME_RE =
	/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.sqlite$/;
const SAFETY_FILENAME_PARSE_RE =
	/^safety-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-\d{2,6}-([a-z0-9_-]+)\.sqlite$/;
const SQLITE_MAGIC = "SQLite format 3\0";
const DEFAULT_DB_CANDIDATE_NAMES = [
	"dramaticer.db",
	"story.db",
	"dramaticer.sqlite",
	"story.sqlite",
] as const;

let safetySnapshotSeq = 0;

export interface SafetySnapshotRecord {
	readonly name: string;
	readonly reason: string;
	readonly createdAt: string;
	readonly sizeBytes: number;
	readonly schemaVersion: number | null;
}

export interface CreateSafetySnapshotOptions {
	readonly db?: Database.Database;
	readonly dbPath?: string;
	readonly maxKeep?: number;
	readonly expectedEmbeddingDimensions?: number;
	readonly now?: Date;
}

export interface RestoreSafetySnapshotOptions {
	readonly targetDbPath?: string;
	readonly embeddingDimensions?: number;
	readonly replaceDatabase?: (snapshotPath: string) => {
		readonly schemaVersion: number;
		readonly bumpedStoryIds: readonly string[];
	};
}

export interface RestoreSafetySnapshotOutcome {
	readonly ok: true;
	readonly name: string;
	readonly schemaVersion: number;
	readonly restoredStoriesCount: number;
}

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

/** 归一化安全点原因标识（仅保留安全 ASCII 字符，严守 I2 不含路径或正文）。 */
export function normalizeSafetySnapshotReason(reason: string): string {
	const slug = reason
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "_")
		.replace(/_+/g, "_")
		.replace(/^[_-]+|[_-]+$/g, "")
		.slice(0, 32);
	return slug.length > 0 ? slug : "manual";
}

/** 严格校验安全点文件名，阻断路径穿越、目录分隔符、盘符与空字节。 */
export function assertSafeSafetySnapshotName(name: string): string {
	if (
		typeof name !== "string" ||
		name.length === 0 ||
		name.includes("\0") ||
		name.includes("/") ||
		name.includes("\\") ||
		name.includes("..") ||
		name.includes(":") ||
		!SAFE_SAFETY_SNAPSHOT_NAME_RE.test(name)
	) {
		throw new Error("安全点文件名不合法");
	}
	return name;
}

/** 解析并校验安全点文件绝对路径，确保严格落于 `<dataDir>/safety-backups/` 目录内。 */
export function resolveSafetySnapshotPath(
	dataDir: string,
	name: string,
): string {
	const safeName = assertSafeSafetySnapshotName(name);
	const safetyDir = resolve(dataDir, SAFETY_BACKUPS_DIR_NAME);
	const target = resolve(safetyDir, safeName);
	if (
		dirname(target) !== safetyDir ||
		relative(safetyDir, target) !== safeName
	) {
		throw new Error("安全点文件名不合法");
	}
	return target;
}

function readSqliteUserVersionHeader(filePath: string): number | null {
	let fd: number | null = null;
	try {
		fd = openSync(filePath, "r");
		const header = Buffer.alloc(64);
		const read = readSync(fd, header, 0, 64, 0);
		if (read < 64) return null;
		if (header.subarray(0, 16).toString("ascii") !== SQLITE_MAGIC) return null;
		const version = header.readUInt32BE(60);
		return Number.isInteger(version) && version > 0 ? version : null;
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// 忽略关闭异常。
			}
		}
	}
}

function resolveDefaultDbPathInDir(dataDir: string): string {
	for (const candidate of DEFAULT_DB_CANDIDATE_NAMES) {
		const full = join(dataDir, candidate);
		if (existsSync(full) && statSync(full).isFile()) return full;
	}
	if (existsSync(dataDir)) {
		const found = readdirSync(dataDir, { withFileTypes: true }).find(
			(entry) =>
				entry.isFile() &&
				(entry.name.endsWith(".db") || entry.name.endsWith(".sqlite")),
		);
		if (found !== undefined) return join(dataDir, found.name);
	}
	throw new Error("未在数据目录找到可用的数据库文件");
}

function formatSafetyStamp(now: Date): string {
	return now.toISOString().replace(/[-:.]/g, "");
}

function parseSafetyMetaFromName(
	name: string,
	fallbackMtimeMs: number,
): { readonly createdAt: string; readonly reason: string } {
	const match = SAFETY_FILENAME_PARSE_RE.exec(name);
	if (match !== null) {
		const [, y, m, d, hh, mm, ss, ms, reason] = match;
		return {
			createdAt: `${y}-${m}-${d}T${hh}:${mm}:${ss}.${ms}Z`,
			reason: reason ?? "manual",
		};
	}
	return {
		createdAt: new Date(fallbackMtimeMs).toISOString(),
		reason: "manual",
	};
}

/**
 * 列出 `<dataDir>/safety-backups/` 下的自动安全点（按最新优先排序）。
 * 严守 I2：仅返回文件名与脱敏元信息，绝不泄露磁盘绝对路径。
 */
export function listSafetySnapshots(dataDir: string): SafetySnapshotRecord[] {
	const safetyDir = resolve(dataDir, SAFETY_BACKUPS_DIR_NAME);
	if (!existsSync(safetyDir)) return [];
	const items: SafetySnapshotRecord[] = [];
	for (const entry of readdirSync(safetyDir, { withFileTypes: true })) {
		if (!entry.isFile() || !SAFE_SAFETY_SNAPSHOT_NAME_RE.test(entry.name)) {
			continue;
		}
		const full = join(safetyDir, entry.name);
		const st = statSync(full);
		const parsed = parseSafetyMetaFromName(entry.name, st.mtimeMs);
		items.push({
			name: entry.name,
			reason: parsed.reason,
			createdAt: parsed.createdAt,
			sizeBytes: st.size,
			schemaVersion: readSqliteUserVersionHeader(full),
		});
	}
	items.sort((left, right) => {
		const byTime = right.createdAt.localeCompare(left.createdAt);
		return byTime !== 0 ? byTime : right.name.localeCompare(left.name);
	});
	return items;
}

/**
 * 在高风险操作前创建单文件本地安全点并落盘至 `<dataDir>/safety-backups/`，
 * 校验完整性后滚动保留最新 `maxKeep`（默认 3）份 `.sqlite`。
 */
export function createSafetySnapshot(
	dataDir: string,
	reason: string,
	options: CreateSafetySnapshotOptions = {},
): SafetySnapshotRecord {
	const maxKeep =
		options.maxKeep !== undefined &&
		Number.isInteger(options.maxKeep) &&
		options.maxKeep >= 1
			? options.maxKeep
			: MAX_SAFETY_SNAPSHOTS;
	const slug = normalizeSafetySnapshotReason(reason);
	const now = options.now ?? new Date();
	const safetyDir = resolve(dataDir, SAFETY_BACKUPS_DIR_NAME);
	mkdirSync(safetyDir, { recursive: true });
	safetySnapshotSeq += 1;
	const seqStr = String(safetySnapshotSeq).padStart(4, "0");
	const fileName = `safety-${formatSafetyStamp(now)}-${seqStr}-${slug}.sqlite`;
	const destPath = resolveSafetySnapshotPath(dataDir, fileName);
	const tmpPath = join(
		safetyDir,
		`.safety-${process.pid}-${Date.now()}-${seqStr}.tmp`,
	);
	let ownDb: Database.Database | null = null;
	try {
		const sourceDb =
			options.db ??
			(() => {
				const sourcePath = options.dbPath ?? resolveDefaultDbPathInDir(dataDir);
				ownDb = openSqliteDatabase(sourcePath, { readonly: true });
				return ownDb;
			})();
		const escapedTmp = tmpPath.replaceAll("'", "''");
		sourceDb.exec(`VACUUM INTO '${escapedTmp}'`);
		const initial = validateSqliteBackupFile(tmpPath, {
			requireNoDeleteTrigger: false,
		});
		if (initial.schemaVersion >= 87) {
			validateSqliteBackupFile(tmpPath, {
				requireNoDeleteTrigger: true,
				expectedEmbeddingDimensions: options.expectedEmbeddingDimensions,
			});
		}
		renameSync(tmpPath, destPath);
		const sizeBytes = statSync(destPath).size;
		const existing = listSafetySnapshots(dataDir);
		for (const stale of existing.slice(maxKeep)) {
			try {
				rmSync(resolveSafetySnapshotPath(dataDir, stale.name), { force: true });
			} catch {
				// 忽略旧备份清理异常，不影响当前安全点生效。
			}
		}
		return {
			name: fileName,
			reason: slug,
			createdAt: now.toISOString(),
			sizeBytes,
			schemaVersion: initial.schemaVersion,
		};
	} finally {
		if (ownDb !== null) {
			try {
				ownDb.close();
			} catch {
				// 忽略只读连接关闭异常。
			}
		}
		if (existsSync(tmpPath)) {
			try {
				rmSync(tmpPath, { force: true });
			} catch {
				// 保留原始异常。
			}
		}
	}
}

/**
 * 从 `<dataDir>/safety-backups/<name>` 回滚本地数据库（严格防路径穿越并校验完整性）。
 */
export function restoreSafetySnapshot(
	dataDir: string,
	name: string,
	options: RestoreSafetySnapshotOptions = {},
): RestoreSafetySnapshotOutcome {
	const safeName = assertSafeSafetySnapshotName(name);
	const snapshotPath = resolveSafetySnapshotPath(dataDir, safeName);
	if (!existsSync(snapshotPath) || !statSync(snapshotPath).isFile()) {
		throw new Error(`安全点不存在：${safeName}`);
	}
	if (options.replaceDatabase !== undefined) {
		const swapped = options.replaceDatabase(snapshotPath);
		return {
			ok: true,
			name: safeName,
			schemaVersion: swapped.schemaVersion,
			restoredStoriesCount: swapped.bumpedStoryIds.length,
		};
	}
	const targetDbPath =
		options.targetDbPath ?? resolveDefaultDbPathInDir(dataDir);
	const stagedPath = join(
		dirname(targetDbPath),
		`.safety-restore-${process.pid}-${Date.now()}.sqlite`,
	);
	try {
		const { schemaVersion } = prepareMigratedRestoreFile(
			snapshotPath,
			stagedPath,
			options.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS,
		);
		for (const suffix of ["-wal", "-shm"]) {
			const sidecar = `${targetDbPath}${suffix}`;
			if (existsSync(sidecar)) rmSync(sidecar, { force: true });
		}
		renameSync(stagedPath, targetDbPath);
		const checkDb = openSqliteDatabase(targetDbPath, { readonly: true });
		try {
			const row = checkDb
				.prepare("SELECT COUNT(*) AS count FROM stories")
				.get() as { readonly count: number };
			return {
				ok: true,
				name: safeName,
				schemaVersion,
				restoredStoriesCount: Number(row.count ?? 0),
			};
		} finally {
			checkDb.close();
		}
	} finally {
		if (existsSync(stagedPath)) {
			try {
				rmSync(stagedPath, { force: true });
			} catch {
				// 忽略暂存文件清理异常。
			}
		}
	}
}

/** 受解压大小上限保护的通用 ZIP 解包工具（复用已安装的 fflate，供 epub 导入等工作区包共用）。 */
export function unzipEntriesSync(
	bytes: Uint8Array,
	options: { readonly maxUncompressedBytes?: number } = {},
): Record<string, Uint8Array> {
	const limit = options.maxUncompressedBytes ?? 64 * 1024 * 1024;
	let total = 0;
	return unzipSync(bytes, {
		filter(file) {
			total += file.originalSize;
			if (total > limit) {
				throw new Error(`ZIP 解压总字节数超过上限（${limit} 字节）`);
			}
			return true;
		},
	});
}

/** 通用 ZIP 打包工具（复用已安装的 fflate，供工作区包与合成测试共用）。 */
export function zipEntriesSync(
	entries: Readonly<Record<string, Uint8Array>>,
	level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Uint8Array {
	const normalized: Record<string, Uint8Array> = {};
	for (const [name, data] of Object.entries(entries)) {
		normalized[assertSafeArchiveEntryPath(name)] = data;
	}
	return zipSync(normalized, { level });
}
