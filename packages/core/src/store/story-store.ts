// StoryStore 组合根：打开数据库、迁移、UoW 事务与领域仓储委托。
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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
import {
	MAX_SAFETY_SNAPSHOTS,
	type RestoreSafetySnapshotOutcome,
	SAFETY_BACKUPS_DIR_NAME,
	type SafetySnapshotRecord,
	createSafetySnapshot as createSafetySnapshotFile,
	listSafetySnapshots as listSafetySnapshotFiles,
	normalizeSafetySnapshotReason,
	prepareMigratedRestoreFile,
	restoreSafetySnapshot as restoreSafetySnapshotFile,
	validateSqliteBackupFile,
} from "./backup.js";
import {
	type HousekeepingOptions,
	type HousekeepingResult,
	applyPostOpenHealthSetup,
	configureSqliteConnection,
	ensureNonVec0ChunkVectorsIndex,
	runStoreHousekeeping,
	scheduleIdleHousekeeping,
} from "./housekeeping.js";
import {
	ensurePreMigrationSnapshot,
	isFileBackedDatabasePath,
	restorePreMigrationSnapshot,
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
import { CharacterProfilesRepo } from "./repos/character-profiles.js";
import { DirectorLinesRepo } from "./repos/director-lines.js";
import { DirectorPlanRepo } from "./repos/director-plan.js";
import { EntitiesRepo } from "./repos/entities.js";
import { LedgerRepo } from "./repos/ledger.js";
import { LoreLibrariesRepo } from "./repos/lore-libraries.js";
import { LoreRepo } from "./repos/lore.js";
import { MediaBlobsRepo } from "./repos/media-blobs.js";
import { MemoryRepo } from "./repos/memory.js";
import { NodeAttachmentsRepo } from "./repos/node-attachments.js";
import { NodeFlagsRepo } from "./repos/node-flags.js";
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
import { StoryCastMembersRepo } from "./repos/story-cast-members.js";
import { StoryPurgeRepo } from "./repos/story-purge.js";
import { SyncOplogRepo } from "./repos/sync-oplog.js";
import { TextTransformsRepo } from "./repos/text-transforms.js";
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

const SAFE_SANDBOX_SNAPSHOT_NAME_RE =
	/^safety-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-\d{2,6}-([a-z0-9_-]+)\.sandbox\.json$/;

interface SandboxSnapshotEntryRow {
	readonly story_id: string;
	readonly scope: string;
	readonly scope_kind?: string | null;
	readonly node_id?: string | null;
	readonly script_id?: string | null;
	readonly key: string;
	readonly value: string;
	readonly updated_at: string;
}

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
	readonly #mediaDir: string | null;
	readonly #embeddingDimensions: number;
	readonly #chunkStrategy: ChunkStrategy;
	#closed = false;
	#housekeepingTimer: ReturnType<typeof setTimeout> | null = null;
	#sandboxSnapshotSeq = 0;
	#lastSandboxSnapshot: {
		readonly path: string;
		readonly name: string;
		readonly createdAtMs: number;
		readonly createdAtIso: string;
	} | null = null;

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
		mediaDir: string | null,
	) {
		this.#db = db;
		this.#dbPath = dbPath;
		this.#mediaDir = mediaDir;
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
				if (reason === "sandbox_clear") {
					this.#tryCreateSandboxSafetySnapshot();
					return;
				}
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
			characterProfiles: new CharacterProfilesRepo(...args),
			loreLibraries: new LoreLibrariesRepo(...args),
			textTransforms: new TextTransformsRepo(...args),
			storyCastMembers: new StoryCastMembersRepo(...args),
			storyPurge: new StoryPurgeRepo(db, repoDeps, this.#mediaDir ?? undefined),
			mediaBlobs: new MediaBlobsRepo(db, this.#mediaDir ?? undefined),
			nodeFlags: new NodeFlagsRepo(...args),
			nodeAttachments: new NodeAttachmentsRepo(...args),
			writingPresets: new WritingPresetsRepo(...args),
			syncOplog: new SyncOplogRepo(...args),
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
		const mediaDir =
			options.mediaDir ??
			(isFileBackedDatabasePath(path) ? resolve(dirname(path), "media") : null);
		const store = new StoryStore(
			db,
			path,
			embeddingDimensions,
			chunkStrategy,
			mediaDir,
		);
		let previousVersion = 0;
		let snapshotPath: string | null = null;
		let migrationFailed = false;
		try {
			const vec0Available = tryLoadSqliteVec(db);
			previousVersion = db.pragma("user_version", {
				simple: true,
			}) as number;
			const migrations = buildMigrations(embeddingDimensions, {
				vec0Available,
			});
			snapshotPath = ensurePreMigrationSnapshot(
				db,
				path,
				LATEST_SCHEMA_VERSION,
			);
			try {
				applyMigrations(db, migrations);
			} catch (error) {
				migrationFailed = true;
				throw error;
			}
			applyPostOpenHealthSetup(
				db,
				path,
				previousVersion,
				LATEST_SCHEMA_VERSION,
			);
			store.#assertEmbeddingDimensions();
			store.#backfillChunks();
			if (isFileBackedDatabasePath(path)) {
				store.#scheduleHousekeeping();
			}
		} catch (error) {
			const rollbackErrors: string[] = [];
			try {
				db.close();
			} catch (closeError) {
				rollbackErrors.push(
					`关闭数据库失败：${closeError instanceof Error ? closeError.message : String(closeError)}`,
				);
			}
			if (!migrationFailed || snapshotPath === null) {
				throw error;
			}
			try {
				restorePreMigrationSnapshot(path, snapshotPath, previousVersion);
			} catch (rollbackError) {
				rollbackErrors.push(
					rollbackError instanceof Error
						? rollbackError.message
						: String(rollbackError),
				);
			}
			const rollbackStatus =
				rollbackErrors.length === 0
					? `已恢复迁移前快照 ${snapshotPath}`
					: `回滚失败：${rollbackErrors.join("；")}`;
			throw new Error(
				`数据库迁移失败，${rollbackStatus}；原版本 v${previousVersion}，目标版本 v${LATEST_SCHEMA_VERSION}；原错误：${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
		return store;
	}

	close(): void {
		this.#closed = true;
		if (this.#housekeepingTimer !== null) {
			clearTimeout(this.#housekeepingTimer);
			this.#housekeepingTimer = null;
		}
		this.#db.close();
	}

	/** 执行 SQLite 保洁：增量空闲页回收、PRAGMA optimize、日志/缓存裁剪与孤儿恢复备份清理。 */
	runHousekeeping(options?: HousekeepingOptions): HousekeepingResult {
		const result = runStoreHousekeeping(this.#db, this.#dbPath, options);
		invalidateActiveStoreReadScope(this);
		return result;
	}

	#scheduleHousekeeping(): void {
		if (this.#closed || !this.isFileBacked()) return;
		this.#housekeepingTimer = scheduleIdleHousekeeping(
			() => this.#closed,
			() => {
				if (!this.#closed && !this.#db.inTransaction) {
					this.runHousekeeping();
				}
			},
		);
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
		const dataDir = dirname(this.#dbPath);
		const sqliteSnaps = listSafetySnapshotFiles(dataDir);
		const sandboxSnaps = this.#listSandboxSafetySnapshots(dataDir);
		const combined = [...sqliteSnaps, ...sandboxSnaps];
		combined.sort((left, right) => {
			const byTime = right.createdAt.localeCompare(left.createdAt);
			return byTime !== 0 ? byTime : right.name.localeCompare(left.name);
		});
		return combined.slice(0, MAX_SAFETY_SNAPSHOTS);
	}

	/** 从指定自动安全点原子回滚当前数据库或沙箱存储。 */
	restoreSafetySnapshot(name: string): RestoreSafetySnapshotOutcome {
		if (!this.isFileBacked()) {
			throw new Error("内存数据库不支持安全点回滚");
		}
		if (
			typeof name !== "string" ||
			name.length === 0 ||
			name.includes("\0") ||
			name.includes("/") ||
			name.includes("\\") ||
			name.includes("..") ||
			name.includes(":")
		) {
			throw new Error("安全点文件名不合法");
		}
		if (SAFE_SANDBOX_SNAPSHOT_NAME_RE.test(name)) {
			return this.#restoreSandboxSafetySnapshot(dirname(this.#dbPath), name);
		}
		return restoreSafetySnapshotFile(dirname(this.#dbPath), name, {
			embeddingDimensions: this.#embeddingDimensions,
			replaceDatabase: (snapshotPath) =>
				this.replaceDatabaseFromFile(snapshotPath),
		});
	}

	#tryCreateSandboxSafetySnapshot(): SafetySnapshotRecord | null {
		if (!this.isFileBacked() || this.#db.inTransaction) return null;
		try {
			const dataDir = dirname(this.#dbPath);
			const safetyDir = resolve(dataDir, SAFETY_BACKUPS_DIR_NAME);
			const entries = this.#db
				.prepare(
					`SELECT story_id, scope, scope_kind, node_id, script_id, key, value, updated_at
					FROM sandbox_storage
					ORDER BY story_id ASC, scope ASC, key ASC`,
				)
				.all() as SandboxSnapshotEntryRow[];
			const nowMs = Date.now();
			const schemaVersion = this.getSchemaVersion();
			const last = this.#lastSandboxSnapshot;
			const reuseLast =
				last !== null &&
				nowMs - last.createdAtMs < 2_000 &&
				existsSync(last.path);
			const createdAtIso = reuseLast
				? last.createdAtIso
				: new Date(nowMs).toISOString();
			let fileName: string;
			let destPath: string;
			if (reuseLast) {
				fileName = last.name;
				destPath = last.path;
			} else {
				mkdirSync(safetyDir, { recursive: true });
				this.#sandboxSnapshotSeq += 1;
				const seqStr = String(this.#sandboxSnapshotSeq).padStart(4, "0");
				const stamp = createdAtIso.replace(/[-:.]/g, "");
				fileName = `safety-${stamp}-${seqStr}-sandbox_clear.sandbox.json`;
				destPath = join(safetyDir, fileName);
			}
			const payload = JSON.stringify({
				version: 1,
				reason: "sandbox_clear",
				createdAt: createdAtIso,
				schemaVersion,
				entries,
			});
			writeFileSync(destPath, payload, "utf8");
			if (!reuseLast) {
				this.#lastSandboxSnapshot = {
					path: destPath,
					name: fileName,
					createdAtMs: nowMs,
					createdAtIso,
				};
				const jsonNames = readdirSync(safetyDir)
					.filter((item) => SAFE_SANDBOX_SNAPSHOT_NAME_RE.test(item))
					.sort()
					.reverse();
				for (const stale of jsonNames.slice(MAX_SAFETY_SNAPSHOTS)) {
					try {
						rmSync(join(safetyDir, stale), { force: true });
					} catch {
						// 忽略旧轻量快照清理异常。
					}
				}
			}
			return {
				name: fileName,
				reason: "sandbox_clear",
				createdAt: createdAtIso,
				sizeBytes: Buffer.byteLength(payload, "utf8"),
				schemaVersion,
			};
		} catch (error) {
			console.warn(
				`[safety-snapshot] 创建轻量沙箱安全点失败：${error instanceof Error ? error.message : String(error)}`,
			);
			return null;
		}
	}

	#listSandboxSafetySnapshots(dataDir: string): SafetySnapshotRecord[] {
		const safetyDir = resolve(dataDir, SAFETY_BACKUPS_DIR_NAME);
		if (!existsSync(safetyDir)) return [];
		const items: SafetySnapshotRecord[] = [];
		const schemaVersion = this.getSchemaVersion();
		for (const entry of readdirSync(safetyDir, { withFileTypes: true })) {
			if (!entry.isFile()) continue;
			const match = SAFE_SANDBOX_SNAPSHOT_NAME_RE.exec(entry.name);
			if (match === null) continue;
			const [, y, m, d, hh, mm, ss, ms, reason] = match;
			const st = statSync(join(safetyDir, entry.name));
			items.push({
				name: entry.name,
				reason: reason ?? "sandbox_clear",
				createdAt: `${y}-${m}-${d}T${hh}:${mm}:${ss}.${ms}Z`,
				sizeBytes: st.size,
				schemaVersion,
			});
		}
		return items;
	}

	#restoreSandboxSafetySnapshot(
		dataDir: string,
		name: string,
	): RestoreSafetySnapshotOutcome {
		const safetyDir = resolve(dataDir, SAFETY_BACKUPS_DIR_NAME);
		const target = resolve(safetyDir, name);
		if (dirname(target) !== safetyDir || relative(safetyDir, target) !== name) {
			throw new Error("安全点文件名不合法");
		}
		if (!existsSync(target) || !statSync(target).isFile()) {
			throw new Error(`安全点不存在：${name}`);
		}
		const raw = JSON.parse(readFileSync(target, "utf8")) as {
			readonly entries?: readonly SandboxSnapshotEntryRow[];
		};
		const entries = Array.isArray(raw.entries) ? raw.entries : [];
		this.uow.run(() => {
			this.#db.exec("DELETE FROM sandbox_storage");
			const insertStmt = this.#db.prepare(
				`INSERT OR REPLACE INTO sandbox_storage (story_id, scope, scope_kind, node_id, script_id, key, value, updated_at)
				SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM stories WHERE id = ?)`,
			);
			for (const row of entries) {
				if (
					typeof row.story_id !== "string" ||
					typeof row.scope !== "string" ||
					typeof row.key !== "string" ||
					typeof row.value !== "string" ||
					typeof row.updated_at !== "string"
				) {
					continue;
				}
				insertStmt.run(
					row.story_id,
					row.scope,
					row.scope_kind ?? row.scope,
					row.node_id ?? null,
					row.script_id ?? null,
					row.key,
					row.value,
					row.updated_at,
					row.story_id,
				);
			}
		});
		return {
			ok: true,
			name,
			schemaVersion: this.getSchemaVersion(),
			restoredStoriesCount: this.listStories().length,
		};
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
							this.#repos.mediaBlobs.getMediaBlobBySha256(sha256);
						const saved =
							existing ?? this.#repos.mediaBlobs.putMediaBlob(input);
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
					onNodeInserted: (node) => this.#repos.nodes.indexNodeChunks(node),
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
