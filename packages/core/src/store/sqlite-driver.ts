// SQLite 驱动统一入口：桌面/服务端默认使用 better-sqlite3 + sqlite-vec；
// Android 独立运行环境或设置 DRAMATICER_SQLITE_DRIVER=node 时自动切换至 Node 内置 node:sqlite（零原生 .node 依赖）。
import {
	DatabaseSync,
	type SQLInputValue,
	type StatementSync,
} from "node:sqlite";
import BetterSqlite3 from "better-sqlite3";
import type Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";

export interface OpenSqliteOptions {
	readonly readonly?: boolean;
}

const nodeSqliteAdapters = new WeakSet<object>();
const vec0TableCache = new WeakMap<object, boolean>();

function preferNodeSqliteDriver(): boolean {
	const override = process.env.DRAMATICER_SQLITE_DRIVER?.trim().toLowerCase();
	if (override === "node") return true;
	if (override === "better-sqlite3") return false;
	return process.platform === "android";
}

function isNativeBindingMissingError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const msg = error.message;
	return (
		msg.includes("Could not locate the bindings file") ||
		msg.includes("ERR_DLOPEN_FAILED") ||
		msg.includes("Cannot find module") ||
		msg.includes("better_sqlite3.node")
	);
}

function normalizeInputParam(value: unknown): SQLInputValue {
	if (
		value === null ||
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "bigint"
	) {
		return value;
	}
	if (value instanceof Uint8Array) {
		return value;
	}
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	throw new TypeError(
		`SQLite 参数类型不受支持：${value === undefined ? "undefined" : typeof value}`,
	);
}

function normalizeStatementArgs(
	params: readonly unknown[],
): readonly (SQLInputValue | Record<string, SQLInputValue>)[] {
	if (
		params.length === 1 &&
		params[0] !== null &&
		typeof params[0] === "object" &&
		!Array.isArray(params[0]) &&
		!ArrayBuffer.isView(params[0])
	) {
		const record = params[0] as Record<string, unknown>;
		const bound: Record<string, SQLInputValue> = {};
		for (const [key, val] of Object.entries(record)) {
			if (val === undefined) continue;
			bound[key] = normalizeInputParam(val);
		}
		return [bound];
	}
	return params.map((item) => normalizeInputParam(item));
}

function materializeRow(row: unknown): unknown {
	if (row === null || row === undefined || typeof row !== "object") {
		return row;
	}
	const src = row as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(src)) {
		const val = src[key];
		if (val instanceof Uint8Array && !Buffer.isBuffer(val)) {
			out[key] = Buffer.from(val.buffer, val.byteOffset, val.byteLength);
		} else {
			out[key] = val;
		}
	}
	return out;
}

class NodeStatementAdapter {
	readonly #stmt: StatementSync;

	constructor(stmt: StatementSync) {
		this.#stmt = stmt;
		stmt.setAllowBareNamedParameters(true);
		stmt.setAllowUnknownNamedParameters(true);
	}

	run(...params: unknown[]): Database.RunResult {
		const normalized = normalizeStatementArgs(params);
		const res = this.#stmt.run(...(normalized as [SQLInputValue]));
		return {
			changes: Number(res.changes),
			lastInsertRowid: res.lastInsertRowid,
		};
	}

	get(...params: unknown[]): unknown {
		const normalized = normalizeStatementArgs(params);
		return materializeRow(this.#stmt.get(...(normalized as [SQLInputValue])));
	}

	all(...params: unknown[]): unknown[] {
		const normalized = normalizeStatementArgs(params);
		const rows = this.#stmt.all(...(normalized as [SQLInputValue]));
		return rows.map((row) => materializeRow(row));
	}
}

class NodeSqliteAdapter {
	readonly #raw: DatabaseSync;
	#savepointSeq = 0;

	constructor(dbPath: string, options: OpenSqliteOptions = {}) {
		this.#raw = new DatabaseSync(dbPath, {
			readOnly: options.readonly === true,
			allowExtension: false,
		});
		nodeSqliteAdapters.add(this);
	}

	get inTransaction(): boolean {
		return this.#raw.isTransaction;
	}

	prepare(sql: string): NodeStatementAdapter {
		return new NodeStatementAdapter(this.#raw.prepare(sql));
	}

	exec(sql: string): this {
		this.#raw.exec(sql);
		return this;
	}

	pragma(sql: string, options?: { readonly simple?: boolean }): unknown {
		const stmt = this.#raw.prepare(`PRAGMA ${sql}`);
		const rows = stmt.all().map((row) => materializeRow(row)) as Record<
			string,
			unknown
		>[];
		if (options?.simple === true) {
			const first = rows[0];
			if (first === undefined) return undefined;
			const keys = Object.keys(first);
			return keys.length === 0 ? undefined : first[keys[0] as string];
		}
		return rows;
	}

	transaction<TArgs extends unknown[], TResult>(
		fn: (...args: TArgs) => TResult,
	): ((...args: TArgs) => TResult) & {
		default: (...args: TArgs) => TResult;
		deferred: (...args: TArgs) => TResult;
		immediate: (...args: TArgs) => TResult;
		exclusive: (...args: TArgs) => TResult;
	} {
		const makeRunner =
			(beginSql: string) =>
			(...args: TArgs): TResult => {
				const nested = this.inTransaction;
				const savepoint = nested ? `tx_sp_${++this.#savepointSeq}` : null;
				if (savepoint !== null) {
					this.#raw.exec(`SAVEPOINT ${savepoint}`);
				} else {
					this.#raw.exec(beginSql);
				}
				try {
					const result = fn(...args);
					if (savepoint !== null) {
						this.#raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
					} else {
						this.#raw.exec("COMMIT");
					}
					return result;
				} catch (error) {
					if (savepoint !== null) {
						if (this.inTransaction) {
							this.#raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
							this.#raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
						}
					} else if (this.inTransaction) {
						this.#raw.exec("ROLLBACK");
					}
					throw error;
				}
			};

		const base = makeRunner("BEGIN");
		return Object.assign(base, {
			default: base,
			deferred: makeRunner("BEGIN DEFERRED"),
			immediate: makeRunner("BEGIN IMMEDIATE"),
			exclusive: makeRunner("BEGIN EXCLUSIVE"),
		});
	}

	async backup(
		destinationFile: string,
	): Promise<{ readonly totalPages: number; readonly remainingPages: number }> {
		const escaped = destinationFile.replaceAll("'", "''");
		this.#raw.exec(`VACUUM INTO '${escaped}'`);
		const totalPages = Number(this.pragma("page_count", { simple: true }) ?? 0);
		return { totalPages, remainingPages: 0 };
	}

	close(): this {
		if (this.#raw.isOpen) this.#raw.close();
		return this;
	}
}

export function isNodeSqliteAdapter(db: Database.Database): boolean {
	return nodeSqliteAdapters.has(db);
}

function adaptNodeDatabase(
	dbPath: string,
	options: OpenSqliteOptions,
): Database.Database {
	const adapter: object = new NodeSqliteAdapter(dbPath, options);
	return adapter as Database.Database;
}

/** 打开 SQLite 连接：优先 better-sqlite3，在 Android 或无原生绑定时无缝回退至 Node 内置 node:sqlite。 */
export function openSqliteDatabase(
	dbPath: string,
	options: OpenSqliteOptions = {},
): Database.Database {
	if (preferNodeSqliteDriver()) {
		return adaptNodeDatabase(dbPath, options);
	}
	try {
		return new BetterSqlite3(
			dbPath,
			options.readonly === true ? { readonly: true } : undefined,
		);
	} catch (error) {
		if (!isNativeBindingMissingError(error)) {
			throw error;
		}
		return adaptNodeDatabase(dbPath, options);
	}
}

/** 尝试加载 sqlite-vec 扩展；在 node:sqlite 或不支持平台（如 Android）上安全返回 false，交由纯 JS 向量检索接管。 */
export function tryLoadSqliteVec(db: Database.Database): boolean {
	if (isNodeSqliteAdapter(db)) {
		return false;
	}
	try {
		sqliteVec.load(db);
		return true;
	} catch {
		return false;
	}
}

/** 判断当前数据库的 chunk_vectors 表是否为 vec0 虚拟表（非 vec0 时走纯 JS L2 距离检索）。 */
export function isVec0VirtualTable(db: Database.Database): boolean {
	const cached = vec0TableCache.get(db);
	if (cached !== undefined) return cached;
	const row = db
		.prepare(
			"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunk_vectors'",
		)
		.get() as { readonly sql: string | null } | undefined;
	if (!row || typeof row.sql !== "string") {
		return false;
	}
	const isVec0 = /USING\s+vec0\b/i.test(row.sql);
	vec0TableCache.set(db, isVec0);
	return isVec0;
}
