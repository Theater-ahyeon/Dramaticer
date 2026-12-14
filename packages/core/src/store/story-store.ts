// StoryStore 组合根：打开数据库、迁移、UoW 事务与领域仓储委托。
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type Database from "better-sqlite3";
import type { NewMediaBlobInput } from "../domain/assets.js";
import type {
	SqliteExtensionPort,
	UnitOfWork,
	UnitOfWorkPorts,
} from "../domain/ports.js";
import {
	type ChunkStrategy,
	DEFAULT_CHUNK_STRATEGY,
	isChunkStrategy,
} from "../domain/retrieval.js";
import { backfillMissingChunks } from "../storage/chunk-backfill.js";
import { CoreDb, STORY_STORE_CORE_DB } from "../storage/core-db.js";
import { isFileBackedDatabasePath } from "../storage/database-path.js";
import {
	type LightBackupResult,
	exportLightBackup,
} from "../storage/story-store-export.js";
import { StoryStoreSafety } from "../storage/story-store-safety.js";
import {
	type RestoreSafetySnapshotOutcome,
	type SafetySnapshotRecord,
	prepareMigratedRestoreFile,
} from "./backup.js";
import {
	type HousekeepingOptions,
	type HousekeepingResult,
	configureSqliteConnection,
	ensureNonVec0ChunkVectorsIndex,
	runStoreHousekeeping,
} from "./housekeeping.js";
import { DEFAULT_EMBEDDING_DIMENSIONS } from "./migrations.js";
import {
	type StoryStoreOpenOptions,
	assertNonEmptyString,
} from "./repos/shared.js";
import { bumpAllStoryRevisionsByDb } from "./revisions.js";
import { openSqliteDatabase, tryLoadSqliteVec } from "./sqlite-driver.js";
import {
	type StoryPackDbSnapshot,
	readStoryPackDbSnapshot,
	writeStoryPackDbSnapshot,
} from "./story-pack-io.js";

import {
	REPOS,
	type Repos,
	type StoryStoreMethods,
	attachStoryStoreDelegates,
	invalidateActiveStoreReadScope,
	runWithStoreReadScope,
} from "./story-store-delegates.js";
import { STORY_STORE_DOMAINS } from "./story-store-types.js";
import { createSqliteExtensionPort, createUnitOfWorkPorts } from "./uow.js";

export type { CreateStoryInput } from "./repos/stories.js";
export type { AppendNodeInput } from "./repos/nodes.js";
export type {
	NodeFlagsRecord,
	SetNodeFlagsResult,
	UpdateNodeFlagsInput,
} from "./repos/node-flags.js";
export type {
	CreateNodeAttachmentInput,
	NodeAttachmentRecord,
} from "./repos/node-attachments.js";
export type {
	SearchChunksOptions,
	ChunkSearchMatch,
	ChunkWithoutVector,
	ChunkVectorInput,
	ChunkVectorForNode,
	SearchVectorsOptions,
	VectorSearchMatch,
	RecordEventExtractionsInput,
} from "./repos/memory.js";
export type {
	HousekeepingOptions,
	HousekeepingResult,
} from "./housekeeping.js";
export type { StoryStoreOpenOptions } from "./repos/shared.js";
export type {
	AppendSyncOplogInput,
	ListSyncOplogOptions,
	SyncOplogEntry,
	SyncOplogOp,
	SyncOplogState,
} from "./repos/sync-oplog.js";
export type {
	ListEntitiesOptions,
	ResolveEntitiesOptions,
} from "./repos/entities.js";
export type {
	EnqueueBackgroundJobsInput,
	EnqueueStoryBackgroundJobsInput,
	ListBackgroundJobsOptions,
	CountBackgroundJobsOptions,
	FailBackgroundJobInput,
} from "./repos/background.js";
export type {
	ListBlueprintSuggestionsOptions,
	SaveBlueprintSuggestionsInput,
} from "./repos/outline.js";
export type {
	PurgeStoryOptions,
	PurgeStoryResult,
	RetractNodeBranchResult,
} from "./repos/story-purge.js";

export interface StoryStore extends StoryStoreMethods {}

// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: StoryStore 的公开仓储委托方法通过原型转发挂载
export class StoryStore {
	#coreDb!: CoreDb;
	#db: Database.Database;
	readonly #ports: UnitOfWorkPorts = createUnitOfWorkPorts(() => {
		const slots = this.#coreDb.repositorySlots;
		return {
			...slots,
			sqlite: this.#coreDb.extensionDb,
			nodes: this.#coreDb.ports.nodes,
			ledgerDiffs: this.#coreDb.ports.ledgerDiffs,
			playerEdits: this.#coreDb.ports.playerEdits,
			directorLines: slots["director-lines"],
			directorPlan: slots["director-plan"],
			preferences: slots.nodes,
		};
	});
	readonly #extensionDb: SqliteExtensionPort = createSqliteExtensionPort(
		() => this.#db,
	);
	readonly #dbPath: string;
	readonly #mediaDir: string | null;
	readonly #embeddingDimensions: number;
	readonly #chunkStrategy: ChunkStrategy;
	readonly #safety: StoryStoreSafety;
	#closed = false;

	readonly uow: UnitOfWork = {
		run: <T>(fn: (ports: UnitOfWorkPorts) => T): T => {
			invalidateActiveStoreReadScope(this);
			try {
				return this.#coreDb.uow.run(fn);
			} finally {
				invalidateActiveStoreReadScope(this);
			}
		},
	};

	/**
	 * 开启单次组装/回合作用域只读缓存：将同一轮次内重复的 `getPathToNode`、`getStorySettings`、
	 * `listEntities` 等只读查询合并为单次 SQLite 读取；任意写入或 `uow.run` 会立即失效。
	 */
	withReadScope<T>(fn: () => T): T {
		return runWithStoreReadScope(this, fn);
	}

	get [REPOS](): Repos {
		return this.#coreDb.repositorySlots;
	}

	get [STORY_STORE_CORE_DB](): CoreDb {
		return this.#coreDb;
	}

	get ports(): UnitOfWorkPorts {
		return this.#ports;
	}

	get extensionDb(): SqliteExtensionPort {
		return this.#extensionDb;
	}

	private constructor(
		coreDb: CoreDb,
		mediaDir: string | null,
		embeddingDimensions: number,
		chunkStrategy: ChunkStrategy,
	) {
		this.#coreDb = coreDb;
		this.#db = coreDb.database;
		this.#dbPath = coreDb.getDatabasePath();
		this.#mediaDir = mediaDir;
		this.#embeddingDimensions = embeddingDimensions;
		this.#chunkStrategy = chunkStrategy;
		this.#safety = new StoryStoreSafety({
			db: () => this.#db,
			dbPath: this.#dbPath,
			embeddingDimensions,
			isFileBacked: () => this.isFileBacked(),
			getSchemaVersion: () => this.getSchemaVersion(),
			listStories: () => this.listStories(),
			runTransaction: (fn) => this.uow.run(fn),
			replaceDatabaseFromFile: (snapshotPath) =>
				this.replaceDatabaseFromFile(snapshotPath),
		});
		this.#bindDatabase(coreDb.database);
	}

	#bindDatabase(db: Database.Database): void {
		this.#db = db;
		this.#coreDb = CoreDb.fromDatabase(
			db,
			this.#dbPath,
			{
				embeddingDimensions: this.#embeddingDimensions,
				chunkStrategy: this.#chunkStrategy,
				mediaDir: this.#mediaDir ?? undefined,
			},
			(reason) => {
				if (reason === "sandbox_clear") {
					this.#tryCreateSandboxSafetySnapshot();
					return;
				}
				this.tryCreateSafetySnapshot(reason);
			},
		);
	}

	static open(path: string, options: StoryStoreOpenOptions = {}): StoryStore {
		assertNonEmptyString(path, "数据库路径");
		const embeddingDimensions =
			options.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS;
		const chunkStrategy = options.chunkStrategy ?? DEFAULT_CHUNK_STRATEGY;
		if (!isChunkStrategy(chunkStrategy)) {
			throw new Error(`分块策略不合法：${String(chunkStrategy)}`);
		}
		const mediaDir =
			options.mediaDir ??
			(isFileBackedDatabasePath(path) ? resolve(dirname(path), "media") : null);
		const pending: { store?: StoryStore } = {};
		const coreDb = CoreDb.open(
			path,
			{ embeddingDimensions, chunkStrategy, mediaDir: mediaDir ?? undefined },
			(reason) => {
				if (pending.store === undefined) return;
				if (reason === "sandbox_clear") {
					pending.store.#tryCreateSandboxSafetySnapshot();
					return;
				}
				pending.store.tryCreateSafetySnapshot(reason);
			},
		);
		const store = new StoryStore(
			coreDb,
			mediaDir,
			embeddingDimensions,
			chunkStrategy,
		);
		try {
			backfillMissingChunks(store.#db, (node) =>
				store.#coreDb.repositorySlots.nodes.indexNodeChunks(node),
			);
		} catch (error) {
			coreDb.close();
			throw error;
		}
		pending.store = store;
		return store;
	}

	close(): void {
		this.#closed = true;
		this.#db.close();
	}

	/** 执行 SQLite 保洁：增量空闲页回收、PRAGMA optimize、日志/缓存裁剪与孤儿恢复备份清理。 */
	runHousekeeping(options?: HousekeepingOptions): HousekeepingResult {
		const result = runStoreHousekeeping(this.#db, this.#dbPath, options);
		invalidateActiveStoreReadScope(this);
		return result;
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

	/** 创建一份自动本地安全点（内存库或在事务中时返回 null）。 */
	createSafetySnapshot(
		reason: string,
		options: { readonly maxKeep?: number; readonly now?: Date } = {},
	): SafetySnapshotRecord | null {
		return this.#safety.createSafetySnapshot(reason, options);
	}

	tryCreateSafetySnapshot(
		reason: string,
		options: {
			readonly coalesceWindowMs?: number;
			readonly onError?: (error: unknown) => void;
		} = {},
	): SafetySnapshotRecord | null {
		return this.#safety.tryCreateSafetySnapshot(reason, options);
	}

	listSafetySnapshots(): SafetySnapshotRecord[] {
		return this.#safety.listSafetySnapshots();
	}

	restoreSafetySnapshot(name: string): RestoreSafetySnapshotOutcome {
		return this.#safety.restoreSafetySnapshot(name);
	}

	#tryCreateSandboxSafetySnapshot(): SafetySnapshotRecord | null {
		return this.#safety.tryCreateSandboxSafetySnapshot();
	}

	/**
	 * 在线轻量热备份（不阻塞读）：WAL checkpoint(PASSIVE) -> better-sqlite3 `.backup()` ->
	 * 合并为单文件 DELETE 日志模式 -> 校验 `integrity_check` 与 I4 触发器 -> 原子重命名落盘。
	 */
	async exportLightBackup(destinationPath: string): Promise<LightBackupResult> {
		return exportLightBackup(this.#db, destinationPath, {
			schemaVersion: this.getSchemaVersion(),
			embeddingDimensions: this.#embeddingDimensions,
		});
	}

	/**
	 * 原子替换当前底层数据库文件：
	 * 先校验并前向迁移待恢复库，关闭现有连接并保留可选恢复前安全备份，
	 * 替换后重新打开并重绑全部仓储/端口，递增全部故事作用域 revision 并清空派生缓存。
	 */
	replaceDatabaseFromFile(
		candidateDbPath: string,
		options: { readonly preRestoreBackupPath?: string } = {},
	): {
		readonly schemaVersion: number;
		readonly bumpedStoryIds: readonly string[];
	} {
		if (!this.isFileBacked()) {
			throw new Error("内存数据库不支持替换恢复");
		}
		assertNonEmptyString(candidateDbPath, "待恢复数据库路径");
		const dir = dirname(this.#dbPath);
		const stagedPath = join(
			dir,
			`.restore-staged-${process.pid}-${Date.now()}.sqlite`,
		);
		const { schemaVersion } = prepareMigratedRestoreFile(
			candidateDbPath,
			stagedPath,
			this.#embeddingDimensions,
		);
		const safetyPath = options.preRestoreBackupPath;
		try {
			try {
				this.#db.pragma("wal_checkpoint(TRUNCATE)");
			} catch {
				// WAL 可能未启用，继续关闭。
			}
			this.#db.close();
			for (const suffix of ["-wal", "-shm"]) {
				const sidecar = `${this.#dbPath}${suffix}`;
				if (existsSync(sidecar)) rmSync(sidecar, { force: true });
			}
			if (safetyPath !== undefined && existsSync(this.#dbPath)) {
				copyFileSync(this.#dbPath, safetyPath);
			}
			try {
				renameSync(stagedPath, this.#dbPath);
			} catch (swapError) {
				if (safetyPath !== undefined && existsSync(safetyPath)) {
					try {
						copyFileSync(safetyPath, this.#dbPath);
					} catch {
						// 回滚失败时不掩盖原始替换错误。
					}
				}
				throw swapError;
			}
			const reopened = openSqliteDatabase(this.#dbPath);
			configureSqliteConnection(reopened, true);
			tryLoadSqliteVec(reopened);
			ensureNonVec0ChunkVectorsIndex(reopened);
			this.#bindDatabase(reopened);
			this.#assertEmbeddingDimensions();
			this.#backfillChunks();
			const bumpedStoryIds = this.uow.run(() => {
				const ids = bumpAllStoryRevisionsByDb(this.#db);
				this.#db.exec(
					"DELETE FROM context_packs; DELETE FROM state_snapshots;",
				);
				return ids;
			});
			return { schemaVersion, bumpedStoryIds };
		} finally {
			if (existsSync(stagedPath)) {
				try {
					rmSync(stagedPath, { force: true });
				} catch {
					// 忽略临时文件清理异常。
				}
			}
		}
	}

	readStoryPackSnapshot(storyId: string): StoryPackDbSnapshot {
		return readStoryPackDbSnapshot(this.#db, storyId);
	}

	importStoryPackSnapshot(
		snapshot: StoryPackDbSnapshot,
		options: {
			readonly titleOverride?: string;
			readonly nodeIdMap: ReadonlyMap<string, string>;
			readonly entityIdMap: ReadonlyMap<string, string>;
			readonly mediaBlobContents?: ReadonlyMap<string, Uint8Array>;
			readonly onImported?: (ports: UnitOfWorkPorts, storyId: string) => void;
		},
	): {
		readonly storyId: string;
		readonly title: string;
		readonly createdAt: string;
		readonly headNodeId: string | null;
		readonly headRevision: number;
	} {
		const createdMediaFiles: string[] = [];
		try {
			return this.uow.run((ports) => {
				const outcome = writeStoryPackDbSnapshot(this.#db, snapshot, {
					...options,
					mediaBlobWriter: (input: NewMediaBlobInput) => {
						const sha256 = createHash("sha256")
							.update(input.content)
							.digest("hex");
						const existing =
							this.#coreDb.repos.story.getMediaBlobBySha256(sha256);
						const saved =
							existing ?? this.#coreDb.repos.story.putMediaBlob(input);
						if (this.#mediaDir === null) {
							throw new Error("导入媒体内容前必须配置媒体目录");
						}
						const absolutePath = resolve(
							this.#mediaDir,
							"blobs",
							saved.sha256.slice(0, 2),
							saved.sha256,
						);
						if (existing === null) createdMediaFiles.push(absolutePath);
						return { created: existing === null, absolutePath };
					},
					onNodeInserted: (node) => this[REPOS].nodes.indexNodeChunks(node),
				});
				options.onImported?.(ports, outcome.storyId);
				return outcome;
			});
		} catch (error) {
			for (const path of createdMediaFiles) {
				try {
					rmSync(path, { force: true });
				} catch {
					// 清理失败不掩盖导入失败原因。
				}
			}
			throw error;
		}
	}

	/**
	 * 校验数据库里的 vec0 表维度与本次打开使用的配置一致。
	 * vec0 的维度创建后不能修改，维度不一致时写入与检索都会失败。
	 */
	#assertEmbeddingDimensions(): void {
		const row = this.#db
			.prepare("SELECT sql FROM sqlite_master WHERE name = 'chunk_vectors'")
			.get() as { readonly sql: string } | undefined;
		if (!row) throw new Error("数据库缺少 chunk_vectors 表");
		const match = /embedding\s+float\[(\d+)\]/i.exec(row.sql);
		if (!match) throw new Error("无法从 chunk_vectors 表读取向量维度");
		const actual = Number(match[1]);
		if (actual !== this.#embeddingDimensions) {
			throw new Error(
				`数据库的向量维度是 ${actual}，与配置的 ${this.#embeddingDimensions} 不一致`,
			);
		}
	}

	/**
	 * 为还没有任何块的楼层补建索引。迁移后首次打开会覆盖全部旧楼层；
	 * 空文本的楼层没有块，下次打开会再次尝试，但不会产生重复行。
	 */
	#backfillChunks(): void {
		backfillMissingChunks(this.#db, (node) =>
			this.#coreDb.repositorySlots.nodes.indexNodeChunks(node),
		);
	}
}

attachStoryStoreDelegates(StoryStore.prototype, (_repos, repo, store) => {
	const coreDb = Reflect.get(store, STORY_STORE_CORE_DB) as CoreDb;
	return coreDb.repos[STORY_STORE_DOMAINS[repo]];
});
