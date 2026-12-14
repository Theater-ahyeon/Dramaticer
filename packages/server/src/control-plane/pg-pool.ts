import pg from "pg";
import type { PgPoolLike } from "./migrations.js";

const DEFAULT_POOL_MAX = 10;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;

export interface PgConnectionOptions {
	readonly connectionString: string;
	readonly max?: number;
	readonly connectionTimeoutMillis?: number;
	readonly statementTimeoutMillis?: number;
	readonly applicationName?: string;
}

export interface PgPool extends PgPoolLike {
	readonly options: Readonly<Record<string, unknown>>;
	end(): Promise<void>;
}

function positiveInteger(
	value: string | undefined,
	fallback: number,
	label: string,
): number {
	if (value === undefined || value.trim() === "") return fallback;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed <= 0) {
		throw new Error(`${label} 必须是正整数`);
	}
	return parsed;
}

/** 只校验协议，不回显连接串，避免把口令写进错误信息或日志。 */
export function assertPostgresConnectionString(raw: string): string {
	const trimmed = raw.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error("DRAMATICER_DATABASE_URL 不是合法的连接串");
	}
	if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
		throw new Error(
			"DRAMATICER_DATABASE_URL 必须使用 postgres:// 或 postgresql://",
		);
	}
	return trimmed;
}

export function createPgPool(options: PgConnectionOptions): PgPool {
	const pool = new pg.Pool({
		connectionString: assertPostgresConnectionString(options.connectionString),
		max: options.max ?? DEFAULT_POOL_MAX,
		connectionTimeoutMillis:
			options.connectionTimeoutMillis ?? DEFAULT_CONNECT_TIMEOUT_MS,
		statement_timeout:
			options.statementTimeoutMillis ?? DEFAULT_STATEMENT_TIMEOUT_MS,
		application_name: options.applicationName ?? "dramaticer",
	});
	return pool as unknown as PgPool;
}

/** 未配置连接串时返回 null，调用方回退到内存控制面。 */
export function createPgPoolFromEnv(
	env: Readonly<Record<string, string | undefined>>,
): PgPool | null {
	const raw = env.DRAMATICER_DATABASE_URL;
	if (raw === undefined || raw.trim() === "") return null;
	return createPgPool({
		connectionString: raw,
		max: positiveInteger(
			env.DRAMATICER_DB_POOL_MAX,
			DEFAULT_POOL_MAX,
			"DRAMATICER_DB_POOL_MAX",
		),
		connectionTimeoutMillis: positiveInteger(
			env.DRAMATICER_DB_CONNECT_TIMEOUT_MS,
			DEFAULT_CONNECT_TIMEOUT_MS,
			"DRAMATICER_DB_CONNECT_TIMEOUT_MS",
		),
		statementTimeoutMillis: positiveInteger(
			env.DRAMATICER_DB_STATEMENT_TIMEOUT_MS,
			DEFAULT_STATEMENT_TIMEOUT_MS,
			"DRAMATICER_DB_STATEMENT_TIMEOUT_MS",
		),
		applicationName: env.DRAMATICER_DB_APPLICATION_NAME?.trim() || "dramaticer",
	});
}
