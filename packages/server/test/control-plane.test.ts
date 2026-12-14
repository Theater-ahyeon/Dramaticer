import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	CONTROL_PLANE_MIGRATIONS,
	ControlPlaneAuth,
	ControlPlaneError,
	ControlPlaneTenantResolver,
	InMemoryControlPlaneStore,
	MemoryControlPlaneDatabase,
	applyControlPlaneMigrations,
	controlPlaneSchemaSql,
	createInMemoryControlPlaneStore,
	createPostgresControlPlaneDatabase,
	createTokenSigner,
	hashAccountPassword,
	roleHasPermission,
	roleRank,
	verifyAccountPassword,
} from "../src/index.js";

const PASSWORD = "correct-horse-battery";
const SECRET = "control-plane-test-secret-0123456789";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-control-plane-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function createAuth(
	options: {
		readonly store?: InMemoryControlPlaneStore;
		readonly now?: () => number;
	} = {},
): {
	auth: ControlPlaneAuth;
	store: InMemoryControlPlaneStore;
} {
	const store = options.store ?? createInMemoryControlPlaneStore();
	const auth = new ControlPlaneAuth({
		store,
		signer: createTokenSigner({
			secret: SECRET,
			...(options.now === undefined ? {} : { now: options.now }),
		}),
		...(options.now === undefined ? {} : { now: options.now }),
	});
	return { auth, store };
}

async function registerOwner(
	auth: ControlPlaneAuth,
	email = "owner@example.com",
): Promise<{ userId: string; orgId: string; token: string }> {
	const result = await auth.register({
		email,
		password: PASSWORD,
		displayName: "Owner",
		orgName: "Test Org",
	});
	return {
		userId: result.user.id,
		orgId: result.org.id,
		token: result.token,
	};
}

describe("控制面迁移", () => {
	it("按版本顺序执行一次并在重复调用时跳过", async () => {
		const db = new MemoryControlPlaneDatabase();
		expect(await applyControlPlaneMigrations(db)).toEqual([1, 2, 3]);
		const executedAfterFirst = db.executed.length;
		expect(await applyControlPlaneMigrations(db)).toEqual([1, 2, 3]);
		expect(db.executed.length).toBe(executedAfterFirst + 1);
		expect(
			db.executed.filter((sql) =>
				sql.includes("CREATE TABLE IF NOT EXISTS users"),
			),
		).toHaveLength(1);
		expect(
			db.executed.filter((sql) =>
				sql.includes("INSERT INTO schema_migrations"),
			),
		).toHaveLength(3);
		expect(
			db.executed.some((sql) =>
				sql.includes("CREATE TABLE IF NOT EXISTS users"),
			),
		).toBe(true);
		expect(
			db.executed.some((sql) => sql.includes("usage_events_idempotency_idx")),
		).toBe(true);
	});

	it("版本不连续时拒绝执行", async () => {
		const db = new MemoryControlPlaneDatabase();
		await expect(
			applyControlPlaneMigrations(db, [
				{ version: 1, description: "a", statements: [] },
				{ version: 3, description: "b", statements: [] },
			]),
		).rejects.toThrow(/连续递增/);
	});

	it("导出的纯 SQL 含关键表与唯一索引", () => {
		const sql = controlPlaneSchemaSql();
		for (const table of [
			"users",
			"identities",
			"passkeys",
			"orgs",
			"memberships",
			"tenant_databases",
			"subscriptions",
			"entitlements",
			"usage_events",
			"model_credentials",
			"audit_events",
			"devices",
			"sync_cursors",
			"plugin_publishers",
			"plugin_versions",
			"idempotency_keys",
			"feature_flags",
		]) {
			expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
		}
		expect(sql).toContain("users_email_lower_idx");
		expect(sql).toContain("usage_events_idempotency_idx");
		expect(CONTROL_PLANE_MIGRATIONS[0]?.version).toBe(1);
	});

	it("Postgres 适配器在事务失败时回滚并释放连接", async () => {
		const statements: string[] = [];
		let released = false;
		const pool = {
			async query() {
				return { rows: [] as unknown[] };
			},
			async connect() {
				return {
					async query(text: string) {
						statements.push(text);
						if (text.includes("FAIL")) throw new Error("boom");
						return { rows: [] as unknown[] };
					},
					release() {
						released = true;
					},
				};
			},
		};
		const db = createPostgresControlPlaneDatabase(pool);
		await expect(
			db.transaction(async (tx) => {
				await tx.execute("FAIL");
			}),
		).rejects.toThrow("boom");
		expect(statements).toEqual(["BEGIN", "FAIL", "ROLLBACK"]);
		expect(released).toBe(true);

		statements.length = 0;
		await db.transaction(async (tx) => {
			await tx.execute("OK");
		});
		expect(statements).toEqual(["BEGIN", "OK", "COMMIT"]);
	});
});

describe("密码与会话令牌", () => {
	it("scrypt 哈希可校验且不同盐产生不同结果", async () => {
		const first = await hashAccountPassword(PASSWORD);
		const second = await hashAccountPassword(PASSWORD);
		expect(first).toMatch(/^scrypt\$16384\$8\$1\$/);
		expect(first).not.toBe(second);
		expect(await verifyAccountPassword(PASSWORD, first)).toBe(true);
		expect(await verifyAccountPassword(`${PASSWORD}x`, first)).toBe(false);
		expect(await verifyAccountPassword(PASSWORD, null)).toBe(false);
		expect(await verifyAccountPassword(PASSWORD, "scrypt$broken")).toBe(false);
	});

	it("短密码拒绝哈希", async () => {
		await expect(hashAccountPassword("short")).rejects.toThrow(/至少 12 位/);
	});

	it("令牌可验证、篡改失败、过期失败", () => {
		let now = 1_700_000_000_000;
		const signer = createTokenSigner({
			secret: SECRET,
			ttlSeconds: 60,
			now: () => now,
		});
		const { token, expiresAt } = signer.sign({
			sub: "user-1",
			email: "user@example.com",
			orgId: "org-1",
		});
		const claims = signer.verify(token);
		expect(claims).toMatchObject({
			sub: "user-1",
			email: "user@example.com",
			orgId: "org-1",
			ver: 1,
		});
		expect(new Date(expiresAt).getTime()).toBe(now + 60_000);

		const [prefix, payload, signature] = token.split(".");
		expect(
			signer.verify(`${prefix}.${payload}.${signature?.slice(0, -2)}xx`),
		).toBeNull();
		expect(signer.verify(`${prefix}.${payload}`)).toBeNull();

		now += 61_000;
		expect(signer.verify(token)).toBeNull();
	});

	it("少于 32 字节的密钥拒绝启动", () => {
		expect(() => createTokenSigner({ secret: "too-short" })).toThrow(
			/至少需要 32 字节/,
		);
	});
});

describe("RBAC", () => {
	it("默认拒绝：viewer 没有写权限，owner 拥有全部权限", () => {
		expect(roleHasPermission("viewer", "org:read")).toBe(true);
		expect(roleHasPermission("viewer", "member:write")).toBe(false);
		expect(roleHasPermission("viewer", "audit:read")).toBe(false);
		expect(roleHasPermission("editor", "story:write")).toBe(true);
		expect(roleHasPermission("editor", "member:write")).toBe(false);
		expect(roleHasPermission("billing", "billing:write")).toBe(true);
		expect(roleHasPermission("billing", "story:write")).toBe(false);
		expect(roleHasPermission("owner", "billing:write")).toBe(true);
		expect(roleHasPermission("owner", "plugin:write")).toBe(true);
		expect(roleRank("owner")).toBeGreaterThan(roleRank("admin"));
		expect(roleRank("viewer")).toBe(1);
	});
});

describe("注册、登录与权限", () => {
	it("注册创建用户、默认组织、租户与审计，并可凭令牌认证", async () => {
		const { auth, store } = createAuth();
		const result = await auth.register({
			email: " Owner@Example.com ",
			password: PASSWORD,
			displayName: "Owner",
			orgName: "Acme",
		});
		expect(result.user.email).toBe("owner@example.com");
		expect(result.user.passwordHash).not.toBeNull();
		expect(result.user.passwordHash).not.toContain(PASSWORD);
		expect(result.org.slug).toBe("acme");
		expect(result.org.planId).toBe("free");

		const membership = await store.getMembership(result.org.id, result.user.id);
		expect(membership?.role).toBe("owner");
		const tenant = await store.getTenant(result.org.id);
		expect(tenant?.status).toBe("ready");

		const context = await auth.authenticate({
			authorization: `Bearer ${result.token}`,
		});
		expect(context.user.id).toBe(result.user.id);

		const audit = await store.listAudit(result.org.id);
		expect(audit.map((event) => event.action)).toContain("auth.register");
	});

	it("重复邮箱与错误密码分别返回 409 / 401，且不泄露账号是否存在", async () => {
		const { auth } = createAuth();
		await registerOwner(auth);
		await expect(
			auth.register({
				email: "owner@example.com",
				password: PASSWORD,
				displayName: "Other",
			}),
		).rejects.toMatchObject({ status: 409, code: "conflict" });

		const wrong = await auth
			.login("owner@example.com", "wrong-password")
			.catch((error: unknown) => error);
		expect(wrong).toBeInstanceOf(ControlPlaneError);
		expect(wrong).toMatchObject({ status: 401, message: "邮箱或密码不正确" });

		const missing = await auth
			.login("nobody@example.com", PASSWORD)
			.catch((error: unknown) => error);
		expect(missing).toMatchObject({ status: 401, message: "邮箱或密码不正确" });
	});

	it("缺少或伪造 Bearer 令牌一律 401", async () => {
		const { auth } = createAuth();
		await expect(auth.authenticate({})).rejects.toMatchObject({
			status: 401,
		});
		await expect(
			auth.authenticate({ authorization: "Basic abc" }),
		).rejects.toMatchObject({ status: 401 });
		await expect(
			auth.authenticate({ authorization: "Bearer v1.fake.token" }),
		).rejects.toMatchObject({ status: 401 });
	});

	it("成员写操作按角色默认拒绝，owner 可添加成员", async () => {
		const { auth, store } = createAuth();
		const owner = await registerOwner(auth);
		const guest = await auth.register({
			email: "guest@example.com",
			password: PASSWORD,
			displayName: "Guest",
			orgName: "Guest Org",
		});
		const ownerContext = await auth.authenticate({
			authorization: `Bearer ${owner.token}`,
		});
		const guestContext = await auth.authenticate({
			authorization: `Bearer ${guest.token}`,
		});

		await expect(
			auth.addMember(guestContext, owner.orgId, "guest@example.com", "viewer"),
		).rejects.toMatchObject({ status: 403, code: "forbidden" });

		const membership = await auth.addMember(
			ownerContext,
			owner.orgId,
			"guest@example.com",
			"viewer",
		);
		expect(membership.role).toBe("viewer");

		await expect(
			auth.addMember(
				ownerContext,
				owner.orgId,
				"missing@example.com",
				"viewer",
			),
		).rejects.toMatchObject({ status: 404, code: "not_found" });

		const viewerContext = await auth.authenticate({
			authorization: `Bearer ${guest.token}`,
		});
		await expect(
			auth.updateOrg(viewerContext, owner.orgId, { name: "Hacked" }),
		).rejects.toMatchObject({ status: 403 });
		expect((await store.getOrg(owner.orgId))?.name).toBe("Test Org");

		const updated = await auth.updateOrg(ownerContext, owner.orgId, {
			name: "Renamed",
			planId: "pro",
		});
		expect(updated).toMatchObject({ name: "Renamed", planId: "pro" });
	});

	it("组织被挂起后拒绝访问", async () => {
		class SuspendedStore extends InMemoryControlPlaneStore {
			override async getOrg(id: string) {
				const org = await super.getOrg(id);
				return org === null ? null : { ...org, status: "suspended" as const };
			}
		}
		const store = new SuspendedStore();
		const { auth } = createAuth({ store });
		const owner = await registerOwner(auth);
		const context = await auth.authenticate({
			authorization: `Bearer ${owner.token}`,
		});
		await expect(
			auth.requireOrg(context, owner.orgId, "org:read"),
		).rejects.toMatchObject({ status: 403, code: "forbidden" });
		const orgs = await auth.orgsForUser(owner.userId);
		expect(orgs.map((entry) => entry.org.id)).toContain(owner.orgId);
	});
});

describe("用量幂等与分页", () => {
	it("同一幂等键返回同一事件，不同键新增事件", async () => {
		const store = createInMemoryControlPlaneStore();
		const org = await store.createOrg({ slug: "org", name: "Org" });
		const input = {
			orgId: org.id,
			role: "writer",
			provider: "openai",
			model: "gpt",
			inputTokens: 10,
			outputTokens: 20,
			costMicros: 30,
			idempotencyKey: "usage-1",
		} as const;
		const first = await store.recordUsage(input);
		const replay = await store.recordUsage(input);
		expect(replay.id).toBe(first.id);
		expect(await store.listUsage(org.id)).toHaveLength(1);

		const second = await store.recordUsage({
			...input,
			idempotencyKey: "usage-2",
		});
		expect(second.id).not.toBe(first.id);
		expect(await store.listUsage(org.id)).toHaveLength(2);
	});

	it("列表按时间倒序并支持 before 游标", async () => {
		const store = createInMemoryControlPlaneStore();
		const org = await store.createOrg({ slug: "org", name: "Org" });
		for (let index = 0; index < 3; index += 1) {
			await store.recordUsage({
				orgId: org.id,
				role: "writer",
				provider: "openai",
				model: `m-${index}`,
				inputTokens: index,
				outputTokens: 0,
				costMicros: 0,
				idempotencyKey: `key-${index}`,
			});
			await new Promise((resolve) => setTimeout(resolve, 2));
		}
		const all = await store.listUsage(org.id);
		expect(all.map((event) => event.model)).toEqual(["m-2", "m-1", "m-0"]);
		const page = await store.listUsage(org.id, {
			limit: 1,
			before: all[0]?.createdAt ?? null,
		});
		expect(page.map((event) => event.model)).toEqual(["m-1"]);
	});
});

describe("租户解析", () => {
	it("只解析 ready 租户并固定数据库路径", async () => {
		const store = createInMemoryControlPlaneStore();
		const resolver = new ControlPlaneTenantResolver({
			store,
			dataDir: tempDir(),
		});
		const org = await store.createOrg({ slug: "org", name: "Org" });
		await expect(resolver.resolve(org.id)).rejects.toMatchObject({
			status: 503,
			code: "tenant_unavailable",
		});
		await store.createTenant({ orgId: org.id, schemaVersion: 110 });
		const binding = await resolver.resolve(org.id);
		expect(
			binding.databasePath.endsWith(join("tenants", org.id, "story.sqlite")),
		).toBe(true);
	});

	it("未知组织 404、路径穿越 400、挂起组织 403", async () => {
		const store = createInMemoryControlPlaneStore();
		const resolver = new ControlPlaneTenantResolver({
			store,
			dataDir: tempDir(),
		});
		await expect(resolver.resolve("missing")).rejects.toMatchObject({
			status: 404,
		});
		await expect(resolver.resolve("../etc")).rejects.toMatchObject({
			status: 400,
		});

		class SuspendedStore extends InMemoryControlPlaneStore {
			override async getOrg(id: string) {
				const org = await super.getOrg(id);
				return org === null ? null : { ...org, status: "suspended" as const };
			}
		}
		const suspended = new SuspendedStore();
		const org = await suspended.createOrg({ slug: "org", name: "Org" });
		await suspended.createTenant({ orgId: org.id, schemaVersion: 110 });
		const suspendedResolver = new ControlPlaneTenantResolver({
			store: suspended,
			dataDir: tempDir(),
		});
		await expect(suspendedResolver.resolve(org.id)).rejects.toMatchObject({
			status: 403,
			code: "forbidden",
		});
	});
});
