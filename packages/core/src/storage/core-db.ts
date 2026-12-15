import type Database from "better-sqlite3";
import type { SqliteExtensionPort } from "../domain/ports.js";
import {
	type ChunkStrategy,
	DEFAULT_CHUNK_STRATEGY,
	isChunkStrategy,
} from "../domain/retrieval.js";
import {
	type HousekeepingOptions,
	type HousekeepingResult,
	applyPostOpenHealthSetup,
	configureSqliteConnection,
	runStoreHousekeeping,
	scheduleIdleHousekeeping,
} from "../store/housekeeping.js";
import { applyMigrations, buildMigrations } from "../store/migrations.js";
import {
	openSqliteDatabase,
	tryLoadSqliteVec,
} from "../store/sqlite-driver.js";
import type { Repos } from "../store/story-store-types.js";
import { createUnitOfWorkPorts } from "../store/uow.js";
import { isFileBackedDatabasePath } from "./database-path.js";
import { type CoreRepos, assembleRepositories } from "./repos/index.js";
import {
	CORE_SCHEMA_VERSION,
	CORE_TABLE_NAMES,
	DEFAULT_EMBEDDING_DIMENSIONS,
	LEGACY_SCHEMA_VERSION,
} from "./schema.js";
import {
	type CoreDbUnitOfWorkPorts,
	SqliteExtension,
	SqliteUnitOfWork,
	type UnitOfWork,
} from "./uow.js";

export { CORE_SCHEMA_VERSION, CORE_TABLE_NAMES } from "./schema.js";
export type { CoreDbUnitOfWorkPorts, UnitOfWork } from "./uow.js";

export const STORY_STORE_CORE_DB = Symbol.for("dramaticer.StoryStore.coreDb");

export interface CoreDbOpenOptions {
	readonly embeddingDimensions?: number;
	readonly chunkStrategy?: ChunkStrategy;
	readonly mediaDir?: string;
}

/** CoreDb 组合根：V1 打开入口、连接生命周期与同步事务。 */
export class CoreDb {
	readonly #db: Database.Database;
	readonly #dbPath: string;
	readonly #embeddingDimensions: number;
	readonly #uow: UnitOfWork;
	readonly #extensionDb: SqliteExtensionPort;
	readonly #ports: CoreDbUnitOfWorkPorts;
	readonly #slots: Repos;
	readonly repos: CoreRepos;
	readonly uow: UnitOfWork;
	#closed = false;
	#housekeepingTimer: ReturnType<typeof setTimeout> | null = null;

	private constructor(
		db: Database.Database,
		dbPath: string,
		embeddingDimensions: number,
		chunkStrategy: ChunkStrategy,
		mediaDir?: string,
		onBeforeDestructiveOp?: (reason: string) => void,
	) {
		this.#db = db;
		this.#dbPath = dbPath;
		this.#embeddingDimensions = embeddingDimensions;
		const sqlite = new SqliteExtension(db);
		this.#extensionDb = sqlite;
		const { repos, slots } = assembleRepositories(db, {
			embeddingDimensions,
			chunkStrategy,
			mediaDir,
			onBeforeDestructiveOp,
		});
		this.#slots = slots;
		this.repos = repos;
		this.#ports = createUnitOfWorkPorts(() => ({
			...slots,
			sqlite,
			nodes: slots.nodesPort,
			ledgerDiffs: slots.ledgerDiffsPort,
			playerEdits: slots.playerEditsPort,
			directorLines: slots["director-lines"],
			directorPlan: slots["director-plan"],
			preferences: slots.nodes,
		}));
		this.#uow = new SqliteUnitOfWork(db, this.#ports);
		this.uow = Object.freeze({
			run: <T>(fn: (ports: CoreDbUnitOfWorkPorts) => T): T => {
				if (this.#closed) throw new Error("数据库已关闭");
				return this.#uow.run(fn);
			},
		});
	}

	/** 包装已完成迁移与连接的数据库，供兼容门面复用同一组合根。 */
	static fromDatabase(
		db: Database.Database,
		path: string,
		options: CoreDbOpenOptions = {},
		onBeforeDestructiveOp?: (reason: string) => void,
	): CoreDb {
		return new CoreDb(
			db,
			path,
			options.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS,
			options.chunkStrategy ?? DEFAULT_CHUNK_STRATEGY,
			options.mediaDir,
			onBeforeDestructiveOp,
		);
	}

	get [STORY_STORE_CORE_DB](): this {
		return this;
	}

	/** 兼容期槽位视图；新调用方应使用七个域仓储。 */
	get repositorySlots(): Repos {
		return this.#slots;
	}

	static open(
		path: string,
		options: CoreDbOpenOptions = {},
		onBeforeDestructiveOp?: (reason: string) => void,
	): CoreDb {
		if (typeof path !== "string" || path.length === 0) {
			throw new Error("数据库路径必须是非空字符串");
		}
		const embeddingDimensions =
			options.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS;
		if (!Number.isInteger(embeddingDimensions) || embeddingDimensions < 1) {
			throw new Error("embedding 维度必须是正整数");
		}
		const chunkStrategy = options.chunkStrategy ?? DEFAULT_CHUNK_STRATEGY;
		if (!isChunkStrategy(chunkStrategy)) {
			throw new Error(`分块策略不合法：${String(chunkStrategy)}`);
		}
		const fileBacked = isFileBackedDatabasePath(path);
		const db = openSqliteDatabase(path);
		try {
			const version = Number(db.pragma("user_version", { simple: true }) ?? 0);
			if (version > CORE_SCHEMA_VERSION && version <= LEGACY_SCHEMA_VERSION) {
				throw new Error(
					`检测到旧版数据库 v${version}，请使用包内 migrate-legacy 启动器或 node --experimental-strip-types --experimental-transform-types --import ./scripts/ts-loader.mjs scripts/migrate-legacy-v109.ts 迁移；输出必须是尚不存在的新文件，迁移后用新库启动`,
				);
			}
			if (version > CORE_SCHEMA_VERSION) {
				throw new Error(
					`数据库 schema 版本 ${version} 高于当前代码支持的版本 ${CORE_SCHEMA_VERSION}`,
				);
			}
			configureSqliteConnection(db, fileBacked);
			const vec0Available = tryLoadSqliteVec(db);
			if (version === 0) {
				applyMigrations(
					db,
					buildMigrations(embeddingDimensions, { vec0Available }),
				);
			}
			const coreDb = new CoreDb(
				db,
				path,
				embeddingDimensions,
				chunkStrategy,
				options.mediaDir,
				onBeforeDestructiveOp,
			);
			coreDb.#assertSchema();
			applyPostOpenHealthSetup(db, path, version, CORE_SCHEMA_VERSION);
			if (fileBacked) coreDb.#scheduleHousekeeping();
			return coreDb;
		} catch (error) {
			db.close();
			throw error;
		}
	}

	get database(): Database.Database {
		return this.#db;
	}

	get ports(): CoreDbUnitOfWorkPorts {
		return this.#ports;
	}

	get extensionDb(): SqliteExtensionPort {
		return this.#extensionDb;
	}

	close(): void {
		this.#closed = true;
		if (this.#housekeepingTimer !== null) {
			clearTimeout(this.#housekeepingTimer);
			this.#housekeepingTimer = null;
		}
		this.#db.close();
	}

	getDatabasePath(): string {
		return this.#dbPath;
	}

	isFileBacked(): boolean {
		return isFileBackedDatabasePath(this.#dbPath);
	}

	getSchemaVersion(): number {
		return this.#db.pragma("user_version", { simple: true }) as number;
	}

	runHousekeeping(options?: HousekeepingOptions): HousekeepingResult {
		return runStoreHousekeeping(this.#db, this.#dbPath, options);
	}

	#assertSchema(): void {
		const row = this.#db
			.prepare(
				"SELECT sql FROM sqlite_master WHERE type='table' AND name='chunk_vectors'",
			)
			.get() as { readonly sql: string } | undefined;
		if (!row) throw new Error("数据库缺少 chunk_vectors 表");
		const match = /embedding\s+float\[(\d+)\]/i.exec(row.sql);
		if (match && Number(match[1]) !== this.#embeddingDimensions) {
			throw new Error(
				`数据库的向量维度是 ${Number(match[1])}，与配置的 ${this.#embeddingDimensions} 不一致`,
			);
		}
		for (const name of CORE_TABLE_NAMES) {
			const present = this.#db
				.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
				.get(name);
			if (!present) throw new Error(`数据库缺少 V1 核心表 ${name}`);
		}
	}

	#scheduleHousekeeping(): void {
		this.#housekeepingTimer = scheduleIdleHousekeeping(
			() => this.#closed,
			() => {
				if (!this.#closed && !this.#db.inTransaction) this.runHousekeeping();
			},
		);
	}
}
