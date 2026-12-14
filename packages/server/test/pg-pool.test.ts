import { mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newDb } from "pg-mem";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	InMemoryTelemetry,
	type PgPoolLike,
	applyControlPlaneMigrations,
	createPgPoolFromEnv,
	createPostgresControlPlaneDatabase,
	createPostgresControlPlaneStore,
	createV1Runtime,
	handleV1Request,
} from "../src/index.js";

const SECRET = "pg-pool-test-secret-0123456789abcdef";

function pgMemPool(): PgPoolLike {
	const memory = newDb({ noAstCoverageCheck: true });
	const adapter = memory.adapters.createPg();
	return new adapter.Pool() as unknown as PgPoolLike;
}

function testTelemetry(): InMemoryTelemetry {
	return new InMemoryTelemetry({ log: () => {}, otlpEndpoint: null });
}

async function listen(server: Server): Promise<string> {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("测试服务没有监听端口");
	}
	return `http://127.0.0.1:${address.port}`;
}

describe("createPgPoolFromEnv", () => {
	it("未配置连接串时回退到内存控制面", () => {
		expect(createPgPoolFromEnv({})).toBeNull();
		expect(createPgPoolFromEnv({ DRAMATICER_DATABASE_URL: "   " })).toBeNull();
	});

	it("拒绝非 Postgres 协议且错误信息不回显口令", () => {
		expect(() =>
			createPgPoolFromEnv({
				DRAMATICER_DATABASE_URL: "mysql://user:secret@127.0.0.1/db",
			}),
		).toThrow("postgres://");
		expect(() =>
			createPgPoolFromEnv({ DRAMATICER_DATABASE_URL: "not a url" }),
		).toThrow("不是合法的连接串");
		try {
			createPgPoolFromEnv({
				DRAMATICER_DATABASE_URL: "postgres://user:topsecret@127.0.0.1/db",
				DRAMATICER_DB_POOL_MAX: "zero",
			});
			throw new Error("应当拒绝非法连接池大小");
		} catch (error) {
			expect(String(error)).toContain("DRAMATICER_DB_POOL_MAX");
			expect(String(error)).not.toContain("topsecret");
			expect(String(error)).not.toContain("user:");
		}
	});

	it("把环境变量映射到连接池配置", async () => {
		const pool = createPgPoolFromEnv({
			DRAMATICER_DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/db",
			DRAMATICER_DB_POOL_MAX: "4",
			DRAMATICER_DB_CONNECT_TIMEOUT_MS: "1234",
			DRAMATICER_DB_STATEMENT_TIMEOUT_MS: "5678",
			DRAMATICER_DB_APPLICATION_NAME: "dramaticer-test",
		});
		expect(pool).not.toBeNull();
		expect(pool?.options.max).toBe(4);
		expect(pool?.options.connectionTimeoutMillis).toBe(1234);
		expect(pool?.options.statement_timeout).toBe(5678);
		expect(pool?.options.application_name).toBe("dramaticer-test");
		await pool?.end();
	});

	it("非法连接池参数报错", () => {
		expect(() =>
			createPgPoolFromEnv({
				DRAMATICER_DATABASE_URL: "postgres://127.0.0.1/db",
				DRAMATICER_DB_POOL_MAX: "-1",
			}),
		).toThrow("DRAMATICER_DB_POOL_MAX");
		expect(() =>
			createPgPoolFromEnv({
				DRAMATICER_DATABASE_URL: "postgres://127.0.0.1/db",
				DRAMATICER_DB_CONNECT_TIMEOUT_MS: "1.5",
			}),
		).toThrow("DRAMATICER_DB_CONNECT_TIMEOUT_MS");
	});
});

describe("pg 连接池接入控制面", () => {
	it("pg-mem 连接池可执行迁移并读写", async () => {
		const pool = pgMemPool();
		const db = createPostgresControlPlaneDatabase(pool);
		await applyControlPlaneMigrations(db);
		const store = createPostgresControlPlaneStore(db);
		const user = await store.createUser({
			email: "Pool@Example.com",
			passwordHash: "hash",
			displayName: "Pool",
		});
		expect(user.email).toBe("pool@example.com");
		const org = await store.createOrg({ slug: "pool-org", name: "Pool Org" });
		expect((await store.getOrgBySlug("POOL-ORG"))?.id).toBe(org.id);
		await pool.end?.();
	});

	it("运行时首次 initialize 迁移控制面并关闭连接池", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "dramaticer-pg-runtime-"));
		const pool = pgMemPool();
		let ended = 0;
		const connect = pool.connect;
		const wrapped: PgPoolLike = {
			query: (text, values) => pool.query(text, values),
			...(connect === undefined ? {} : { connect: () => connect() }),
			end: async () => {
				ended += 1;
				await pool.end?.();
			},
		};
		const runtime = createV1Runtime({
			dataDir,
			databasePool: wrapped,
			tokenSecret: SECRET,
			telemetry: testTelemetry(),
			env: {},
		});
		onTestFinished(async () => {
			await runtime.close();
			rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
		});

		await runtime.initialize();
		const user = await runtime.store.createUser({
			email: "runtime@example.com",
			passwordHash: null,
			displayName: "Runtime",
		});
		expect((await runtime.store.getUser(user.id))?.email).toBe(
			"runtime@example.com",
		);
		expect((await runtime.ready()).status).toBe("ready");
		await expect(
			runtime.idempotency.begin("scope", "key-1", "hash-1"),
		).resolves.toEqual({ kind: "new" });
		await runtime.idempotency.complete("scope", "key-1", 201, { ok: true });
		await expect(
			runtime.idempotency.begin("scope", "key-1", "hash-1"),
		).resolves.toMatchObject({ kind: "replay" });
		await runtime.close();
		expect(ended).toBe(1);
	});

	it("关闭迁移开关时只探测连接，不创建表", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "dramaticer-pg-off-"));
		const runtime = createV1Runtime({
			dataDir,
			databasePool: pgMemPool(),
			tokenSecret: SECRET,
			telemetry: testTelemetry(),
			env: { DRAMATICER_DB_MIGRATE: "off" },
		});
		onTestFinished(async () => {
			await runtime.close();
			rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
		});

		await expect(runtime.initialize()).resolves.toBeUndefined();
		await expect(
			runtime.store.createOrg({ slug: "missing", name: "Missing" }),
		).rejects.toThrow();
		expect((await runtime.ready()).status).toBe("degraded");
	});

	it("数据库不可用时 initialize 失败可重试，业务接口返回 503", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "dramaticer-pg-down-"));
		let attempts = 0;
		const failing: PgPoolLike = {
			query: async () => {
				attempts += 1;
				throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
			},
		};
		const runtime = createV1Runtime({
			dataDir,
			databasePool: failing,
			tokenSecret: SECRET,
			telemetry: testTelemetry(),
			env: {},
		});
		const server = createServer((req, res) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			void handleV1Request(req, res, url, req.method ?? "GET", runtime);
		});
		const origin = await listen(server);
		onTestFinished(async () => {
			await new Promise<void>((resolve) => server.close(() => resolve()));
			await runtime.close();
			rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
		});

		await expect(runtime.initialize()).rejects.toThrow("ECONNREFUSED");
		expect(attempts).toBe(1);

		const health = await fetch(`${origin}/api/v1/health`);
		expect(health.status).toBe(200);

		const register = await fetch(`${origin}/api/v1/auth/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				email: "down@example.com",
				password: "correct-horse-battery",
				displayName: "Down",
				orgName: "Down Org",
			}),
		});
		expect(register.status).toBe(503);
		const body = (await register.json()) as {
			error: { code: string; message: string; requestId?: string };
		};
		expect(body.error.code).toBe("internal");
		expect(body.error.message).not.toContain("ECONNREFUSED");
		expect(body.error.requestId).toBeTruthy();
		expect(attempts).toBe(2);
	});
});
