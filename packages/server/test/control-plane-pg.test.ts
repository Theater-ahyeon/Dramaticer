import { newDb } from "pg-mem";
import { describe, expect, it } from "vitest";
import {
	type PgPoolLike,
	applyControlPlaneMigrations,
	createPostgresControlPlaneDatabase,
	createPostgresControlPlaneStore,
	createPostgresLoginRateLimiter,
} from "../src/index.js";

function createPostgresFixture() {
	const memory = newDb({ noAstCoverageCheck: true });
	const adapter = memory.adapters.createPg();
	const pool = new adapter.Pool();
	const db = createPostgresControlPlaneDatabase(pool as unknown as PgPoolLike);
	return { db, store: createPostgresControlPlaneStore(db) };
}

async function seeded() {
	const fixture = createPostgresFixture();
	await applyControlPlaneMigrations(fixture.db);
	const user = await fixture.store.createUser({
		email: "Owner@Example.com",
		passwordHash: "hash-1",
		displayName: "Owner",
	});
	const org = await fixture.store.createOrg({ slug: "Acme", name: "Acme Inc" });
	return { ...fixture, user, org };
}

describe("PostgresControlPlaneStore（pg-mem 真实 SQL 执行）", () => {
	it("迁移可在 Postgres 语法下执行且重复执行幂等", async () => {
		const fixture = createPostgresFixture();
		expect(await applyControlPlaneMigrations(fixture.db)).toEqual([1, 2, 3]);
		expect(await applyControlPlaneMigrations(fixture.db)).toEqual([1, 2, 3]);
	});

	it("用户邮箱大小写归一且重复注册被拒绝", async () => {
		const { store } = await seeded();
		const found = await store.findUserByEmail("owner@example.COM");
		expect(found?.displayName).toBe("Owner");
		expect(found?.email).toBe("owner@example.com");

		await expect(
			store.createUser({
				email: "OWNER@example.com",
				passwordHash: "hash-2",
				displayName: "Dup",
			}),
		).rejects.toThrow("邮箱已被注册");
	});

	it("组织 slug 大小写不敏感且更新只改传入字段", async () => {
		const { store, org } = await seeded();
		expect((await store.getOrgBySlug("ACME"))?.id).toBe(org.id);
		const updated = await store.updateOrg(org.id, { name: "Acme Renamed" });
		expect(updated?.name).toBe("Acme Renamed");
		expect(updated?.planId).toBe("free");

		await expect(
			store.createOrg({ slug: "acme", name: "Another" }),
		).rejects.toThrow("组织 slug 已被占用");
	});

	it("成员关系按组织隔离，重复加入只改角色", async () => {
		const { store, user, org } = await seeded();
		const other = await store.createOrg({ slug: "Other", name: "Other Org" });
		await store.addMembership(org.id, user.id, "viewer");
		const promoted = await store.addMembership(org.id, user.id, "admin");
		expect(promoted.role).toBe("admin");
		expect(await store.listMemberships(org.id)).toHaveLength(1);
		expect(await store.listMemberships(other.id)).toHaveLength(0);
		expect(await store.getMembership(other.id, user.id)).toBeNull();
		expect(await store.listOrgsForUser(user.id)).toHaveLength(1);
	});

	it("成员角色更新与移除按组织隔离", async () => {
		const { store, user, org } = await seeded();
		const other = await store.createOrg({ slug: "Member-Other", name: "O" });
		await store.addMembership(org.id, user.id, "viewer");

		const updated = await store.updateMembershipRole(org.id, user.id, "editor");
		expect(updated?.role).toBe("editor");
		expect((await store.getMembership(org.id, user.id))?.role).toBe("editor");
		expect(
			await store.updateMembershipRole(other.id, user.id, "admin"),
		).toBeNull();

		expect(await store.removeMembership(other.id, user.id)).toBe(false);
		expect(await store.removeMembership(org.id, user.id)).toBe(true);
		expect(await store.getMembership(org.id, user.id)).toBeNull();
		expect(await store.removeMembership(org.id, user.id)).toBe(false);
	});

	it("租户库初始化幂等并保留首个 volume", async () => {
		const { store, org } = await seeded();
		const first = await store.createTenant({
			orgId: org.id,
			schemaVersion: 110,
		});
		const second = await store.createTenant({
			orgId: org.id,
			schemaVersion: 111,
			volumeId: "vol-other",
		});
		expect(second.volumeId).toBe(first.volumeId);
		expect(second.schemaVersion).toBe(110);
		expect(second.status).toBe("ready");
		expect(await store.getTenant("missing-org")).toBeNull();
	});

	it("租户库写租约只允许一个持有者，释放后 fencing token 递增", async () => {
		const { store, org } = await seeded();
		await store.createTenant({ orgId: org.id, schemaVersion: 1 });

		const first = await store.acquireTenantWriterLease(
			org.id,
			"instance-a",
			60_000,
		);
		expect(first).toMatchObject({ orgId: org.id, ownerId: "instance-a" });
		expect(first?.fencingToken).toBe(1);
		expect(
			await store.acquireTenantWriterLease(org.id, "instance-b", 60_000),
		).toBeNull();
		expect(
			await store.renewTenantWriterLease(
				org.id,
				"instance-a",
				first?.fencingToken ?? 0,
				60_000,
			),
		).not.toBeNull();
		await store.releaseTenantWriterLease(
			org.id,
			"instance-a",
			first?.fencingToken ?? 0,
		);
		const second = await store.acquireTenantWriterLease(
			org.id,
			"instance-b",
			60_000,
		);
		expect(second?.ownerId).toBe("instance-b");
		expect(second?.fencingToken).toBe(2);
	});

	it("用量幂等键命中已有记录且分页按时间倒序", async () => {
		const { store, org } = await seeded();
		const input = {
			orgId: org.id,
			role: "assistant",
			provider: "openai",
			model: "gpt",
			inputTokens: 10,
			outputTokens: 20,
			costMicros: 5,
			idempotencyKey: "usage-key-1",
		};
		const first = await store.recordUsage(input);
		const replay = await store.recordUsage(input);
		expect(replay.id).toBe(first.id);
		expect(first.inputTokens).toBe(10);
		expect(first.currency).toBe("USD");

		await store.recordUsage({ ...input, idempotencyKey: "usage-key-2" });
		await store.recordUsage({ ...input, idempotencyKey: null });
		const page = await store.listUsage(org.id, { limit: 2 });
		expect(page).toHaveLength(2);
		const next = await store.listUsage(org.id, {
			limit: 2,
			before: page[1]?.createdAt,
			beforeId: page[1]?.id,
		});
		expect(
			next.every((event) => !page.some((seen) => seen.id === event.id)),
		).toBe(true);
	});

	it("审计按组织过滤并原样保存 metadata", async () => {
		const { store, user, org } = await seeded();
		const other = await store.createOrg({ slug: "Audit-Other", name: "O" });
		const event = await store.appendAudit({
			orgId: org.id,
			actorUserId: user.id,
			actorType: "user",
			action: "usage.record",
			targetType: "usage_event",
			targetId: "evt-1",
			requestId: "req-1",
			metadata: { nested: { count: 2 }, note: "审计'引号" },
		});
		expect(event.metadata).toEqual({
			nested: { count: 2 },
			note: "审计'引号",
		});
		await store.appendAudit({
			orgId: other.id,
			actorType: "system",
			action: "org.create",
		});
		const list = await store.listAudit(org.id);
		expect(list).toHaveLength(1);
		expect(list[0]?.id).toBe(event.id);
		expect(list[0]?.actorType).toBe("user");
	});

	it("参数化查询把引号当字面量而不拼接 SQL", async () => {
		const { store } = await seeded();
		const tricky = "o'brien@example.com";
		const created = await store.createUser({
			email: tricky,
			passwordHash: null,
			displayName: "O'Brien",
		});
		expect(created.email).toBe(tricky);
		expect((await store.findUserByEmail(tricky))?.id).toBe(created.id);
	});

	it("登录失败计数在 Postgres 上按滑动窗口共享", async () => {
		const { db } = createPostgresFixture();
		await applyControlPlaneMigrations(db);
		let nowMs = 1_700_000_000_000;
		const limiter = createPostgresLoginRateLimiter(db, {
			now: () => nowMs,
			windowMs: 60_000,
			maxFailures: 2,
		});

		expect((await limiter.check("203.0.113.9")).allowed).toBe(true);
		await limiter.recordFailure("203.0.113.9");
		await limiter.recordFailure("203.0.113.9");
		const blocked = await limiter.check("203.0.113.9");
		expect(blocked.allowed).toBe(false);
		expect(blocked.retryAfterSeconds).toBe(60);
		expect((await limiter.check("203.0.113.10")).allowed).toBe(true);

		nowMs += 61_000;
		expect((await limiter.check("203.0.113.9")).allowed).toBe(true);

		await limiter.recordFailure("203.0.113.9");
		await limiter.reset("203.0.113.9");
		expect((await limiter.check("203.0.113.9")).remainingAttempts).toBe(2);
	});
});
