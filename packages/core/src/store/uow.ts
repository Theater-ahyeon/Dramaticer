import type Database from "better-sqlite3";
import {
	AsyncUnitOfWorkError,
	type UnitOfWork,
	type UnitOfWorkPorts,
} from "../domain/ports.js";

function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		value !== null &&
		(typeof value === "object" || typeof value === "function") &&
		typeof (value as { readonly then?: unknown }).then === "function"
	);
}

/**
 * 同步 SQLite 单事务工作单元（§1.2）：
 * - 外层开启 `BEGIN IMMEDIATE`，嵌套调用使用独立 `SAVEPOINT`；
 * - 运行时检测回调返回值：若为 Promise 或任意 Thenable，立即回滚释放写锁并同步抛出 AsyncUnitOfWorkError。
 */
export class SqliteUnitOfWork implements UnitOfWork {
	readonly #db: Database.Database;
	readonly #ports: UnitOfWorkPorts;
	#savepointSeq = 0;

	constructor(db: Database.Database, ports: UnitOfWorkPorts) {
		this.#db = db;
		this.#ports = ports;
	}

	run<T>(fn: (ports: UnitOfWorkPorts) => T): T {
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
			// 挂空处理防止被抛弃的 async 回调在微任务里二次触发 UnhandledPromiseRejection。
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
