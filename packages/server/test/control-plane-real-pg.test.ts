import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type ControlPlaneDatabase,
	type PgPool,
	applyControlPlaneMigrations,
	createPgPool,
	createPostgresControlPlaneDatabase,
	createPostgresControlPlaneStore,
	createPostgresLoginRateLimiter,
} from "../src/index.js";
import { createPostgresIdempotencyStore } from "../src/v1/idempotency-pg.js";

/**
 * 真实 PostgreSQL 联调：只有设置 DRAMATICER_TEST_DATABASE_URL 时才运行。
 * 会清空该库的 public schema，只允许连测试库。
 */
const connectionString = process.env.DRAMATICER_TEST_DATABASE_URL;
const suite = connectionString === undefined ? describe.skip : describe;

suite("真实 PostgreSQL 控制面联调", () => {
	let pool: PgPool;
	let db: ControlPlaneDatabase;

	beforeAll(async () => {
		if (connectionString === undefined) return;
		const databaseName = new URL(connectionString).pathname.replace(/^\//, "");
		if (!/test/i.test(databaseName)) {
			throw new Error(
				`DRAMATICER_TEST_DATABASE_URL 必须指向测试库（当前库名 ${databaseName}）`,
			);
		}
		pool = createPgPool({ connectionString, max: 4 });
		await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
		await pool.query("CREATE SCHEMA public");
		db = createPostgresControlPlaneDatabase(pool);
	});

	afterAll(async () => {
		await pool?.end?.();
	});

	it("运行在 PostgreSQL 16+ 且连接池参数生效", async () => {
		const rows = async <T>(sql: string): Promise<readonly T[]> =>
			((await pool.query(sql)) as { rows: readonly T[] }).rows;
		const info = await rows<{ version: string }>("SELECT version()");
		expect(info[0]?.version).toContain("PostgreSQL 16");
		const name = await rows<{ application_name: string }>(
			"SHOW application_name",
		);
		expect(name[0]?.application_name).toBe("dramaticer");
		const timeout = await rows<{ statement_timeout: string }>(
			"SHOW statement_timeout",
		);
		expect(timeout[0]?.statement_timeout).toBe("30s");
	});

	it("迁移在真实库上幂等且版本连续", async () => {
		expect(await applyControlPlaneMigrations(db)).toEqual([1, 2]);
		expect(await applyControlPlaneMigrations(db)).toEqual([1, 2]);
		const rows = await db.query<{ version: number }>(
			"SELECT version FROM schema_migrations ORDER BY version",
		);
		expect(rows.map((row) => row.version)).toEqual([1, 2]);
	});

	it("组织/成员/租户读写与跨组织隔离", async () => {
		const store = createPostgresControlPlaneStore(db);
		const user = await store.createUser({
			email: `Owner-${Date.now()}@Example.com`,
			passwordHash: "hash-real",
			displayName: "Owner",
		});
		expect(user.email).toBe(user.email.toLowerCase());
		expect((await store.findUserByEmail(user.email.toUpperCase()))?.id).toBe(
			user.id,
		);

		const org = await store.createOrg({
			slug: `Real-${Date.now()}`,
			name: "Real Org",
		});
		const other = await store.createOrg({
			slug: `Other-${Date.now()}`,
			name: "Other",
		});
		await store.addMembership(org.id, user.id, "owner");
		expect((await store.getMembership(org.id, user.id))?.role).toBe("owner");
		expect(await store.getMembership(other.id, user.id)).toBeNull();
		expect(
			await store.updateMembershipRole(other.id, user.id, "admin"),
		).toBeNull();

		const tenant = await store.createTenant({
			orgId: org.id,
			schemaVersion: 112,
		});
		expect((await store.getTenant(org.id))?.volumeId).toBe(tenant.volumeId);
		expect(await store.getTenant(other.id)).toBeNull();
	});

	it("事务失败整体回滚", async () => {
		const store = createPostgresControlPlaneStore(db);
		const slug = `Rollback-${Date.now()}`;
		await expect(
			db.transaction(async (tx) => {
				await createPostgresControlPlaneStore(tx).createOrg({
					slug,
					name: "Rollback",
				});
				throw new Error("模拟写入失败");
			}),
		).rejects.toThrow("模拟写入失败");
		expect(await store.getOrgBySlug(slug)).toBeNull();
	});

	it("登录失败滑动窗口由数据库共享", async () => {
		let nowMs = 1_700_000_000_000;
		const limiter = createPostgresLoginRateLimiter(db, {
			now: () => nowMs,
			windowMs: 60_000,
			maxFailures: 2,
		});
		const key = `203.0.113.${Math.floor(Math.random() * 200)}`;
		expect((await limiter.check(key)).allowed).toBe(true);
		await limiter.recordFailure(key);
		await limiter.recordFailure(key);
		expect((await limiter.check(key)).allowed).toBe(false);
		nowMs += 61_000;
		expect((await limiter.check(key)).allowed).toBe(true);
	});

	it("幂等键在真实库上重放、冲突并清理过期", async () => {
		let nowMs = 1_700_000_000_000;
		const store = createPostgresIdempotencyStore(db, {
			now: () => nowMs,
			sweepIntervalMs: 0,
			ttlMs: 1_000,
		});
		const scope = `org:${Date.now()}:usage`;
		expect(await store.begin(scope, "key-1", "hash-a")).toEqual({
			kind: "new",
		});
		expect(await store.begin(scope, "key-1", "hash-a")).toEqual({
			kind: "conflict",
			reason: "in_progress",
		});
		expect(await store.begin(scope, "key-1", "hash-b")).toEqual({
			kind: "conflict",
			reason: "hash_mismatch",
		});
		await store.complete(scope, "key-1", 200, { ok: true });
		const replay = await store.begin(scope, "key-1", "hash-a");
		expect(replay.kind).toBe("replay");
		expect(replay.kind === "replay" ? replay.record.responseStatus : null).toBe(
			200,
		);
		nowMs += 2_000;
		expect(await store.sweepExpired()).toBe(1);
		expect(await store.begin(scope, "key-1", "hash-a")).toEqual({
			kind: "new",
		});
		await store.fail(scope, "key-1");
	});
});
