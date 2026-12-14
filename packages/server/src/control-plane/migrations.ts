import { CONTROL_PLANE_MIGRATIONS } from "./schema.js";

export interface Migration {
	readonly version: number;
	readonly description: string;
	readonly statements: readonly string[];
}

/** 控制面数据库的最小端口；生产用 Postgres，测试可用内存实现。 */
export interface ControlPlaneDatabase {
	query<T = unknown>(
		sql: string,
		params?: readonly unknown[],
	): Promise<readonly T[]>;
	execute(sql: string, params?: readonly unknown[]): Promise<void>;
	transaction<T>(fn: (db: ControlPlaneDatabase) => Promise<T>): Promise<T>;
}

export interface PgQueryResultLike {
	readonly rows: readonly unknown[];
}

export interface PgClientLike {
	query(text: string, values?: readonly unknown[]): Promise<PgQueryResultLike>;
	release?(): void;
}

export interface PgPoolLike {
	query(text: string, values?: readonly unknown[]): Promise<PgQueryResultLike>;
	connect?(): Promise<PgClientLike>;
	/** 生产连接池需要显式关闭；测试替身可以省略。 */
	end?(): Promise<void>;
}

/** 用注入的 pg Pool/Client 构造控制面数据库；不把 pg 变成强制依赖。 */
export function createPostgresControlPlaneDatabase(
	pool: PgPoolLike,
): ControlPlaneDatabase {
	const run = async (
		target: PgPoolLike | PgClientLike,
		sql: string,
		params?: readonly unknown[],
	): Promise<readonly unknown[]> => {
		const result = await target.query(sql, params);
		return result.rows;
	};
	return {
		async query<T>(sql: string, params?: readonly unknown[]) {
			return (await run(pool, sql, params)) as readonly T[];
		},
		async execute(sql: string, params?: readonly unknown[]) {
			await run(pool, sql, params);
		},
		async transaction(fn) {
			const client = pool.connect === undefined ? null : await pool.connect();
			const target = client ?? pool;
			await run(target, "BEGIN");
			try {
				const scoped: ControlPlaneDatabase = {
					async query<T>(sql: string, params?: readonly unknown[]) {
						return (await run(target, sql, params)) as readonly T[];
					},
					async execute(sql: string, params?: readonly unknown[]) {
						await run(target, sql, params);
					},
					async transaction(inner) {
						return await inner(scoped);
					},
				};
				const result = await fn(scoped);
				await run(target, "COMMIT");
				return result;
			} catch (error) {
				await run(target, "ROLLBACK");
				throw error;
			} finally {
				client?.release?.();
			}
		},
	};
}

/** 测试/本地模式的内存迁移库：只记录 schema 版本与执行过的 SQL。 */
export class MemoryControlPlaneDatabase implements ControlPlaneDatabase {
	readonly executed: string[] = [];
	readonly #versions = new Set<number>();

	async query<T>(sql: string): Promise<readonly T[]> {
		if (sql.includes("FROM schema_migrations")) {
			return [...this.#versions]
				.sort((a, b) => a - b)
				.map((version) => ({ version }) as T);
		}
		return [];
	}

	async execute(sql: string, params?: readonly unknown[]): Promise<void> {
		this.executed.push(sql);
		if (
			sql.includes("INSERT INTO schema_migrations") &&
			typeof params?.[0] === "number"
		) {
			this.#versions.add(params[0]);
		}
	}

	async transaction<T>(
		fn: (db: ControlPlaneDatabase) => Promise<T>,
	): Promise<T> {
		return await fn(this);
	}

	versions(): readonly number[] {
		return [...this.#versions].sort((a, b) => a - b);
	}
}

/** 按版本顺序执行控制面迁移；已执行的版本跳过，失败整体回滚。 */
export async function applyControlPlaneMigrations(
	db: ControlPlaneDatabase,
	migrations: readonly Migration[] = CONTROL_PLANE_MIGRATIONS,
): Promise<readonly number[]> {
	const ordered = [...migrations].sort((a, b) => a.version - b.version);
	ordered.forEach((migration, index) => {
		if (migration.version !== index + 1) {
			throw new Error(
				`控制面迁移版本必须从 1 连续递增：第 ${index + 1} 项为 ${migration.version}`,
			);
		}
	});
	await db.execute(
		`CREATE TABLE IF NOT EXISTS schema_migrations (
			version integer PRIMARY KEY,
			description text NOT NULL,
			applied_at timestamptz NOT NULL DEFAULT now()
		)`,
	);
	const rows = await db.query<{ version: number }>(
		"SELECT version FROM schema_migrations ORDER BY version",
	);
	const applied = new Set(rows.map((row) => row.version));
	for (const migration of ordered) {
		if (applied.has(migration.version)) continue;
		await db.transaction(async (tx) => {
			for (const statement of migration.statements) {
				await tx.execute(statement);
			}
			await tx.execute(
				"INSERT INTO schema_migrations (version, description) VALUES ($1, $2)",
				[migration.version, migration.description],
			);
		});
		applied.add(migration.version);
	}
	return [...applied].sort((a, b) => a - b);
}
