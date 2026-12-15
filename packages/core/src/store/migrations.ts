import type Database from "better-sqlite3";
import {
	CORE_SCHEMA_VERSION,
	DEFAULT_EMBEDDING_DIMENSIONS,
	buildSchemaStatements,
} from "../storage/schema.js";
import { CANON_TABLE_STATEMENTS } from "./migrations-canon.js";

export { DEFAULT_EMBEDDING_DIMENSIONS } from "../storage/schema.js";

export interface Migration {
	readonly version: number;
	readonly description: string;
	readonly statements: readonly string[];
}

export function buildMigrations(
	embeddingDimensions: number = DEFAULT_EMBEDDING_DIMENSIONS,
	options: { readonly vec0Available?: boolean } = {},
): readonly Migration[] {
	if (!Number.isInteger(embeddingDimensions) || embeddingDimensions < 1) {
		throw new Error("embedding 维度必须是正整数");
	}
	return [
		{
			version: CORE_SCHEMA_VERSION,
			description: "V1 内核冻结结构",
			statements: [
				...buildSchemaStatements({
					vec0Available: options.vec0Available !== false,
					embeddingDimensions,
				}),
				...CANON_TABLE_STATEMENTS,
			],
		},
	];
}

export const MIGRATIONS: readonly Migration[] = buildMigrations();
export const LATEST_SCHEMA_VERSION = CORE_SCHEMA_VERSION;

export interface ApplyMigrationsOptions {
	/** 保留调用方兼容；唯一版本不存在增量快路径。 */
	readonly forceIncremental?: boolean;
}

export function applyMigrations(
	db: Database.Database,
	migrations: readonly Migration[] = MIGRATIONS,
	_options: ApplyMigrationsOptions = {},
): void {
	if (
		migrations.length !== 1 ||
		migrations[0]?.version !== CORE_SCHEMA_VERSION
	) {
		throw new Error("内核迁移必须且只能注册版本 1");
	}
	const current = Number(db.pragma("user_version", { simple: true }) ?? 0);
	if (current > CORE_SCHEMA_VERSION) {
		throw new Error(
			`数据库 schema 版本 ${current} 高于当前代码支持的版本 ${CORE_SCHEMA_VERSION}`,
		);
	}
	if (current === CORE_SCHEMA_VERSION) return;
	if (current !== 0) {
		throw new Error(
			`检测到旧版数据库 v${current}，请使用包内 migrate-legacy 启动器或 node --experimental-strip-types --experimental-transform-types --import ./scripts/ts-loader.mjs scripts/migrate-legacy-v109.ts 迁移；输出必须是尚不存在的新文件，迁移后用新库启动`,
		);
	}
	db.pragma("auto_vacuum = INCREMENTAL");
	db.transaction(() => {
		for (const statement of migrations[0].statements) db.exec(statement);
		db.pragma(`user_version = ${CORE_SCHEMA_VERSION}`);
	})();
}
