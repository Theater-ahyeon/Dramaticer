import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type Database from "better-sqlite3";
import {
	MAX_SAFETY_SNAPSHOTS,
	type RestoreSafetySnapshotOutcome,
	SAFETY_BACKUPS_DIR_NAME,
	type SafetySnapshotRecord,
	createSafetySnapshot as createSafetySnapshotFile,
	listSafetySnapshots as listSafetySnapshotFiles,
	normalizeSafetySnapshotReason,
	restoreSafetySnapshot as restoreSafetySnapshotFile,
} from "../store/backup.js";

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

export interface DatabaseReplacementResult {
	readonly schemaVersion: number;
	readonly bumpedStoryIds: readonly string[];
}

interface SafetySnapshotContext {
	readonly db: () => Database.Database;
	readonly dbPath: string;
	readonly embeddingDimensions: number;
	isFileBacked(): boolean;
	getSchemaVersion(): number;
	listStories(): readonly unknown[];
	runTransaction<T>(fn: () => T): T;
	replaceDatabaseFromFile(snapshotPath: string): DatabaseReplacementResult;
}

/** 安全点文件与沙箱轻量快照的生命周期；数据库替换由组合根回调完成。 */
export class StoryStoreSafety {
	readonly #context: SafetySnapshotContext;
	#sandboxSnapshotSeq = 0;
	#lastSandboxSnapshot: {
		readonly path: string;
		readonly name: string;
		readonly createdAtMs: number;
		readonly createdAtIso: string;
	} | null = null;

	constructor(context: SafetySnapshotContext) {
		this.#context = context;
	}

	createSafetySnapshot(
		reason: string,
		options: { readonly maxKeep?: number; readonly now?: Date } = {},
	): SafetySnapshotRecord | null {
		if (!this.#context.isFileBacked() || this.#context.db().inTransaction) {
			return null;
		}
		return createSafetySnapshotFile(dirname(this.#context.dbPath), reason, {
			db: this.#context.db(),
			dbPath: this.#context.dbPath,
			expectedEmbeddingDimensions: this.#context.embeddingDimensions,
			maxKeep: options.maxKeep ?? MAX_SAFETY_SNAPSHOTS,
			...(options.now === undefined ? {} : { now: options.now }),
		});
	}

	tryCreateSafetySnapshot(
		reason: string,
		options: {
			readonly coalesceWindowMs?: number;
			readonly onError?: (error: unknown) => void;
		} = {},
	): SafetySnapshotRecord | null {
		if (!this.#context.isFileBacked() || this.#context.db().inTransaction) {
			return null;
		}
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

	listSafetySnapshots(): SafetySnapshotRecord[] {
		if (!this.#context.isFileBacked()) return [];
		const dataDir = dirname(this.#context.dbPath);
		const sqliteSnaps = listSafetySnapshotFiles(dataDir);
		const sandboxSnaps = this.#listSandboxSafetySnapshots(dataDir);
		const combined = [...sqliteSnaps, ...sandboxSnaps];
		combined.sort((left, right) => {
			const byTime = right.createdAt.localeCompare(left.createdAt);
			return byTime !== 0 ? byTime : right.name.localeCompare(left.name);
		});
		return combined.slice(0, MAX_SAFETY_SNAPSHOTS);
	}

	restoreSafetySnapshot(name: string): RestoreSafetySnapshotOutcome {
		if (!this.#context.isFileBacked()) {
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
			return this.#restoreSandboxSafetySnapshot(
				dirname(this.#context.dbPath),
				name,
			);
		}
		return restoreSafetySnapshotFile(dirname(this.#context.dbPath), name, {
			embeddingDimensions: this.#context.embeddingDimensions,
			replaceDatabase: (snapshotPath) =>
				this.#context.replaceDatabaseFromFile(snapshotPath),
		});
	}

	tryCreateSandboxSafetySnapshot(): SafetySnapshotRecord | null {
		if (!this.#context.isFileBacked() || this.#context.db().inTransaction) {
			return null;
		}
		try {
			const dataDir = dirname(this.#context.dbPath);
			const safetyDir = resolve(dataDir, SAFETY_BACKUPS_DIR_NAME);
			const entries = this.#context
				.db()
				.prepare(
					`SELECT story_id, scope, scope_kind, node_id, script_id, key, value, updated_at
					FROM sandbox_storage
					ORDER BY story_id ASC, scope ASC, key ASC`,
				)
				.all() as SandboxSnapshotEntryRow[];
			const nowMs = Date.now();
			const schemaVersion = this.#context.getSchemaVersion();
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
		const schemaVersion = this.#context.getSchemaVersion();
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
		this.#context.runTransaction(() => {
			this.#context.db().exec("DELETE FROM sandbox_storage");
			const insertStmt = this.#context.db().prepare(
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
			schemaVersion: this.#context.getSchemaVersion(),
			restoredStoriesCount: this.#context.listStories().length,
		};
	}
}
