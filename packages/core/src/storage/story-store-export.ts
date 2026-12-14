import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import type Database from "better-sqlite3";
import { validateSqliteBackupFile } from "../store/backup.js";
import { assertNonEmptyString } from "../store/repos/shared.js";
import { openSqliteDatabase } from "../store/sqlite-driver.js";

export interface LightBackupResult {
	readonly schemaVersion: number;
	readonly sizeBytes: number;
	readonly totalPages: number;
}

/** 在线轻量热备份：checkpoint、backup、单文件校验后原子替换目标文件。 */
export async function exportLightBackup(
	db: Database.Database,
	destinationPath: string,
	options: {
		readonly schemaVersion: number;
		readonly embeddingDimensions: number;
	},
): Promise<LightBackupResult> {
	assertNonEmptyString(destinationPath, "备份目标路径");
	db.pragma("wal_checkpoint(PASSIVE)");
	const tmpPath = `${destinationPath}.${process.pid}.${Date.now()}.tmp`;
	try {
		const meta = await db.backup(tmpPath);
		const staged = openSqliteDatabase(tmpPath);
		try {
			staged.pragma("journal_mode = DELETE");
		} finally {
			staged.close();
		}
		const { schemaVersion } = validateSqliteBackupFile(tmpPath, {
			requireNoDeleteTrigger: options.schemaVersion >= 87,
			expectedEmbeddingDimensions: options.embeddingDimensions,
		});
		renameSync(tmpPath, destinationPath);
		const sizeBytes = statSync(destinationPath).size;
		return { schemaVersion, sizeBytes, totalPages: meta.totalPages };
	} finally {
		if (existsSync(tmpPath)) {
			try {
				rmSync(tmpPath, { force: true });
			} catch {
				// 保留原始异常。
			}
		}
	}
}
