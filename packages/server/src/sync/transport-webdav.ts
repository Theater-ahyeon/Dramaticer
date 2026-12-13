import { safeOutboundFetch } from "../safe-outbound-fetch.js";
import {
	type RemoteSegmentRef,
	type SyncFetchFn,
	type SyncTransport,
	type WebDavTransportConfig,
	isValidSha256Hex,
	normalizeSyncPrefix,
	parseRemoteSegmentKey,
} from "./types.js";

function decodeXmlEntities(text: string): string {
	return text
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'");
}

function extractPropfindHrefs(xml: string): string[] {
	const hrefs: string[] = [];
	const re =
		/<(?:[A-Za-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?href>/gi;
	let match: RegExpExecArray | null = re.exec(xml);
	while (match !== null) {
		const raw = decodeXmlEntities((match[1] ?? "").trim());
		if (raw.length > 0) hrefs.push(raw);
		match = re.exec(xml);
	}
	return hrefs;
}

function normalizeUrlPath(href: string, baseUrl: URL): string {
	try {
		const parsed = new URL(href, baseUrl);
		return decodeURIComponent(parsed.pathname);
	} catch {
		return href;
	}
}

export interface WebDavSyncTransportOptions {
	readonly fetch?: SyncFetchFn;
	readonly timeoutMs?: number;
}

/**
 * 零知识 WebDAV 传输适配器：
 * - 按设备隔离不可变密文分段目录（`segments/<deviceId>/*.enc.json`）与加密媒体块（`blobs/<sha256>.enc.bin`）；
 * - 走 `safeOutboundFetch` 永禁云元数据 IP，支持 Basic Auth 与幂等 `MKCOL`。
 */
export class WebDavSyncTransport implements SyncTransport {
	readonly kind = "webdav" as const;
	readonly #baseUrl: URL;
	readonly #prefix: string;
	readonly #authHeader: string | null;
	readonly #allowPrivateNetworks: boolean;
	readonly #fetchFn: SyncFetchFn;
	readonly #ensuredDirs = new Set<string>();

	constructor(
		config: WebDavTransportConfig,
		options: WebDavSyncTransportOptions = {},
	) {
		const trimmed = config.baseUrl.trim().replace(/\/+$/, "");
		this.#baseUrl = new URL(`${trimmed}/`);
		this.#prefix = normalizeSyncPrefix(config.prefix);
		this.#allowPrivateNetworks = config.allowPrivateNetworks ?? true;
		this.#authHeader =
			config.username !== undefined && config.username.length > 0
				? `Basic ${Buffer.from(`${config.username}:${config.password ?? ""}`, "utf8").toString("base64")}`
				: null;
		const timeoutMs = options.timeoutMs ?? 30_000;
		this.#fetchFn =
			options.fetch ??
			((input, init) =>
				safeOutboundFetch(input, init, {
					allowPrivateNetworks: this.#allowPrivateNetworks,
					timeoutMs,
				}));
	}

	#resolveUrl(relPath: string): string {
		const clean = relPath.replace(/^\/+/, "");
		const encoded = `${this.#prefix}${clean}`
			.split("/")
			.filter((p) => p.length > 0)
			.map((p) => encodeURIComponent(p))
			.join("/");
		const trailingSlash = relPath.endsWith("/") ? "/" : "";
		return new URL(`${encoded}${trailingSlash}`, this.#baseUrl).toString();
	}

	#headers(extra: Record<string, string> = {}): Record<string, string> {
		return this.#authHeader === null
			? extra
			: { authorization: this.#authHeader, ...extra };
	}

	async #ensureCollection(relDir: string, signal?: AbortSignal): Promise<void> {
		const clean = relDir.replace(/^\/+/, "").replace(/\/+$/, "");
		const segments = `${this.#prefix}${clean}`
			.split("/")
			.filter((s) => s.length > 0);
		let current = "";
		for (const seg of segments) {
			current = current.length === 0 ? seg : `${current}/${seg}`;
			if (this.#ensuredDirs.has(current)) continue;
			const encoded = current
				.split("/")
				.map((p) => encodeURIComponent(p))
				.join("/");
			const target = new URL(`${encoded}/`, this.#baseUrl).toString();
			const res = await this.#fetchFn(target, {
				method: "MKCOL",
				headers: this.#headers(),
				...(signal === undefined ? {} : { signal }),
			});
			// 201 Created / 405 Method Not Allowed (already exists) / 409 / 301 / 200 均视为可继续
			if (
				res.status === 200 ||
				res.status === 201 ||
				res.status === 204 ||
				res.status === 301 ||
				res.status === 405
			) {
				this.#ensuredDirs.add(current);
				continue;
			}
			if (res.status !== 409) {
				throw new Error(`WebDAV MKCOL ${current} 失败（HTTP ${res.status}）`);
			}
		}
	}

	async #propfind(relDir: string, signal?: AbortSignal): Promise<string[]> {
		const dirUrl = this.#resolveUrl(`${relDir.replace(/\/+$/, "")}/`);
		const res = await this.#fetchFn(dirUrl, {
			method: "PROPFIND",
			headers: this.#headers({
				depth: "1",
				"content-type": "application/xml; charset=utf-8",
			}),
			body: '<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/></D:prop></D:propfind>',
			...(signal === undefined ? {} : { signal }),
		});
		if (res.status === 404) return [];
		if (res.status !== 207 && res.status !== 200) {
			throw new Error(`WebDAV PROPFIND ${relDir} 失败（HTTP ${res.status}）`);
		}
		const xml = await res.text();
		return extractPropfindHrefs(xml).map((href) =>
			normalizeUrlPath(href, this.#baseUrl),
		);
	}

	async listSegments(
		signal?: AbortSignal,
	): Promise<readonly RemoteSegmentRef[]> {
		const segRootPaths = await this.#propfind("segments", signal);
		const deviceDirs = new Set<string>();
		const directRefs = new Map<string, RemoteSegmentRef>();

		for (const p of segRootPaths) {
			const direct = parseRemoteSegmentKey(p);
			if (direct !== null) {
				directRefs.set(direct.key, direct);
				continue;
			}
			const marker = "/segments/";
			const idx = p.lastIndexOf(marker);
			if (idx < 0) continue;
			const rest = p.slice(idx + marker.length).replace(/\/+$/, "");
			if (rest.length > 0 && !rest.includes("/")) {
				deviceDirs.add(rest);
			}
		}

		for (const devId of deviceDirs) {
			const childPaths = await this.#propfind(`segments/${devId}`, signal);
			for (const cp of childPaths) {
				const parsed = parseRemoteSegmentKey(cp);
				if (parsed !== null) {
					directRefs.set(parsed.key, parsed);
				}
			}
		}

		return [...directRefs.values()].sort(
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
		await this.#ensureCollection(`segments/${ref.deviceId}`, signal);
		const res = await this.#fetchFn(this.#resolveUrl(ref.key), {
			method: "PUT",
			headers: this.#headers({
				"content-type": "application/json; charset=utf-8",
			}),
			body: payload,
			...(signal === undefined ? {} : { signal }),
		});
		if (!res.ok) {
			throw new Error(`WebDAV PUT ${ref.key} 失败（HTTP ${res.status}）`);
		}
	}

	async getSegment(key: string, signal?: AbortSignal): Promise<string | null> {
		const res = await this.#fetchFn(this.#resolveUrl(key), {
			method: "GET",
			headers: this.#headers(),
			...(signal === undefined ? {} : { signal }),
		});
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new Error(`WebDAV GET ${key} 失败（HTTP ${res.status}）`);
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
		const res = await this.#fetchFn(this.#resolveUrl(this.#blobKey(sha256)), {
			method: "HEAD",
			headers: this.#headers(),
			...(signal === undefined ? {} : { signal }),
		});
		if (res.status === 404) return false;
		if (res.ok) return true;
		throw new Error(`WebDAV HEAD blob ${sha256} 失败（HTTP ${res.status}）`);
	}

	async putBlob(
		sha256: string,
		payload: Uint8Array,
		signal?: AbortSignal,
	): Promise<void> {
		await this.#ensureCollection("blobs", signal);
		const res = await this.#fetchFn(this.#resolveUrl(this.#blobKey(sha256)), {
			method: "PUT",
			headers: this.#headers({ "content-type": "application/octet-stream" }),
			body: Buffer.from(payload),
			...(signal === undefined ? {} : { signal }),
		});
		if (!res.ok) {
			throw new Error(`WebDAV PUT blob ${sha256} 失败（HTTP ${res.status}）`);
		}
	}

	async getBlob(
		sha256: string,
		signal?: AbortSignal,
	): Promise<Uint8Array | null> {
		const res = await this.#fetchFn(this.#resolveUrl(this.#blobKey(sha256)), {
			method: "GET",
			headers: this.#headers(),
			...(signal === undefined ? {} : { signal }),
		});
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new Error(`WebDAV GET blob ${sha256} 失败（HTTP ${res.status}）`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}
}
