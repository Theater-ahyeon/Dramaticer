// SQLite 健康维护与确定性保洁：INCREMENTAL auto_vacuum、增量空闲页回收、PRAGMA optimize 与派生/日志表上限裁剪。
// 严守 I4：绝不删除或修改 nodes 与 player_edits 表。
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type Database from "better-sqlite3";
import { isJsonObject } from "../json.js";
import { isFileBackedDatabasePath } from "../storage/database-path.js";
import { isVec0VirtualTable } from "./sqlite-driver.js";

export const DEFAULT_INCREMENTAL_VACUUM_PAGES = 200;
export const DEFAULT_TRACE_DETAIL_KEEP_TURNS = 200;
export const DEFAULT_BACKGROUND_JOB_RETENTION_DAYS = 30;
export const DEFAULT_CONTEXT_PACK_CAP = 50;
export const DEFAULT_SANDBOX_REJECTION_CAP = 500;
export const DEFAULT_IDLE_HOUSEKEEPING_DELAY_MS = 5_000;

export interface HousekeepingOptions {
	/** 显式将 `auto_vacuum = NONE (0)` 的存量库一次性转为 `INCREMENTAL (2)` 并执行 `VACUUM`。 */
	readonly compactAutoVacuum?: boolean;
	/** 每次 `PRAGMA incremental_vacuum(N)` 最多回收的页数（默认 200）。 */
	readonly incrementalVacuumPages?: number;
	/** `traces` 保留完整明细的最近轮次数（默认 200，更早轮次压缩为摘要统计）。 */
	readonly traceDetailKeepTurns?: number;
	/** `background_jobs` 保留 `done`/`stale` 记录的天数（默认 30 天）。 */
	readonly backgroundJobRetentionDays?: number;
	/** `context_packs` LRU 上限（默认 50）。 */
	readonly contextPackCap?: number;
	/** `sandbox_rejections` 保留上限（默认 500）。 */
	readonly sandboxRejectionCap?: number;
	/** 清理孤儿 `.pre-restore-*.bak` 的最小存留毫秒数（默认 0，立即清理已孤立的临时备份）。 */
	readonly orphanPreRestoreMaxAgeMs?: number;
	/** 测试可注入当前时间戳（毫秒）。 */
	readonly nowMs?: number;
}

export interface HousekeepingResult {
	readonly autoVacuumMode: number;
	readonly convertedAutoVacuum: boolean;
	readonly incrementalVacuumRan: boolean;
	readonly compactedTraces: number;
	readonly purgedBackgroundJobs: number;
	readonly prunedContextPacks: number;
	readonly prunedSandboxRejections: number;
	readonly removedOrphanRestoreBaks: number;
}

/** 若当前表并非 vec0 虚拟表，确保存在 `(story_id, node_id)` 复合索引以加速分支内向量过滤扫描。 */
export function ensureNonVec0ChunkVectorsIndex(db: Database.Database): void {
	if (isVec0VirtualTable(db)) return;
	const row = db
		.prepare(
			"SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'chunk_vectors'",
		)
		.get() as { readonly present: number } | undefined;
	if (!row) return;
	db.exec(
		"CREATE INDEX IF NOT EXISTS chunk_vectors_story_idx ON chunk_vectors(story_id, node_id)",
	);
}

/**
 * 仅在满足条件（非事务内且当前 `auto_vacuum = 0`）时，一次性将旧库转为 `INCREMENTAL` 并执行 `VACUUM`。
 * 普通启动不调用本函数，仅在跨版本升级迁移后或显式运维调用时执行。
 */
export function ensureIncrementalAutoVacuumOnce(
	db: Database.Database,
): boolean {
	if (db.inTransaction) return false;
	const mode = Number(db.pragma("auto_vacuum", { simple: true }) ?? 0);
	if (mode !== 0) return false;
	db.pragma("auto_vacuum = INCREMENTAL");
	db.exec("VACUUM");
	return Number(db.pragma("auto_vacuum", { simple: true }) ?? 0) === 2;
}

/** 将历史 `traces.trace` JSON 压缩为仅含摘要统计与核心元数据的紧凑载荷；已压缩时返回 null。 */
export function compactTracePayload(rawTrace: string): string | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawTrace);
	} catch {
		return null;
	}
	if (!isJsonObject(parsed)) return null;
	if (parsed.compacted === true) return null;

	const out: Record<string, unknown> = {};
	for (const key of [
		"storyId",
		"nodeId",
		"parentNodeId",
		"templateId",
		"turnMode",
		"profile",
		"rerollReason",
		"createdAt",
		"layout",
		"segmentOrder",
		"llm",
		"timing",
		"deep",
		"run",
		"images",
	]) {
		if (parsed[key] !== undefined) {
			out[key] = parsed[key];
		}
	}

	if (isJsonObject(parsed.context)) {
		const ctx: Record<string, unknown> = {};
		if (parsed.context.templateId !== undefined) {
			ctx.templateId = parsed.context.templateId;
		}
		if (typeof parsed.context.budgetTokens === "number") {
			ctx.budgetTokens = parsed.context.budgetTokens;
		}
		if (typeof parsed.context.totalTokens === "number") {
			ctx.totalTokens = parsed.context.totalTokens;
		}
		if (typeof parsed.context.usedTokens === "number") {
			ctx.usedTokens = parsed.context.usedTokens;
		}
		if (Array.isArray(parsed.context.entries)) {
			ctx.entries = [];
		}
		if (Array.isArray(parsed.context.slots)) {
			ctx.slots = [];
		}
		out.context = ctx;
	}

	if (isJsonObject(parsed.cache)) {
		const cacheSummary: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(parsed.cache)) {
			if (key === "prefixZones") continue;
			cacheSummary[key] = value;
		}
		out.cache = cacheSummary;
	}

	if (isJsonObject(parsed.tools)) {
		out.tools = {
			...parsed.tools,
			...(Array.isArray(parsed.tools.calls) ? { calls: [] } : {}),
			...(Array.isArray(parsed.tools.rejected) ? { rejected: [] } : {}),
		};
	}

	if (isJsonObject(parsed.structured)) {
		out.structured = {
			...parsed.structured,
			...(Array.isArray(parsed.structured.issues) ? { issues: [] } : {}),
		};
	}

	if (isJsonObject(parsed.plan)) {
		out.plan = {
			...parsed.plan,
			...(Array.isArray(parsed.plan.phases) ? { phases: [] } : {}),
		};
	}

	out.compacted = true;
	return JSON.stringify(out);
}

function assertNonNegativeInt(value: number, label: string): number {
	if (!Number.isInteger(value) || value < 0) {
		throw new Error(`${label} 必须是非负整数`);
	}
	return value;
}

function cleanOrphanPreRestoreBackups(
	dbPath: string,
	nowMs: number,
	maxAgeMs: number,
): number {
	if (!isFileBackedDatabasePath(dbPath)) return 0;
	const dir = dirname(dbPath);
	const base = basename(dbPath);
	if (!existsSync(dir)) return 0;
	const prefix = `${base}.pre-restore-`;
	let removed = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const name = entry.name;
		if (!name.startsWith(prefix) || !name.endsWith(".bak")) continue;
		const fullPath = join(dir, name);
		if (maxAgeMs > 0) {
			try {
				const tsMatch = /\.pre-restore-(\d+)/.exec(name);
				const fileTimeMs =
					tsMatch !== null ? Number(tsMatch[1]) : statSync(fullPath).mtimeMs;
				if (Number.isFinite(fileTimeMs) && nowMs - fileTimeMs < maxAgeMs) {
					continue;
				}
			} catch {
				continue;
			}
		}
		try {
			rmSync(fullPath, { force: true });
			removed += 1;
		} catch {
			// 忽略并发清理或权限占用错误。
		}
	}
	return removed;
}

/** 执行确定性 SQLite 保洁：可选一次性开启 INCREMENTAL、裁剪超限日志/缓存、增量真空与 PRAGMA optimize。 */
export function runStoreHousekeeping(
	db: Database.Database,
	dbPath: string,
	options: HousekeepingOptions = {},
): HousekeepingResult {
	const vacuumPages = assertNonNegativeInt(
		options.incrementalVacuumPages ?? DEFAULT_INCREMENTAL_VACUUM_PAGES,
		"incrementalVacuumPages",
	);
	const keepTurns = assertNonNegativeInt(
		options.traceDetailKeepTurns ?? DEFAULT_TRACE_DETAIL_KEEP_TURNS,
		"traceDetailKeepTurns",
	);
	const retentionDays = assertNonNegativeInt(
		options.backgroundJobRetentionDays ?? DEFAULT_BACKGROUND_JOB_RETENTION_DAYS,
		"backgroundJobRetentionDays",
	);
	const contextPackCap = assertNonNegativeInt(
		options.contextPackCap ?? DEFAULT_CONTEXT_PACK_CAP,
		"contextPackCap",
	);
	const sandboxRejectionCap = assertNonNegativeInt(
		options.sandboxRejectionCap ?? DEFAULT_SANDBOX_REJECTION_CAP,
		"sandboxRejectionCap",
	);
	const orphanMaxAgeMs = assertNonNegativeInt(
		options.orphanPreRestoreMaxAgeMs ?? 0,
		"orphanPreRestoreMaxAgeMs",
	);
	const nowMs = options.nowMs ?? Date.now();
	const jobCutoffIso = new Date(
		nowMs - retentionDays * 86_400_000,
	).toISOString();

	if (db.inTransaction) {
		return {
			autoVacuumMode: Number(db.pragma("auto_vacuum", { simple: true }) ?? 0),
			convertedAutoVacuum: false,
			incrementalVacuumRan: false,
			compactedTraces: 0,
			purgedBackgroundJobs: 0,
			prunedContextPacks: 0,
			prunedSandboxRejections: 0,
			removedOrphanRestoreBaks: 0,
		};
	}

	let convertedAutoVacuum = false;
	if (options.compactAutoVacuum === true) {
		convertedAutoVacuum = ensureIncrementalAutoVacuumOnce(db);
	}

	let compactedTraces = 0;
	let purgedBackgroundJobs = 0;
	let prunedContextPacks = 0;
	let prunedSandboxRejections = 0;

	db.transaction(() => {
		const candidateTraces = db
			.prepare(
				`SELECT node_id, trace FROM traces
				WHERE node_id NOT IN (
					SELECT node_id FROM traces
					ORDER BY created_at DESC, rowid DESC
					LIMIT ?
				)
				AND COALESCE(json_extract(trace, '$.compacted'), 0) <> 1`,
			)
			.all(keepTurns) as { readonly node_id: string; readonly trace: string }[];
		if (candidateTraces.length > 0) {
			const updateTrace = db.prepare(
				"UPDATE traces SET trace = ? WHERE node_id = ?",
			);
			for (const row of candidateTraces) {
				const compacted = compactTracePayload(row.trace);
				if (compacted !== null && compacted !== row.trace) {
					updateTrace.run(compacted, row.node_id);
					compactedTraces += 1;
				}
			}
		}

		const jobResult = db
			.prepare(
				`DELETE FROM background_jobs
				WHERE status IN ('done', 'stale')
					AND COALESCE(finished_at, created_at) < ?`,
			)
			.run(jobCutoffIso);
		purgedBackgroundJobs = Number(jobResult.changes);

		const packResult = db
			.prepare(
				`DELETE FROM context_packs
				WHERE node_id NOT IN (
					SELECT node_id FROM context_packs
					ORDER BY created_at DESC, rowid DESC
					LIMIT ?
				)`,
			)
			.run(contextPackCap);
		prunedContextPacks = Number(packResult.changes);

		const rejResult = db
			.prepare(
				`DELETE FROM sandbox_rejections
				WHERE id NOT IN (
					SELECT id FROM sandbox_rejections
					ORDER BY id DESC
					LIMIT ?
				)`,
			)
			.run(sandboxRejectionCap);
		prunedSandboxRejections = Number(rejResult.changes);
	})();

	const autoVacuumMode = Number(
		db.pragma("auto_vacuum", { simple: true }) ?? 0,
	);
	let incrementalVacuumRan = false;
	if (autoVacuumMode === 2 && vacuumPages > 0) {
		db.pragma(`incremental_vacuum(${vacuumPages})`);
		incrementalVacuumRan = true;
	}
	try {
		db.pragma("optimize");
	} catch {
		// 忽略只读或受限环境下的 optimize 异常。
	}
	const removedOrphanRestoreBaks = cleanOrphanPreRestoreBackups(
		dbPath,
		nowMs,
		orphanMaxAgeMs,
	);

	return {
		autoVacuumMode,
		convertedAutoVacuum,
		incrementalVacuumRan,
		compactedTraces,
		purgedBackgroundJobs,
		prunedContextPacks,
		prunedSandboxRejections,
		removedOrphanRestoreBaks,
	};
}

/** 为 SQLite 连接应用外键、WAL 与读写性能 pragma（内存库仅应用安全子集）。 */
export function configureSqliteConnection(
	db: Database.Database,
	fileBacked: boolean,
): void {
	const currentVersion = Number(
		db.pragma("user_version", { simple: true }) ?? 0,
	);
	if (currentVersion === 0) {
		// 必须在 journal_mode = WAL 初始化磁盘页头之前设置 INCREMENTAL，否则页头会锁定为 NONE (0)。
		db.pragma("auto_vacuum = INCREMENTAL");
	}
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

/** 迁移后首次健康检查：仅跨版本升级时一次性转为 INCREMENTAL，并确保非 vec0 索引存在。 */
export function applyPostOpenHealthSetup(
	db: Database.Database,
	dbPath: string,
	previousVersion: number,
	latestVersion: number,
): void {
	if (
		isFileBackedDatabasePath(dbPath) &&
		previousVersion > 0 &&
		previousVersion < latestVersion
	) {
		ensureIncrementalAutoVacuumOnce(db);
	}
	ensureNonVec0ChunkVectorsIndex(db);
}

/** 安排非阻塞空闲保洁定时器（`.unref()` 避免阻止进程退出），在 `close()` 时可安全取消。 */
export function scheduleIdleHousekeeping(
	isClosed: () => boolean,
	run: () => void,
	delayMs: number = DEFAULT_IDLE_HOUSEKEEPING_DELAY_MS,
): ReturnType<typeof setTimeout> {
	const timer = setTimeout(() => {
		if (isClosed()) return;
		try {
			run();
		} catch {
			// 空闲保洁不抛出未捕获异常。
		}
	}, delayMs);
	timer.unref();
	return timer;
}
