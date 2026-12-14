import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import {
	InMemoryIdempotencyStore,
	V1HttpError,
	asV1Error,
	assertIdempotencyKey,
	computeEtag,
	decodeCursor,
	encodeCursor,
	hashIdempotentRequest,
	isAfterCursor,
	parseCursor,
	parseLimit,
	requireIfMatch,
	resolveRequestId,
	stableStringify,
	toPage,
} from "../src/index.js";

function fakeRequest(headers: Record<string, string>): IncomingMessage {
	return { headers } as unknown as IncomingMessage;
}

function caught(fn: () => void): unknown {
	try {
		fn();
	} catch (error) {
		return error;
	}
	throw new Error("预期抛出异常");
}

describe("游标分页", () => {
	it("编码携带 createdAt 与 id，同毫秒记录不丢页", () => {
		const cursor = encodeCursor("2026-01-01T00:00:00.000Z", "b");
		expect(decodeCursor(cursor)).toEqual({
			key: "2026-01-01T00:00:00.000Z",
			id: "b",
		});
		const items = [
			{ id: "c", createdAt: "2026-01-01T00:00:00.000Z" },
			{ id: "b", createdAt: "2026-01-01T00:00:00.000Z" },
			{ id: "a", createdAt: "2026-01-01T00:00:00.000Z" },
		];
		expect(
			items.filter((item) =>
				isAfterCursor(item, { key: items[0]?.createdAt ?? "", id: "b" }),
			),
		).toEqual([{ id: "a", createdAt: "2026-01-01T00:00:00.000Z" }]);
	});

	it("兼容没有 id 的旧游标；非法游标报 400", () => {
		const legacy = Buffer.from(
			JSON.stringify({ v: 1, k: "2026-01-01T00:00:00.000Z" }),
			"utf8",
		).toString("base64url");
		expect(decodeCursor(legacy)).toEqual({
			key: "2026-01-01T00:00:00.000Z",
			id: null,
		});
		expect(() => decodeCursor("not-a-cursor!")).toThrow(V1HttpError);
		expect(() => decodeCursor("")).toThrow(V1HttpError);
	});

	it("toPage 用最后一项生成游标，只有还有下一页时才给出", () => {
		const items = [
			{ id: "b", createdAt: "2026-01-02T00:00:00.000Z" },
			{ id: "a", createdAt: "2026-01-01T00:00:00.000Z" },
		];
		const first = toPage(items, 1);
		expect(first.items).toEqual([items[0]]);
		expect(first.nextCursor).not.toBeNull();
		expect(decodeCursor(first.nextCursor ?? "")).toEqual({
			key: "2026-01-02T00:00:00.000Z",
			id: "b",
		});
		expect(toPage(items, 2).nextCursor).toBeNull();
	});

	it("parseLimit 与 parseCursor 校验查询参数", () => {
		const url = (query: string) =>
			new URL(`http://localhost/api/v1/orgs/x/usage${query}`);
		expect(parseLimit(url(""))).toBe(50);
		expect(parseLimit(url("?limit=7"))).toBe(7);
		expect(() => parseLimit(url("?limit=0"))).toThrow(V1HttpError);
		expect(() => parseLimit(url("?limit=1.5"))).toThrow(V1HttpError);
		expect(() => parseLimit(url("?limit=999"))).toThrow(V1HttpError);
		expect(parseCursor(url(""))).toBeNull();
		expect(parseCursor(url(`?cursor=${encodeCursor("t", "id")}`))).toEqual({
			key: "t",
			id: "id",
		});
	});
});

describe("幂等键", () => {
	it("只接受允许字符与长度", () => {
		expect(assertIdempotencyKey("usage:1.a-b_c")).toBe("usage:1.a-b_c");
		expect(() => assertIdempotencyKey("bad key")).toThrow(/只允许/);
		expect(() => assertIdempotencyKey("x".repeat(201))).toThrow(/只允许/);
	});

	it("请求指纹与对象键顺序无关", () => {
		expect(hashIdempotentRequest("POST", "/api/v1/a", { a: 1, b: 2 })).toBe(
			hashIdempotentRequest("post", "/api/v1/a", { b: 2, a: 1 }),
		);
		expect(hashIdempotentRequest("POST", "/api/v1/a", { a: 1 })).not.toBe(
			hashIdempotentRequest("POST", "/api/v1/b", { a: 1 }),
		);
		expect(stableStringify({ b: [2, 1], a: { d: 4, c: 3 } })).toBe(
			'{"a":{"c":3,"d":4},"b":[2,1]}',
		);
	});

	it("新请求、处理中冲突、完成后重放、失败后可重试", () => {
		let now = 1_000;
		const store = new InMemoryIdempotencyStore({ now: () => now, ttlMs: 100 });
		expect(store.begin("s", "k", "h1")).toEqual({ kind: "new" });
		expect(store.begin("s", "k", "h1")).toEqual({
			kind: "conflict",
			reason: "in_progress",
		});
		expect(store.begin("s", "k", "h2")).toEqual({
			kind: "conflict",
			reason: "hash_mismatch",
		});
		store.complete("s", "k", 201, { id: "e1" });
		const replay = store.begin("s", "k", "h1");
		expect(replay.kind).toBe("replay");
		expect(replay.kind === "replay" ? replay.record.responseStatus : null).toBe(
			201,
		);

		store.fail("s", "k");
		expect(store.begin("s", "k", "h1")).toEqual({ kind: "new" });

		now += 101;
		expect(store.begin("s", "k2", "h")).toEqual({ kind: "new" });
		store.complete("s", "k2", 200, {});
		now += 101;
		expect(store.begin("s", "k2", "h")).toEqual({ kind: "new" });
	});
});

describe("ETag / If-Match", () => {
	it("同值同 ETag，不同值不同 ETag", () => {
		expect(computeEtag({ a: 1 })).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
		expect(computeEtag({ a: 1 })).toBe(computeEtag({ a: 1 }));
		expect(computeEtag({ a: 1 })).not.toBe(computeEtag({ a: 2 }));
	});

	it("缺少 If-Match 返回 428，不匹配 412，星号与匹配值放行", () => {
		const etag = computeEtag({ a: 1 });
		expect(caught(() => requireIfMatch(fakeRequest({}), etag))).toMatchObject({
			status: 428,
			code: "precondition_failed",
		});
		expect(
			caught(() =>
				requireIfMatch(fakeRequest({ "if-match": '"other"' }), etag),
			),
		).toMatchObject({ status: 412, code: "precondition_failed" });
		expect(() =>
			requireIfMatch(fakeRequest({ "if-match": "*" }), etag),
		).not.toThrow();
		expect(() =>
			requireIfMatch(fakeRequest({ "if-match": `"x", ${etag}` }), etag),
		).not.toThrow();
	});
});

describe("错误与 requestId", () => {
	it("只回显合法 requestId，其余生成 UUID", () => {
		expect(resolveRequestId({ "x-request-id": "client-request-123" })).toBe(
			"client-request-123",
		);
		expect(resolveRequestId({ "x-request-id": "bad id" })).toMatch(
			/^[0-9a-f-]{36}$/,
		);
		expect(resolveRequestId({ "x-request-id": ["array-id-123"] })).toBe(
			"array-id-123",
		);
		expect(resolveRequestId({})).toMatch(/^[0-9a-f-]{36}$/);
	});

	it("未知异常统一转 500 且不回显原始消息", () => {
		const v1 = asV1Error(new Error("database exploded"), "req-1");
		expect(v1).toMatchObject({
			status: 500,
			code: "internal",
			message: "服务器内部错误",
			retryable: false,
		});
		expect(v1.details).toEqual({ requestId: "req-1" });
		const known = new V1HttpError(409, "conflict", "冲突");
		expect(asV1Error(known, "req-2")).toBe(known);
	});
});
