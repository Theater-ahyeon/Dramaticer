import { createHash, createHmac } from "node:crypto";
import {
	type ObjectListing,
	type ObjectStore,
	type PutObjectOptions,
	type StoredObject,
	assertSafeObjectKey,
} from "./object-store.js";

export interface S3ObjectStoreOptions {
	readonly endpoint: string;
	readonly bucket: string;
	readonly region: string;
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	readonly sessionToken?: string;
	readonly forcePathStyle?: boolean;
	readonly fetchImpl?: typeof fetch;
	readonly now?: () => Date;
}

type FetchLike = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

function sha256Hex(input: string | Uint8Array): string {
	return createHash("sha256").update(input).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
	return createHmac("sha256", key).update(data).digest();
}

function encodePath(path: string): string {
	return path
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

function encodeQuery(params: Readonly<Record<string, string>>): string {
	return Object.entries(params)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(
			([key, value]) =>
				`${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
		)
		.join("&");
}

function isoDate(date: Date): { amzDate: string; dateStamp: string } {
	const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
	return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

/** S3 兼容对象存储（AWS S3 / MinIO / R2 / OSS 的 S3 网关）。 */
export class S3ObjectStore implements ObjectStore {
	readonly #options: S3ObjectStoreOptions;
	readonly #fetch: FetchLike;
	readonly #now: () => Date;

	constructor(options: S3ObjectStoreOptions) {
		if (
			options.endpoint.length === 0 ||
			options.bucket.length === 0 ||
			options.region.length === 0 ||
			options.accessKeyId.length === 0 ||
			options.secretAccessKey.length === 0
		) {
			throw new Error("S3 配置不完整");
		}
		this.#options = options;
		this.#fetch = options.fetchImpl ?? fetch;
		this.#now = options.now ?? (() => new Date());
	}

	#url(key: string | null, query: Readonly<Record<string, string>> = {}): URL {
		const base = new URL(this.#options.endpoint);
		const safeKey = key === null ? "" : assertSafeObjectKey(key);
		const pathStyle = this.#options.forcePathStyle ?? true;
		if (pathStyle) {
			base.pathname = `${base.pathname.replace(/\/$/, "")}/${encodePath(this.#options.bucket)}${
				safeKey.length === 0 ? "" : `/${encodePath(safeKey)}`
			}`;
		} else {
			const virtualHost = `${this.#options.bucket}.${base.host}`;
			base.host = virtualHost;
			if (base.host !== virtualHost) {
				throw new Error(
					"S3 forcePathStyle=false 需要可用子域名的端点；IP 端点请使用 path-style",
				);
			}
			base.pathname = `${base.pathname.replace(/\/$/, "")}/${
				safeKey.length === 0 ? "" : encodePath(safeKey)
			}`;
		}
		base.search = encodeQuery(query);
		return base;
	}

	#sign(
		method: string,
		url: URL,
		payloadHash: string,
		headers: Readonly<Record<string, string>>,
	): string {
		const { amzDate, dateStamp } = isoDate(this.#now());
		const host = url.host;
		const normalized: Record<string, string> = {};
		for (const [name, value] of Object.entries(headers)) {
			normalized[name.toLowerCase()] = value;
		}
		const allHeaders: Record<string, string> = {
			...normalized,
			host,
			"x-amz-content-sha256": payloadHash,
			"x-amz-date": amzDate,
		};
		if (this.#options.sessionToken !== undefined) {
			allHeaders["x-amz-security-token"] = this.#options.sessionToken;
		}
		const sorted = Object.keys(allHeaders).sort();
		const canonicalHeaders = sorted
			.map((key) => `${key}:${(allHeaders[key] ?? "").trim()}\n`)
			.join("");
		const signedHeaders = sorted.join(";");
		const canonicalRequest = [
			method,
			url.pathname,
			url.search.replace(/^\?/, ""),
			canonicalHeaders,
			signedHeaders,
			payloadHash,
		].join("\n");
		const scope = `${dateStamp}/${this.#options.region}/s3/aws4_request`;
		const stringToSign = [
			"AWS4-HMAC-SHA256",
			amzDate,
			scope,
			sha256Hex(canonicalRequest),
		].join("\n");
		const dateKey = hmac(`AWS4${this.#options.secretAccessKey}`, dateStamp);
		const regionKey = hmac(dateKey, this.#options.region);
		const serviceKey = hmac(regionKey, "s3");
		const signingKey = hmac(serviceKey, "aws4_request");
		const signature = createHmac("sha256", signingKey)
			.update(stringToSign)
			.digest("hex");
		return `AWS4-HMAC-SHA256 Credential=${this.#options.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
	}

	async #request(
		method: string,
		url: URL,
		body?: Uint8Array,
		headers: Readonly<Record<string, string>> = {},
	): Promise<Response> {
		const payloadHash = sha256Hex(body ?? "");
		const authorization = this.#sign(method, url, payloadHash, headers);
		const response = await this.#fetch(url, {
			method,
			headers: {
				...headers,
				authorization,
				"x-amz-content-sha256": payloadHash,
				"x-amz-date": isoDate(this.#now()).amzDate,
				...(this.#options.sessionToken === undefined
					? {}
					: { "x-amz-security-token": this.#options.sessionToken }),
			},
			...(body === undefined
				? {}
				: { body: body as unknown as NonNullable<RequestInit["body"]> }),
		});
		if (!response.ok && response.status !== 404) {
			const text = await response.text().catch(() => "");
			throw new Error(
				`S3 ${method} ${url.pathname} 失败：${response.status} ${text.slice(0, 200)}`,
			);
		}
		return response;
	}

	async put(
		key: string,
		body: Uint8Array,
		options: PutObjectOptions = {},
	): Promise<StoredObject> {
		const safeKey = assertSafeObjectKey(key);
		const headers: Record<string, string> = {
			"content-type": options.contentType ?? "application/octet-stream",
		};
		for (const [name, value] of Object.entries(options.metadata ?? {})) {
			headers[`x-amz-meta-${name.toLowerCase()}`] = value;
		}
		headers["x-amz-meta-sha256"] = sha256Hex(body);
		await this.#request("PUT", this.#url(safeKey), body, headers);
		return {
			key: safeKey,
			size: body.byteLength,
			contentType: options.contentType ?? "application/octet-stream",
			sha256: sha256Hex(body),
			metadata: options.metadata ?? {},
		};
	}

	async get(key: string): Promise<Buffer> {
		const response = await this.#request("GET", this.#url(key));
		if (response.status === 404) {
			throw new Error(`S3 对象不存在：${key}`);
		}
		return Buffer.from(await response.arrayBuffer());
	}

	async head(key: string): Promise<StoredObject | null> {
		const response = await this.#request("HEAD", this.#url(key));
		if (response.status === 404) return null;
		const size = Number(response.headers.get("content-length") ?? "0");
		const contentType =
			response.headers.get("content-type") ?? "application/octet-stream";
		const sha256 = response.headers.get("x-amz-meta-sha256") ?? "";
		return {
			key: assertSafeObjectKey(key),
			size: Number.isFinite(size) ? size : 0,
			contentType,
			sha256,
			metadata: {},
		};
	}

	async delete(key: string): Promise<boolean> {
		const response = await this.#request("DELETE", this.#url(key));
		return response.status !== 404;
	}

	async list(
		prefix: string,
		options: { readonly limit?: number; readonly cursor?: string | null } = {},
	): Promise<ObjectListing> {
		const limit = Math.max(1, Math.min(options.limit ?? 100, 1_000));
		const query: Record<string, string> = {
			"list-type": "2",
			prefix,
			"max-keys": String(limit),
		};
		if (options.cursor !== null && options.cursor !== undefined) {
			query["continuation-token"] = options.cursor;
		}
		const response = await this.#request("GET", this.#url(null, query));
		const xml = await response.text();
		const keys = [...xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map(
			(match) => match[1] ?? "",
		);
		const token = xml.match(
			/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/,
		)?.[1];
		return { keys, nextCursor: token ?? null };
	}

	async presignGet(key: string, expiresSeconds: number): Promise<string> {
		const url = this.#url(key);
		const { amzDate, dateStamp } = isoDate(this.#now());
		const scope = `${dateStamp}/${this.#options.region}/s3/aws4_request`;
		const query: Record<string, string> = {
			"X-Amz-Algorithm": "AWS4-HMAC-SHA256",
			"X-Amz-Credential": `${this.#options.accessKeyId}/${scope}`,
			"X-Amz-Date": amzDate,
			"X-Amz-Expires": String(Math.max(1, Math.min(expiresSeconds, 604_800))),
			"X-Amz-SignedHeaders": "host",
		};
		if (this.#options.sessionToken !== undefined) {
			query["X-Amz-Security-Token"] = this.#options.sessionToken;
		}
		url.search = encodeQuery(query);
		const canonicalRequest = [
			"GET",
			url.pathname,
			url.search.replace(/^\?/, ""),
			`host:${url.host}\n`,
			"host",
			"UNSIGNED-PAYLOAD",
		].join("\n");
		const stringToSign = [
			"AWS4-HMAC-SHA256",
			amzDate,
			scope,
			sha256Hex(canonicalRequest),
		].join("\n");
		const dateKey = hmac(`AWS4${this.#options.secretAccessKey}`, dateStamp);
		const regionKey = hmac(dateKey, this.#options.region);
		const serviceKey = hmac(regionKey, "s3");
		const signingKey = hmac(serviceKey, "aws4_request");
		const signature = createHmac("sha256", signingKey)
			.update(stringToSign)
			.digest("hex");
		url.searchParams.set("X-Amz-Signature", signature);
		return url.toString();
	}
}
