import type Database from "better-sqlite3";
import {
	BASE_MIGRATIONS,
	buildMigrationsV11ToV20,
} from "./migrations-v01-v20.js";
import { ARCHITECTURE_MIGRATIONS, type Migration } from "./migrations-v2.js";
import { MIGRATIONS_V21_V36 } from "./migrations-v21-v36.js";
import { MIGRATIONS_V37_V50 } from "./migrations-v37-v50.js";
import { MIGRATIONS_V51_V68 } from "./migrations-v51-v68.js";
import { MIGRATIONS_V69_V86 } from "./migrations-v69-v86.js";
import { MIGRATIONS_V100 } from "./migrations-v100.js";

export type { Migration };
export { BASE_MIGRATIONS };

export const DEFAULT_EMBEDDING_DIMENSIONS = 1024;

/**
 * vec0 的维度在创建表时固定，所以迁移列表按配置的 embedding 维度生成。
 * 同一个数据库必须始终用同一个维度打开，StoryStore 会校验表里的实际维度。
 */
export function buildMigrations(
	embeddingDimensions: number = DEFAULT_EMBEDDING_DIMENSIONS,
	options: { readonly vec0Available?: boolean } = {},
): readonly Migration[] {
	if (!Number.isInteger(embeddingDimensions) || embeddingDimensions < 1) {
		throw new Error("embedding 维度必须是正整数");
	}
	return [
		...BASE_MIGRATIONS,
		...buildMigrationsV11ToV20(embeddingDimensions, options),
		...MIGRATIONS_V21_V36,
		...MIGRATIONS_V37_V50,
		...MIGRATIONS_V51_V68,
		...MIGRATIONS_V69_V86,
		...ARCHITECTURE_MIGRATIONS,
		...MIGRATIONS_V100,
	];
}

export const MIGRATIONS: readonly Migration[] = buildMigrations();
export const LATEST_SCHEMA_VERSION: number =
	MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
function assertMigrationSequence(migrations: readonly Migration[]): void {
	migrations.forEach((migration, index) => {
		const expected = index + 1;
		if (migration.version !== expected) {
			throw new Error(
				`迁移列表第 ${index + 1} 项的版本号必须是 ${expected}，实际为 ${migration.version}`,
			);
		}
	});
}

export function applyMigrations(
	db: Database.Database,
	migrations: readonly Migration[] = MIGRATIONS,
): void {
	assertMigrationSequence(migrations);
	const latestVersion = migrations[migrations.length - 1]?.version ?? 0;
	const current = db.pragma("user_version", { simple: true }) as number;
	if (current > latestVersion) {
		throw new Error(
			`数据库 schema 版本 ${current} 高于当前代码支持的版本 ${latestVersion}`,
		);
	}
	if (current === 0 && migrations.length > 0) {
		// 全新库首次建表合并为单事务提交，消除 100+ 次独立 fsync 冷启动开销。
		db.transaction(() => {
			for (const migration of migrations) {
				for (const statement of migration.statements) {
					db.exec(statement);
				}
			}
			db.pragma(`user_version = ${latestVersion}`);
		})();
		return;
	}
	for (const migration of migrations) {
		if (migration.version <= current) continue;
		db.transaction(() => {
			for (const statement of migration.statements) {
				db.exec(statement);
			}
			db.pragma(`user_version = ${migration.version}`);
		})();
	}
}
