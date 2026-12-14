import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	LocalObjectStore,
	S3ObjectStore,
	assertSafeObjectKey,
} from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-object-store-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

interface CapturedRequest {
	readonly input: string;
	readonly method: string;
	readonly headers: Record<string, string>;
	readonly body: Uint8Array | null;
}

function captureHeaders(init: RequestInit | undefined): Record<string, string> {
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(init?.headers ?? {})) {
		headers[name.toLowerCase()] = String(value);
	}
	return headers;
}

function fakeFetch(respond: (captured: CapturedRequest) => Response): {
	fetch: typeof fetch;
	captured: CapturedRequest[];
} {
	const captured: CapturedRequest[] = [];
	const impl = (async (
		input: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> => {
		const record: CapturedRequest = {
			input: String(input),
			method: init?.method ?? "GET",
			headers: captureHeaders(init),
			body:
				init?.body === undefined
					? null
					: new Uint8Array(init.body as ArrayBuffer),
		};
		captured.push(record);
		return respond(record);
	}) as typeof fetch;
	return { fetch: impl, captured };
}

function s3(
	options: {
		readonly fetchImpl?: typeof fetch;
		readonly sessionToken?: string;
		readonly forcePathStyle?: boolean;
		readonly endpoint?: string;
	} = {},
): S3ObjectStore {
	return new S3ObjectStore({
		endpoint: options.endpoint ?? "http://127.0.0.1:9000",
		bucket: "bucket",
		region: "us-east-1",
		accessKeyId: "AKID",
		secretAccessKey: "SECRET",
		now: () => new Date("2024-01-02T03:04:05.000Z"),
		...(options.sessionToken === undefined
			? {}
			: { sessionToken: options.sessionToken }),
		...(options.forcePathStyle === undefined
			? {}
			: { forcePathStyle: options.forcePathStyle }),
		...(options.fetchImpl === undefined
			? {}
			: { fetchImpl: options.fetchImpl }),
	});
}

describe("对象 key 校验", () => {
	it("拒绝绝对路径、反斜杠、空 key 与路径穿越", () => {
		expect(assertSafeObjectKey("stories/s1/assets/a.png")).toBe(
			"stories/s1/assets/a.png",
		);
		expect(() => assertSafeObjectKey("")).toThrow(/长度/);
		expect(() => assertSafeObjectKey("/etc/passwd")).toThrow(/绝对路径/);
		expect(() => assertSafeObjectKey("a\\b")).toThrow(/非法字符/);
		expect(() => assertSafeObjectKey("../secret")).toThrow(/路径穿越/);
		expect(() => assertSafeObjectKey("a/../../b")).toThrow(/路径穿越/);
		expect(() => assertSafeObjectKey("x".repeat(1_025))).toThrow(/长度/);
	});
});

describe("本地对象存储", () => {
	it("读写、元数据、删除与 list 前缀分页", async () => {
		const store = new LocalObjectStore(tempDir());
		const body = Buffer.from("hello world", "utf8");
		const stored = await store.put("a/1.txt", body, {
			contentType: "text/plain",
			metadata: { story: "s1" },
		});
		expect(stored.size).toBe(body.length);
		expect(stored.sha256).toBe(createHash("sha256").update(body).digest("hex"));
		expect((await store.get("a/1.txt")).toString("utf8")).toBe("hello world");
		expect(await store.head("a/1.txt")).toMatchObject({
			key: "a/1.txt",
			size: body.length,
			contentType: "text/plain",
			metadata: { story: "s1" },
		});
		expect(await store.head("missing.txt")).toBeNull();

		await store.put("a/2.txt", Buffer.from("two"));
		await store.put("b/3.txt", Buffer.from("three"));
		const first = await store.list("a/", { limit: 1 });
		expect(first.keys).toEqual(["a/1.txt"]);
		expect(first.nextCursor).toBe("a/1.txt");
		const second = await store.list("a/", {
			limit: 10,
			cursor: first.nextCursor,
		});
		expect(second.keys).toEqual(["a/2.txt"]);
		expect(second.nextCursor).toBeNull();

		const all = await store.list("");
		expect(all.keys).toEqual(["a/1.txt", "a/2.txt", "b/3.txt"]);

		expect(await store.delete("a/1.txt")).toBe(true);
		expect(await store.delete("a/1.txt")).toBe(false);
		expect(await store.head("a/1.txt")).toBeNull();
	});

	it("拒绝穿越路径且不影响根目录之外的文件", async () => {
		const root = tempDir();
		const store = new LocalObjectStore(join(root, "objects"));
		await expect(store.put("../escape.txt", Buffer.from("x"))).rejects.toThrow(
			/路径穿越/,
		);
		await expect(store.get("../escape.txt")).rejects.toThrow(/路径穿越/);
		expect(await store.presignGet("a.txt", 60)).toBeNull();
	});
});

describe("S3 兼容对象存储（fake fetch）", () => {
	it("PUT 产生合法 SigV4 头与元数据", async () => {
		const { fetch, captured } = fakeFetch(
			() => new Response("", { status: 200 }),
		);
		const store = s3({ fetchImpl: fetch, sessionToken: "SESSION" });
		const body = Buffer.from("payload", "utf8");
		const stored = await store.put("folder/a.txt", body, {
			contentType: "text/plain",
			metadata: { Story: "s1" },
		});
		expect(stored).toMatchObject({
			key: "folder/a.txt",
			size: body.length,
			contentType: "text/plain",
		});
		expect(captured).toHaveLength(1);
		const request = captured[0];
		if (request === undefined) throw new Error("没有捕获请求");
		expect(request.method).toBe("PUT");
		expect(request.input).toBe("http://127.0.0.1:9000/bucket/folder/a.txt");
		expect(request.headers.authorization).toMatch(
			/^AWS4-HMAC-SHA256 Credential=AKID\/20240102\/us-east-1\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/,
		);
		expect(request.headers.authorization).toContain("x-amz-content-sha256");
		expect(request.headers["x-amz-content-sha256"]).toBe(
			createHash("sha256").update(body).digest("hex"),
		);
		expect(request.headers["x-amz-date"]).toBe("20240102T030405Z");
		expect(request.headers["x-amz-security-token"]).toBe("SESSION");
		expect(request.headers["x-amz-meta-story"]).toBe("s1");
		expect(request.headers["content-type"]).toBe("text/plain");
	});

	it("GET/HEAD 处理 404 与正常响应", async () => {
		let mode: "ok" | "missing" | "error" = "ok";
		const { fetch } = fakeFetch(() => {
			if (mode === "missing") return new Response("", { status: 404 });
			if (mode === "error") return new Response("boom", { status: 500 });
			return new Response("hello", {
				status: 200,
				headers: {
					"content-length": "5",
					"content-type": "text/plain",
					"x-amz-meta-sha256": "abc",
				},
			});
		});
		const store = s3({ fetchImpl: fetch });
		expect((await store.get("a.txt")).toString("utf8")).toBe("hello");
		expect(await store.head("a.txt")).toEqual({
			key: "a.txt",
			size: 5,
			contentType: "text/plain",
			sha256: "abc",
			metadata: {},
		});

		mode = "missing";
		expect(await store.head("a.txt")).toBeNull();
		await expect(store.get("a.txt")).rejects.toThrow(/不存在/);

		mode = "error";
		await expect(store.get("a.txt")).rejects.toThrow(/500 boom/);
	});

	it("list 解析 XML 与 continuation token", async () => {
		const { fetch, captured } = fakeFetch(
			() =>
				new Response(
					`<?xml version="1.0"?><ListBucketResult>
						<Contents><Key>a.txt</Key></Contents>
						<Contents><Key>b.txt</Key></Contents>
						<NextContinuationToken>next-page</NextContinuationToken>
					</ListBucketResult>`,
					{ status: 200 },
				),
		);
		const store = s3({ fetchImpl: fetch });
		const listing = await store.list("stories/", { limit: 2, cursor: "prev" });
		expect(listing).toEqual({
			keys: ["a.txt", "b.txt"],
			nextCursor: "next-page",
		});
		const request = captured[0];
		expect(request?.input).toContain("list-type=2");
		expect(request?.input).toContain("prefix=stories%2F");
		expect(request?.input).toContain("max-keys=2");
		expect(request?.input).toContain("continuation-token=prev");
		expect(request?.headers.authorization).toContain("x-amz-content-sha256");
	});

	it("list 解码 XML 实体，且 404 视为存储错误而不是空列表", async () => {
		let mode: "ok" | "missing" = "ok";
		const { fetch } = fakeFetch(() => {
			if (mode === "missing") {
				return new Response(
					"<Error><Code>NoSuchBucket</Code><Message>gone</Message></Error>",
					{ status: 404 },
				);
			}
			return new Response(
				"<ListBucketResult><Contents><Key>a&amp;b.txt</Key></Contents></ListBucketResult>",
				{ status: 200 },
			);
		});
		const store = s3({ fetchImpl: fetch });
		expect((await store.list("")).keys).toEqual(["a&b.txt"]);
		mode = "missing";
		await expect(store.list("")).rejects.toThrow(/404 NoSuchBucket gone/);
	});

	it("presignGet 生成带签名的 GET URL，不发起网络请求", async () => {
		const { fetch, captured } = fakeFetch(
			() => new Response("unexpected", { status: 200 }),
		);
		const store = s3({ fetchImpl: fetch });
		const url = await store.presignGet("folder/a b.txt", 60);
		expect(url).toContain("http://127.0.0.1:9000/bucket/folder/a%20b.txt?");
		expect(url).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
		expect(url).toContain("X-Amz-Expires=60");
		expect(url).toMatch(/X-Amz-Signature=[0-9a-f]{64}/);
		expect(captured).toHaveLength(0);
	});

	it("virtual-host 模式下 bucket 进入 host，IP 端点明确报错", async () => {
		const { fetch, captured } = fakeFetch(
			() => new Response("ok", { status: 200 }),
		);
		const store = s3({
			fetchImpl: fetch,
			forcePathStyle: false,
			endpoint: "https://example.org",
		});
		await store.get("a.txt");
		const url = new URL(String(captured[0]?.input));
		expect(url.host).toBe("bucket.example.org");
		expect(url.pathname).toBe("/a.txt");

		const ipStore = s3({
			fetchImpl: fetch,
			forcePathStyle: false,
			endpoint: "http://127.0.0.1:9000",
		});
		await expect(ipStore.get("a.txt")).rejects.toThrow(/path-style/);
	});

	it("配置不完整时拒绝构造", () => {
		expect(
			() =>
				new S3ObjectStore({
					endpoint: "",
					bucket: "b",
					region: "r",
					accessKeyId: "a",
					secretAccessKey: "s",
				}),
		).toThrow(/配置不完整/);
	});
});
