import {
	DEFAULT_LOGIN_MAX_FAILURES,
	DEFAULT_LOGIN_RATE_WINDOW_MS,
	type LoginRateLimiter,
	type LoginRateLimiterOptions,
	type RateLimitCheckResult,
} from "./auth.js";
import type { ControlPlaneDatabase } from "./control-plane/migrations.js";

function positive(value: number | undefined, fallback: number): number {
	if (value === undefined) return fallback;
	if (!Number.isFinite(value) || value <= 0) {
		throw new RangeError("登录限流参数必须是正数");
	}
	return Math.floor(value);
}

function asTimestamp(value: unknown): number {
	if (value instanceof Date) return value.getTime();
	return new Date(String(value)).getTime();
}

/**
 * 控制面 `login_failures` 表上的滑动窗口限流：多实例共享失败计数。
 * 每次失败只追加一行，窗口外的旧行在检查/记录时顺带清理。
 */
export class PostgresLoginRateLimiter implements LoginRateLimiter {
	readonly #db: ControlPlaneDatabase;
	readonly #now: () => number;
	readonly #windowMs: number;
	readonly #maxFailures: number;

	constructor(db: ControlPlaneDatabase, options: LoginRateLimiterOptions = {}) {
		this.#db = db;
		this.#now = options.now ?? (() => Date.now());
		this.#windowMs = positive(options.windowMs, DEFAULT_LOGIN_RATE_WINDOW_MS);
		this.#maxFailures = positive(
			options.maxFailures,
			DEFAULT_LOGIN_MAX_FAILURES,
		);
	}

	async check(clientKey: string): Promise<RateLimitCheckResult> {
		const currentMs = this.#now();
		const cutoff = new Date(currentMs - this.#windowMs).toISOString();
		const rows = await this.#db.query<{ failure_at: unknown }>(
			`SELECT failure_at FROM login_failures
			 WHERE client_key = $1 AND failure_at > $2
			 ORDER BY failure_at DESC
			 LIMIT $3`,
			[clientKey, cutoff, this.#maxFailures],
		);
		return this.#evaluate(rows.map((row) => asTimestamp(row.failure_at)));
	}

	async recordFailure(clientKey: string): Promise<RateLimitCheckResult> {
		const currentMs = this.#now();
		const cutoff = new Date(currentMs - this.#windowMs).toISOString();
		await this.#db.execute(
			"DELETE FROM login_failures WHERE failure_at <= $1",
			[cutoff],
		);
		await this.#db.execute(
			"INSERT INTO login_failures (client_key, failure_at) VALUES ($1, $2)",
			[clientKey, new Date(currentMs).toISOString()],
		);
		return this.check(clientKey);
	}

	async reset(clientKey: string): Promise<void> {
		await this.#db.execute("DELETE FROM login_failures WHERE client_key = $1", [
			clientKey,
		]);
	}

	async clear(): Promise<void> {
		await this.#db.execute("DELETE FROM login_failures");
	}

	#evaluate(recentNewestFirst: readonly number[]): RateLimitCheckResult {
		if (recentNewestFirst.length < this.#maxFailures) {
			return {
				allowed: true,
				retryAfterSeconds: 0,
				remainingAttempts: this.#maxFailures - recentNewestFirst.length,
			};
		}
		const oldestBlocking = recentNewestFirst[recentNewestFirst.length - 1];
		const retryAfterSeconds = Math.max(
			1,
			Math.ceil(
				((oldestBlocking ?? this.#now()) + this.#windowMs - this.#now()) /
					1_000,
			),
		);
		return { allowed: false, retryAfterSeconds, remainingAttempts: 0 };
	}
}

export function createPostgresLoginRateLimiter(
	db: ControlPlaneDatabase,
	options: LoginRateLimiterOptions = {},
): PostgresLoginRateLimiter {
	return new PostgresLoginRateLimiter(db, options);
}
