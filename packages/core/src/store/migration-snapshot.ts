// 跨版本迁移前的原子 SQLite 快照：使用 VACUUM INTO 与原子重命名生成 .sqlite.bak。
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import type Database from "better-sqlite3";
import { openSqliteDatabase } from "./sqlite-driver.js";

let snapshotSeq = 0;

export interface PreMigrationSnapshotOptions {
	/** 仅用于测试自定义快照输出路径；默认 `<dbPath>.sqlite.bak`。 */
	readonly snapshotPath?: string;
}

export function isFileBackedDatabasePath(dbPath: string): boolean {
	if (dbPath.length === 0 || dbPath === ":memory:") return false;
	if (/^file::memory:/i.test(dbPath)) return false;
	if (/^file:/i.test(dbPath) && /[?&]mode=memory(?:&|$)/i.test(dbPath)) {
		return false;
	}
	return true;
}

/**
 * 在执行 schema 迁移前为存量磁盘数据库生成原子单文件快照（`<dbPath>.sqlite.bak`）。
 * 仅在 `0 < currentUserVersion < targetVersion` 且目标文件非空时触发；
 * 全新库（`user_version === 0`）或已是最新版本时不会创建或覆盖已有备份。
 */
export function ensurePreMigrationSnapshot(
	db: Database.Database,
	dbPath: string,
	targetVersion: number,
	options: PreMigrationSnapshotOptions = {},
): string | null {
	if (!isFileBackedDatabasePath(dbPath)) return null;
	if (!existsSync(dbPath) || statSync(dbPath).size <= 0) return null;
	const currentVersion = db.pragma("user_version", { simple: true }) as number;
	if (
		!Number.isInteger(currentVersion) ||
		currentVersion <= 0 ||
		currentVersion >= targetVersion
	) {
		return null;
	}
	const bakPath = options.snapshotPath ?? `${dbPath}.sqlite.bak`;
	if (existsSync(bakPath) && statSync(bakPath).isDirectory()) {
		throw new Error(`迁移快照目标路径是目录，无法覆盖：${bakPath}`);
	}
	snapshotSeq += 1;
	const tmpPath = `${bakPath}.${process.pid}.${Date.now()}.${snapshotSeq}.tmp`;
	try {
		const escapedTmpPath = tmpPath.replaceAll("'", "''");
		db.exec(`VACUUM INTO '${escapedTmpPath}'`);
		const snap = openSqliteDatabase(tmpPath, { readonly: true });
		try {
			const snapVersion = snap.pragma("user_version", {
				simple: true,
			}) as number;
			if (snapVersion !== currentVersion) {
				throw new Error(
					`迁移前快照版本号校验失败：期望 ${currentVersion}，实际 ${String(snapVersion)}`,
				);
			}
		} finally {
			snap.close();
		}
		renameSync(tmpPath, bakPath);
		return bakPath;
	} finally {
		if (existsSync(tmpPath)) {
			try {
				rmSync(tmpPath, { force: true });
			} catch {
				// 保留原始异常，不因临时文件清理失败掩盖快照错误。
			}
		}
	}
}
