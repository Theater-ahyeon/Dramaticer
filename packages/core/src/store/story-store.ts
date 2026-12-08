// StoryStore 组合根：打开数据库、迁移、UoW 事务与领域仓储委托。
import {
	copyFileSync,
	existsSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type Database from "better-sqlite3";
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
import {
	MAX_SAFETY_SNAPSHOTS,
	type RestoreSafetySnapshotOutcome,
	type SafetySnapshotRecord,
	createSafetySnapshot as createSafetySnapshotFile,
	listSafetySnapshots as listSafetySnapshotFiles,
	normalizeSafetySnapshotReason,
	prepareMigratedRestoreFile,
	restoreSafetySnapshot as restoreSafetySnapshotFile,
	validateSqliteBackupFile,
} from "./backup.js";
import {
	ensurePreMigrationSnapshot,
	isFileBackedDatabasePath,
} from "./migration-snapshot.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	LATEST_SCHEMA_VERSION,
	applyMigrations,
	buildMigrations,
} from "./migrations.js";
import { SqliteLedgerDiffsPort } from "./ports/ledger-diffs-port.js";
import { SqliteNodesPort } from "./ports/nodes-port.js";
import { SqlitePlayerEditsPort } from "./ports/player-edits-port.js";
import { AssistantRepo } from "./repos/assistant.js";
import { BackgroundRepo } from "./repos/background.js";
import { DirectorLinesRepo } from "./repos/director-lines.js";
import { DirectorPlanRepo } from "./repos/director-plan.js";
import { EntitiesRepo } from "./repos/entities.js";
import { LedgerRepo } from "./repos/ledger.js";
import { LoreRepo } from "./repos/lore.js";
import { MemoryRepo } from "./repos/memory.js";
import { NodesRepo } from "./repos/nodes.js";
import { OpeningsRepo } from "./repos/openings.js";
import { OutlineRepo } from "./repos/outline.js";
import { PersonasRepo } from "./repos/personas.js";
import { ReplayRepo } from "./repos/replay.js";
import { SandboxRepo } from "./repos/sandbox.js";
import { ScenesRepo } from "./repos/scenes.js";
import {
	type StoryStoreOpenOptions,
	assertNonEmptyString,
} from "./repos/shared.js";
import { StoriesRepo } from "./repos/stories.js";
import { TurnsRepo } from "./repos/turns.js";
import { UsageRepo } from "./repos/usage.js";
import { WorldCodexRepo } from "./repos/world-codex.js";
import { WritingPresetsRepo } from "./repos/writing-presets.js";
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
import {
	SqliteUnitOfWork,
	type UnitOfWorkPortsSource,
	buildStoreRepoDeps,
	createSqliteExtensionPort,
	createUnitOfWorkPorts,
} from "./uow.js";

export type { CreateStoryInput } from "./repos/stories.js";
export type { AppendNodeInput } from "./repos/nodes.js";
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
export type { StoryStoreOpenOptions } from "./repos/shared.js";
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

export interface StoryStore extends StoryStoreMethods {}

// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: StoryStore 的公开仓储委托方法通过原型转发挂载
export class StoryStore {
	#repos!: Repos;
	#portTargets!: UnitOfWorkPortsSource;
	readonly #ports: UnitOfWorkPorts = createUnitOfWorkPorts(
		() => this.#portTargets,
	);
	#uow!: UnitOfWork;
	#db: Database.Database;
	readonly #extensionDb: SqliteExtensionPort = createSqliteExtensionPort(
		() => this.#db,
	);
	readonly #dbPath: string;
	readonly #embeddingDimensions: number;
	readonly #chunkStrategy: ChunkStrategy;

	readonly uow: UnitOfWork = {
		run: <T>(fn: (ports: UnitOfWorkPorts) => T): T => {
			invalidateActiveStoreReadScope(this);
			try {
				return this.#uow.run(fn);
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
		return this.#repos;
	}

	get ports(): UnitOfWorkPorts {
		return this.#ports;
	}

	get extensionDb(): SqliteExtensionPort {
		return this.#extensionDb;
	}

	private constructor(
		db: Database.Database,
		dbPath: string,
		embeddingDimensions: number,
		chunkStrategy: ChunkStrategy,
	) {
		this.#db = db;
		this.#dbPath = dbPath;
		this.#embeddingDimensions = embeddingDimensions;
		this.#chunkStrategy = chunkStrategy;
		this.#bindDatabase(db);
	}

	#bindDatabase(db: Database.Database): void {
		this.#db = db;
		const nodesPort = new SqliteNodesPort(db, (node) =>
			this.#repos.nodes.indexNodeChunks(node),
		);
		const playerEditsPort = new SqlitePlayerEditsPort(db, nodesPort);
		const ledgerDiffsPort = new SqliteLedgerDiffsPort(
			db,
			nodesPort,
			playerEditsPort,
		);
		const repoDeps = buildStoreRepoDeps({
			nodes: nodesPort,
			playerEdits: playerEditsPort,
			embeddingDimensions: this.#embeddingDimensions,
			chunkStrategy: this.#chunkStrategy,
			onBeforeDestructiveOp: (reason) => {
				this.tryCreateSafetySnapshot(reason);
			},
			getRepos: () => this.#repos,
		});
		const args = [db, repoDeps] as const;
		this.#repos = {
			stories: new StoriesRepo(...args),
			entities: new EntitiesRepo(...args),
			nodesPort,
			nodes: new NodesRepo(...args),
			ledgerDiffsPort,
			playerEditsPort,
			ledger: new LedgerRepo(...args),
			scenes: new ScenesRepo(...args),
			"director-lines": new DirectorLinesRepo(...args),
			outline: new OutlineRepo(...args),
			openings: new OpeningsRepo(...args),
			memory: new MemoryRepo(...args),
			"director-plan": new DirectorPlanRepo(...args),
			lore: new LoreRepo(...args),
			turns: new TurnsRepo(...args),
			assistant: new AssistantRepo(...args),
			background: new BackgroundRepo(...args),
			replay: new ReplayRepo(...args),
			sandbox: new SandboxRepo(...args),
			worldCodex: new WorldCodexRepo(...args),
			personas: new PersonasRepo(...args),
			writingPresets: new WritingPresetsRepo(...args),
			usage: new UsageRepo(...args),
		};
		this.#portTargets = {
			...this.#repos,
			sqlite: this.#extensionDb,
			nodes: nodesPort,
			ledgerDiffs: ledgerDiffsPort,
			playerEdits: playerEditsPort,
			directorLines: this.#repos["director-lines"],
			directorPlan: this.#repos["director-plan"],
			preferences: this.#repos.nodes,
			personas: this.#repos.personas,
			writingPresets: this.#repos.writingPresets,
			replay: this.#repos.replay,
			worldCodex: this.#repos.worldCodex,
			usage: this.#repos.usage,
		};
		this.#uow = new SqliteUnitOfWork(db, this.#ports);
	}

	static open(path: string, options: StoryStoreOpenOptions = {}): StoryStore {
		assertNonEmptyString(path, "数据库路径");
		const embeddingDimensions =
			options.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS;
		const chunkStrategy = options.chunkStrategy ?? DEFAULT_CHUNK_STRATEGY;
		if (!isChunkStrategy(chunkStrategy)) {
			throw new Error(`分块策略不合法：${String(chunkStrategy)}`);
		}
		const db = openSqliteDatabase(path);
		configureSqliteConnection(db, isFileBackedDatabasePath(path));
		const store = new StoryStore(db, path, embeddingDimensions, chunkStrategy);
		try {
			const vec0Available = tryLoadSqliteVec(db);
			ensurePreMigrationSnapshot(db, path, LATEST_SCHEMA_VERSION);
			applyMigrations(
				db,
				buildMigrations(embeddingDimensions, { vec0Available }),
			);
			store.#assertEmbeddingDimensions();
			store.#backfillChunks();
		} catch (error) {
			db.close();
			throw error;
		}
		return store;
	}

	close(): void {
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

	/** 创建一份自动本地安全点（内存库或在事务中时返回 null）。 */
	createSafetySnapshot(
		reason: string,
		options: { readonly maxKeep?: number; readonly now?: Date } = {},
	): SafetySnapshotRecord | null {
		if (!this.isFileBacked() || this.#db.inTransaction) return null;
		return createSafetySnapshotFile(dirname(this.#dbPath), reason, {
			db: this.#db,
			dbPath: this.#dbPath,
			expectedEmbeddingDimensions: this.#embeddingDimensions,
			maxKeep: options.maxKeep ?? MAX_SAFETY_SNAPSHOTS,
			...(options.now === undefined ? {} : { now: options.now }),
		});
	}

	/**
	 * 尽力在高风险操作前创建自动安全点：失败仅记录日志、绝不阻塞主操作；
	 * 支持 `coalesceWindowMs` 在批量连续操作（如批量归档）时复用首个安全点避免挤出旧快照。
	 */
	tryCreateSafetySnapshot(
		reason: string,
		options: {
			readonly coalesceWindowMs?: number;
			readonly onError?: (error: unknown) => void;
		} = {},
	): SafetySnapshotRecord | null {
		if (!this.isFileBacked() || this.#db.inTransaction) return null;
		try {
			const coalesceMs = options.coalesceWindowMs ?? 0;
			if (coalesceMs > 0) {
				const normalizedReason = normalizeSafetySnapshotReason(reason);
				const latest = this.listSafetySnapshots()[0];
				if (latest !== undefined && latest.reason === normalizedReason) {
					const ageMs = Date.now() - Date.parse(latest.createdAt);
					if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < coalesceMs) {
						return latest;
					}
				}
			}
			return this.createSafetySnapshot(reason);
		} catch (error) {
			if (options.onError !== undefined) {
				options.onError(error);
			} else {
				console.warn(
					`[safety-snapshot] 创建安全点失败（${reason}）：${error instanceof Error ? error.message : String(error)}`,
				);
			}
			return null;
		}
	}

	/** 列出当前数据目录下的自动安全点（按最新优先，仅返回文件名与脱敏元信息）。 */
	listSafetySnapshots(): SafetySnapshotRecord[] {
		if (!this.isFileBacked()) return [];
		return listSafetySnapshotFiles(dirname(this.#dbPath));
	}

	/** 从指定自动安全点原子回滚当前数据库并重绑全部仓储连接。 */
	restoreSafetySnapshot(name: string): RestoreSafetySnapshotOutcome {
		if (!this.isFileBacked()) {
			throw new Error("内存数据库不支持安全点回滚");
		}
		return restoreSafetySnapshotFile(dirname(this.#dbPath), name, {
			embeddingDimensions: this.#embeddingDimensions,
			replaceDatabase: (snapshotPath) =>
				this.replaceDatabaseFromFile(snapshotPath),
		});
	}

	/**
	 * 在线轻量热备份（不阻塞读）：WAL checkpoint(PASSIVE) -> better-sqlite3 `.backup()` ->
	 * 合并为单文件 DELETE 日志模式 -> 校验 `integrity_check` 与 I4 触发器 -> 原子重命名落盘。
	 */
	async exportLightBackup(destinationPath: string): Promise<{
		readonly schemaVersion: number;
		readonly sizeBytes: number;
		readonly totalPages: number;
	}> {
		assertNonEmptyString(destinationPath, "备份目标路径");
		this.#db.pragma("wal_checkpoint(PASSIVE)");
		const tmpPath = `${destinationPath}.${process.pid}.${Date.now()}.tmp`;
		try {
			const meta = await this.#db.backup(tmpPath);
			const staged = openSqliteDatabase(tmpPath);
			try {
				staged.pragma("journal_mode = DELETE");
			} finally {
				staged.close();
			}
			const { schemaVersion } = validateSqliteBackupFile(tmpPath, {
				requireNoDeleteTrigger: this.getSchemaVersion() >= 87,
				expectedEmbeddingDimensions: this.#embeddingDimensions,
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
			readonly onImported?: (ports: UnitOfWorkPorts, storyId: string) => void;
		},
	): {
		readonly storyId: string;
		readonly title: string;
		readonly createdAt: string;
		readonly headNodeId: string | null;
		readonly headRevision: number;
	} {
		return this.uow.run((ports) => {
			const outcome = writeStoryPackDbSnapshot(this.#db, snapshot, {
				...options,
				onNodeInserted: (node) => this.#repos.nodes.indexNodeChunks(node),
			});
			options.onImported?.(ports, outcome.storyId);
			return outcome;
		});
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
		const nodes = this.#db
			.prepare(
				`SELECT id, story_id, raw FROM nodes
				WHERE NOT EXISTS (SELECT 1 FROM chunks WHERE chunks.node_id = nodes.id)
				ORDER BY row_id ASC`,
			)
			.all() as {
			readonly id: string;
			readonly story_id: string;
			readonly raw: string;
		}[];
		if (nodes.length === 0) return;
		this.#db.transaction(() => {
			for (const node of nodes) {
				this[REPOS].nodes.indexNodeChunks({
					id: node.id,
					storyId: node.story_id,
					raw: node.raw,
				});
			}
		})();
	}
}

attachStoryStoreDelegates(StoryStore.prototype);

/** 为 SQLite 连接应用外键、WAL 与读写性能 pragma（内存库仅应用安全子集）。 */
function configureSqliteConnection(
	db: Database.Database,
	fileBacked: boolean,
): void {
	db.pragma("foreign_keys = ON");
	db.pragma("busy_timeout = 5000");
	db.pragma("temp_store = MEMORY");
	if (!fileBacked) return;
	try {
		db.pragma("journal_mode = WAL");
		db.pragma("synchronous = NORMAL");
		db.pragma("cache_size = -32000");
	} catch {
		// 若文件系统不支持 WAL（如部分网络卷），保持默认日志模式。
	}
}
