import { newDb } from "pg-mem";
import { describe, expect, it } from "vitest";
import {
	type PgPoolLike,
	applyControlPlaneMigrations,
	createPostgresControlPlaneDatabase,
} from "../src/index.js";
import {
	PostgresIdempotencyStore,
	assertIdempotencyKey,
	hashIdempotentRequest,
} from "../src/v1/index.js";

const TTL = 60_000;

async function fixture(
	now: () => number,
	options: { sweepIntervalMs?: number } = {},
) {
	const memory = newDb({ noAstCoverageCheck: true });
	const adapter = memory.adapters.createPg();
	const pool = new adapter.Pool();
	const db = createPostgresControlPlaneDatabase(pool as unknown as PgPoolLike);
	await applyControlPlaneMigrations(db);
	const store = new PostgresIdempotencyStore(db, {
		now,
		ttlMs: TTL,
		...options,
	});
	return { store, db };
}

describe("PostgresIdempotencyStore（pg-mem 真实 SQL 执行）", () => {
	it("首次请求为 new，处理中冲突，完成后重放同一响应", async () => {
		const clock = Date.parse("2026-01-01T00:00:00.000Z");
		const { store } = await fixture(() => clock);
		const hash = hashIdempotentRequest("POST", "/api/v1/orgs/o1/usage", {
			a: 1,
		});
		expect(await store.begin("org:o1:usage", "key-1", hash)).toEqual({
			kind: "new",
		});
		expect(await store.begin("org:o1:usage", "key-1", hash)).toEqual({
			kind: "conflict",
			reason: "in_progress",
		});
		await store.complete("org:o1:usage", "key-1", 201, { id: "evt-1" });
		const replay = await store.begin("org:o1:usage", "key-1", hash);
		expect(replay.kind).toBe("replay");
		if (replay.kind !== "replay") return;
		expect(replay.record.responseStatus).toBe(201);
		expect(replay.record.responseBody).toEqual({ id: "evt-1" });
		expect(replay.record.expiresAt).toBe(clock + TTL);
	});

	it("同 key 不同请求体返回 hash_mismatch", async () => {
		const { store } = await fixture(() => 0);
		const first = hashIdempotentRequest("POST", "/api/v1/orgs/o1/usage", {
			a: 1,
		});
		const second = hashIdempotentRequest("POST", "/api/v1/orgs/o1/usage", {
			a: 2,
		});
		await store.begin("org:o1:usage", "key-1", first);
		expect(await store.begin("org:o1:usage", "key-1", second)).toEqual({
			kind: "conflict",
			reason: "hash_mismatch",
		});
	});

	it("scope 隔离：不同组织同 key 互不影响", async () => {
		const { store } = await fixture(() => 0);
		const hash = hashIdempotentRequest("POST", "/usage", {});
		expect(await store.begin("org:a:usage", "same", hash)).toEqual({
			kind: "new",
		});
		expect(await store.begin("org:b:usage", "same", hash)).toEqual({
			kind: "new",
		});
	});

	it("失败删除记录、过期记录被清理后可重新开始", async () => {
		let clock = 0;
		const { store } = await fixture(() => clock);
		const hash = hashIdempotentRequest("POST", "/usage", {});
		await store.begin("org:o1:usage", "key-1", hash);
		await store.fail("org:o1:usage", "key-1");
		expect(await store.begin("org:o1:usage", "key-1", hash)).toEqual({
			kind: "new",
		});
		await store.complete("org:o1:usage", "key-1", 201, { ok: true });
		clock = TTL + 1;
		expect(await store.begin("org:o1:usage", "key-1", hash)).toEqual({
			kind: "new",
		});
	});

	it("按 TTL 清理其他 scope 的过期记录", async () => {
		let clock = 0;
		const { store, db } = await fixture(() => clock, { sweepIntervalMs: TTL });
		const hash = hashIdempotentRequest("POST", "/usage", {});
		await store.begin("org:a:usage", "a-1", hash);
		await store.begin("org:b:usage", "b-1", hash);
		await store.complete("org:a:usage", "a-1", 201, { ok: true });

		clock = TTL + 1;
		await store.begin("org:c:usage", "c-1", hash);
		const remaining = await db.query<{ org_id: string }>(
			"SELECT org_id FROM idempotency_keys ORDER BY org_id",
		);
		expect(remaining.map((row) => row.org_id)).toEqual(["org:c:usage"]);
	});

	it("sweepExpired 返回删除条数并可重复调用", async () => {
		let clock = 0;
		const { store } = await fixture(() => clock);
		const hash = hashIdempotentRequest("POST", "/usage", {});
		await store.begin("org:a:usage", "a-1", hash);
		await store.begin("org:b:usage", "b-1", hash);
		expect(await store.sweepExpired()).toBe(0);
		clock = TTL + 1;
		expect(await store.sweepExpired()).toBe(2);
		expect(await store.sweepExpired()).toBe(0);
	});

	it("幂等键仍受格式校验", () => {
		expect(assertIdempotencyKey("abc-123_ok:1.2")).toBe("abc-123_ok:1.2");
		expect(() => assertIdempotencyKey("空格 key")).toThrow();
		expect(() => assertIdempotencyKey("x".repeat(201))).toThrow();
	});
});
