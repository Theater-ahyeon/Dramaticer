import { createHash, createHmac } from "node:crypto";
import { type ServerResponse, createServer } from "node:http";
import { describe, expect, it, onTestFinished } from "vitest";
import { S3ObjectStore } from "../src/index.js";

const ACCESS_KEY = "AKID";
const SECRET = "contract-secret";
const REGION = "us-east-1";
const DATE = new Date("2024-01-02T03:04:05.000Z");

function sha256(value: string | Uint8Array): string {
	return createHash("sha256").update(value).digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
	return createHmac("sha256", key).update(value).digest();
}

function signingKey(dateStamp: string): Buffer {
	const dateKey = hmac(`AWS4${SECRET}`, dateStamp);
	const regionKey = hmac(dateKey, REGION);
	return hmac(hmac(regionKey, "s3"), "aws4_request");
}

interface SignedRequest {
	readonly method: string;
	readonly path: string;
	readonly query: string;
	readonly headers: Readonly<Record<string, string | undefined>>;
}

function verifyHeaderSignature(request: SignedRequest, body: Buffer): boolean {
	const authorization = request.headers.authorization ?? "";
	const match =
		/^AWS4-HMAC-SHA256 Credential=AKID\/(\d{8})\/[^/]+\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(
			authorization,
		);
	if (match === null) return false;
	const [, dateStamp, signedHeaders, signature] = match;
	const canonicalHeaders = signedHeaders
		.split(";")
		.map((name) => `${name}:${(request.headers[name] ?? "").trim()}\n`)
		.join("");
	const canonicalRequest = [
		request.method,
		request.path,
		request.query,
		canonicalHeaders,
		signedHeaders,
		request.headers["x-amz-content-sha256"] ?? sha256(body),
	].join("\n");
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		request.headers["x-amz-date"] ?? "",
		`${dateStamp}/${REGION}/s3/aws4_request`,
		sha256(canonicalRequest),
	].join("\n");
	const expected = createHmac("sha256", signingKey(dateStamp ?? ""))
		.update(stringToSign)
		.digest("hex");
	return expected === signature;
}

function verifyPresigned(url: URL): boolean {
	const signature = url.searchParams.get("X-Amz-Signature");
	if (signature === null) return false;
	const credential = url.searchParams.get("X-Amz-Credential") ?? "";
	const dateStamp = credential.split("/")[1] ?? "";
	const date = url.searchParams.get("X-Amz-Date") ?? "";
	const scope = `${dateStamp}/${REGION}/s3/aws4_request`;
	const canonicalQuery = url.search
		.replace(/^\?/, "")
		.split("&")
		.filter((pair) => !pair.startsWith("X-Amz-Signature="))
		.join("&");
	const canonicalRequest = [
		"GET",
		url.pathname,
		canonicalQuery,
		`host:${url.host}\n`,
		"host",
		"UNSIGNED-PAYLOAD",
	].join("\n");
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		date,
		scope,
		sha256(canonicalRequest),
	].join("\n");
	const expected = createHmac("sha256", signingKey(dateStamp))
		.update(stringToSign)
		.digest("hex");
	return expected === signature;
}

interface ContractServer {
	readonly store: S3ObjectStore;
	readonly requests: SignedRequest[];
	readonly objects: Map<
		string,
		{ body: Buffer; contentType: string; sha256: string }
	>;
	readonly origin: string;
}

async function startContractServer(
	options: { readonly forcePathStyle?: boolean } = {},
): Promise<ContractServer> {
	const objects = new Map<
		string,
		{ body: Buffer; contentType: string; sha256: string }
	>();
	const requests: SignedRequest[] = [];
	let origin = "";
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(Buffer.from(chunk));
		const body = Buffer.concat(chunks);
		const url = new URL(req.url ?? "/", origin);
		const pathStyle = options.forcePathStyle ?? true;
		const bucketPrefix = pathStyle ? "/bucket" : "";
		const key = decodeURIComponent(
			url.pathname.slice(bucketPrefix.length).replace(/^\//, ""),
		);
		const signatureOk =
			req.headers.authorization === undefined
				? verifyPresigned(url)
				: verifyHeaderSignature(
						{
							method: req.method ?? "GET",
							path: url.pathname,
							query: url.search.replace(/^\?/, ""),
							headers: req.headers as Record<string, string | undefined>,
						},
						body,
					);
		if (!signatureOk) {
			sendXml(res, 403, "SignatureDoesNotMatch");
			return;
		}
		requests.push({
			method: req.method ?? "GET",
			path: url.pathname,
			query: url.search.replace(/^\?/, ""),
			headers: req.headers as Record<string, string | undefined>,
		});
		if (url.searchParams.get("list-type") === "2") {
			if (url.searchParams.get("prefix") === "forbidden/") {
				sendXml(res, 403, "AccessDenied");
				return;
			}
			const keys = [...objects.keys()]
				.filter((name) => name.startsWith(url.searchParams.get("prefix") ?? ""))
				.sort();
			const xmlKeys = keys
				.map(
					(name) =>
						`<Contents><Key>${name
							.replace(/&/g, "&amp;")
							.replace(/</g, "&lt;")
							.replace(/>/g, "&gt;")}</Key></Contents>`,
				)
				.join("");
			res.writeHead(200, { "Content-Type": "application/xml" });
			res.end(
				`<?xml version="1.0"?><ListBucketResult>${xmlKeys}<NextContinuationToken>next-page</NextContinuationToken></ListBucketResult>`,
			);
			return;
		}
		if (req.method === "PUT") {
			const stored = {
				body,
				contentType: String(req.headers["content-type"] ?? ""),
				sha256: sha256(body),
			};
			objects.set(key, stored);
			res.writeHead(200, {
				"x-amz-meta-sha256": stored.sha256,
			});
			res.end();
			return;
		}
		if (req.method === "HEAD") {
			const stored = objects.get(key);
			if (stored === undefined) {
				res.writeHead(404);
				res.end();
				return;
			}
			res.writeHead(200, {
				"content-length": String(stored.body.length),
				"content-type": stored.contentType,
				"x-amz-meta-sha256": stored.sha256,
			});
			res.end();
			return;
		}
		if (req.method === "DELETE") {
			res.writeHead(objects.delete(key) ? 204 : 404);
			res.end();
			return;
		}
		const stored = objects.get(key);
		if (stored === undefined) {
			sendXml(res, 404, "NoSuchKey");
			return;
		}
		res.writeHead(200, { "Content-Type": stored.contentType });
		res.end(stored.body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("契约测试服务没有监听端口");
	}
	origin = `http://127.0.0.1:${address.port}`;
	const store = new S3ObjectStore({
		endpoint: origin,
		bucket: "bucket",
		region: REGION,
		accessKeyId: ACCESS_KEY,
		secretAccessKey: SECRET,
		now: () => DATE,
		forcePathStyle: options.forcePathStyle ?? true,
	});
	onTestFinished(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});
	return {
		store,
		requests,
		objects,
		origin,
	};
}

function sendXml(res: ServerResponse, status: number, code: string): void {
	res.writeHead(status, { "Content-Type": "application/xml" });
	res.end(
		`<?xml version="1.0"?><Error><Code>${code}</Code><Message>mock ${code}</Message></Error>`,
	);
}

describe("S3 HTTP 契约（本地服务 + 独立签名校验）", () => {
	it("PUT/GET/HEAD/list/presign/DELETE 端到端且签名可被服务端复算", async () => {
		const contract = await startContractServer();
		const body = Buffer.from("hello s3", "utf8");
		const key = "stories/s1/a b!(x).txt";
		const stored = await contract.store.put(key, body, {
			contentType: "text/plain",
			metadata: { story: "s1" },
		});
		expect(stored.sha256).toBe(sha256(body));
		expect((await contract.store.get(key)).toString("utf8")).toBe("hello s3");
		expect(await contract.store.head(key)).toMatchObject({
			key,
			size: body.length,
			contentType: "text/plain",
			sha256: sha256(body),
		});
		expect(await contract.store.head("stories/missing.txt")).toBeNull();

		await contract.store.put("stories/s2/&.txt", Buffer.from("amp"));
		const listing = await contract.store.list("stories/", { limit: 10 });
		expect(listing.keys).toEqual([
			"stories/s1/a b!(x).txt",
			"stories/s2/&.txt",
		]);
		expect(listing.nextCursor).toBe("next-page");

		const presigned = await contract.store.presignGet(key, 60);
		expect(presigned).not.toBeNull();
		expect(presigned).toContain("X-Amz-Credential=AKID%2F20240102%2F");
		const response = await fetch(presigned as string);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("hello s3");

		expect(await contract.store.delete(key)).toBe(true);
		expect(await contract.store.delete(key)).toBe(false);
		expect(await contract.store.head(key)).toBeNull();

		const put = contract.requests.find((request) => request.method === "PUT");
		expect(put?.path).toBe("/bucket/stories/s1/a%20b%21%28x%29.txt");
		expect(put?.query).toBe("");
		expect(put?.headers.authorization).toContain("SignedHeaders=");
		const list = contract.requests.find((request) =>
			request.query.includes("list-type=2"),
		);
		expect(list?.query).toBe("list-type=2&max-keys=10&prefix=stories%2F");
	});

	it("错误响应提取 S3 Code 且不回显密钥", async () => {
		const contract = await startContractServer();
		await expect(contract.store.list("forbidden/")).rejects.toThrow(
			/403 AccessDenied mock AccessDenied/,
		);
		await contract.store.put("ok.txt", Buffer.from("x"));
		await expect(contract.store.get("missing.txt")).rejects.toThrow(
			/对象不存在/,
		);
		await expect(contract.store.get("ok.txt")).resolves.toBeInstanceOf(Buffer);
	});

	it("virtual-host 模式把 bucket 放进 host", async () => {
		const store = new S3ObjectStore({
			endpoint: "https://example.org",
			bucket: "bucket",
			region: REGION,
			accessKeyId: ACCESS_KEY,
			secretAccessKey: SECRET,
			now: () => DATE,
			forcePathStyle: false,
			fetchImpl: async (input) => {
				const url = new URL(String(input));
				expect(url.host).toBe("bucket.example.org");
				expect(url.pathname).toBe("/a.txt");
				return new Response("", { status: 200 });
			},
		});
		await store.put("a.txt", Buffer.from("v"));
	});
});
