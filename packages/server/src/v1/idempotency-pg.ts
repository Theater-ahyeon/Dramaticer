import type { ControlPlaneDatabase } from "../control-plane/migrations.js";
import type {
	IdempotencyBegin,
	IdempotencyRecord,
	IdempotencyStore,
} from "./idempotency.js";

type Row = Readonly<Record<string, unknown>>;

const UNIQUE_VIOLATION = /duplicate key value violates unique constraint/;

function rowOf(rows: readonly unknown[] | undefined): Row | null {
	const first = rows?.[0];
	if (first === undefined || first === null) return null;
	return first as Row;
}

function text(value: unknown): string {
	return typeof value === "string" ? value : String(value);
}

function parseBody(value: unknown): unknown {
	if (typeof value !== "string") return value ?? null;
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

function toRecord(row: Row): IdempotencyRecord {
	const status = text(row.status);
	return {
		scope: text(row.org_id),
		key: text(row.key),
		requestHash: text(row.request_hash),
		status: status === "completed" ? "completed" : "in_progress",
		responseStatus:
			row.response_status === null || row.response_status === undefined
				? null
				: Number(row.response_status),
		responseBody: parseBody(row.response_body),
		expiresAt: new Date(text(row.expires_at)).getTime(),
	};
}

function isUniqueViolation(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return UNIQUE_VIOLATION.test(message);
}

export interface PostgresIdempotencyStoreOptions {
	readonly now?: () => number;
	readonly ttlMs?: number;
	/** 全局过期清理的最小间隔；默认 60 秒，0 表示每次 begin 都清理。 */
	readonly sweepIntervalMs?: number;
}

/**
 * 控制面 `idempotency_keys` 表上的幂等存储：多实例共享同一份记录，
 * 同 key 并发的第二个请求会看到 in_progress 或唯一冲突并得到 409。
 * `org_id` 列存完整 scope（如 `org:<id>:usage`），与表上主键语义一致。
 */
export class PostgresIdempotencyStore implements IdempotencyStore {
	readonly #db: ControlPlaneDatabase;
	readonly #now: () => number;
	readonly #ttlMs: number;
	readonly #sweepIntervalMs: number;
	#lastSweep = Number.NEGATIVE_INFINITY;

	constructor(
		db: ControlPlaneDatabase,
		options: PostgresIdempotencyStoreOptions = {},
	) {
		this.#db = db;
		this.#now = options.now ?? (() => Date.now());
		this.#ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1_000;
		this.#sweepIntervalMs = options.sweepIntervalMs ?? 60_000;
	}

	/** 删除所有已过期记录；由 begin 节流调用，也可由定时任务直接调用。 */
	async sweepExpired(): Promise<number> {
		const rows = await this.#db.query(
			"DELETE FROM idempotency_keys WHERE expires_at <= $1 RETURNING key",
			[new Date(this.#now()).toISOString()],
		);
		return rows.length;
	}

	async #sweepIfDue(): Promise<void> {
		const now = this.#now();
		if (now - this.#lastSweep < this.#sweepIntervalMs) return;
		this.#lastSweep = now;
		await this.sweepExpired();
	}

	async begin(
		scope: string,
		key: string,
		requestHash: string,
	): Promise<IdempotencyBegin> {
		await this.#sweepIfDue();
		const nowIso = new Date(this.#now()).toISOString();
		await this.#db.execute(
			"DELETE FROM idempotency_keys WHERE org_id = $1 AND key = $2 AND expires_at <= $3",
			[scope, key, nowIso],
		);
		const existing = rowOf(
			await this.#db.query(
				`SELECT * FROM idempotency_keys
				 WHERE org_id = $1 AND key = $2
				 LIMIT 1`,
				[scope, key],
			),
		);
		if (existing !== null) return this.#decide(toRecord(existing), requestHash);

		try {
			const inserted = rowOf(
				await this.#db.query(
					`INSERT INTO idempotency_keys
						(org_id, key, request_hash, status, expires_at)
					 VALUES ($1, $2, $3, 'in_progress', $4)
					 RETURNING *`,
					[
						scope,
						key,
						requestHash,
						new Date(this.#now() + this.#ttlMs).toISOString(),
					],
				),
			);
			if (inserted === null) throw new Error("幂等记录写入失败");
			return { kind: "new" };
		} catch (error) {
			// 并发请求先写入：回读后按同一规则判定冲突还是重放。
			if (!isUniqueViolation(error)) throw error;
			const raced = rowOf(
				await this.#db.query(
					`SELECT * FROM idempotency_keys
					 WHERE org_id = $1 AND key = $2
					 LIMIT 1`,
					[scope, key],
				),
			);
			if (raced === null) throw error;
			return this.#decide(toRecord(raced), requestHash);
		}
	}

	async complete(
		scope: string,
		key: string,
		responseStatus: number,
		responseBody: unknown,
	): Promise<void> {
		await this.#db.execute(
			`UPDATE idempotency_keys
			 SET status = 'completed', response_status = $3, response_body = $4::jsonb,
			     expires_at = $5
			 WHERE org_id = $1 AND key = $2`,
			[
				scope,
				key,
				responseStatus,
				JSON.stringify(responseBody ?? null),
				new Date(this.#now() + this.#ttlMs).toISOString(),
			],
		);
	}

	async fail(scope: string, key: string): Promise<void> {
		await this.#db.execute(
			"DELETE FROM idempotency_keys WHERE org_id = $1 AND key = $2",
			[scope, key],
		);
	}

	#decide(record: IdempotencyRecord, requestHash: string): IdempotencyBegin {
		if (record.requestHash !== requestHash) {
			return { kind: "conflict", reason: "hash_mismatch" };
		}
		if (record.status === "in_progress") {
			return { kind: "conflict", reason: "in_progress" };
		}
		return { kind: "replay", record };
	}
}

export function createPostgresIdempotencyStore(
	db: ControlPlaneDatabase,
	options: PostgresIdempotencyStoreOptions = {},
): PostgresIdempotencyStore {
	return new PostgresIdempotencyStore(db, options);
}
