import type Database from "better-sqlite3";
import {
	AsyncUnitOfWorkError,
	type SqliteExtensionPort,
	type SqliteRunResult,
	type SqliteStatementLike,
} from "../domain/ports.js";

export interface CoreDbUnitOfWorkPorts {
	readonly sqlite: SqliteExtensionPort;
}

export interface UnitOfWork {
	run<T>(fn: (ports: CoreDbUnitOfWorkPorts) => T): T;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		value !== null &&
		(typeof value === "object" || typeof value === "function") &&
		typeof (value as { readonly then?: unknown }).then === "function"
	);
}

class SqliteStatement implements SqliteStatementLike {
	readonly #statement: Database.Statement;

	constructor(statement: Database.Statement) {
		this.#statement = statement;
	}

	run(...params: unknown[]): SqliteRunResult {
		return this.#statement.run(...params);
	}

	get(...params: unknown[]): unknown {
		return this.#statement.get(...params);
	}

	all(...params: unknown[]): unknown[] {
		return this.#statement.all(...params);
	}
}

export class SqliteExtension implements SqliteExtensionPort {
	readonly #db: Database.Database;

	constructor(db: Database.Database) {
		this.#db = db;
	}

	prepare(sql: string): SqliteStatementLike {
		return new SqliteStatement(this.#db.prepare(sql));
	}

	exec(sql: string): void {
		this.#db.exec(sql);
	}

	transaction<T>(fn: () => T): () => T {
		return this.#db.transaction(fn);
	}
}

/** 同步单事务工作单元：外层 BEGIN IMMEDIATE，嵌套调用使用独立 SAVEPOINT。 */
export class SqliteUnitOfWork implements UnitOfWork {
	readonly #db: Database.Database;
	readonly #ports: CoreDbUnitOfWorkPorts;
	#savepointSeq = 0;

	constructor(db: Database.Database) {
		this.#db = db;
		this.#ports = Object.freeze({ sqlite: new SqliteExtension(db) });
	}

	run<T>(fn: (ports: CoreDbUnitOfWorkPorts) => T): T {
		const nested = this.#db.inTransaction;
		const savepoint = nested ? `uow_sp_${++this.#savepointSeq}` : null;
		if (savepoint !== null) {
			this.#db.exec(`SAVEPOINT ${savepoint}`);
		} else {
			this.#db.exec("BEGIN IMMEDIATE");
		}
		const rollback = (): void => {
			if (savepoint !== null) {
				if (this.#db.inTransaction) {
					this.#db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
					this.#db.exec(`RELEASE SAVEPOINT ${savepoint}`);
				}
			} else if (this.#db.inTransaction) {
				this.#db.exec("ROLLBACK");
			}
		};
		let result: T;
		try {
			result = fn(this.#ports);
		} catch (error) {
			rollback();
			throw error;
		}
		if (isThenable(result)) {
			rollback();
			// 吸收异步回调的迟到拒绝，调用方已经收到同步致命错误。
			result.then(
				() => {},
				() => {},
			);
			throw new AsyncUnitOfWorkError();
		}
		if (savepoint !== null) {
			this.#db.exec(`RELEASE SAVEPOINT ${savepoint}`);
		} else {
			this.#db.exec("COMMIT");
		}
		return result;
	}
}
