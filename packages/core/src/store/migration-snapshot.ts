// 跨版本迁移前的原子 SQLite 快照：先 checkpoint WAL，再用 VACUUM INTO 生成独立单文件。
import {
	constants,
	copyFileSync,
	existsSync,
	linkSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import type Database from "better-sqlite3";
import { openSqliteDatabase } from "./sqlite-driver.js";

let snapshotSeq = 0;
let restoreSeq = 0;

export interface PreMigrationSnapshotOptions {
	/** 仅用于测试自定义快照输出路径；默认 `<dbPath>.pre-v<current>-to-v<target>-<UTC时间戳>-<序号>.bak`。 */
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
 * 在执行 schema 迁移前为存量磁盘数据库生成原子单文件快照。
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
	const nextSnapshotPath = (): string => {
		snapshotSeq += 1;
		const timestamp = new Date().toISOString().replaceAll(/[-:.]/g, "");
		return `${dbPath}.pre-v${currentVersion}-to-v${targetVersion}-${timestamp}-${String(snapshotSeq).padStart(4, "0")}.bak`;
	};
	let bakPath = options.snapshotPath ?? nextSnapshotPath();
	while (options.snapshotPath === undefined && existsSync(bakPath)) {
		bakPath = nextSnapshotPath();
	}
	if (existsSync(bakPath) && statSync(bakPath).isDirectory()) {
		throw new Error(`迁移快照目标路径是目录，无法覆盖：${bakPath}`);
	}
	if (options.snapshotPath !== undefined && existsSync(bakPath)) {
		throw new Error(`迁移快照目标路径已存在，无法覆盖：${bakPath}`);
	}
	const tmpPath = `${bakPath}.${process.pid}.${Date.now()}.${snapshotSeq}.tmp`;
	try {
		db.pragma("wal_checkpoint(TRUNCATE)");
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
		// 硬链接发布完整文件；目标已存在时由文件系统原子拒绝，避免覆盖旧快照。
		linkSync(tmpPath, bakPath);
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

/** 关闭主库后，用校验过的迁移前快照原子恢复数据库，并保留快照文件。 */
export function restorePreMigrationSnapshot(
	dbPath: string,
	snapshotPath: string,
	expectedVersion: number,
): void {
	const snapshot = openSqliteDatabase(snapshotPath, { readonly: true });
	try {
		const snapshotVersion = snapshot.pragma("user_version", {
			simple: true,
		}) as number;
		if (snapshotVersion !== expectedVersion) {
			throw new Error(
				`迁移前快照版本号校验失败：期望 ${expectedVersion}，实际 ${String(snapshotVersion)}`,
			);
		}
	} finally {
		snapshot.close();
	}

	rmSync(`${dbPath}-wal`, { force: true });
	rmSync(`${dbPath}-shm`, { force: true });
	restoreSeq += 1;
	const stagedPath = `${dbPath}.rollback-${process.pid}.${Date.now()}.${restoreSeq}.tmp`;
	try {
		copyFileSync(snapshotPath, stagedPath, constants.COPYFILE_EXCL);
		renameSync(stagedPath, dbPath);
	} finally {
		if (existsSync(stagedPath)) {
			rmSync(stagedPath, { force: true });
		}
	}

	const restored = openSqliteDatabase(dbPath, { readonly: true });
	try {
		const restoredVersion = restored.pragma("user_version", {
			simple: true,
		}) as number;
		if (restoredVersion !== expectedVersion) {
			throw new Error(
				`数据库回滚版本号校验失败：期望 ${expectedVersion}，实际 ${String(restoredVersion)}`,
			);
		}
	} finally {
		restored.close();
	}
}
