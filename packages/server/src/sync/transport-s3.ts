import { AwsClient } from "aws4fetch";
import { safeOutboundFetch } from "../safe-outbound-fetch.js";
import {
	type RemoteSegmentRef,
	type S3TransportConfig,
	type SyncFetchFn,
	type SyncTransport,
	isValidSha256Hex,
	normalizeSyncPrefix,
	parseRemoteSegmentKey,
} from "./types.js";

function decodeXml(text: string): string {
	return text
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'");
}

function parseListObjectsV2Xml(xml: string): {
	readonly keys: string[];
	readonly isTruncated: boolean;
	readonly nextContinuationToken: string | null;
} {
	const keys: string[] = [];
	const keyRe = /<Key>([\s\S]*?)<\/Key>/g;
	let match: RegExpExecArray | null = keyRe.exec(xml);
	while (match !== null) {
		const key = decodeXml((match[1] ?? "").trim());
		if (key.length > 0) keys.push(key);
		match = keyRe.exec(xml);
	}
	const truncatedMatch = /<IsTruncated>\s*(true|false)\s*<\/IsTruncated>/i.exec(
		xml,
	);
	const tokenMatch =
		/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
	return {
		keys,
		isTruncated: truncatedMatch?.[1]?.toLowerCase() === "true",
		nextContinuationToken:
			tokenMatch !== null ? decodeXml((tokenMatch[1] ?? "").trim()) : null,
	};
}

export interface S3SyncTransportOptions {
	readonly fetch?: SyncFetchFn;
	readonly timeoutMs?: number;
}

/**
 * 零知识 S3 兼容对象存储适配器（基于已锁定零依赖 `aws4fetch@^1.0.20` SigV4 签名）：
 * - 支持 AWS S3 / Cloudflare R2 / MinIO / 本地兼容 S3 端点；
 * - 签名后经 `safeOutboundFetch` 发送，阻断云元数据 SSRF 与 DNS-Rebinding。
 */
export class S3SyncTransport implements SyncTransport {
	readonly kind = "s3" as const;
	readonly #aws: AwsClient;
	readonly #endpoint: URL;
	readonly #bucket: string;
	readonly #prefix: string;
	readonly #forcePathStyle: boolean;
	readonly #fetchFn: SyncFetchFn;

	constructor(config: S3TransportConfig, options: S3SyncTransportOptions = {}) {
		this.#endpoint = new URL(config.endpoint.trim().replace(/\/+$/, ""));
		this.#bucket = config.bucket.trim();
		if (this.#bucket.length === 0) {
			throw new Error("S3 bucket 不能为空");
		}
		this.#prefix = normalizeSyncPrefix(config.prefix);
		this.#forcePathStyle = config.forcePathStyle ?? true;
		this.#aws = new AwsClient({
			accessKeyId: config.accessKeyId,
			secretAccessKey: config.secretAccessKey,
			...(config.sessionToken === undefined
				? {}
				: { sessionToken: config.sessionToken }),
			service: "s3",
			region: config.region.trim() || "auto",
		});
		const allowPrivateNetworks = config.allowPrivateNetworks ?? false;
		const timeoutMs = options.timeoutMs ?? 30_000;
		this.#fetchFn =
			options.fetch ??
			((input, init) =>
				safeOutboundFetch(input, init, {
					allowPrivateNetworks,
					timeoutMs,
				}));
	}

	#objectUrl(key?: string, query?: URLSearchParams): string {
		const fullKey = key === undefined ? "" : `${this.#prefix}${key}`;
		const encodedKey = fullKey
			.split("/")
			.filter((s) => s.length > 0)
			.map((s) => encodeURIComponent(s))
			.join("/");
		const url = new URL(this.#endpoint.toString());
		if (this.#forcePathStyle) {
			const basePath = url.pathname.replace(/\/+$/, "");
			const bucketPath = `${basePath}/${encodeURIComponent(this.#bucket)}`;
			url.pathname =
				encodedKey.length > 0
					? `${bucketPath}/${encodedKey}`
					: `${bucketPath}/`;
		} else {
			url.hostname = `${this.#bucket}.${url.hostname}`;
			url.pathname = encodedKey.length > 0 ? `/${encodedKey}` : "/";
		}
		if (query !== undefined) {
			url.search = query.toString();
		}
		return url.toString();
	}

	async #signedFetch(
		url: string,
		method: string,
		body?: string | Uint8Array,
		contentType?: string,
		signal?: AbortSignal,
	): Promise<Response> {
		const headers: Record<string, string> = {};
		if (contentType !== undefined) {
			headers["content-type"] = contentType;
		}
		const normalizedBody =
			body === undefined
				? undefined
				: typeof body === "string"
					? body
					: Buffer.from(body);
		const signed = await this.#aws.sign(url, {
			method,
			headers,
			...(normalizedBody === undefined ? {} : { body: normalizedBody }),
		});
		const signedHeaders: Record<string, string> = {};
		signed.headers.forEach((value, key) => {
			signedHeaders[key] = value;
		});
		return await this.#fetchFn(signed.url, {
			method: signed.method,
			headers: signedHeaders,
			...(normalizedBody === undefined ? {} : { body: normalizedBody }),
			...(signal === undefined ? {} : { signal }),
		});
	}

	async listSegments(
		signal?: AbortSignal,
	): Promise<readonly RemoteSegmentRef[]> {
		const refs = new Map<string, RemoteSegmentRef>();
		let continuationToken: string | null = null;
		const listPrefix = `${this.#prefix}segments/`;

		for (let page = 0; page < 1000; page += 1) {
			const query = new URLSearchParams({
				"list-type": "2",
				prefix: listPrefix,
			});
			if (continuationToken !== null && continuationToken.length > 0) {
				query.set("continuation-token", continuationToken);
			}
			const url = this.#objectUrl(undefined, query);
			const res = await this.#signedFetch(
				url,
				"GET",
				undefined,
				undefined,
				signal,
			);
			if (res.status === 404) break;
			if (!res.ok) {
				throw new Error(`S3 ListObjectsV2 失败（HTTP ${res.status}）`);
			}
			const parsed = parseListObjectsV2Xml(await res.text());
			for (const key of parsed.keys) {
				const stripped =
					this.#prefix.length > 0 && key.startsWith(this.#prefix)
						? key.slice(this.#prefix.length)
						: key;
				const ref = parseRemoteSegmentKey(stripped);
				if (ref !== null) refs.set(ref.key, ref);
			}
			if (!parsed.isTruncated || !parsed.nextContinuationToken) break;
			continuationToken = parsed.nextContinuationToken;
		}

		return [...refs.values()].sort(
			(a, b) =>
				a.fromSeq - b.fromSeq ||
				a.toSeq - b.toSeq ||
				a.key.localeCompare(b.key),
		);
	}

	async putSegment(
		ref: RemoteSegmentRef,
		payload: string,
		signal?: AbortSignal,
	): Promise<void> {
		const res = await this.#signedFetch(
			this.#objectUrl(ref.key),
			"PUT",
			payload,
			"application/json; charset=utf-8",
			signal,
		);
		if (!res.ok) {
			throw new Error(`S3 PUT ${ref.key} 失败（HTTP ${res.status}）`);
		}
	}

	async getSegment(key: string, signal?: AbortSignal): Promise<string | null> {
		const res = await this.#signedFetch(
			this.#objectUrl(key),
			"GET",
			undefined,
			undefined,
			signal,
		);
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new Error(`S3 GET ${key} 失败（HTTP ${res.status}）`);
		}
		return await res.text();
	}

	#blobKey(sha256: string): string {
		const normalized = sha256.trim().toLowerCase();
		if (!isValidSha256Hex(normalized)) {
			throw new Error(`非法媒体块 SHA-256：${sha256}`);
		}
		return `blobs/${normalized}.enc.bin`;
	}

	async hasBlob(sha256: string, signal?: AbortSignal): Promise<boolean> {
		const res = await this.#signedFetch(
			this.#objectUrl(this.#blobKey(sha256)),
			"HEAD",
			undefined,
			undefined,
			signal,
		);
		if (res.status === 404) return false;
		if (res.ok) return true;
		throw new Error(`S3 HEAD blob ${sha256} 失败（HTTP ${res.status}）`);
	}

	async putBlob(
		sha256: string,
		payload: Uint8Array,
		signal?: AbortSignal,
	): Promise<void> {
		const res = await this.#signedFetch(
			this.#objectUrl(this.#blobKey(sha256)),
			"PUT",
			payload,
			"application/octet-stream",
			signal,
		);
		if (!res.ok) {
			throw new Error(`S3 PUT blob ${sha256} 失败（HTTP ${res.status}）`);
		}
	}

	async getBlob(
		sha256: string,
		signal?: AbortSignal,
	): Promise<Uint8Array | null> {
		const res = await this.#signedFetch(
			this.#objectUrl(this.#blobKey(sha256)),
			"GET",
			undefined,
			undefined,
			signal,
		);
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new Error(`S3 GET blob ${sha256} 失败（HTTP ${res.status}）`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}
}
